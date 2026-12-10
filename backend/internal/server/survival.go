package server

import (
	"log"
	"math"
	"time"

	"havanagila/backend/internal/protocol"
	"havanagila/backend/internal/survival"
	"havanagila/backend/internal/world"
)

const safeFall = 3.0

type fallTracker struct {
	active bool
	peak   float64
}

// Use validated feet positions and world support, never a client damage event.
func (f *fallTracker) advance(grid *world.World, from, to world.Pose) uint32 {
	if !f.active && grid.HasSupport(from) && grid.HasSupport(to) && math.Abs(from.Y-to.Y) < 1e-5 {
		return 0
	}
	if !f.active {
		f.active, f.peak = true, from.Y
	}
	f.peak = max(f.peak, to.Y)
	if !grid.HasSupport(to) {
		return 0
	}
	damage := max(0, math.Ceil(f.peak-to.Y-safeFall-1e-5))
	*f = fallTracker{}
	return uint32(damage)
}

func (p *peer) survivalState() *protocol.SurvivalState {
	slots := make([]*protocol.BlockStack, survival.SlotCount)
	for i, s := range p.state.Hotbar {
		slots[i] = &protocol.BlockStack{Block: s.Block, Count: s.Count}
	}
	return &protocol.SurvivalState{Hp: p.state.HP, Slots: slots}
}

func (p *peer) sendSurvival() {
	p.offer(encode(&protocol.ServerPacket{Body: &protocol.ServerPacket_Survival{Survival: p.survivalState()}}))
}

func (s *Server) savePlayer(p *peer, next survival.State) bool {
	if err := s.store.Save(p.nickname, next); err != nil {
		log.Printf("save survival state for %s: %v", p.nickname, err)
		p.notice("player_save_failed")
		return false
	}
	p.state = next
	p.sendSurvival()
	return true
}

func (s *Server) land(p *peer, from, to world.Pose) bool {
	fall := p.fall
	if damage := fall.advance(s.world, from, to); damage != 0 {
		next := p.state
		next.HP -= min(next.HP, damage)
		if !s.savePlayer(p, next) {
			return false
		}
		if next.HP == 0 {
			p.stopMining()
		}
	}
	p.fall = fall
	return true
}

func (s *Server) respawn(p *peer, now time.Time) {
	if !p.respawns.take(now) {
		p.notice("rate_limited")
		return
	}
	if p.state.HP == 0 {
		next := p.state
		next.HP = survival.MaxHP
		if !s.savePlayer(p, next) {
			return
		}
	} else if p.fall.active || !s.world.HasSupport(p.pose) {
		p.notice("respawn_airborne")
		return
	}
	p.stopMining()
	p.pose = s.spawn(p)
	p.fall = fallTracker{}
	p.travel = newTravelBudget()
	p.relocate()
	s.publishRoster(s.roster(), nil)
}

type miningAttempt struct {
	id             uint32
	edit           world.Edit
	ready, expires time.Time
}

func miningDuration(block uint32) time.Duration {
	switch byte(block) {
	case world.Leaves:
		return 350 * time.Millisecond
	case world.Log, world.Planks:
		return 850 * time.Millisecond
	case world.Stone:
		return 1200 * time.Millisecond
	default:
		return 600 * time.Millisecond
	}
}

func (p *peer) miningProgress(attempt, duration uint32) {
	p.offer(encode(&protocol.ServerPacket{Body: &protocol.ServerPacket_Mining{Mining: &protocol.MiningProgress{
		Attempt: attempt, DurationMs: duration,
	}}}))
}

func (p *peer) stopMining() {
	if id := p.mining.id; id != 0 {
		p.mining = miningAttempt{}
		p.miningProgress(id, 0)
	}
}

func (s *Server) canContinueMining(p *peer) bool {
	e := p.mining.edit
	return s.world.CheckEdit(e) == nil && s.world.AimsAt(p.pose, e.X, e.Y, e.Z)
}

