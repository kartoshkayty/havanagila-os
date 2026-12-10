package world

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"

	"havanagila/backend/internal/savefile"
)

// The file is a fixed little-endian header (magic, format version, three
// dimensions, terrain seed, revision), dense voxels, then CRC32 of both.
const (
	fileMagic   = "HAVACRFT"
	fileVersion = 1
	headerSize  = 32
	dataEnd     = headerSize + BlockCount
	fileSize    = dataEnd + 4
)

// Open loads an existing save, or generates and saves HAVA if no file exists.
// Invalid or unreadable files are errors, never treated as a fresh world.
func Open(path string) (*World, error) {
	return OpenOrImport(path, "")
}

// OpenOrImport uses a validated legacy file only when the destination does
// not exist. Import preserves seed, revisions and blocks, and leaves the
// original file intact. A corrupt file at either path is not replaced.
func OpenOrImport(path, legacy string) (*World, error) {
	if path == "" {
		return nil, errors.New("world path is empty")
	}
	var err error
	path, err = filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("resolve world path: %w", err)
	}
	w := &World{path: path}
	info, err := os.Lstat(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		if err := w.initialize(legacy); err != nil {
			return nil, err
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return nil, fmt.Errorf("create world directory: %w", err)
		}
		if err := w.persist(w.revision); err != nil {
			return nil, fmt.Errorf("create world: %w", err)
		}
	case err != nil:
		return nil, fmt.Errorf("stat world: %w", err)
	case !info.Mode().IsRegular():
		return nil, fmt.Errorf("world %q is not a regular file", path)
	default:
		if err := w.load(); err != nil {
			return nil, fmt.Errorf("load world %q: %w", path, err)
		}
	}
	return w, nil
}

func (w *World) initialize(legacy string) error {
	if legacy != "" {
		info, err := os.Lstat(legacy)
		if err == nil {
			if !info.Mode().IsRegular() {
				return fmt.Errorf("legacy world %q is not a regular file", legacy)
			}
			old := World{path: legacy}
			if err := old.load(); err != nil {
				return fmt.Errorf("import world %q: %w", legacy, err)
			}
			w.seed, w.revision, w.blocks = old.seed, old.revision, old.blocks
			return nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("stat legacy world: %w", err)
		}
	}
	w.seed = DefaultSeed
	w.blocks = generateTerrain(w.seed)
	return nil
}

func (w *World) load() error {
	file, err := os.Open(w.path)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != fileSize {
		return fmt.Errorf("expected a regular %d-byte file, got %d bytes", fileSize, info.Size())
	}
	var data [fileSize + 1]byte
	// The extra byte also detects growth between Stat and ReadFull.
	if n, err := io.ReadFull(file, data[:]); n != fileSize || !errors.Is(err, io.ErrUnexpectedEOF) {
		return fmt.Errorf("expected %d bytes, read %d (%v)", fileSize, n, err)
	}
	le := binary.LittleEndian
	switch {
	case string(data[:8]) != fileMagic:
		return errors.New("invalid file magic")
	case le.Uint32(data[8:12]) != fileVersion:
		return errors.New("unsupported save format version")
	case le.Uint32(data[12:16]) != SizeX || le.Uint32(data[16:20]) != SizeY || le.Uint32(data[20:24]) != SizeZ:
		return errors.New("unsupported world dimensions")
	case crc32.ChecksumIEEE(data[:dataEnd]) != le.Uint32(data[dataEnd:fileSize]):
		return errors.New("invalid save checksum")
	}
	blocks := data[headerSize:dataEnd]
	for i, b := range blocks {
		if (i < SizeX*SizeZ && b != Bedrock) || (i >= SizeX*SizeZ && b > Planks) {
			return fmt.Errorf("invalid block %d at offset %d", b, i)
		}
	}
	w.seed = le.Uint32(data[24:28])
	w.revision = le.Uint32(data[28:32])
	copy(w.blocks[:], blocks)
	return nil
}

func (w *World) persist(revision uint32) error {
	var data [fileSize]byte
	le := binary.LittleEndian
	copy(data[:8], fileMagic)
	le.PutUint32(data[8:12], fileVersion)
	le.PutUint32(data[12:16], SizeX)
	le.PutUint32(data[16:20], SizeY)
	le.PutUint32(data[20:24], SizeZ)
	le.PutUint32(data[24:28], w.seed)
	le.PutUint32(data[28:32], revision)
	copy(data[headerSize:dataEnd], w.blocks[:])
	le.PutUint32(data[dataEnd:], crc32.ChecksumIEEE(data[:dataEnd]))

	return savefile.Write(w.path, data[:])
}
