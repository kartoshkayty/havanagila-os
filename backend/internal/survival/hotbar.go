package survival

import "havanagila/backend/internal/world"

const (
	MaxHP     uint32 = 20
	MaxStack  uint32 = 64
	SlotCount        = 7
)

type State struct {
	HP     uint32
	Hotbar Hotbar
}

type Stack struct {
	Block uint32 `json:"block"`
	Count uint32 `json:"count"`
}

func placeable(block uint32) bool {
	return block >= uint32(world.Grass) && block <= uint32(world.Planks)
}

func (s Stack) valid() bool {
	return s == (Stack{}) || placeable(s.Block) && s.Count > 0 && s.Count <= MaxStack
}

type Hotbar [SlotCount]Stack

func (h *Hotbar) pickupSlot(block uint32) int {
	if !placeable(block) {
		return -1
	}
	empty := -1
	for i, stack := range h {
		if stack.Block == block && stack.Count < MaxStack {
			return i
		}
		if stack == (Stack{}) && empty == -1 {
			empty = i
		}
	}
	return empty
}

func (h *Hotbar) CanCollect(block uint32) bool { return h.pickupSlot(block) >= 0 }

func (h *Hotbar) Collect(block uint32) bool {
	i := h.pickupSlot(block)
	if i < 0 {
		return false
	}
	h[i] = Stack{Block: block, Count: h[i].Count + 1}
	return true
}

// Spend consumes the exact stack the client selected. A stale or empty slot
// must not consume a block from a different stack.
func (h *Hotbar) Spend(slot, block uint32) bool {
	if slot >= SlotCount || !placeable(block) || h[slot].Block != block || h[slot].Count == 0 {
		return false
	}
	if h[slot].Count == 1 {
		h[slot] = Stack{}
	} else {
		h[slot].Count--
	}
	return true
}