func (s *Server) mine(p *peer, request *protocol.MineBlock, now time.Time) {
	id := request.GetAttempt()
	if id == 0 {
		return
	}
	switch request.GetPhase() {
	case protocol.MineBlock_START:
		p.stopMining()
		if !s.startMining(p, request, now) {
			p.miningProgress(id, 0)
		}
	case protocol.MineBlock_CANCEL:
		if id == p.mining.id {
			p.stopMining()
		}
	case protocol.MineBlock_FINISH:
		if id != p.mining.id {
			return
		}
		attempt := p.mining
		defer p.stopMining()
		if now.Before(attempt.ready) {
			p.notice("mine_not_ready")
			return
		}
		if p.state.HP == 0 || now.After(attempt.expires) || !s.canContinueMining(p) {
			return
		}
		next := p.state
		if !next.Hotbar.Collect(attempt.edit.Expected) {
			p.notice("hotbar_full")
			return
		}
		s.commitEdit(p, attempt.edit, next, now)
	}
}

func (s *Server) startMining(p *peer, request *protocol.MineBlock, now time.Time) bool {
	if p.state.HP == 0 {
		p.notice("player_dead")
		return false
	}
	if !p.edits.take(now) {
		p.notice("rate_limited")
		return false
	}
	e := world.Edit{X: request.X, Y: request.Y, Z: request.Z, Block: uint32(world.Air), Expected: request.Expected}
	if !s.checkEdit(p, e) {
		return false
	}
	if !s.world.AimsAt(p.pose, e.X, e.Y, e.Z) {
		p.notice("mine_target")
		return false
	}
	if !p.state.Hotbar.CanCollect(e.Expected) {
		p.notice("hotbar_full")
		return false
	}
	duration := miningDuration(e.Expected)
	// Everyone has the permanent tool. Only START can choose its duration.
	if request.Crowbar {
		duration /= 2
	}
	ready := now.Add(duration)
	p.mining = miningAttempt{id: request.Attempt, edit: e, ready: ready, expires: ready.Add(6 * time.Second)}
	p.miningProgress(request.Attempt, uint32(duration.Milliseconds()))
	return true
}

func (s *Server) edit(p *peer, block *protocol.EditBlock, now time.Time) {
	e := world.Edit{X: block.GetX(), Y: block.GetY(), Z: block.GetZ(), Block: block.GetBlock(), Expected: block.GetExpected()}
	if !s.checkEdit(p, e) {
		return
	}
	if e.Block == uint32(world.Air) {
		p.notice("mine_required")
		return
	}
	if e.Expected != uint32(world.Air) {
		p.notice("edit_conflict")
		return
	}
	for _, other := range s.players {
		if other.pose.IntersectsBlock(e.X, e.Y, e.Z) {
			p.notice("edit_occupied")
			return
		}
	}
	next := p.state
	if !next.Hotbar.Spend(block.GetSlot(), e.Block) {
		p.notice("edit_inventory")
		return
	}
	s.commitEdit(p, e, next, now)
}

func (s *Server) commitEdit(p *peer, edit world.Edit, next survival.State, now time.Time) {
	if !s.edits.take(now) {
		p.notice("rate_limited")
		return
	}
	revision, committed, err := s.store.Apply(p.nickname, next, edit)
	if err != nil {
		log.Printf("save survival edit: %v", err)
	}
	if !committed {
		p.notice("world_save_failed")
		return
	}
	p.state = next
	s.broadcast(encode(&protocol.ServerPacket{Body: &protocol.ServerPacket_BlockChanged{BlockChanged: &protocol.BlockChanged{
		X: edit.X, Y: edit.Y, Z: edit.Z, Block: edit.Block, Revision: revision,
	}}}), nil)
	p.sendSurvival()
	for _, other := range s.players {
		if other.mining.id != 0 && !s.canContinueMining(other) {
			other.stopMining()
		}
	}
}
