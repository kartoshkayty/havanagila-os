package server

import (
	"bytes"
	"context"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/protobuf/proto"
	"havanagila/backend/internal/protocol"
	"havanagila/backend/internal/survival"
	"havanagila/backend/internal/world"
)

func launch(t *testing.T, path string, setup ...func(*world.World, *survival.Store)) (string, func()) {
	t.Helper()
	grid, err := world.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	store, err := survival.Open(filepath.Dir(path), grid)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range setup {
		f(grid, store)
	}
	game := New(grid, store)
	mux := http.NewServeMux()
	mux.Handle("GET /ws", game)
	httpServer := httptest.NewServer(mux)
	stop := sync.OnceFunc(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := game.Shutdown(ctx); err != nil {
			t.Error(err)
		}
		httpServer.Close()
	})
	t.Cleanup(stop)
	return "ws" + strings.TrimPrefix(httpServer.URL, "http") + "/ws", stop
}

func connect(t *testing.T, url string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	origin := "http" + strings.TrimSuffix(strings.TrimPrefix(url, "ws"), "/ws")
	c, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {origin}}})
	if err != nil {
		t.Fatal(err)
	}
	c.SetReadLimit(world.BlockCount + (16 << 10))
	t.Cleanup(func() { _ = c.CloseNow() })
	return c
}

func send(t *testing.T, c *websocket.Conn, packet *protocol.ClientPacket) {
	t.Helper()
	data, err := proto.Marshal(packet)
	if err != nil {
		t.Fatal(err)
	}
	writeFrame(t, c, websocket.MessageBinary, data)
}

func writeFrame(t *testing.T, c *websocket.Conn, kind websocket.MessageType, data []byte) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Write(ctx, kind, data); err != nil {
		t.Fatal(err)
	}
}

func receive(t *testing.T, c *websocket.Conn, match func(*protocol.ServerPacket) bool) *protocol.ServerPacket {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		kind, data, err := c.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var packet protocol.ServerPacket
		if kind != websocket.MessageBinary || proto.Unmarshal(data, &packet) != nil || packet.Body == nil {
			t.Fatalf("invalid response frame: %v, %d bytes", kind, len(data))
		}
		if match(&packet) {
			return &packet
		}
		if notice := packet.GetNotice(); notice != nil {
			t.Fatalf("unexpected notice: %v", notice)
		}
	}
}

func joinPacket(nickname string, version uint32) *protocol.ClientPacket {
	return &protocol.ClientPacket{Body: &protocol.ClientPacket_Join{Join: &protocol.Join{Nickname: nickname, Version: version}}}
}

func joinClient(t *testing.T, url, nickname string) (*websocket.Conn, *protocol.Welcome) {
	t.Helper()
	c := connect(t, url)
	send(t, c, joinPacket(nickname, protocolVersion))
	w := receive(t, c, func(p *protocol.ServerPacket) bool { return p.GetWelcome() != nil }).GetWelcome()
	return c, w
}

func playerByID(players []*protocol.Player, id uint32) *protocol.Player {
	for _, p := range players {
		if p.Id == id {
			return p
		}
	}
	return nil
}

func expectNotice(t *testing.T, c *websocket.Conn, code string) {
	t.Helper()
	n := receive(t, c, func(p *protocol.ServerPacket) bool { return p.GetNotice() != nil }).GetNotice()
	if n.Code != code || n.Message == "" {
		t.Fatalf("notice = %v, want %s", n, code)
	}
}

func expectClose(t *testing.T, c *websocket.Conn, code websocket.StatusCode) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, _, err := c.Read(ctx); websocket.CloseStatus(err) != code {
		t.Fatalf("close = %v, want status %d", err, code)
	}
}

func movePacket(p *protocol.Pose) *protocol.ClientPacket {
	return &protocol.ClientPacket{Body: &protocol.ClientPacket_Move{Move: &protocol.Move{Pose: p}}}
}

func editPacket(x, y, z uint32, block, expected uint32) *protocol.ClientPacket {
	return &protocol.ClientPacket{Body: &protocol.ClientPacket_Edit{Edit: &protocol.EditBlock{
		X: x, Y: y, Z: z, Block: block, Expected: expected,
	}}}
}

func TestMultiplayerSyncAndRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "world.bin")
	url, stop := launch(t, path, func(_ *world.World, store *survival.Store) {
		for name, block := range map[string]byte{"Alice": world.Planks, "Bob_1": world.Sand} {
			s := survival.State{HP: 17}
			s.Hotbar[0] = survival.Stack{Block: uint32(block), Count: 2}
			if err := store.Save(name, s); err != nil {
				t.Fatal(err)
			}
		}
	})
	alice, a := joinClient(t, url, "Alice")
	if a.SizeX != world.SizeX || a.SizeY != world.SizeY || a.SizeZ != world.SizeZ || a.Seed != world.DefaultSeed ||
		a.Revision != 0 || a.SelfId == 0 || len(a.Blocks) != world.BlockCount || len(a.Players) != 1 ||
		a.Players[0].Id != a.SelfId || a.Players[0].Nickname != "Alice" {
		t.Fatal("incorrect initial snapshot")
	}
	bob, b := joinClient(t, url, "Bob_1")
	if b.SelfId == 0 || b.SelfId == a.SelfId || b.Revision != a.Revision || len(b.Players) != 2 || !bytes.Equal(a.Blocks, b.Blocks) {
		t.Fatal("second client did not join the same world")
	}
	bobPose := playerByID(b.Players, b.SelfId).GetPose()
	if bobPose == nil || proto.Equal(a.Players[0].Pose, bobPose) {
		t.Fatal("second client has no distinct spawn")
	}
	receive(t, alice, func(p *protocol.ServerPacket) bool {
		return playerByID(p.GetPlayers().GetPlayers(), b.SelfId).GetNickname() == "Bob_1"
	})

	moved := proto.CloneOf(a.Players[0].Pose)
	moved.X += 0.25
	moved.Yaw = 0.7
	send(t, alice, movePacket(moved))
	receive(t, bob, func(p *protocol.ServerPacket) bool {
		return proto.Equal(playerByID(p.GetPlayers().GetPlayers(), a.SelfId).GetPose(), moved)
	})

	// Both sockets submit edits; whatever the arrival order, everyone sees
	// identical deltas in revision order.
	const firstX, secondX, y, z = 31, 33, 12, 34
	send(t, alice, editPacket(firstX, y, z, uint32(world.Planks), uint32(world.Air)))
	send(t, bob, editPacket(secondX, y, z, uint32(world.Sand), uint32(world.Air)))
	placements := map[uint32]uint32{firstX: uint32(world.Planks), secondX: uint32(world.Sand)}
	for revision := uint32(1); revision <= 2; revision++ {
		atAlice := receive(t, alice, func(p *protocol.ServerPacket) bool { return p.GetBlockChanged() != nil }).GetBlockChanged()
		atBob := receive(t, bob, func(p *protocol.ServerPacket) bool { return p.GetBlockChanged() != nil }).GetBlockChanged()
		if !proto.Equal(atAlice, atBob) || atAlice.Revision != revision || atAlice.Y != y || atAlice.Z != z || placements[atAlice.X] != atAlice.Block {
			t.Fatalf("revision %d: Alice got %v; Bob got %v", revision, atAlice, atBob)
		}
		delete(placements, atAlice.X)
	}
	send(t, bob, editPacket(firstX, y, z, uint32(world.Stone), uint32(world.Air)))
	expectNotice(t, bob, "edit_conflict")

	stored, err := world.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, revision, _ := stored.Snapshot(); revision != 2 || stored.Block(firstX, y, z) != world.Planks || stored.Block(secondX, y, z) != world.Sand {
		t.Fatal("accepted deltas were not already on disk")
	}

	if err := bob.Close(websocket.StatusNormalClosure, ""); err != nil {
		t.Fatal(err)
	}
	receive(t, alice, func(p *protocol.ServerPacket) bool {
		players := p.GetPlayers().GetPlayers()
		return len(players) == 1 && players[0].Id == a.SelfId
	})
	stop()

	url, _ = launch(t, path)
	_, rejoined := joinClient(t, url, "alice")
	blockAt := func(x int) byte { return rejoined.Blocks[(y*world.SizeZ+z)*world.SizeX+x] }
	if rejoined.Revision != 2 || len(rejoined.Players) != 1 || blockAt(firstX) != world.Planks || blockAt(secondX) != world.Sand {
		t.Fatal("world or session state did not match persisted revisions on restart")
	}
	if s := rejoined.GetSurvival(); s.GetHp() != 17 || len(s.GetSlots()) != survival.SlotCount ||
		s.Slots[0].GetBlock() != uint32(world.Planks) || s.Slots[0].GetCount() != 1 {
		t.Fatalf("wrong survival state after restart: %v", s)
	}
}

func TestLoginAndFrameRestrictions(t *testing.T) {
	url, _ := launch(t, filepath.Join(t.TempDir(), "world.bin"))
	alice, _ := joinClient(t, url, "Alice")
	for _, tc := range []struct {
		code   string
		packet *protocol.ClientPacket
	}{
		{"nickname_taken", joinPacket("aLiCe", protocolVersion)},
		{"invalid_nickname", joinPacket("bad-name", protocolVersion)},
		{"version_mismatch", joinPacket("James", 2)},
		{"join_required", movePacket(&protocol.Pose{})},
		{"invalid_packet", nil},
	} {
		t.Run(tc.code, func(t *testing.T) {
			c := connect(t, url)
			if tc.packet != nil {
				send(t, c, tc.packet)
			} else {
				writeFrame(t, c, websocket.MessageBinary, []byte{0xff})
			}
			expectNotice(t, c, tc.code)
			expectClose(t, c, websocket.StatusPolicyViolation)
		})
	}
	send(t, alice, joinPacket("Alice", protocolVersion))
	expectNotice(t, alice, "already_joined")
	writeFrame(t, alice, websocket.MessageText, []byte("not protobuf"))
	expectNotice(t, alice, "invalid_packet")
	writeFrame(t, alice, websocket.MessageBinary, make([]byte, clientMessageLimit+1))
	expectClose(t, alice, websocket.StatusMessageTooBig)

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	c, resp, err := websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"http://example.test"}}})
	if c != nil {
		_ = c.CloseNow()
	}
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin upgrade: response %v, error %v", resp, err)
	}
}

