package world

import "math"

// generateTerrain mirrors the frontend terrain generator. The hash arithmetic
// wraps at 32 bits just like Math.imul, and the noise math uses float64.
func generateTerrain(seed uint32) [BlockCount]byte {
	var blocks [BlockCount]byte
	var surfaces [SizeX * SizeZ]int
	surfaceAt := func(x, z int) int { return surfaces[z*SizeX+x] }
	for z := range SizeZ {
		for x := range SizeX {
			surfaces[z*SizeX+x] = groundHeight(seed, x, z)
		}
	}

	for z := range SizeZ {
		for x := range SizeX {
			surface := surfaceAt(x, z)
			slope := max(
				surface-surfaceAt(max(0, x-1), z),
				surface-surfaceAt(min(SizeX-1, x+1), z),
				surface-surfaceAt(x, max(0, z-1)),
				surface-surfaceAt(x, min(SizeZ-1, z+1)),
			)
			sandPatch := max(hill(x, z, 23, 24, 4, 2.6), hill(x, z, 44, 31, 4.5, 3.2), hill(x, z, 53, 58, 6, 4))
			sand := meadowDistance(x, z) > 0.73 && sandPatch+(noise(seed^0x33f0, x, z, 3)-0.5)*0.65 > 0.74
			rockThreshold := 0.72
			if slope >= 2 {
				rockThreshold = 0.46
			}
			rocky := surface >= 13 && slope >= 1 && noise(seed^0x81b6, x, z, 5) > rockThreshold
			soilDepth := 2
			if randomAt(seed^0x4a1d, x, z) > 0.67 {
				soilDepth++
			}
			blocks[index(x, 0, z)] = Bedrock
			for y := 1; y <= surface; y++ {
				block := Stone
				if !rocky && y > surface-soilDepth {
					switch {
					case sand:
						block = Sand
					case y == surface:
						block = Grass
					default:
						block = Dirt
					}
				}
				blocks[index(x, y, z)] = block
			}
		}
	}

	for gz := 3; gz < SizeZ-5; gz += 5 {
		for gx := 3; gx < SizeX-5; gx += 5 {
			x := gx + int(randomAt(seed^0x5d57, gx, gz)*3)
			z := gz + int(randomAt(seed^0xd31e, gx, gz)*3)
			if meadowDistance(x, z) < 1.15 || (z > 16 && z < 34 && x > 29 && x < 37) {
				continue
			}
			grove := max(
				hill(x, z, 17, 30, 7, 9), hill(x, z, 46, 24, 8, 11), hill(x, z, 30, 9, 8, 6),
				hill(x, z, 46, 49, 13, 10), hill(x, z, 13, 51, 11, 9),
			)
			if randomAt(seed^0xa56e, gx, gz) > 0.13+0.60*grove {
				continue
			}
			if y := surfaceAt(x, z); blocks[index(x, y, z)] == Grass {
				plantTree(&blocks, seed, x, y, z)
			}
		}
	}
	return blocks
}

func randomAt(seed uint32, x, z int) float64 {
	hash := seed ^ (uint32(x) * 0x9e3779b1) ^ (uint32(z) * 0x85ebca77)
	hash = (hash ^ (hash >> 16)) * 0x7feb352d
	hash = (hash ^ (hash >> 15)) * 0x846ca68b
	return float64(hash^(hash>>16)) / 0x100000000
}

func mix(a, b, t float64) float64 { return a + (b-a)*t }

func smooth(t float64) float64 {
	t = max(0, min(1, t))
	return t * t * (3 - 2*t)
}

func noise(seed uint32, x, z int, scale float64) float64 {
	u, v := float64(x)/scale, float64(z)/scale
	a, b := int(math.Floor(u)), int(math.Floor(v))
	s := smooth(u - float64(a))
	return mix(
		mix(randomAt(seed, a, b), randomAt(seed, a+1, b), s),
		mix(randomAt(seed, a, b+1), randomAt(seed, a+1, b+1), s),
		smooth(v-float64(b)),
	)
}

func hill(x, z int, cx, cz, rx, rz float64) float64 {
	u, v := (float64(x)-cx)/rx, (float64(z)-cz)/rz
	return math.Exp(-0.5 * (u*u + v*v))
}

func meadowDistance(x, z int) float64 {
	return math.Hypot((float64(x)-32)/12, (float64(z)-36)/9)
}

func groundHeight(seed uint32, x, z int) int {
	west := 7.2 * hill(x, z, 17, 15, 10, 11)
	east := 8.7 * hill(x, z, 48, 16, 10, 12)
	north := 7.0 * hill(x, z, 33, 4, 9, 8)
	back := 5.5*hill(x, z, 52, 51, 12, 10) + 4.9*hill(x, z, 8, 48, 10, 12)
	valley := 2.3 * hill(x, z, 33, 24, 8, 12)
	rolls := 6.0 * (noise(seed^0x7f4a, x, z, 16) - 0.5)
	detail := 2.3 * (noise(seed^0x19a1, x, z, 6) - 0.5)
	terrain := 8.0 + west + east + north + back - valley + rolls + detail
	meadow := 9 + 0.9*(noise(seed^0xf1d3, x, z, 7)-0.5)
	surface := mix(meadow, terrain, smooth((meadowDistance(x, z)-0.57)/0.78))
	return max(3, min(SizeY-9, int(math.Floor(surface+0.5))))
}

func plantTree(blocks *[BlockCount]byte, seed uint32, x, y, z int) {
	trunkHeight := 3 + int(randomAt(seed^0x40cb, x, z)*3)
	crown := y + trunkHeight
	for dy := -2; dy <= 1; dy++ {
		radius := 2
		if dy >= 0 {
			radius = 1
		}
		for dz := -radius; dz <= radius; dz++ {
			for dx := -radius; dx <= radius; dx++ {
				corner := (dx == -radius || dx == radius) && (dz == -radius || dz == radius)
				if corner && (dy == 1 || randomAt(seed+uint32(dy), x+dx, z+dz) < 0.72) {
					continue
				}
				if i := index(x+dx, crown+dy, z+dz); blocks[i] == Air {
					blocks[i] = Leaves
				}
			}
		}
	}
	for dy := 1; dy <= trunkHeight; dy++ {
		blocks[index(x, y+dy, z)] = Log
	}
}
