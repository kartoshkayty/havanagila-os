package skins

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const (
	profileHost    = "api.mojang.com"
	minecraftHost  = "api.minecraftservices.com"
	minecraftRoute = "/minecraft/profile/lookup/name/"
	sessionHost    = "sessionserver.mojang.com"
	textureHost    = "textures.minecraft.net"
	profilePrefix  = "/users/profiles/minecraft/"
	sessionPrefix  = "/session/minecraft/profile/"
	texturePrefix  = "/texture/"
	profileLimit   = 16 << 10
	sessionLimit   = 64 << 10
	propertyLimit  = 16 << 10
	textureLimit   = 128 << 10
)

var (
	nicknamePattern = regexp.MustCompile(`^[A-Za-z0-9_]{3,16}$`)
	uuidPattern     = regexp.MustCompile(`^[0-9a-fA-F]{32}$`)
	hashPattern     = regexp.MustCompile(`^[0-9a-fA-F]{32,64}$`)
)

func validName(s string) bool {
	return len(s) >= 3 && len(s) <= 16 && nicknamePattern.MatchString(s)
}

func newTransport() *http.Transport {
	return &http.Transport{
		DialContext:            (&net.Dialer{Timeout: 3 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:      true,
		MaxIdleConns:           3 * maxLookups,
		MaxIdleConnsPerHost:    maxLookups,
		MaxConnsPerHost:        maxLookups,
		IdleConnTimeout:        90 * time.Second,
		TLSHandshakeTimeout:    3 * time.Second,
		ResponseHeaderTimeout:  4 * time.Second,
		MaxResponseHeaderBytes: 32 << 10,
	}
}

// Permit redirects only within the same official HTTPS host and endpoint type.
// Validate before the HTTP client can make the redirected request.
func checkRedirect(next *http.Request, via []*http.Request) error {
	if len(via) == 0 || len(via) > 2 || next.URL.Host != via[0].URL.Host || !trustedURL(next.URL) {
		return errors.New("untrusted Minecraft skin redirect")
	}
	return nil
}

func trustedURL(u *url.URL) bool {
	if u.Scheme != "https" || u.User != nil || u.Opaque != "" || u.RawPath != "" ||
		u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawFragment != "" {
		return false
	}
	switch u.Host {
	case profileHost:
		name, ok := strings.CutPrefix(u.Path, profilePrefix)
		return ok && validName(name)
	case minecraftHost:
		name, ok := strings.CutPrefix(u.Path, minecraftRoute)
		return ok && validName(name)
	case sessionHost:
		id, ok := strings.CutPrefix(u.Path, sessionPrefix)
		return ok && len(id) == 32 && uuidPattern.MatchString(id)
	case textureHost:
		hash, ok := strings.CutPrefix(u.Path, texturePrefix)
		return ok && len(hash) >= 32 && len(hash) <= 64 && hashPattern.MatchString(hash)
	default:
		return false
	}
}

func textureURL(raw string) (string, bool) {
	// Some public Mojang profiles still embed an HTTP CDN link. Upgrade that
	// exact official origin and path locally; never make an HTTP request.
	u, err := url.Parse(raw)
	if err != nil || u.Host != textureHost {
		return "", false
	}
	if u.Scheme == "http" {
		u.Scheme = "https"
	}
	if !trustedURL(u) {
		return "", false
	}
	return u.String(), true
}

func (h *handler) fetch(ctx context.Context, address string, limit int64) ([]byte, int) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil || !trustedURL(req.URL) {
		return nil, http.StatusServiceUnavailable
	}
	response, err := h.client.Do(req)
	if err != nil {
		return nil, http.StatusServiceUnavailable
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusNoContent, http.StatusNotFound:
		return nil, http.StatusNotFound
	case http.StatusTooManyRequests:
		return nil, http.StatusTooManyRequests
	case http.StatusOK:
		if response.ContentLength > limit {
			break
		}
		body, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
		if err == nil && int64(len(body)) <= limit {
			return body, http.StatusOK
		}
	}
	return nil, http.StatusServiceUnavailable
}

func (h *handler) resolve(ctx context.Context, nickname string) result {
	unavailable := result{status: http.StatusServiceUnavailable}
	missing := result{status: http.StatusNotFound}
	body, status := h.fetch(ctx, "https://"+profileHost+profilePrefix+nickname, profileLimit)
	// The official Minecraft Services lookup also resolves Java profiles. Use it
	// once if the legacy Mojang endpoint applies its rate limit.
	if status == http.StatusTooManyRequests {
		body, status = h.fetch(ctx, "https://"+minecraftHost+minecraftRoute+nickname, profileLimit)
	}
	switch status {
	case http.StatusOK:
	case http.StatusNotFound:
		return missing
	default:
		return unavailable
	}
	var profile struct{ ID string }
	if json.Unmarshal(body, &profile) != nil || !uuidPattern.MatchString(profile.ID) {
		return unavailable
	}

	body, status = h.fetch(ctx, "https://"+sessionHost+sessionPrefix+strings.ToLower(profile.ID), sessionLimit)
	if status == http.StatusNotFound {
		return missing
	}
	if status != http.StatusOK {
		return unavailable
	}
	var session *struct {
		Properties []struct{ Name, Value string }
	}
	if json.Unmarshal(body, &session) != nil || session == nil {
		return unavailable
	}
	for _, property := range session.Properties {
		if property.Name != "textures" {
			continue
		}
		if len(property.Value) == 0 || len(property.Value) > propertyLimit {
			return unavailable
		}
		decoded, err := base64.StdEncoding.DecodeString(property.Value)
		if err != nil {
			return unavailable
		}
		var payload *struct {
			Textures struct {
				Skin *struct {
					URL      string
					Metadata struct{ Model string }
				} `json:"SKIN"`
			}
		}
		if json.Unmarshal(decoded, &payload) != nil || payload == nil {
			return unavailable
		}
		skin := payload.Textures.Skin
		if skin == nil {
			return missing
		}
		address, ok := textureURL(skin.URL)
		if !ok {
			return unavailable
		}
		body, status = h.fetch(ctx, address, textureLimit)
		if status != http.StatusOK {
			// A referenced but missing CDN object is an upstream failure, not
			// evidence that the Minecraft profile chose not to publish a skin.
			return unavailable
		}
		return cleanPNG(body, skin.Metadata.Model)
	}
	return missing
}

func cleanPNG(body []byte, model string) result {
	unavailable := result{status: http.StatusServiceUnavailable}
	info, err := png.DecodeConfig(bytes.NewReader(body))
	if err != nil || info.Width != 64 || (info.Height != 64 && info.Height != 32) {
		return unavailable
	}
	image, err := png.Decode(bytes.NewReader(body))
	if err != nil {
		return unavailable
	}
	// Serve decoded pixels as a standard PNG rather than forwarding arbitrary
	// trailing data, metadata, or the upstream Content-Type.
	var safe bytes.Buffer
	if png.Encode(&safe, image) != nil {
		return unavailable
	}
	if model != "slim" || info.Height != 64 {
		model = ""
	}
	hash := sha256.New()
	hash.Write(safe.Bytes())
	hash.Write([]byte(model))
	return result{status: http.StatusOK, png: safe.Bytes(), etag: fmt.Sprintf(`"%x"`, hash.Sum(nil)), model: model}
}
