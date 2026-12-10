package server

import (
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"havanagila/backend/internal/protocol"
)

const (
	maxChatScalars = 160
	maxChatBytes   = 640

	peerChatRate  = 0.5 // One message every two seconds, with room for a short reply burst.
	peerChatBurst = 3
	roomChatRate  = 8 // Limit fan-out even when multiple peers send together.
	roomChatBurst = 16
)

func cleanChat(text string) (string, bool) {
	// Reject layout and direction controls even at the edges. Keep ordinary
	// right-to-left text, combining marks and emoji (including ZWJ sequences).
	if !utf8.ValidString(text) || strings.ContainsFunc(text, func(r rune) bool {
		return unicode.IsControl(r) || r == '\u2028' || r == '\u2029' || unicode.Is(unicode.Bidi_Control, r)
	}) {
		return "", false
	}
	text = strings.TrimSpace(text)
	if text == "" || len(text) > maxChatBytes || utf8.RuneCountInString(text) > maxChatScalars {
		return "", false
	}
	return text, true
}

// sendChat runs under the server mutex, like edits and membership changes.
func (s *Server) sendChat(p *peer, text string, now time.Time) {
	text, ok := cleanChat(text)
	if !ok {
		p.notice("chat_invalid")
		return
	}
	if !p.chat.take(now) || !s.chat.take(now) {
		p.notice("chat_rate_limited")
		return
	}
	s.broadcastChat(protocol.ChatKind_CHAT_KIND_MESSAGE, p, text)
}

func (s *Server) broadcastChat(kind protocol.ChatKind, subject *peer, text string) {
	s.broadcast(encode(&protocol.ServerPacket{Body: &protocol.ServerPacket_Chat{Chat: &protocol.ChatEvent{
		Kind: kind, Nickname: subject.nickname, Text: text,
	}}}), nil)
}
