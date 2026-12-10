package survival

import (
	"testing"

	"havanagila/backend/internal/world"
)

func TestHotbarStacksByContentsAndSpendsTheSelectedSlot(t *testing.T) {
	const stone, sand, log = uint32(world.Stone), uint32(world.Sand), uint32(world.Log)
	bar := Hotbar{3: {Block: stone, Count: 63}}
	if !bar.Collect(stone) || bar[3].Count != MaxStack || bar[0] != (Stack{}) {
		t.Fatalf("did not fill an existing stack before using an empty slot: %+v", bar)
	}
	if !bar.Collect(stone) || !bar.Collect(sand) || bar[0] != (Stack{Block: stone, Count: 1}) || bar[1] != (Stack{Block: sand, Count: 1}) {
		t.Fatalf("overflow or new material did not use the first free slot: %+v", bar)
	}
	before := bar
	if bar.Spend(0, sand) || bar.Spend(2, stone) || bar.Spend(SlotCount, stone) || bar != before {
		t.Fatal("wrong, empty or tool slot spent blocks")
	}
	if !bar.Spend(0, stone) || bar[0] != (Stack{}) || bar[3].Count != MaxStack {
		t.Fatalf("wrong stack was consumed: %+v", bar)
	}
	if !bar.Collect(log) || bar[0] != (Stack{Block: log, Count: 1}) {
		t.Fatalf("cleared slot could not take a different material: %+v", bar)
	}
}

func TestFullHotbarKeepsBlocksUntilThereIsSpace(t *testing.T) {
	const stone, sand = uint32(world.Stone), uint32(world.Sand)
	var bar Hotbar
	for i := range bar {
		bar[i] = Stack{Block: stone, Count: MaxStack}
	}
	before := bar
	if bar.CanCollect(stone) || bar.Collect(stone) || bar.Collect(sand) || bar.Collect(uint32(world.Bedrock)) || bar != before {
		t.Fatal("full hotbar changed or accepted a block")
	}
	if !bar.Spend(5, stone) || !bar.CanCollect(stone) || bar.CanCollect(sand) || !bar.Collect(stone) || bar != before {
		t.Fatal("freed space in a same-material stack was not reused")
	}
}
