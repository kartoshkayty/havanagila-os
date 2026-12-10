package world

import "math"

// AimsAt traverses voxel faces from the eyes of a validated pose. Like the
// client ray, it ignores cells touched only at an edge. Unlike the client it
// allows the usual reach margin for prediction and float32 poses.
func (w *World) AimsAt(p Pose, x, y, z uint32) bool {
	cosPitch := math.Cos(p.Pitch)
	position := [3]float64{p.X, p.Y + EyeHeight, p.Z}
	direction := [3]float64{math.Sin(p.Yaw) * cosPitch, math.Sin(p.Pitch), -math.Cos(p.Yaw) * cosPitch}
	var coord, steps [3]int
	var next, interval [3]float64
	for axis, from := range position {
		coord[axis] = cell(from)
		d := direction[axis]
		switch {
		case d > 0:
			steps[axis] = 1
			next[axis] = (float64(coord[axis]+1) - from) / d
		case d < 0:
			steps[axis] = -1
			if from == float64(coord[axis]) {
				coord[axis]--
			}
			next[axis] = (float64(coord[axis]) - from) / d
		default:
			next[axis] = math.Inf(1)
		}
		interval[axis] = math.Abs(1 / d)
	}
	want := [3]int{int(x), int(y), int(z)}
	for {
		if w.Block(coord[0], coord[1], coord[2]) != Air {
			return coord == want
		}
		distance := min(next[0], next[1], next[2])
		if distance > buildReach {
			return false
		}
		for axis, crossing := range next {
			if crossing <= distance+1e-12 {
				coord[axis] += steps[axis]
				next[axis] += interval[axis]
			}
		}
	}
}
