package skins

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

const (
	fixtureUUID = "069a79f444e94726a5befca90e38aaf5"
	fixtureHash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
)

func reply(status int, body []byte) *http.Response {
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(body)), ContentLength: int64(len(body))}
}

func redirect(location string) *http.Response {
	response := reply(http.StatusFound, nil)
	response.Header.Set("Location", location)
	return response
}

func fakePNG(t *testing.T, width, height int) []byte {
	t.Helper()
	picture := image.NewNRGBA(image.Rect(0, 0, width, height))
	picture.SetNRGBA(1, 1, color.NRGBA{R: 34, G: 119, B: 65, A: 255})
	var out bytes.Buffer
	if err := png.Encode(&out, picture); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func sessionFixture(payload string) []byte {
	value := base64.StdEncoding.EncodeToString([]byte(payload))
	body, _ := json.Marshal(map[string]any{"properties": []map[string]string{{"name": "textures", "value": value}}})
	return body
}

func withSkin(address, model string) []byte {
	return sessionFixture(fmt.Sprintf(`{"textures":{"SKIN":{"url":%q,"metadata":{"model":%q}}}}`, address, model))
}

func getSkin(h http.Handler, path string, etag string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, path, nil)
	if etag != "" {
		request.Header.Set("If-None-Match", etag)
	}
	response := httptest.NewRecorder()
	h.ServeHTTP(response, request)
	return response
}

func TestOfficialSkinPipelineAndCache(t *testing.T) {
	fixture := append(fakePNG(t, 64, 64), []byte("not-part-of-the-image")...)
	redirectedHash := "a" + fixtureHash[1:]
	var calls []string
	h := newHandler(roundTripFunc(func(request *http.Request) (*http.Response, error) {
		address := request.URL.String()
		calls = append(calls, address)
		switch address {
		case "https://" + profileHost + profilePrefix + "example_1":
			return reply(200, []byte(`{"id":"`+strings.ToUpper(fixtureUUID)+`"}`)), nil
		case "https://" + sessionHost + sessionPrefix + fixtureUUID:
			return reply(200, withSkin("http://"+textureHost+texturePrefix+fixtureHash, "slim")), nil
		case "https://" + textureHost + texturePrefix + fixtureHash:
			return redirect(texturePrefix + redirectedHash), nil
		case "https://" + textureHost + texturePrefix + redirectedHash:
			return reply(200, fixture), nil
		default:
			return nil, fmt.Errorf("unexpected request: %s", address)
		}
	}))
	clock := time.Unix(1000, 0)
	h.now = func() time.Time { return clock }

	got := getSkin(h, "/api/skin/Example_1.png", "")
	if got.Code != 200 || got.Header().Get("Content-Type") != "image/png" || got.Header().Get("X-Skin-Model") != "slim" {
		t.Fatalf("unexpected response: status=%d headers=%v", got.Code, got.Header())
	}
	if got.Header().Get("Cache-Control") != "public, max-age=1800" || got.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" {
		t.Fatalf("unexpected cache/origin policy: %v", got.Header())
	}
	picture, err := png.Decode(got.Body)
	if err != nil || picture.Bounds().Size() != image.Pt(64, 64) || bytes.Contains(got.Body.Bytes(), []byte("not-part-of-the-image")) {
		t.Fatalf("expected a sanitized 64×64 PNG: %v", err)
	}
	wantColor := color.NRGBA{R: 34, G: 119, B: 65, A: 255}
	if gotColor := color.NRGBAModel.Convert(picture.At(1, 1)); gotColor != wantColor {
		t.Fatalf("sanitized PNG changed its pixels: %v", gotColor)
	}
	etag := got.Header().Get("ETag")
	if etag == "" || len(calls) != 4 {
		t.Fatalf("etag=%q upstream calls=%v", etag, calls)
	}

	clock = clock.Add(time.Minute)
	cached := getSkin(h, "/api/skin/eXAMPLE_1.png?ignored=1", etag)
	if cached.Code != http.StatusNotModified || cached.Header().Get("ETag") != etag || cached.Header().Get("Cache-Control") != "public, max-age=1740" {
		t.Fatalf("conditional GET: status=%d headers=%v", cached.Code, cached.Header())
	}
	if len(calls) != 4 {
		t.Fatalf("case-insensitive cache missed: %v", calls)
	}

	clock = clock.Add(foundTTL)
	if fresh := getSkin(h, "/api/skin/Example_1.png", ""); fresh.Code != 200 || len(calls) != 8 {
		t.Fatalf("expired entry was not refreshed: status=%d calls=%v", fresh.Code, calls)
	}
}

