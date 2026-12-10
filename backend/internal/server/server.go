// Package server implements the Havana Craft multiplayer WebSocket protocol.
package server

import (
	"cmp"
	"context"
	"errors"
	"log"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"
	"havanagila/backend/internal/protocol"
	"havanagila/backend/internal/survival"
	"havanagila/backend/internal/world"
)

const (
	protocolVersion = 3
	maxPlayers      = 64
	maxSessions     = maxPlayers + 16 // Includes sockets that have not sent Join yet.
	rosterInterval  = 80 * time.Millisecond
)

var nicknamePattern = regexp.MustCompile(`^[A-Za-z0-9_]{3,16}$`)

type peer struct {
	ctx    context.Context
	cancel context.CancelFunc
	out    chan []byte

	// The server mutex protects the joined player's state and limiters.
	id       uint32
	nickname string
	pose     world.Pose
	travel   travelBudget
	moves    bucket
	edits    bucket
	respawns bucket
	chat     bucket
	state    survival.State
	mining   miningAttempt
	fall     fallTracker
}

// Server serializes world mutations and enqueues each accepted revision for
// every joined peer in the same order. A slow socket cannot stall the world.
type Server struct {
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	mu       sync.Mutex
	closed   bool
	sessions int
	handlers sync.WaitGroup
	world    *world.World
	store    *survival.Store
	saveErr  error // Written on shutdown before done is closed.
	players  map[uint32]*peer
	nextID   uint32
	dirty    bool // A new pose has not yet been included in a roster.
	edits    bucket
	chat     bucket
}

// New starts a multiplayer server owning the world. Mount it at /ws and call
// Shutdown when no longer needed.
func New(w *world.World, store *survival.Store) *Server {
	ctx, cancel := context.WithCancel(context.Background())
	s := &Server{
		ctx: ctx, cancel: cancel, done: make(chan struct{}),
		world: w, store: store, players: make(map[uint32]*peer), edits: newBucket(40, 20),
		chat: newBucket(roomChatRate, roomChatBurst),
	}
	go s.run()
	return s
}

func (s *Server) run() {
	defer close(s.done)
	ticker := time.NewTicker(rosterInterval)
	defer ticker.Stop()
	for {
		select {
		case <-s.ctx.Done():
			// Shutdown seals admission before canceling the context.
			s.handlers.Wait()
			s.saveErr = s.store.Flush()
			return
		case now := <-ticker.C:
			s.mu.Lock()
			if !s.closed {
				for _, p := range s.players {
					if p.mining.id != 0 && now.After(p.mining.expires) {
						p.stopMining()
					}
				}
				if s.dirty {
					s.publishRoster(s.roster(), nil)
				}
			}
			s.mu.Unlock()
		}
	}
}

// Shutdown stops admitting clients, waits for any in-progress disk commit,
// then cancels the upgraded connections (not tracked by http.Server.Shutdown).
func (s *Server) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	s.cancel()
	select {
	case <-s.done:
		return s.saveErr
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Server) admit() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.sessions >= maxSessions {
		return false
	}
	s.sessions++
	s.handlers.Add(1)
	return true
}

func (s *Server) release() {
	s.mu.Lock()
	s.sessions--
	s.mu.Unlock()
	s.handlers.Done()
}

