package world

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"math"
	"os"
	"path/filepath"
	"testing"
)

func TestTerrainMatchesFrontend(t *testing.T) {
	const want = "c46da8ed08d289c367068222283e4964c0f9dbee64869aeaad7080848e57fb9c"
	blocks := generateTerrain(DefaultSeed)
	if got := fmt.Sprintf("%x", sha256.Sum256(blocks[:])); got != want {
		t.Fatalf("HAVA terrain SHA-256 = %s, want %s", got, want)
	}
}

func TestWorldRoundTripAndWrap(t *testing.T) {
	path := filepath.Join(t.TempDir(), "private", "world.bin")
	w, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil || info.Size() != fileSize {
		t.Fatalf("save info = %v, %v; want %d bytes", info, err, fileSize)
	}
	w.revision = math.MaxUint32 - 1
	seed, _, snapshot := w.Snapshot()
	edit := Edit{X: 31, Y: 30, Z: 11, Block: uint32(Planks), Expected: uint32(Air)}
	if rev, err := w.Apply(edit); err != nil || rev != math.MaxUint32 {
		t.Fatalf("first edit = (%d, %v)", rev, err)
	}
	if _, err := w.Apply(edit); !errors.Is(err, ErrConflict) {
		t.Fatalf("repeated edit = %v, want conflict", err)
	}
	if snapshot[index(int(edit.X), int(edit.Y), int(edit.Z))] != Air {
		t.Fatal("snapshot was mutated by a later edit")
	}
	loaded, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if s, rev, blocks := loaded.Snapshot(); s != seed || rev != math.MaxUint32 || !bytes.Equal(w.blocks[:], blocks) {
		t.Fatal("loaded save differs")
	}
	edit.Block, edit.Expected = uint32(Air), uint32(Planks)
	if rev, err := loaded.Apply(edit); err != nil || rev != 0 {
		t.Fatalf("wrap = (%d, %v), want (0, nil)", rev, err)
	}
	loaded, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, rev, blocks := loaded.Snapshot(); rev != 0 || !bytes.Equal(snapshot, blocks) {
		t.Fatal("wrapped revision/world did not survive restart")
	}
}

func TestCorruptSavesAreNotReplaced(t *testing.T) {
	path := filepath.Join(t.TempDir(), "world.bin")
	if _, err := Open(path); err != nil {
		t.Fatal(err)
	}
	good, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		mutate func([]byte) []byte
	}{
		{"truncated", func(b []byte) []byte { return b[:len(b)-1] }},
		{"extra data", func(b []byte) []byte { return append(b, 0) }},
		{"magic", func(b []byte) []byte { b[0] ^= 1; return b }},
		{"version", func(b []byte) []byte { b[8]++; return b }},
		{"dimensions", func(b []byte) []byte { b[12]--; return b }},
		{"voxel checksum", func(b []byte) []byte { b[dataEnd-1] ^= 1; return b }},
		{"missing bedrock", func(b []byte) []byte {
			b[headerSize] = Air
			binary.LittleEndian.PutUint32(b[dataEnd:], crc32.ChecksumIEEE(b[:dataEnd]))
			return b
		}},
		{"unknown voxel", func(b []byte) []byte {
			b[dataEnd-1] = 255
			binary.LittleEndian.PutUint32(b[dataEnd:], crc32.ChecksumIEEE(b[:dataEnd]))
			return b
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bad := tc.mutate(bytes.Clone(good))
			if err := os.WriteFile(path, bad, 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := Open(path); err == nil {
				t.Fatal("corrupt save loaded")
			}
			if got, err := os.ReadFile(path); err != nil || !bytes.Equal(bad, got) {
				t.Fatalf("corrupt input was not preserved: %v", err)
			}
		})
	}
}

func TestApplyFailureRollsBackMemory(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "world.bin")
	w, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	before := filepath.Join(dir, "before.bin")
	if err := os.Rename(path, before); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	edit := Edit{X: 31, Y: 30, Z: 11, Block: uint32(Planks)}
	if rev, err := w.Apply(edit); err == nil || rev != 0 || w.Block(31, 30, 11) != Air {
		t.Fatalf("failed save = (%d, %v), block = %d", rev, err, w.Block(31, 30, 11))
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 2 {
		t.Fatalf("failed save did not clean up its temporary file: %v, %v", entries, err)
	}
	reopened, err := Open(before)
	if err != nil || reopened.Block(31, 30, 11) != Air {
		t.Fatalf("original save not preserved: %v", err)
	}
}

func TestPoseBoundsAndFloat32WallContact(t *testing.T) {
	w := &World{blocks: generateTerrain(DefaultSeed)}
	p := w.Spawn(nil)
	if p != (Pose{X: 32.5, Y: 10, Z: 36.5, Pitch: -0.14}) {
		t.Fatalf("initial spawn = %+v", p)
	}
	w.blocks[index(33, 10, 36)] = Stone
	p.X = float64(float32(33 - BodyRadius))
	if _, ok := w.ValidatePose(p); !ok {
		t.Fatal("rejected float32-rounded wall contact")
	}
	p.X += 0.01
	if _, ok := w.ValidatePose(p); ok {
		t.Fatal("accepted destination inside a solid block")
	}
	p = Pose{X: float64(float32(SizeX - BodyRadius)), Y: 30, Z: 20}
	if q, ok := w.ValidatePose(p); !ok || q.X > SizeX-BodyRadius {
		t.Fatal("rejected float32 world edge or failed to clamp it")
	}
	p.Pitch = math.NaN()
	if _, ok := w.ValidatePose(p); ok {
		t.Fatal("accepted NaN orientation")
	}
}