func TestPoseAndEditRestrictions(t *testing.T) {
	url, _ := launch(t, filepath.Join(t.TempDir(), "world.bin"))
	alice, a := joinClient(t, url, "Alice")
	_, b := joinClient(t, url, "Bob_1")
	spawn := a.Players[0].Pose
	bobPose := playerByID(b.Players, b.SelfId).Pose
	for _, tc := range []struct {
		name   string
		mutate func(*protocol.Pose) *protocol.Pose
	}{
		{"missing", func(_ *protocol.Pose) *protocol.Pose { return nil }},
		{"NaN", func(p *protocol.Pose) *protocol.Pose { p.X = float32(math.NaN()); return p }},
		{"infinite", func(p *protocol.Pose) *protocol.Pose { p.Yaw = float32(math.Inf(1)); return p }},
		{"out of bounds", func(p *protocol.Pose) *protocol.Pose { p.X = -1; return p }},
		{"solid footprint", func(p *protocol.Pose) *protocol.Pose { p.Y -= 0.1; return p }},
		{"teleport", func(p *protocol.Pose) *protocol.Pose { p.X += 4; return p }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			send(t, alice, movePacket(tc.mutate(proto.CloneOf(spawn))))
			p := receive(t, alice, func(p *protocol.ServerPacket) bool { return p.GetRelocate() != nil }).GetRelocate().Pose
			if !proto.Equal(p, spawn) {
				t.Fatalf("relocate = %v, want %v", p, spawn)
			}
		})
	}

	for _, tc := range []struct {
		code     string
		x, y, z  uint32
		block    uint32
		expected uint32
	}{
		{"edit_out_of_bounds", math.MaxUint32, 10, 36, 7, 0},
		{"edit_out_of_bounds", 31, world.SizeY, 36, 7, 0},
		{"edit_bedrock", 32, 0, 36, 0, 8},
		{"edit_bedrock", 31, 10, 36, 8, 0},
		{"edit_invalid_block", 31, 10, 36, 256, 0},
		{"edit_out_of_reach", 63, 31, 63, 7, 0},
		{"edit_occupied", uint32(bobPose.X), uint32(bobPose.Y), uint32(bobPose.Z), 7, 0},
		{"edit_occupied", uint32(spawn.X), uint32(spawn.Y), uint32(spawn.Z), 7, 0},
	} {
		send(t, alice, editPacket(tc.x, tc.y, tc.z, tc.block, tc.expected))
		expectNotice(t, alice, tc.code)
	}

	moved := proto.CloneOf(spawn)
	moved.Z -= 0.25
	send(t, alice, movePacket(moved))
	receive(t, alice, func(p *protocol.ServerPacket) bool {
		return proto.Equal(playerByID(p.GetPlayers().GetPlayers(), a.SelfId).GetPose(), moved)
	})
	respawn := &protocol.ClientPacket{Body: &protocol.ClientPacket_Respawn{Respawn: &protocol.Respawn{}}}
	send(t, alice, respawn)
	p := receive(t, alice, func(p *protocol.ServerPacket) bool { return p.GetRelocate() != nil }).GetRelocate().Pose
	if !proto.Equal(p, spawn) {
		t.Fatalf("respawn = %v, want %v", p, spawn)
	}
	send(t, alice, respawn)
	expectNotice(t, alice, "rate_limited")
}

func TestTravelBudgetToleratesJitterWithoutGrantingCreditPerPacket(t *testing.T) {
	b := newTravelBudget()
	now := time.Now()
	p := world.Pose{X: 32.5, Y: 10, Z: 36.5}
	q := p
	const stride = 10.0 / 16 // Maximum bunnyhop speed, sampled at about 16 Hz.
	for range 12 {
		q.X += stride
		now = now.Add(time.Second / 16)
		if !b.allow(p, q, now) {
			t.Fatal("rejected a sustained bunnyhop")
		}
		p = q
	}
	now = now.Add(5 * time.Second / 16)
	for range 5 {
		q.X += stride
		if !b.allow(p, q, now) {
			t.Fatal("rejected five bunched samples after a short delay")
		}
		p = q
	}
	q.X += stride
	if b.allow(p, q, now) {
		t.Fatal("sending more packets granted extra travel credit")
	}
}

func TestTravelBudgetBoundsSustainedHorizontalSpeed(t *testing.T) {
	b := newTravelBudget()
	now := time.Now()
	from := world.Pose{X: 25, Y: 10, Z: 36.5}
	for i := 0; i < 48; i++ {
		to := from
		to.X += 15.0 / 16
		if !b.allow(from, to, now) {
			return
		}
		from = to
		now = now.Add(time.Second / 16)
	}
	t.Fatal("accepted continuous movement beyond the horizontal budget")
}