func (s *Server) join(p *peer, join *protocol.Join) string {
	if join.Version != protocolVersion {
		return "version_mismatch"
	}
	if !nicknamePattern.MatchString(join.Nickname) {
		return "invalid_nickname"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || len(s.players) >= maxPlayers {
		return "server_full"
	}
	for _, other := range s.players {
		if strings.EqualFold(other.nickname, join.Nickname) {
			return "nickname_taken"
		}
	}
	state, err := s.store.Load(join.Nickname)
	if err != nil {
		log.Printf("load survival state for %s: %v", join.Nickname, err)
		return "player_save_failed"
	}
	for {
		s.nextID++
		if s.nextID != 0 && s.players[s.nextID] == nil {
			break
		}
	}
	p.id, p.nickname = s.nextID, join.Nickname
	p.state = state
	p.pose = s.spawn(p)
	p.travel = newTravelBudget()
	p.moves = newBucket(28, 12)
	p.edits = newBucket(5, 8)
	p.respawns = newBucket(1, 1)
	p.chat = newBucket(peerChatRate, peerChatBurst)
	s.players[p.id] = p

	players := s.roster()
	seed, revision, blocks := s.world.Snapshot()
	p.offer(encode(&protocol.ServerPacket{Body: &protocol.ServerPacket_Welcome{Welcome: &protocol.Welcome{
		SelfId: p.id, SizeX: world.SizeX, SizeY: world.SizeY, SizeZ: world.SizeZ,
		Seed: seed, Revision: revision, Blocks: blocks, Players: players, Survival: p.survivalState(),
	}}}))
	s.publishRoster(players, p)
	s.broadcastChat(protocol.ChatKind_CHAT_KIND_JOIN, p, "")
	return ""
}

func (s *Server) leave(p *peer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.players[p.id] != p {
		return
	}
	delete(s.players, p.id)
	if !s.closed {
		s.publishRoster(s.roster(), nil)
		s.broadcastChat(protocol.ChatKind_CHAT_KIND_LEAVE, p, "")
	}
}

func (s *Server) handle(p *peer, packet *protocol.ClientPacket, rejection string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || p.ctx.Err() != nil {
		return
	}
	if rejection != "" {
		p.notice(rejection)
		return
	}
	now := time.Now()
	switch body := packet.Body.(type) {
	case *protocol.ClientPacket_Join:
		p.notice("already_joined")
	case *protocol.ClientPacket_Move:
		if p.state.HP > 0 && p.moves.take(now) {
			s.move(p, body.Move.GetPose(), now)
		}
	case *protocol.ClientPacket_Edit:
		if p.state.HP == 0 {
			p.notice("player_dead")
		} else if p.edits.take(now) {
			s.edit(p, body.Edit, now)
		} else {
			p.notice("rate_limited")
		}
	case *protocol.ClientPacket_Mine:
		s.mine(p, body.Mine, now)
	case *protocol.ClientPacket_Respawn:
		s.respawn(p, now)
	case *protocol.ClientPacket_Chat:
		s.sendChat(p, body.Chat.GetText(), now)
	}
}

func (s *Server) move(p *peer, packet *protocol.Pose, now time.Time) {
	if packet == nil {
		p.stopMining()
		p.relocate()
		return
	}
	next, ok := s.world.ValidatePose(world.Pose{
		X: float64(packet.X), Y: float64(packet.Y), Z: float64(packet.Z),
		Yaw: float64(packet.Yaw), Pitch: float64(packet.Pitch),
	})
	if !ok || !p.travel.allow(p.pose, next, now) {
		p.stopMining()
		p.relocate()
		return
	}
	if p.pose != next {
		if !s.land(p, p.pose, next) {
			p.stopMining()
			p.relocate()
			return
		}
		p.pose = next
		s.dirty = true
		if p.state.HP == 0 {
			p.relocate()
		}
		if p.mining.id != 0 && !s.canContinueMining(p) {
			p.stopMining()
		}
	}
}

func (s *Server) checkEdit(p *peer, e world.Edit) bool {
	if err := s.world.CheckEdit(e); err != nil {
		switch {
		case errors.Is(err, world.ErrBounds):
			p.notice("edit_out_of_bounds")
		case errors.Is(err, world.ErrBedrock):
			p.notice("edit_bedrock")
		case errors.Is(err, world.ErrBlock):
			p.notice("edit_invalid_block")
		case errors.Is(err, world.ErrConflict), errors.Is(err, world.ErrNoChange):
			p.notice("edit_conflict")
		}
		return false
	}
	if !p.pose.CanReach(e.X, e.Y, e.Z) {
		p.notice("edit_out_of_reach")
		return false
	}
	return true
}

func (s *Server) spawn(except *peer) world.Pose {
	occupied := make([]world.Pose, 0, len(s.players))
	for _, p := range s.players {
		if p != except {
			occupied = append(occupied, p.pose)
		}
	}
	return s.world.Spawn(occupied)
}

func (s *Server) roster() []*protocol.Player {
	players := make([]*protocol.Player, 0, len(s.players))
	for _, p := range s.players {
		players = append(players, &protocol.Player{Id: p.id, Nickname: p.nickname, Pose: wirePose(p.pose)})
	}
	slices.SortFunc(players, func(a, b *protocol.Player) int { return cmp.Compare(a.Id, b.Id) })
	return players
}

func (s *Server) publishRoster(players []*protocol.Player, except *peer) {
	s.dirty = false
	if len(s.players) == 0 || (len(s.players) == 1 && except != nil) {
		return
	}
	s.broadcast(encode(&protocol.ServerPacket{Body: &protocol.ServerPacket_Players{Players: &protocol.PlayerList{Players: players}}}), except)
}

func (s *Server) broadcast(data []byte, except *peer) {
	for _, p := range s.players {
		if p != except {
			p.offer(data)
		}
	}
}

func (p *peer) offer(data []byte) {
	if data != nil {
		select {
		case p.out <- data:
			return
		default:
		}
	}
	// Losing a delta would permanently desync this peer. Force a rejoin
	// instead so it receives a new snapshot and revision.
	p.cancel()
}

func (p *peer) notice(code string) { p.offer(noticePacket(code)) }

func (p *peer) relocate() {
	p.offer(encode(&protocol.ServerPacket{Body: &protocol.ServerPacket_Relocate{Relocate: &protocol.Relocate{Pose: wirePose(p.pose)}}}))
}

func wirePose(p world.Pose) *protocol.Pose {
	return &protocol.Pose{X: float32(p.X), Y: float32(p.Y), Z: float32(p.Z), Yaw: float32(p.Yaw), Pitch: float32(p.Pitch)}
}

func encode(packet *protocol.ServerPacket) []byte {
	data, err := proto.Marshal(packet)
	if err != nil {
		log.Printf("encode multiplayer packet: %v", err)
		return nil
	}
	return data
}
