package survival

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"havanagila/backend/internal/world"
)

func testStore(t *testing.T) (*world.World, *Store, string) {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "world.bin")
	grid, err := world.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	s, err := Open(dir, grid)
	if err != nil {
		t.Fatal(err)
	}
	return grid, s, path
}

func TestPlayerSaveFormatAndValidation(t *testing.T) {
	_, s, _ := testStore(t)
	initial, err := s.Load("Alice")
	if err != nil || initial != (State{HP: MaxHP}) {
		t.Fatalf("new player = %+v, %v", initial, err)
	}
	const key = "2bd806c97f0e00af1a1fc3328fa763a9269723c8db8fac4f93af71db186d6e90"
	path := filepath.Join(s.players, key+".json")
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("player file was not named by SHA-256 of the lowercase nickname: %v", err)
	}
	next := State{Hotbar: Hotbar{1: {Block: uint32(world.Stone), Count: MaxStack}, 4: {Block: uint32(world.Stone), Count: 1}}}
	if err := s.Save("ALICE", next); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Load("alice"); err != nil || got != next {
		t.Fatalf("dead player save = %+v, %v", got, err)
	}
	if got, err := s.Load("Bob"); err != nil || got != initial {
		t.Fatalf("another player received Alice's progress: %+v, %v", got, err)
	}
	for _, bad := range []string{
		`{`, `null`, `{"version":1,"hotbar":[0,0,0,0,0,0,0]}`,
		`{"version":2,"hp":20,"hotbar":[0,0,0,0,0,0,0]}`,
		`{"version":1,"hp":21,"hotbar":[0,0,0,0,0,0,0]}`,
		`{"version":1,"hp":1,"hotbar":[0,0,0,0,0,0,65]}`,
		`{"version":1,"hp":1,"hotbar":[0,0,0,0,0,0,null]}`,
		`{"version":1,"hp":1,"hotbar":[0,0,0,0,0,0]}`,
		`{"version":1,"hp":1,"hotbar":[0,0,0,0,0,0,0]} {}`,
		`{"version":2,"hp":1,"slots":[null,{},{},{},{},{},{}]}`,
		`{"version":2,"hp":1,"slots":[{"block":3,"count":65},{},{},{},{},{},{}]}`,
		`{"version":2,"hp":1,"slots":[{"block":8,"count":1},{},{},{},{},{},{}]}`,
		`{"version":2,"hp":1,"slots":[{"block":3,"count":0},{},{},{},{},{},{}]}`,
		`{"version":2,"hp":1,"slots":[{"block":0,"count":1},{},{},{},{},{},{}]}`,
	} {
		if err := os.WriteFile(path, []byte(bad), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Load("Alice"); err == nil {
			t.Fatalf("invalid JSON player state loaded: %s", bad)
		}
		if got, err := os.ReadFile(path); err != nil || string(got) != bad {
			t.Fatalf("invalid save not preserved: %q, %v", got, err)
		}
	}
}

func TestLegacyPlayerAndPendingEditMigrateWithoutLosingPositions(t *testing.T) {
	grid, s, path := testStore(t)
	key := playerKey("Alice")
	const original = `{"version":1,"hp":13,"hotbar":[0,5,64,0,0,0,2]}`
	if err := os.WriteFile(s.path(key), []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	want := State{HP: 13, Hotbar: Hotbar{
		1: {Block: uint32(world.Dirt), Count: 5},
		2: {Block: uint32(world.Stone), Count: 64},
		6: {Block: uint32(world.Planks), Count: 2},
	}}
	if got, err := s.Load("ALICE"); err != nil || got != want {
		t.Fatalf("legacy player load = %+v, %v", got, err)
	}
	if saved, err := os.ReadFile(s.path(key)); err != nil || string(saved) != original {
		t.Fatalf("load should leave the file untouched: %q, %v", saved, err)
	}
	journal := fmt.Sprintf(`{"before_revision":%d,"player_key":%q,"player":{"version":1,"hp":13,"hotbar":[0,4,64,0,0,0,2]}}`, grid.Revision(), key)
	if err := os.WriteFile(s.journal, []byte(journal), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := grid.Apply(world.Edit{X: 32, Y: 30, Z: 36, Block: uint32(world.Dirt)}); err != nil {
		t.Fatal(err)
	}
	grid, err := world.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	recovered, err := Open(filepath.Dir(path), grid)
	if err != nil {
		t.Fatal(err)
	}
	want.Hotbar[1].Count--
	if got, err := recovered.Load("Alice"); err != nil || got != want {
		t.Fatalf("legacy journal recovery = %+v, %v", got, err)
	}
	var saved playerRecord
	if err := readJSON(s.path(key), &saved); err != nil || saved.Version != version || saved.Hotbar != nil || len(saved.Slots) != SlotCount {
		t.Fatalf("recovered player did not migrate to slots: %+v, %v", saved, err)
	}
}

func TestBlockEditRecoversBothFilesAtCommitPoint(t *testing.T) {
	for _, commit := range []bool{false, true} {
		t.Run(fmt.Sprintf("world_committed_%t", commit), func(t *testing.T) {
			grid, s, path := testStore(t)
			initial, err := s.Load("Alice")
			if err != nil {
				t.Fatal(err)
			}
			next := initial
			next.Hotbar[0] = Stack{Block: uint32(world.Stone), Count: 1}
			before := grid.Revision()
			if err := writeJSON(s.journal, pendingEdit{Revision: &before, Key: playerKey("Alice"), Player: record(next)}); err != nil {
				t.Fatal(err)
			}
			if commit {
				if _, err := grid.Apply(world.Edit{X: 32, Y: 30, Z: 36, Block: uint32(world.Stone)}); err != nil {
					t.Fatal(err)
				}
			}
			loaded, err := world.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			recovered, err := Open(filepath.Dir(path), loaded)
			if err != nil {
				t.Fatal(err)
			}
			want := initial
			if commit {
				want = next
			}
			if got, err := recovered.Load("Alice"); err != nil || got != want {
				t.Fatalf("recovered wrong hotbar: %+v, %v", got, err)
			}
			if _, err := os.Stat(s.journal); !os.IsNotExist(err) {
				t.Fatalf("pending edit file still exists: %v", err)
			}
		})
	}
}

func TestFailedWorldSaveDoesNotSpendBlocks(t *testing.T) {
	grid, s, path := testStore(t)
	initial := State{HP: 18, Hotbar: Hotbar{{Block: uint32(world.Grass), Count: 1}}}
	if err := s.Save("Alice", initial); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, path+".backup"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	edit := world.Edit{X: 32, Y: 30, Z: 36, Block: uint32(world.Grass)}
	if rev, committed, err := s.Apply("Alice", State{HP: initial.HP}, edit); err == nil || committed || rev != 0 {
		t.Fatalf("failed world save = (%d, %t, %v)", rev, committed, err)
	}
	if got, err := s.Load("Alice"); err != nil || got != initial || grid.Block(32, 30, 36) != world.Air {
		t.Fatalf("failed edit changed its world or cost: %+v, %v", got, err)
	}
}