func TestRateLimitedMojangProfileUsesOfficialFallback(t *testing.T) {
	fixture := fakePNG(t, 64, 64)
	var calls []string
	h := newHandler(roundTripFunc(func(r *http.Request) (*http.Response, error) {
		address := r.URL.String()
		calls = append(calls, address)
		switch address {
		case "https://" + profileHost + profilePrefix + "example":
			return reply(http.StatusTooManyRequests, nil), nil
		case "https://" + minecraftHost + minecraftRoute + "example":
			return reply(http.StatusOK, []byte(`{"id":"`+fixtureUUID+`"}`)), nil
		case "https://" + sessionHost + sessionPrefix + fixtureUUID:
			return reply(http.StatusOK, withSkin("https://"+textureHost+texturePrefix+fixtureHash, "")), nil
		case "https://" + textureHost + texturePrefix + fixtureHash:
			return reply(http.StatusOK, fixture), nil
		default:
			return nil, fmt.Errorf("unexpected request: %s", address)
		}
	}))
	if got := getSkin(h, "/api/skin/Example.png", ""); got.Code != http.StatusOK || len(calls) != 4 {
		t.Fatalf("fallback status=%d calls=%v", got.Code, calls)
	}
}

func TestInvalidNicknameNeverContactsMojang(t *testing.T) {
	var calls atomic.Int32
	h := newHandler(roundTripFunc(func(*http.Request) (*http.Response, error) {
		calls.Add(1)
		return reply(500, nil), nil
	}))
	for _, name := range []string{"", "ab", "abcdefghijklmnopq", "not-a-name", "a%2Fb", "a%5Cb", "a%20b", "a%3Fb", "a%00b", "n%C3%A1me", "..", "who%2Epng"} {
		if got := getSkin(h, "/api/skin/"+name+".png", ""); got.Code != 400 || got.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("nickname %q: status=%d headers=%v", name, got.Code, got.Header())
		}
	}
	if got := getSkin(h, "/api/skin/example.jpg", ""); got.Code != 404 {
		t.Errorf("non-PNG path: status=%d", got.Code)
	}
	post := httptest.NewRecorder()
	h.ServeHTTP(post, httptest.NewRequest(http.MethodPost, "/api/skin/example.png", nil))
	if post.Code != 405 || post.Header().Get("Allow") != "GET" || calls.Load() != 0 {
		t.Fatalf("method/cache protection: status=%d headers=%v upstream calls=%d", post.Code, post.Header(), calls.Load())
	}
}

func TestRejectsUntrustedTextureURLsBeforeRequest(t *testing.T) {
	for _, address := range []string{
		"https://example.invalid/texture/" + fixtureHash,
		"https://textures.minecraft.net.example.invalid/texture/" + fixtureHash,
		"https://textures.minecraft.net@example.invalid/texture/" + fixtureHash,
		"https://someone@textures.minecraft.net/texture/" + fixtureHash,
		"https://textures.minecraft.net:443/texture/" + fixtureHash,
		"https://textures.minecraft.net/texture/" + fixtureHash + "?extra=1",
		"https://textures.minecraft.net/texture/" + fixtureHash + "#fragment",
		"https://textures.minecraft.net/texture/../texture/" + fixtureHash,
		"https://textures.minecraft.net/texture/%30" + fixtureHash[1:],
		"https://textures.minecraft.net/texture/not-a-hash",
		"https://api.mojang.com/texture/" + fixtureHash,
		"//textures.minecraft.net/texture/" + fixtureHash,
		"ftp://textures.minecraft.net/texture/" + fixtureHash,
	} {
		t.Run(address, func(t *testing.T) {
			var calls []string
			h := newHandler(roundTripFunc(func(r *http.Request) (*http.Response, error) {
				calls = append(calls, r.URL.Host)
				switch r.URL.Host {
				case profileHost:
					return reply(200, []byte(`{"id":"`+fixtureUUID+`"}`)), nil
				case sessionHost:
					return reply(200, withSkin(address, "")), nil
				default:
					return reply(500, nil), nil
				}
			}))
			if got := getSkin(h, "/api/skin/example.png", ""); got.Code != 503 || len(calls) != 2 {
				t.Fatalf("untrusted texture: status=%d upstream calls=%v", got.Code, calls)
			}
		})
	}
}

