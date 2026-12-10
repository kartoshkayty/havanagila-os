package server

import (
	"math"
	"time"

	"havanagila/backend/internal/world"
)

// bucket meters both packet frequency and travel distance. A fixed allowance
// per sample would let the client move faster by sending more samples.
type bucket struct {
	at                   time.Time
	credits, rate, burst float64
}

func newBucket(rate, burst float64) bucket {
	return bucket{credits: burst, rate: rate, burst: burst}
}

func (b *bucket) refill(now time.Time) {
	if now.After(b.at) {
		b.credits = min(b.burst, b.credits+now.Sub(b.at).Seconds()*b.rate)
		b.at = now
	}
}

func (b *bucket) take(now time.Time) bool {
	b.refill(now)
	if b.credits < 1 {
		return false
	}
	b.credits--
	return true
}

type travelBudget struct{ horizontal, vertical bucket }

func newTravelBudget() travelBudget {
	// Match player.ts: air strafes cap at 10 blocks/s and falling at 18.
	// Keep small, time-based headroom for jitter without allowing teleports.
	return travelBudget{newBucket(11.5, 3.2), newBucket(21, 5.5)}
}

func (b *travelBudget) allow(from, to world.Pose, now time.Time) bool {
	b.horizontal.refill(now)
	b.vertical.refill(now)
	xz := math.Hypot(from.X-to.X, from.Z-to.Z)
	y := math.Abs(from.Y - to.Y)
	if xz > b.horizontal.credits || y > b.vertical.credits {
		return false
	}
	b.horizontal.credits -= xz
	b.vertical.credits -= y
	return true
}
