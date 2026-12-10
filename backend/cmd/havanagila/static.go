package main

import (
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// staticSite serves regular files from the build output, not directory
// listings, dotfiles or symlinks to paths outside it.
type staticSite struct{ root string }

func openSite(root string) (*staticSite, error) {
	root, err := filepath.Abs(root)
	if err == nil {
		root, err = filepath.EvalSymlinks(root)
	}
	if err != nil {
		return nil, fmt.Errorf("locate frontend build (build frontend first): %w", err)
	}
	site := &staticSite{root: root}
	if _, _, err := site.file("index.html"); err != nil {
		return nil, fmt.Errorf("locate frontend index (build frontend first): %w", err)
	}
	return site, nil
}

func (s *staticSite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/")
	if r.URL.Path == "/" {
		name = "index.html"
	}
	path, info, err := s.file(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	file, err := os.Open(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	if name == "index.html" {
		w.Header().Set("Cache-Control", "no-cache")
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}

func (s *staticSite) file(name string) (string, fs.FileInfo, error) {
	if !fs.ValidPath(name) || strings.ContainsAny(name, `\:`) {
		return "", nil, fs.ErrNotExist
	}
	path := s.root
	parts := strings.Split(name, "/")
	for i, part := range parts {
		if strings.HasPrefix(part, ".") {
			return "", nil, fs.ErrNotExist
		}
		path = filepath.Join(path, part)
		info, err := os.Lstat(path)
		if err != nil {
			return "", nil, err
		}
		if i == len(parts)-1 && info.Mode().IsRegular() {
			return path, info, nil
		}
		if !info.IsDir() { // Lstat does not follow symlinks.
			break
		}
	}
	return "", nil, fs.ErrNotExist
}

func (s *staticSite) privateSaveDir(path string) (string, error) {
	path, err := resolveSavePath(path)
	if err != nil {
		return "", err
	}
	if within(s.root, path) || within(path, s.root) {
		return "", errors.New("save directory must be outside the public static directory")
	}
	return path, nil
}

func (s *staticSite) privateSavePath(path string) (string, error) {
	// Resolve the parent, not the file itself: world loading rejects links.
	parent, err := resolveSavePath(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	path = filepath.Join(parent, filepath.Base(path))
	if within(s.root, path) {
		return "", errors.New("world save must be outside the public static directory")
	}
	return path, nil
}

func within(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func resolveSavePath(path string) (string, error) {
	if path == "" {
		return "", errors.New("save path is empty")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	// The save directory may not exist yet. Resolve the nearest existing
	// ancestor so a symlink cannot put a new save inside the static root.
	for dir := path; ; dir = filepath.Dir(dir) {
		if _, err := os.Lstat(dir); errors.Is(err, fs.ErrNotExist) && filepath.Dir(dir) != dir {
			continue
		} else if err != nil {
			return "", err
		}
		resolved, err := filepath.EvalSymlinks(dir)
		if err != nil {
			return "", err
		}
		rest, err := filepath.Rel(dir, path)
		if err != nil {
			return "", err
		}
		return filepath.Join(resolved, rest), nil
	}
}
