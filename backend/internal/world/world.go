// Package world owns the fixed voxel grid and its on-disk representation.
package world

import (
	"bytes"
	"errors"
	"fmt"
)

const (
	SizeX       = 64
	SizeY       = 32
	SizeZ       = 64
	BlockCount  = SizeX * SizeY * SizeZ
	DefaultSeed = 0x48415641 // HAVA
)

const (
	Air byte = iota
	Grass
	Dirt
	Stone
	Sand
	Log
	Leaves
	Planks
	Bedrock
)

var (
	ErrBounds   = errors.New("block coordinates outside the world")
	ErrBedrock  = errors.New("bedrock is immutable and cannot be placed")
	ErrBlock    = errors.New("unknown block ID")
	ErrConflict = errors.New("block no longer matches the expected value")
	ErrNoChange = errors.New("edit would not change the block")
)

// World represents one server's persisted grid. The caller must serialize its
// operations, and only one server may write to its path at a time.
type World struct {
	path     string
	seed     uint32
	revision uint32
	blocks   [BlockCount]byte
}

// Edit is a compare-and-set operation. Wire values remain uint32 until they
// have been checked, so out-of-range values cannot wrap to a valid coordinate.
type Edit struct {
	X, Y, Z         uint32
	Block, Expected uint32
}

func index(x, y, z int) int { return (y*SizeZ+z)*SizeX + x }

// Block returns the block at a coordinate, or air outside the grid.
func (w *World) Block(x, y, z int) byte {
	if x < 0 || x >= SizeX || y < 0 || y >= SizeY || z < 0 || z >= SizeZ {
		return Air
	}
	return w.blocks[index(x, y, z)]
}

// Snapshot returns an independent copy safe to use after a subsequent edit.
func (w *World) Snapshot() (seed uint32, revision uint32, blocks []byte) {
	return w.seed, w.revision, bytes.Clone(w.blocks[:])
}

func (w *World) Revision() uint32 { return w.revision }

// CheckEdit tests the grid's invariants without changing it.
func (w *World) CheckEdit(e Edit) error {
	switch {
	case e.X >= SizeX || e.Y >= SizeY || e.Z >= SizeZ:
		return ErrBounds
	case e.Y == 0 || e.Block == uint32(Bedrock):
		return ErrBedrock
	case e.Block > uint32(Bedrock) || e.Expected > uint32(Bedrock):
		return ErrBlock
	case uint32(w.Block(int(e.X), int(e.Y), int(e.Z))) != e.Expected:
		return ErrConflict
	case e.Block == e.Expected:
		return ErrNoChange
	default:
		return nil
	}
}

// Apply atomically replaces the save and advances the revision on success.
// On failure both the old persisted file and in-memory revision are unchanged.
func (w *World) Apply(e Edit) (uint32, error) {
	if err := w.CheckEdit(e); err != nil {
		return w.revision, err
	}
	i := index(int(e.X), int(e.Y), int(e.Z))
	next := w.revision + 1 // The wire and disk counters wrap modulo 2^32.
	w.blocks[i] = byte(e.Block)
	if err := w.persist(next); err != nil {
		w.blocks[i] = byte(e.Expected)
		return w.revision, fmt.Errorf("save world: %w", err)
	}
	w.revision = next
	return next, nil
}
