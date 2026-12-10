import { DASH_PHYSICS as P, getLevel } from './levels';
import type { DashLevelId, DashObstacle } from './levels';

export type DashRunState = 'ready' | 'playing' | 'paused' | 'dead' | 'won';

export interface DashPlayer {
  x: number;
  y: number;
  width: number;
  height: number;
  vy: number;
  grounded: boolean;
  angle: number;
}

export interface DashSnapshot {
  state: DashRunState;
  level: DashLevelId;
  elapsed: number;
  progress: number;
  player: DashPlayer;
  obstacles: DashObstacle[];
  distance: number;
  length: number;
  duration: number;
  jumps: number;
}

export interface DashModelOptions {
  level?: string;
}

export interface DashModel {
  start(): DashSnapshot;
  pause(): DashSnapshot;
  resume(): DashSnapshot;
  reset(id?: string): DashSnapshot;
  jump(): boolean;
  advance(dt: number): DashSnapshot;
  advanceTo(seconds: number): DashSnapshot;
  getState(): DashSnapshot;
}

// Pure deterministic model. advance is bounded to .25s and subdivided to <=1/240s.
// jump() is an edge, not a held input. Guides contain seconds from the audio start.
// Snapshots are detached copies; neither level geometry nor model state is exposed.
export function createDashModel(options: DashModelOptions | string = {}): DashModel {
  let level = getLevel(typeof options === 'string' ? options : options.level);
  let state: DashRunState;
  let elapsed: number;
  let player: DashPlayer;
  let jumps: number;

  function reset(id: string = level.id): DashSnapshot {
    level = getLevel(id);
    state = 'ready';
    elapsed = 0;
    jumps = 0;
    player = { x: P.playerX, y: P.ground - P.size, width: P.size, height: P.size,
      vy: 0, grounded: true, angle: 0 };
    return getState();
  }

  function jump(): boolean {
    if (state !== 'playing' || !player.grounded) return false;
    player.vy = -P.jumpSpeed;
    player.grounded = false;
    jumps++;
    return true;
  }

  function spikeHit(obstacle: Readonly<DashObstacle>, distance: number): boolean {
    // Triangle/AABB intersection, inset cube by 3px for a forgiving visible edge.
    const left = player.x + 3;
    const right = player.x + player.width - 3;
    const top = player.y + 3;
    const bottom = player.y + player.height - 3;
    const x = obstacle.x - distance;
    const overlapLeft = Math.max(left, x + 2);
    const overlapRight = Math.min(right, x + obstacle.width - 2);
    if (overlapLeft >= overlapRight || top >= P.ground || bottom <= obstacle.y + 2) return false;
    const nearest = Math.max(overlapLeft, Math.min(x + obstacle.width / 2, overlapRight));
    const surface = P.ground - obstacle.height * (1 - Math.abs(nearest - (x + obstacle.width / 2)) / (obstacle.width / 2));
    return bottom > surface + 2;
  }

  function step(dt: number): void {
    const oldBottom = player.y + player.height;
    elapsed = Math.min(level.duration, elapsed + dt);
    const distance = elapsed * P.speed;
    if (!player.grounded) {
      player.y += player.vy * dt + 0.5 * P.gravity * dt * dt;
      player.vy += P.gravity * dt;
      player.angle += Math.PI * 3 * dt;
    }
    let support = false;
    for (const obstacle of level.obstacles) {
      const x = obstacle.x - distance;
      if (x > player.x + player.width + 2 || x + obstacle.width < player.x - 2) continue;
      if (obstacle.type === 'spike') {
        if (spikeHit(obstacle, distance)) { state = 'dead'; return; }
        continue;
      }
      const horizontal = player.x + player.width > x + 0.5 && player.x < x + obstacle.width - 0.5;
      if (!horizontal) continue;
      const bottom = player.y + player.height;
      if (player.vy >= 0 && oldBottom <= obstacle.y + 0.6 && bottom >= obstacle.y) {
        player.y = obstacle.y - player.height;
        player.vy = 0;
        player.angle = 0;
        player.grounded = true;
        support = true;
      } else if (bottom > obstacle.y + 0.6 && player.y < obstacle.y + obstacle.height &&
          player.x + player.width - 2 > x && player.x + 2 < x + obstacle.width) {
        state = 'dead';
        return;
      } else if (Math.abs(bottom - obstacle.y) < 0.7 && player.grounded) support = true;
    }
    if (player.y + player.height >= P.ground) {
      player.y = P.ground - player.height;
      player.vy = 0;
      player.grounded = true;
      player.angle = 0;
    } else if (player.grounded && !support) player.grounded = false;
    if (elapsed >= level.duration - 1e-8) {
      elapsed = level.duration;
      state = 'won';
    }
  }

  function advance(dt: number): DashSnapshot {
    if (state !== 'playing' || !Number.isFinite(dt) || dt <= 0) return getState();
    let remaining = Math.min(P.maxFrame, dt);
    while (remaining > 1e-10 && state === 'playing') {
      const amount = Math.min(P.step, remaining);
      step(amount);
      remaining -= amount;
    }
    return getState();
  }

  function getState(): DashSnapshot {
    return {
      state,
      level: level.id,
      elapsed,
      progress: Math.min(100, elapsed / level.duration * 100),
      player: { ...player },
      obstacles: level.obstacles.map(obstacle => ({ ...obstacle })),
      distance: elapsed * P.speed,
      length: level.length,
      duration: level.duration,
      jumps,
    };
  }

  reset();
  return Object.freeze({
    start() { if (state === 'ready') state = 'playing'; return getState(); },
    pause() { if (state === 'playing') state = 'paused'; return getState(); },
    resume() { if (state === 'paused') state = 'playing'; return getState(); },
    reset,
    jump,
    advance,
    advanceTo(seconds: number) { return advance(seconds - elapsed); },
    getState,
  });
}
