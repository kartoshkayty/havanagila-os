// Package skins serves the public Minecraft skin for a nickname. A match is not
// proof that a Havana Craft player owns that Minecraft account.
package skins

import (
	"bytes"
	"container/list"
	"context"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	routePrefix   = "/api/skin/"
	lookupTimeout = 6 * time.Second
	foundTTL      = 30 * time.Minute
	missingTTL    = 5 * time.Minute
	temporaryTTL  = 20 * time.Second
	cacheCapacity = 256
	maxLookups    = 8
)

type result struct {
	status  int
	png     []byte
	etag    string
	model   string
	expires time.Time
}

type cacheEntry struct {
	key   string
	value result
}

type lookup struct {
	done  chan struct{}
	value result // Read only after done is closed.
}

type handler struct {
	client      *http.Client
	now         func() time.Time
	capacity    int
	concurrency int

	mu      sync.Mutex
	entries map[string]*list.Element
	lru     list.List
	pending map[string]*lookup
}

// NewHandler returns a handler for GET /api/skin/{nickname}.png. Reuse one
// handler across requests so it can share HTTP connections and cached results.
func NewHandler() http.Handler {
	return newHandler(newTransport())
}

func newHandler(transport http.RoundTripper) *handler {
	return &handler{
		client: &http.Client{Transport: transport, Timeout: lookupTimeout, CheckRedirect: checkRedirect},
		now:    time.Now, capacity: cacheCapacity, concurrency: maxLookups,
		entries: make(map[string]*list.Element), pending: make(map[string]*lookup),
	}
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("Cache-Control", "no-store")

	filename, ok := strings.CutPrefix(r.URL.Path, routePrefix)
	if !ok || !strings.HasSuffix(filename, ".png") {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	nickname := strings.TrimSuffix(filename, ".png")
	if !validName(nickname) {
		http.Error(w, "invalid Minecraft nickname", http.StatusBadRequest)
		return
	}
	value, ok := h.get(r.Context(), strings.ToLower(nickname))
	if !ok { // The browser disconnected or canceled this request.
		return
	}
	remaining := max(0, value.expires.Sub(h.now()))
	seconds := int(remaining / time.Second)
	switch value.status {
	case http.StatusOK:
		w.Header().Set("Cache-Control", "public, max-age="+strconv.Itoa(seconds))
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("ETag", value.etag)
		if value.model != "" {
			w.Header().Set("X-Skin-Model", value.model)
		}
		http.ServeContent(w, r, "skin.png", time.Time{}, bytes.NewReader(value.png))
	case http.StatusNotFound:
		w.Header().Set("Cache-Control", "public, max-age="+strconv.Itoa(seconds))
		http.NotFound(w, r)
	default:
		retrySeconds := max(1, int((remaining+time.Second-1)/time.Second))
		w.Header().Set("Retry-After", strconv.Itoa(retrySeconds))
		http.Error(w, "Minecraft skin service temporarily unavailable", http.StatusServiceUnavailable)
	}
}

func (h *handler) get(ctx context.Context, key string) (result, bool) {
	if ctx.Err() != nil {
		return result{}, false
	}
	h.mu.Lock()
	now := h.now()
	if element := h.entries[key]; element != nil {
		value := element.Value.(cacheEntry).value
		if now.Before(value.expires) {
			h.lru.MoveToFront(element)
			h.mu.Unlock()
			return value, true
		}
		h.remove(element)
	}
	request := h.pending[key]
	if request == nil {
		if len(h.pending) >= h.concurrency {
			h.mu.Unlock()
			// Do not queue arbitrary numbers of distinct nicknames behind Mojang.
			return result{status: http.StatusServiceUnavailable, expires: now.Add(time.Second)}, true
		}
		request = &lookup{done: make(chan struct{})}
		h.pending[key] = request
		go h.fill(key, request)
	}
	h.mu.Unlock()

	select {
	case <-request.done:
		return request.value, true
	case <-ctx.Done():
		return result{}, false
	}
}

func (h *handler) fill(key string, request *lookup) {
	// A bounded lookup is shared, so one disconnected client must not cancel it
	// for everyone else. Each HTTP request waiting on it can still leave early.
	ctx, cancel := context.WithTimeout(context.Background(), lookupTimeout)
	defer cancel()
	value := h.resolve(ctx, key)
	ttl := temporaryTTL
	switch value.status {
	case http.StatusOK:
		ttl = foundTTL
	case http.StatusNotFound:
		ttl = missingTTL
	}
	value.expires = h.now().Add(ttl)

	h.mu.Lock()
	defer h.mu.Unlock()
	if h.lru.Len() >= h.capacity {
		h.remove(h.lru.Back())
	}
	h.entries[key] = h.lru.PushFront(cacheEntry{key, value})
	request.value = value
	delete(h.pending, key)
	close(request.done)
}

// remove must be called with mu held.
func (h *handler) remove(element *list.Element) {
	delete(h.entries, element.Value.(cacheEntry).key)
	h.lru.Remove(element)
}
