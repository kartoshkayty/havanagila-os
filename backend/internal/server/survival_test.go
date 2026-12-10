package server

import (
	"math"
	"path/filepath"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"
	"havanagila/backend/internal/protocol"
	"havanagila/backend/internal/survival"
	"havanagila/backend/internal/world"
)

func TestMiningOnlyCommitsAfterMatchingTimedAttempt(t *testing.T) {
	dir := t.TempDir()
	grid, err := world.Open(filepath.Join(dir, "world.bin"))
	if err != nil {
		t.Fatal(err)
	}
	store, err := survival.Open(dir, grid)
	if err != nil {
		t.Fatal(err)
	}
	const x, y, z = 32, 12, 34
	if _, err := grid.Apply(world.Edit{X: x, Y: y, Z: z, Block: uint32(world.Stone)}); err != nil {
		t.Fatal(err)
	}
	current := grid.Spawn(nil)
	current.Pitch = math.Atan2(y+0.5-current.Y-world.EyeHeight, current.Z-(z+0.5))
	newPeer := func(name string) *peer {
		return &peer{nickname: name, pose: current, out: make(chan []byte, 48), edits: newBucket(5, 8),
			travel: newTravelBudget(), state: survival.State{HP: survival.MaxHP}}
	}
	a, b := newPeer("Alice"), newPeer("Bobby")
	s := &Server{world: grid, store: store, players: map[uint32]*peer{1: a, 2: b}, edits: newBucket(40, 20)}
	now := time.Now()

	place := &protocol.EditBlock{X: x - 1, Y: y, Z: z, Block: uint32(world.Stone)}
	s.edit(a, place, now)
	s.edit(a, &protocol.EditBlock{X: x, Y: y, Z: z, Expected: uint32(world.Stone)}, now)
	for _, want := range []string{"edit_inventory", "mine_required"} {
		select {
		case data := <-a.out:
			var packet protocol.ServerPacket
			if err := proto.Unmarshal(data, &packet); err != nil || packet.GetNotice().GetCode() != want {
				t.Fatalf("want %q, got %v (%v)", want, &packet, err)
			}
		default:
			t.Fatalf("missing notice %q", want)
		}
	}
	phase := func(p *peer, id uint32, phase protocol.MineBlock_Phase, at time.Time, tool bool) {
		s.mine(p, &protocol.MineBlock{Attempt: id, Phase: phase, X: x, Y: y, Z: z, Expected: uint32(world.Stone), Crowbar: tool}, at)
	}
	start := func(p *peer, id uint32, tool bool, expected time.Duration) time.Time {
		phase(p, id, protocol.MineBlock_START, now, tool)
		if p.mining.id != id || p.mining.ready.Sub(now) != expected {
			t.Fatalf("attempt %d not started: %+v", id, p.mining)
		}
		return p.mining.ready
	}
	ready := start(a, 1, false, 1200*time.Millisecond)
	// A tool flag in FINISH must not shorten the bare-handed attempt.
	phase(a, 1, protocol.MineBlock_FINISH, now.Add(600*time.Millisecond), true)
	phase(a, 1, protocol.MineBlock_FINISH, ready, true)
	ready = start(a, 2, true, 600*time.Millisecond)
	phase(a, 2, protocol.MineBlock_CANCEL, now, false)
	phase(a, 2, protocol.MineBlock_FINISH, ready, false)
	ready = start(a, 3, false, 1200*time.Millisecond)
	away := wirePose(current)
	away.Yaw = 1
	s.move(a, away, now)
	s.move(a, wirePose(current), now)
	phase(a, 3, protocol.MineBlock_FINISH, ready, false)
	if grid.Revision() != 1 || a.state.Hotbar != (survival.Hotbar{}) {
		t.Fatal("an early, canceled or interrupted attempt took the block")
	}
	ready = start(a, 4, true, 600*time.Millisecond)
	start(b, 1, true, 600*time.Millisecond)
	phase(a, 4, protocol.MineBlock_FINISH, ready, false)
	phase(b, 1, protocol.MineBlock_FINISH, ready, false)
	phase(a, 4, protocol.MineBlock_FINISH, ready, false)
	if grid.Revision() != 2 || grid.Block(x, y, z) != world.Air || a.state.Hotbar[0] != (survival.Stack{Block: uint32(world.Stone), Count: 1}) || b.state.Hotbar != (survival.Hotbar{}) {
		t.Fatal("exactly one timed attempt should remove and collect the contested block")
	}
	place.Slot = survival.SlotCount
	s.edit(a, place, ready)
	if grid.Revision() != 2 || a.state.Hotbar[0].Count != 1 {
		t.Fatal("the tool slot must not spend blocks")
	}
	place.Slot = 0
	s.edit(a, place, ready)
	if grid.Revision() != 3 || grid.Block(x-1, y, z) != world.Stone || a.state.Hotbar != (survival.Hotbar{}) {
		t.Fatal("placement did not consume the mined block")
	}
	if persisted, err := store.Load("alice"); err != nil || persisted != a.state {
		t.Fatalf("hotbar not saved: %+v, %v", persisted, err)
	}
}
