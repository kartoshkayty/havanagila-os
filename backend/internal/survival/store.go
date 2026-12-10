// Package survival stores per-player state alongside the shared binary world.
package survival

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"havanagila/backend/internal/savefile"
	"havanagila/backend/internal/world"
)

const (
	version       = 2
	legacyVersion = 1
	legacySlots   = int(world.Planks)
	maxBytes      = 4096
)

type playerRecord struct {
	Version uint32    `json:"version"`
	HP      *uint32   `json:"hp"`
	Hotbar  []*uint32 `json:"hotbar,omitempty"` // Legacy counts by block ID (version 1).
	Slots   []*Stack  `json:"slots,omitempty"`
}

func record(state State) playerRecord {
	r := playerRecord{Version: version, HP: &state.HP, Slots: make([]*Stack, SlotCount)}
	for i := range state.Hotbar {
		r.Slots[i] = &state.Hotbar[i]
	}
	return r
}

func (r playerRecord) state() (State, error) {
	if r.HP == nil || *r.HP > MaxHP {
		return State{}, errors.New("invalid player health")
	}
	s := State{HP: *r.HP}
	switch r.Version {
	case legacyVersion:
		if r.Slots != nil || len(r.Hotbar) != legacySlots {
			return State{}, errors.New("invalid legacy hotbar size")
		}
		for i, count := range r.Hotbar {
			if count == nil || *count > MaxStack {
				return State{}, errors.New("invalid legacy hotbar count")
			}
			// Preserve the old position, including empty slots and selected keys.
			if *count > 0 {
				s.Hotbar[i] = Stack{Block: uint32(i + 1), Count: *count}
			}
		}
	case version:
		if r.Hotbar != nil || len(r.Slots) != SlotCount {
			return State{}, errors.New("invalid hotbar size")
		}
		for i, stack := range r.Slots {
			if stack == nil || !stack.valid() {
				return State{}, errors.New("invalid hotbar stack")
			}
			s.Hotbar[i] = *stack
		}
	default:
		return State{}, errors.New("invalid player save version")
	}
	return s, nil
}

type pendingEdit struct {
	Revision *uint32      `json:"before_revision"`
	Key      string       `json:"player_key"`
	Player   playerRecord `json:"player"`
}

// Store and its world must be used by one process, under the same mutex.
type Store struct {
	grid    *world.World
	players string
	journal string
	pending *pendingEdit
}

func Open(dir string, grid *world.World) (*Store, error) {
	s := &Store{grid: grid, players: filepath.Join(dir, "players"), journal: filepath.Join(dir, ".pending-edit.json")}
	if err := os.Mkdir(s.players, 0o700); err == nil {
		savefile.SyncDir(dir)
	} else if !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	info, err := os.Lstat(s.players)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%q is not a player directory", s.players)
	}
	var pending pendingEdit
	if err := readJSON(s.journal, &pending); err == nil {
		s.pending = &pending
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read pending block edit: %w", err)
	}
	if err := s.Flush(); err != nil {
		return nil, fmt.Errorf("recover pending block edit: %w", err)
	}
	return s, nil
}

func playerKey(nickname string) string {
	hash := sha256.Sum256([]byte(strings.ToLower(nickname)))
	return hex.EncodeToString(hash[:])
}

func (s *Store) path(key string) string { return filepath.Join(s.players, key+".json") }

func (s *Store) Load(nickname string) (State, error) {
	if err := s.Flush(); err != nil {
		return State{}, err
	}
	key := playerKey(nickname)
	var r playerRecord
	if err := readJSON(s.path(key), &r); err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return State{}, err
		}
		initial := State{HP: MaxHP}
		return initial, s.writePlayer(key, record(initial))
	}
	return r.state()
}

func (s *Store) Save(nickname string, state State) error {
	if err := s.Flush(); err != nil {
		return err
	}
	return s.writePlayer(playerKey(nickname), record(state))
}

// Apply commits the world and hotbar together. The world rename is the commit
// point: a pending record from an earlier revision is replayed on startup.
// On a JSON write error after that point, the change is still durable in the
// journal and must be broadcast. No later save can overtake pending recovery.
func (s *Store) Apply(nickname string, state State, edit world.Edit) (revision uint32, committed bool, err error) {
	before := s.grid.Revision()
	if err := s.Flush(); err != nil {
		return before, false, err
	}
	if err := s.grid.CheckEdit(edit); err != nil {
		return before, false, err
	}
	key, player := playerKey(nickname), record(state)
	if _, err := player.state(); err != nil {
		return before, false, err
	}
	if err := regularOrMissing(s.path(key)); err != nil {
		return before, false, err
	}
	pending := &pendingEdit{Revision: &before, Key: key, Player: player}
	if err := writeJSON(s.journal, pending); err != nil {
		return before, false, err
	}
	s.pending = pending
	revision, err = s.grid.Apply(edit)
	return revision, err == nil, errors.Join(err, s.Flush())
}

// Flush is also used during shutdown to retry a deferred player write.
func (s *Store) Flush() error {
	p := s.pending
	if p == nil {
		return nil
	}
	key, err := hex.DecodeString(p.Key)
	if p.Revision == nil || err != nil || len(key) != sha256.Size || p.Key != hex.EncodeToString(key) {
		return errors.New("invalid pending edit")
	}
	state, err := p.Player.state()
	if err != nil {
		return err
	}
	switch s.grid.Revision() {
	case *p.Revision: // The binary world was never replaced.
	case *p.Revision + 1: // The edit committed, including across uint32 wrap.
		if err := s.writePlayer(p.Key, record(state)); err != nil {
			return err
		}
	default:
		return errors.New("pending edit does not match the world revision")
	}
	if err := os.Remove(s.journal); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	savefile.SyncDir(filepath.Dir(s.journal))
	s.pending = nil
	return nil
}

func (s *Store) writePlayer(key string, player playerRecord) error {
	if _, err := player.state(); err != nil {
		return err
	}
	return writeJSON(s.path(key), player)
}

func regularOrMissing(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%q is not a regular save file", path)
	}
	return nil
}

func readJSON(path string, value any) error {
	if err := regularOrMissing(path); err != nil {
		return err
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil {
		return err
	}
	if len(data) > maxBytes {
		return errors.New("JSON save is too large")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(value); err != nil {
		return err
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return errors.New("unexpected content after JSON save")
	}
	return nil
}

func writeJSON(path string, value any) error {
	if err := regularOrMissing(path); err != nil {
		return err
	}
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return savefile.Write(path, append(data, '\n'))
}
