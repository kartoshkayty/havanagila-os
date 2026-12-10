package server

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
	"havanagila/backend/internal/protocol"
)

func chatPacket(text string) *protocol.ClientPacket {
	return &protocol.ClientPacket{Body: &protocol.ClientPacket_Chat{Chat: &protocol.ChatSend{Text: text}}}
}

func nextPacket(t *testing.T, c *websocket.Conn) *protocol.ServerPacket {
	t.Helper()
	return receive(t, c, func(*protocol.ServerPacket) bool { return true })
}

func expectChat(t *testing.T, c *websocket.Conn, kind protocol.ChatKind, nickname, text string) {
	t.Helper()
	packet := nextPacket(t, c)
	want := &protocol.ChatEvent{Kind: kind, Nickname: nickname, Text: text}
	if event := packet.GetChat(); !proto.Equal(event, want) {
		t.Fatalf("received %T (%v), want chat %v", packet.Body, event, want)
	}
}

func joinWithChat(t *testing.T, url, nickname string) (*websocket.Conn, *protocol.Welcome) {
	t.Helper()
	c := connect(t, url)
	send(t, c, joinPacket(nickname, protocolVersion))
	w := nextPacket(t, c).GetWelcome()
	if w == nil {
		t.Fatal("first packet after joining was not Welcome")
	}
	expectChat(t, c, protocol.ChatKind_CHAT_KIND_JOIN, nickname, "")
	return c, w
}

func TestChatBroadcastAndMembership(t *testing.T) {
	url, _ := launch(t, filepath.Join(t.TempDir(), "world.bin"))
	alice, a := joinWithChat(t, url, "Alice")

	// Put a message in chat before Bob's arrival; he must get only Welcome
	// and his own JOIN, not a replay.
	send(t, alice, chatPacket("\u00a0 Привет 👩🏽‍🚀  世界 \u3000"))
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_MESSAGE, "Alice", "Привет 👩🏽‍🚀  世界")

	bob, b := joinWithChat(t, url, "Bob")
	if players := nextPacket(t, alice).GetPlayers().GetPlayers(); len(players) != 2 || playerByID(players, b.SelfId) == nil {
		t.Fatalf("incorrect roster on join: %v", players)
	}
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_JOIN, "Bob", "")

	// A second Join on the same connection must not announce membership again.
	send(t, bob, joinPacket("Bobby", protocolVersion))
	if n := nextPacket(t, bob).GetNotice(); n.GetCode() != "already_joined" {
		t.Fatalf("notice = %v, want already_joined", n)
	}

	// Four-byte emoji at both limits must fit with protobuf overhead.
	// An unknown nickname field in ChatSend must not affect the sender name.
	long := strings.Repeat("😀", 160)
	packet := chatPacket(long)
	packet.GetChat().ProtoReflect().SetUnknown(protowire.AppendString(protowire.AppendTag(nil, 2, protowire.BytesType), "Alice"))
	send(t, bob, packet)
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_MESSAGE, "Bob", long)
	expectChat(t, bob, protocol.ChatKind_CHAT_KIND_MESSAGE, "Bob", long)

	if err := bob.Close(websocket.StatusNormalClosure, ""); err != nil {
		t.Fatal(err)
	}
	if players := nextPacket(t, alice).GetPlayers().GetPlayers(); len(players) != 1 || players[0].Id != a.SelfId {
		t.Fatalf("incorrect roster on leave: %v", players)
	}
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_LEAVE, "Bob", "")
	// A subsequent chat establishes that a duplicate leave (or join) did not
	// slip into the stream without relying on a timeout to check absence.
	send(t, alice, chatPacket("still here"))
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_MESSAGE, "Alice", "still here")
}

func TestChatNoMembershipEventsForRefusedJoin(t *testing.T) {
	url, _ := launch(t, filepath.Join(t.TempDir(), "world.bin"))
	alice, _ := joinWithChat(t, url, "Alice")
	for _, tc := range []struct {
		code   string
		packet *protocol.ClientPacket
	}{
		{"nickname_taken", joinPacket("aLiCe", protocolVersion)},
		{"invalid_nickname", joinPacket("--", protocolVersion)},
		{"version_mismatch", joinPacket("Alice2", 1)},
		{"join_required", chatPacket("not joined")},
	} {
		t.Run(tc.code, func(t *testing.T) {
			c := connect(t, url)
			send(t, c, tc.packet)
			if n := nextPacket(t, c).GetNotice(); n.GetCode() != tc.code || n.GetMessage() == "" {
				t.Fatalf("notice = %v, want %s", n, tc.code)
			}
			expectClose(t, c, websocket.StatusPolicyViolation)
		})
	}
	send(t, alice, chatPacket("no one else joined"))
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_MESSAGE, "Alice", "no one else joined")
}

