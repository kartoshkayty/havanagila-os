package server

import (
	"context"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/protobuf/encoding/protowire"
	"google.golang.org/protobuf/proto"
	"havanagila/backend/internal/protocol"
)

const (
	clientMessageLimit = 1024 // Fits a 640-byte chat message plus protobuf overhead.
	joinTimeout        = 5 * time.Second
	writeTimeout       = 4 * time.Second
	pingInterval       = 20 * time.Second
	pingTimeout        = 6 * time.Second
	outboxSize         = 64
)

// ServeHTTP upgrades a same-origin connection to binary protobuf WebSocket.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !s.admit() {
		http.Error(w, "multiplayer server is full or shutting down", http.StatusServiceUnavailable)
		return
	}
	defer s.release()

	conn, err := websocket.Accept(w, r, nil) // Keep the library's same-origin default.
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(clientMessageLimit)

	ctx, cancel := context.WithCancel(s.ctx)
	defer cancel()
	p := &peer{ctx: ctx, cancel: cancel, out: make(chan []byte, outboxSize)}
	joinCtx, cancelJoin := context.WithTimeout(ctx, joinTimeout)
	kind, data, err := conn.Read(joinCtx)
	cancelJoin()
	if err != nil {
		return
	}
	packet, rejection := decode(kind, data)
	if rejection == "" {
		if join := packet.GetJoin(); join != nil {
			rejection = s.join(p, join)
		} else {
			rejection = "join_required"
		}
	}
	if rejection != "" {
		if write(ctx, conn, noticePacket(rejection)) == nil {
			_ = conn.Close(websocket.StatusPolicyViolation, rejection)
		}
		return
	}
	defer s.leave(p)

	writerDone := make(chan struct{})
	go func() {
		defer close(writerDone)
		defer cancel()
		p.writeLoop(conn)
	}()
	defer func() {
		cancel()
		<-writerDone
	}()

	messages := newBucket(48, 32)
	for ctx.Err() == nil {
		kind, data, err := conn.Read(ctx)
		if err != nil || !messages.take(time.Now()) {
			return
		}
		packet, rejection := decode(kind, data)
		s.handle(p, packet, rejection)
	}
}

func (p *peer) writeLoop(conn *websocket.Conn) {
	ping := time.NewTicker(pingInterval)
	defer ping.Stop()
	for p.ctx.Err() == nil {
		select {
		case <-p.ctx.Done():
			return
		case data := <-p.out:
			if write(p.ctx, conn, data) != nil {
				return
			}
		case <-ping.C:
			ctx, cancel := context.WithTimeout(p.ctx, pingTimeout)
			err := conn.Ping(ctx)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func write(ctx context.Context, conn *websocket.Conn, data []byte) error {
	ctx, cancel := context.WithTimeout(ctx, writeTimeout)
	defer cancel()
	return conn.Write(ctx, websocket.MessageBinary, data)
}

var packetDecoder = proto.UnmarshalOptions{DiscardUnknown: true, RecursionLimit: 8}

func decode(kind websocket.MessageType, data []byte) (*protocol.ClientPacket, string) {
	if kind != websocket.MessageBinary {
		return nil, "invalid_packet"
	}
	packet := new(protocol.ClientPacket)
	if err := packetDecoder.Unmarshal(data, packet); err != nil {
		if malformedChat(data) {
			return nil, "chat_invalid"
		}
		return nil, "invalid_packet"
	}
	if packet.Body == nil {
		return nil, "invalid_packet"
	}
	return packet, ""
}

// The generated decoder rejects malformed strings (including invalid UTF-8)
// before exposing the oneof variant. Inspect the wire only on decode failure,
// and only to choose a notice, never to handle a rejected packet.
func malformedChat(data []byte) bool {
	const chatField = 5 // ClientPacket.chat in protocol v1.
	for len(data) > 0 {
		num, kind, n := protowire.ConsumeTag(data)
		// Don't recurse into groups on the error path.
		if n < 0 || kind == protowire.StartGroupType {
			return false
		}
		data = data[n:]
		if num == chatField && kind == protowire.BytesType {
			body, n := protowire.ConsumeBytes(data)
			if n < 0 || packetDecoder.Unmarshal(body, new(protocol.ChatSend)) != nil {
				return true
			}
			data = data[n:]
			continue
		}
		n = protowire.ConsumeFieldValue(num, kind, data)
		if n < 0 {
			return false
		}
		data = data[n:]
	}
	return false
}

var noticeMessages = map[string]string{
	"invalid_nickname":   "Use 3–16 letters, digits, or underscores.",
	"nickname_taken":     "That nickname is already in use.",
	"version_mismatch":   "Unsupported game protocol version. Reload the page.",
	"server_full":        "The multiplayer server is full.",
	"invalid_packet":     "Expected a binary game packet.",
	"join_required":      "Join the world before sending game updates.",
	"already_joined":     "You have already joined the world.",
	"rate_limited":       "Too many actions. Try again shortly.",
	"chat_invalid":       "Use 1–160 characters of single-line text without control characters.",
	"chat_rate_limited":  "Chat is moving too fast. Try again shortly.",
	"edit_out_of_bounds": "That position is outside the world.",
	"edit_bedrock":       "Bedrock cannot be removed or placed.",
	"edit_invalid_block": "Unknown block type.",
	"edit_out_of_reach":  "That block is too far away.",
	"edit_conflict":      "That block has already changed or the edit has no effect.",
	"edit_occupied":      "A player is standing there.",
	"edit_inventory":     "That block is not in the selected hotbar slot.",
	"mine_required":      "Hold the mining control to remove a block.",
	"mine_target":        "Aim at the block you want to mine.",
	"mine_not_ready":     "Hold a little longer to mine the block.",
	"hotbar_full":        "There is no space for that block in the hotbar.",
	"player_dead":        "Respawn before playing again.",
	"respawn_airborne":   "Wait until you land to return to spawn.",
	"player_save_failed": "The server could not load or save your progress.",
	"world_save_failed":  "The server could not save that change.",
}

func noticePacket(code string) []byte {
	return encode(&protocol.ServerPacket{Body: &protocol.ServerPacket_Notice{Notice: &protocol.Notice{
		Code: code, Message: noticeMessages[code],
	}}})
}