func TestRedirectRulesApplyAtEveryUpstream(t *testing.T) {
	const path = "/api/skin/example.png"
	for _, tc := range []struct {
		name, from, target string
		maxCalls           int
	}{
		{"profile to untrusted host", profileHost, "https://example.invalid" + profilePrefix + "example", 1},
		{"profile to a different official host", profileHost, "https://" + sessionHost + sessionPrefix + fixtureUUID, 1},
		{"session to different path", sessionHost, "/not-a-profile", 2},
		{"CDN to untrusted host", textureHost, "https://example.invalid" + texturePrefix + fixtureHash, 3},
		{"CDN to insecure HTTP", textureHost, "http://" + textureHost + texturePrefix + fixtureHash, 3},
		{"CDN to encoded path", textureHost, texturePrefix + "%30" + fixtureHash[1:], 3},
		{"CDN redirect loop", textureHost, texturePrefix + fixtureHash, 5},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls []string
			h := newHandler(roundTripFunc(func(r *http.Request) (*http.Response, error) {
				calls = append(calls, r.URL.String())
				if r.URL.Host == tc.from {
					return redirect(tc.target), nil
				}
				switch r.URL.Host {
				case profileHost:
					return reply(200, []byte(`{"id":"`+fixtureUUID+`"}`)), nil
				case sessionHost:
					return reply(200, withSkin("https://"+textureHost+texturePrefix+fixtureHash, "")), nil
				default:
					return reply(500, nil), nil
				}
			}))
			if got := getSkin(h, path, ""); got.Code != 503 || len(calls) != tc.maxCalls {
				t.Fatalf("redirect: status=%d upstream calls=%v", got.Code, calls)
			}
		})
	}
}

func TestNoSkinAndTemporaryResultsHaveDistinctTTLs(t *testing.T) {
	for _, tc := range []struct {
		name                         string
		profileStatus, sessionStatus int
		sessionBody                  []byte
		status                       int
		ttl                          time.Duration
	}{
		{"unknown player", 404, 0, nil, 404, missingTTL},
		{"legacy unknown player", 204, 0, nil, 404, missingTTL},
		{"profile without skin", 200, 200, sessionFixture(`{"textures":{"CAPE":{}}}`), 404, missingTTL},
		{"unavailable profile", 429, 0, nil, 503, temporaryTTL},
		{"unavailable session", 200, 500, nil, 503, temporaryTTL},
		{"invalid texture property", 200, 200, []byte(`{"properties":[{"name":"textures","value":"@@"}]}`), 503, temporaryTTL},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var profileRequests int
			h := newHandler(roundTripFunc(func(r *http.Request) (*http.Response, error) {
				switch r.URL.Host {
				case profileHost:
					profileRequests++
					return reply(tc.profileStatus, []byte(`{"id":"`+fixtureUUID+`"}`)), nil
				case minecraftHost:
					return reply(http.StatusTooManyRequests, nil), nil
				default:
					return reply(tc.sessionStatus, tc.sessionBody), nil
				}
			}))
			clock := time.Unix(1000, 0)
			h.now = func() time.Time { return clock }
			first := getSkin(h, "/api/skin/example.png", "")
			if first.Code != tc.status {
				t.Fatalf("status=%d want=%d", first.Code, tc.status)
			}
			if tc.status == 404 && first.Header().Get("Cache-Control") != "public, max-age=300" {
				t.Fatalf("missing cache header: %v", first.Header())
			}
			if tc.status == 503 && (first.Header().Get("Cache-Control") != "no-store" || first.Header().Get("Retry-After") != "20") {
				t.Fatalf("temporary cache/retry headers: %v", first.Header())
			}
			clock = clock.Add(tc.ttl - time.Second)
			if hit := getSkin(h, "/api/skin/example.png", ""); hit.Code != tc.status || profileRequests != 1 {
				t.Fatalf("failure cache missed: status=%d profile requests=%d", hit.Code, profileRequests)
			}
			clock = clock.Add(time.Second)
			if expired := getSkin(h, "/api/skin/example.png", ""); expired.Code != tc.status || profileRequests != 2 {
				t.Fatalf("failure cache not refreshed: status=%d profile requests=%d", expired.Code, profileRequests)
			}
		})
	}
}