func TestChatValidation(t *testing.T) {
	url, _ := launch(t, filepath.Join(t.TempDir(), "world.bin"))
	alice, _ := joinWithChat(t, url, "Alice")
	bob, _ := joinWithChat(t, url, "Bob")
	if nextPacket(t, alice).GetPlayers() == nil {
		t.Fatal("missing join roster")
	}
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_JOIN, "Bob", "")
	invalid := []struct{ name, text string }{
		{"empty", ""},
		{"spaces", " \u00a0\u3000 "},
		{"newline", "hello\nworld"},
		{"trailing carriage return", "hello\r"},
		{"tab", "hello\tworld"},
		{"NUL", "hello\x00world"},
		{"C1 next line", "hello\u0085world"},
		{"line separator", "hello\u2028world"},
		{"paragraph separator", "\u2029hello"},
		{"bidi override", "hello\u202eworld"},
		{"over scalar limit", strings.Repeat("a", 161)},
		{"over byte limit", strings.Repeat("😀", 161)},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			send(t, alice, chatPacket(tc.text))
			if n := nextPacket(t, alice).GetNotice(); n.GetCode() != "chat_invalid" || n.GetMessage() == "" {
				t.Fatalf("notice = %v, want chat_invalid", n)
			}
		})
	}

	// A proto3 string with malformed UTF-8 cannot be marshaled normally.
	// Also verify structural corruption inside the chat envelope.
	for _, body := range [][]byte{{0x0a, 0x01, 0xff}, {0x0a, 0x02, 'x'}} {
		data := protowire.AppendBytes(protowire.AppendTag(nil, 5, protowire.BytesType), body)
		writeFrame(t, alice, websocket.MessageBinary, data)
		if n := nextPacket(t, alice).GetNotice(); n.GetCode() != "chat_invalid" || n.GetMessage() == "" {
			t.Fatalf("notice = %v, want chat_invalid for malformed chat", n)
		}
	}
	writeFrame(t, alice, websocket.MessageBinary, []byte{0xff})
	expectNotice(t, alice, "invalid_packet")

	// Invalid chat was never echoed or broadcast and did not consume chat
	// tokens. A full burst at the scalar limit still works for both peers.
	text := strings.Repeat("x", 160)
	for range peerChatBurst {
		send(t, alice, chatPacket("  "+text+"\u00a0"))
		expectChat(t, alice, protocol.ChatKind_CHAT_KIND_MESSAGE, "Alice", text)
		expectChat(t, bob, protocol.ChatKind_CHAT_KIND_MESSAGE, "Alice", text)
	}
}

func TestChatPeerRateLimit(t *testing.T) {
	url, _ := launch(t, filepath.Join(t.TempDir(), "world.bin"))
	alice, _ := joinWithChat(t, url, "Alice")
	bob, _ := joinWithChat(t, url, "Bob")
	if nextPacket(t, alice).GetPlayers() == nil {
		t.Fatal("missing join roster")
	}
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_JOIN, "Bob", "")

	for range peerChatBurst + 1 {
		send(t, alice, chatPacket("quick message"))
	}
	for range peerChatBurst {
		expectChat(t, alice, protocol.ChatKind_CHAT_KIND_MESSAGE, "Alice", "quick message")
		expectChat(t, bob, protocol.ChatKind_CHAT_KIND_MESSAGE, "Alice", "quick message")
	}
	if n := nextPacket(t, alice).GetNotice(); n.GetCode() != "chat_rate_limited" || n.GetMessage() == "" {
		t.Fatalf("notice = %v, want chat_rate_limited", n)
	}

	send(t, bob, chatPacket("independent allowance"))
	expectChat(t, alice, protocol.ChatKind_CHAT_KIND_MESSAGE, "Bob", "independent allowance")
	expectChat(t, bob, protocol.ChatKind_CHAT_KIND_MESSAGE, "Bob", "independent allowance")
}

func TestChatRoomRateLimit(t *testing.T) {
	// Reset the sender's bucket for each attempt to isolate the shared room
	// limit. Use a deterministic clock to check replenishment without sleeping.
	p := &peer{nickname: "Sender", out: make(chan []byte, 1)}
	s := &Server{players: map[uint32]*peer{1: p}, chat: newBucket(roomChatRate, roomChatBurst)}
	check := func(now time.Time, limited bool) {
		t.Helper()
		p.chat = newBucket(peerChatRate, peerChatBurst)
		s.sendChat(p, "hello", now)
		select {
		case wire := <-p.out:
			var packet protocol.ServerPacket
			if err := proto.Unmarshal(wire, &packet); err != nil {
				t.Fatal(err)
			}
			if limited {
				if packet.GetNotice().GetCode() != "chat_rate_limited" {
					t.Fatalf("got %v, want chat_rate_limited", &packet)
				}
			} else if packet.GetChat().GetKind() != protocol.ChatKind_CHAT_KIND_MESSAGE {
				t.Fatalf("got %v, want chat message", &packet)
			}
		default:
			t.Fatal("no chat or notice enqueued")
		}
	}
	now := time.Unix(1, 0)
	for range roomChatBurst {
		check(now, false)
	}
	check(now, true)
	check(now.Add(time.Second), false)
}
