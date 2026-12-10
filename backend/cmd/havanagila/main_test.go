package main

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"havanagila/backend/internal/world"
)

func TestProductionListenerAndStaticIsolation(t *testing.T) {
	dir := t.TempDir()
	dist := filepath.Join(dir, "dist")
	save := filepath.Join(dir, "private")
	worldPath := filepath.Join(save, "craft", "world.bin")
	legacyPath := filepath.Join(save, "world.bin")
	if err := os.MkdirAll(filepath.Join(dist, "assets"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{
		"index.html": "<html>Havanagila</html>", "assets/app.js": "console.log('havana');", ".private": "hidden",
	} {
		if err := os.WriteFile(filepath.Join(dist, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(worldPath, filepath.Join(dist, "leak.bin")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Dir(worldPath), filepath.Join(dist, "leak-dir")); err != nil {
		t.Fatal(err)
	}
	old, err := world.Open(legacyPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := old.Apply(world.Edit{X: 20, Y: 30, Z: 20, Block: uint32(world.Planks)}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r, w := io.Pipe()
	defer r.Close()
	done := make(chan error, 1)
	go func() {
		err := run(ctx, []string{"-addr", "127.0.0.1:0", "-static", dist, "-data", save}, w)
		_ = w.CloseWithError(err)
		done <- err
	}()
	t.Cleanup(func() {
		cancel()
		_ = r.Close()
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(8 * time.Second):
			t.Error("server did not stop")
		}
	})
	line, err := bufio.NewReader(r).ReadString('\n')
	if err != nil || !strings.HasPrefix(line, "LISTEN http://127.0.0.1:") {
		t.Fatalf("startup line = %q, %v", line, err)
	}
	url := strings.TrimSpace(strings.TrimPrefix(line, "LISTEN "))
	original, err := os.ReadFile(legacyPath)
	if err != nil {
		t.Fatal(err)
	}
	if migrated, err := os.ReadFile(worldPath); err != nil || !bytes.Equal(original, migrated) {
		t.Fatalf("old world was not copied unchanged: %v", err)
	}
	if info, err := os.Stat(filepath.Join(save, "craft", "players")); err != nil || !info.IsDir() {
		t.Fatalf("player directory was not created alongside the binary world: %v", err)
	}
	client := &http.Client{Timeout: 3 * time.Second}
	defer client.CloseIdleConnections()
	for _, tc := range []struct {
		path string
		code int
		body string
	}{
		{"/", http.StatusOK, "<html>Havanagila</html>"},
		{"/assets/app.js", http.StatusOK, "console.log('havana');"},
		{"/assets/", http.StatusNotFound, ""},
		{"/.private", http.StatusNotFound, ""},
		{"/private/craft/world.bin", http.StatusNotFound, ""},
		{"/leak.bin", http.StatusNotFound, ""},
		{"/leak-dir/world.bin", http.StatusNotFound, ""},
		{"/api/missing", http.StatusNotFound, ""},
		{"/api/skin/x.png", http.StatusBadRequest, ""},
	} {
		resp, err := client.Get(url + tc.path)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != tc.code || err != nil || (tc.body != "" && string(body) != tc.body) {
			t.Fatalf("GET %s: %d, %q, %v", tc.path, resp.StatusCode, body, err)
		}
	}
	wsCtx, cancelWS := context.WithTimeout(ctx, 3*time.Second)
	defer cancelWS()
	ws, _, err := websocket.Dial(wsCtx, "ws"+strings.TrimPrefix(url, "http")+"/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	// Leave the upgrade open: context cancellation must also shut down
	// hijacked connections, not just the HTTP listener.
	defer ws.CloseNow()
	cancel()
	readCtx, cancelRead := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancelRead()
	if _, _, err := ws.Read(readCtx); err == nil || readCtx.Err() != nil {
		t.Fatalf("upgraded connection did not close on shutdown: %v", err)
	}
}

func TestRefusesPublicSaveAndMissingBuild(t *testing.T) {
	dir := t.TempDir()
	static := filepath.Join(dir, "dist")
	if err := run(context.Background(), []string{"-static", static}, io.Discard); err == nil || !strings.Contains(err.Error(), "build frontend first") {
		t.Fatalf("missing build: %v", err)
	}
	if err := os.Mkdir(static, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(static, "index.html"), []byte("built"), 0o600); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(dir, "link")
	if err := os.Symlink(static, alias); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{filepath.Join(static, "world.bin"), filepath.Join(alias, "not-yet", "world.bin")} {
		if err := run(context.Background(), []string{"-static", static, "-world", path, "-addr", "127.0.0.1:0"}, io.Discard); err == nil || !strings.Contains(err.Error(), "outside the public static directory") {
			t.Fatalf("public world path %s: %v", path, err)
		}
	}
	for _, path := range []string{static, alias} {
		if err := run(context.Background(), []string{"-static", static, "-data", path, "-addr", "127.0.0.1:0"}, io.Discard); err == nil || !strings.Contains(err.Error(), "outside the public static directory") {
			t.Fatalf("public data directory %s: %v", path, err)
		}
	}
}

func TestBrokenLegacyWorldIsNotReplaced(t *testing.T) {
	dir := t.TempDir()
	static := filepath.Join(dir, "dist")
	if err := os.Mkdir(static, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(static, "index.html"), []byte("built"), 0o600); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(dir, "old-world.bin")
	if err := os.WriteFile(legacy, []byte("bad world"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := run(context.Background(), []string{"-static", static, "-world", legacy, "-addr", "127.0.0.1:0"}, io.Discard); err == nil || !strings.Contains(err.Error(), "import world") {
		t.Fatalf("broken legacy save was not rejected: %v", err)
	}
	if original, err := os.ReadFile(legacy); err != nil || string(original) != "bad world" {
		t.Fatalf("broken legacy save was not preserved: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "craft", "world.bin")); !os.IsNotExist(err) {
		t.Fatalf("failed import created a replacement: %v", err)
	}
}