func TestBoundsUpstreamAndValidatesImage(t *testing.T) {
	var tooLong = bytes.Repeat([]byte{' '}, profileLimit+1)
	h := newHandler(roundTripFunc(func(*http.Request) (*http.Response, error) {
		response := reply(200, tooLong)
		response.ContentLength = -1 // A chunked response with no advertised size.
		return response, nil
	}))
	if _, status := h.fetch(context.Background(), "https://"+profileHost+profilePrefix+"example", profileLimit); status != 503 {
		t.Fatalf("oversized chunked response status=%d", status)
	}
	textures := []struct {
		name   string
		status int
		body   []byte
		want   int
	}{
		{"legacy", 200, fakePNG(t, 64, 32), 200},
		{"wrong dimensions", 200, fakePNG(t, 64, 128), 503},
		{"non PNG", 200, []byte("not a PNG"), 503},
		{"unavailable CDN", 503, nil, 503},
		{"unexpected missing CDN object", 404, nil, 503},
	}
	for _, tc := range textures {
		t.Run(tc.name, func(t *testing.T) {
			h := newHandler(roundTripFunc(func(r *http.Request) (*http.Response, error) {
				switch r.URL.Host {
				case profileHost:
					return reply(200, []byte(`{"id":"`+fixtureUUID+`"}`)), nil
				case sessionHost:
					return reply(200, withSkin("https://"+textureHost+texturePrefix+fixtureHash, "slim")), nil
				default:
					return reply(tc.status, tc.body), nil
				}
			}))
			got := getSkin(h, "/api/skin/example.png", "")
			if got.Code != tc.want || got.Header().Get("X-Skin-Model") != "" {
				t.Fatalf("unexpected response: status=%d headers=%v", got.Code, got.Header())
			}
		})
	}
}

func TestCacheCapacityAndLookupsAreBounded(t *testing.T) {
	started := make(chan struct{}, 3)
	gate := make(chan struct{})
	h := newHandler(roundTripFunc(func(r *http.Request) (*http.Response, error) {
		started <- struct{}{}
		select {
		case <-gate:
			return reply(404, nil), nil
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
	}))
	h.capacity, h.concurrency = 2, 1

	first := make(chan *httptest.ResponseRecorder, 1)
	go func() { first <- getSkin(h, "/api/skin/first.png", "") }()
	<-started
	if got := getSkin(h, "/api/skin/second.png", ""); got.Code != 503 || got.Header().Get("Retry-After") != "1" {
		t.Fatalf("did not reject saturated lookup: status=%d headers=%v", got.Code, got.Header())
	}

	joined := make(chan *httptest.ResponseRecorder, 1)
	go func() { joined <- getSkin(h, "/api/skin/FIRST.png", "") }()
	close(gate)
	if (<-first).Code != 404 || (<-joined).Code != 404 || len(started) != 0 {
		t.Fatal("duplicate requests did not share the lookup or its cache result")
	}
	if getSkin(h, "/api/skin/second.png", "").Code != 404 || getSkin(h, "/api/skin/third.png", "").Code != 404 {
		t.Fatal("unexpected response after the blocked lookup finished")
	}
	if h.lru.Len() != 2 || h.entries["first"] != nil || len(started) != 2 {
		t.Fatalf("LRU did not evict least recently used result: entries=%v upstream calls=%d", h.entries, len(started))
	}
}
