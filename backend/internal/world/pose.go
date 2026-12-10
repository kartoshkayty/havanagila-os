package world

import "math"

const (
	BodyRadius = 0.30
	BodyHeight = 1.80
	EyeHeight  = 1.62

	// A browser submits float32 coordinates, so a body touching a wall may
	// arrive a few millionths inside it. Do not reject normal wall contact.
	poseEpsilon = 0.00001
	buildReach  = 6.75 // A 6-voxel client ray, plus room for prediction and latency.
)

// Pose uses feet coordinates and angles in radians. Yaw zero faces -Z.
type Pose struct {
	X, Y, Z, Yaw, Pitch float64
}

// ValidatePose checks an incoming destination, not the entire client-side path.
// Movement prediction and gravity remain client-side.
func (w *World) ValidatePose(p Pose) (Pose, bool) {
	for _, n := range [...]float64{p.X, p.Y, p.Z, p.Yaw, p.Pitch} {
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return Pose{}, false
		}
	}
	const minY, maxY = 1, SizeY + 4 // Room to jump on the highest voxel.
	if p.X < BodyRadius-poseEpsilon || p.X > SizeX-BodyRadius+poseEpsilon ||
		p.Z < BodyRadius-poseEpsilon || p.Z > SizeZ-BodyRadius+poseEpsilon ||
		p.Y < minY-poseEpsilon || p.Y > maxY+poseEpsilon ||
		math.Abs(p.Pitch) > math.Pi/2+poseEpsilon {
		return Pose{}, false
	}
	p.X = max(BodyRadius, min(SizeX-BodyRadius, p.X))
	p.Y = max(minY, min(maxY, p.Y))
	p.Z = max(BodyRadius, min(SizeZ-BodyRadius, p.Z))
	p.Yaw = math.Remainder(p.Yaw, 2*math.Pi)
	p.Pitch = max(-math.Pi/2, min(math.Pi/2, p.Pitch))
	loX, hiX := cell(p.X-BodyRadius+poseEpsilon), cell(p.X+BodyRadius-poseEpsilon)
	loY, hiY := cell(p.Y+poseEpsilon), cell(p.Y+BodyHeight-poseEpsilon)
	loZ, hiZ := cell(p.Z-BodyRadius+poseEpsilon), cell(p.Z+BodyRadius-poseEpsilon)
	for y := loY; y <= hiY; y++ {
		for z := loZ; z <= hiZ; z++ {
			for x := loX; x <= hiX; x++ {
				if w.Block(x, y, z) != Air {
					return Pose{}, false
				}
			}
		}
	}
	return p, true
}

func cell(n float64) int { return int(math.Floor(n)) }

// HasSupport mirrors the browser's feet/footprint test for a validated pose.
func (w *World) HasSupport(p Pose) bool {
	layer := math.Round(p.Y)
	if math.Abs(p.Y-layer) > poseEpsilon {
		return false
	}
	loX, hiX := cell(p.X-BodyRadius+poseEpsilon), cell(p.X+BodyRadius-poseEpsilon)
	loZ, hiZ := cell(p.Z-BodyRadius+poseEpsilon), cell(p.Z+BodyRadius-poseEpsilon)
	for z := loZ; z <= hiZ; z++ {
		for x := loX; x <= hiX; x++ {
			if w.Block(x, int(layer)-1, z) != Air {
				return true
			}
		}
	}
	return false
}

// IntersectsBlock reports whether a unit voxel would occupy the player's body.
func (p Pose) IntersectsBlock(x, y, z uint32) bool {
	bx, by, bz := float64(x), float64(y), float64(z)
	return p.X+BodyRadius > bx+poseEpsilon && p.X-BodyRadius < bx+1-poseEpsilon &&
		p.Y+BodyHeight > by+poseEpsilon && p.Y < by+1-poseEpsilon &&
		p.Z+BodyRadius > bz+poseEpsilon && p.Z-BodyRadius < bz+1-poseEpsilon
}

// CanReach checks distance from the player's eyes to the nearest point on a
// voxel. A placed voxel can adjoin the face the browser was aiming at.
func (p Pose) CanReach(x, y, z uint32) bool {
	gap := func(a float64, b uint32) float64 { return max(0, float64(b)-a, a-float64(b)-1) }
	dx, dy, dz := gap(p.X, x), gap(p.Y+EyeHeight, y), gap(p.Z, z)
	return dx*dx+dy*dy+dz*dz <= buildReach*buildReach
}

// Spawn chooses the central meadow or a nearby column to avoid stacking new
// arrivals on each other. Even if the terrain has been edited, the top of a
// column always has room for the player's body.
func (w *World) Spawn(occupied []Pose) Pose {
	const x, z = SizeX / 2, SizeZ/2 + 4
	at := func(dx, dz int) Pose {
		for y := SizeY - 1; y >= 0; y-- {
			if w.Block(x+dx, y, z+dz) != Air {
				return Pose{X: float64(x+dx) + 0.5, Y: float64(y + 1), Z: float64(z+dz) + 0.5, Pitch: -0.14}
			}
		}
		return Pose{X: float64(x+dx) + 0.5, Y: 1, Z: float64(z+dz) + 0.5, Pitch: -0.14}
	}
	clear := func(p Pose) bool {
		for _, other := range occupied {
			if math.Abs(p.X-other.X) < 2*BodyRadius && math.Abs(p.Z-other.Z) < 2*BodyRadius && math.Abs(p.Y-other.Y) < BodyHeight {
				return false
			}
		}
		return true
	}
	for _, offset := range [...][2]int{{0, 0}, {2, -3}, {-2, -3}, {0, -5}, {3, 0}, {-3, 0}} {
		if p := at(offset[0], offset[1]); clear(p) {
			return p
		}
	}
	for r := 1; r <= 8; r++ {
		for d := -r; d <= r; d++ {
			for _, offset := range [...][2]int{{d, -r}, {d, r}, {-r, d}, {r, d}} {
				if p := at(offset[0], offset[1]); clear(p) {
					return p
				}
			}
		}
	}
	return at(0, 0)
}
