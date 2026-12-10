package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"havanagila/backend/internal/server"
	"havanagila/backend/internal/skins"
	"havanagila/backend/internal/survival"
	"havanagila/backend/internal/world"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, args []string, stdout io.Writer) error {
	flags := flag.NewFlagSet("havanagila", flag.ContinueOnError)
	addr := flags.String("addr", "127.0.0.1:8080", "HTTP listen address")
	staticPath := flags.String("static", "../frontend/dist", "built frontend directory")
	dataPath := flags.String("data", "./data", "private storage root (the game saves in its craft subdirectory)")
	legacyPath := flags.String("world", "", "optional legacy world file to import once")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("unexpected positional arguments")
	}
	var dataSet, worldSet bool
	flags.Visit(func(f *flag.Flag) {
		dataSet = dataSet || f.Name == "data"
		worldSet = worldSet || f.Name == "world"
	})
	if (worldSet && *legacyPath == "") || *dataPath == "" {
		return errors.New("save path is empty")
	}
	if worldSet && !dataSet {
		*dataPath = filepath.Dir(*legacyPath)
	}
	if !worldSet {
		*legacyPath = filepath.Join(*dataPath, "world.bin")
	}

	site, err := openSite(*staticPath)
	if err != nil {
		return err
	}
	dir, err := site.privateSaveDir(filepath.Join(*dataPath, "craft"))
	if err != nil {
		return fmt.Errorf("save directory: %w", err)
	}
	path := filepath.Join(dir, "world.bin")
	// Only resolve the legacy source if it could be used. Its filename is
	// checked by world.OpenOrImport without following a symlink.
	if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		*legacyPath, err = site.privateSavePath(*legacyPath)
		if err != nil {
			return fmt.Errorf("legacy world: %w", err)
		}
	}
	grid, err := world.OpenOrImport(path, *legacyPath)
	if err != nil {
		return err
	}
	store, err := survival.Open(dir, grid)
	if err != nil {
		return fmt.Errorf("player saves: %w", err)
	}
	ln, err := net.Listen("tcp", *addr)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	defer ln.Close()
	if _, err := fmt.Fprintf(stdout, "LISTEN http://%s\n", ln.Addr()); err != nil {
		return err
	}

	game := server.New(grid, store)
	mux := http.NewServeMux()
	mux.Handle("GET /ws", game)
	mux.Handle("GET /api/skin/", skins.NewHandler())
	mux.Handle("GET /api/", http.NotFoundHandler())
	mux.Handle("GET /", site)
	hs := &http.Server{
		Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 15 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 16 << 10,
	}
	served := make(chan error, 1)
	go func() { served <- hs.Serve(ln) }()
	var runErr error
	select {
	case <-ctx.Done():
	case runErr = <-served:
		if errors.Is(runErr, http.ErrServerClosed) {
			runErr = nil
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
	defer cancel()
	gameDone := make(chan error, 1)
	go func() { gameDone <- game.Shutdown(shutdownCtx) }()
	httpErr := hs.Shutdown(shutdownCtx)
	if httpErr != nil {
		_ = hs.Close()
	}
	return errors.Join(runErr, httpErr, <-gameDone)
}
