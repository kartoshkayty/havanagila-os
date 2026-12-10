import { clamp } from '../../../shared/math';

export const JUMP_CONSTANTS = Object.freeze({
  width: 420,
  height: 560,
  playerWidth: 52,
  playerHeight: 72,
  gravity: 1500,
  bounce: 570,
  speed: 280,
  acceleration: 1900,
  step: 1 / 120,
  spawnY: 500,
  cameraLine: 210,
  maxPlatforms: 28,
});

export type JumpRunState = 'ready' | 'playing' | 'paused' | 'gameover';

export interface JumpPlayer {
  x: number;
  y: number;
  vx: number;
  vy: number;
  width: number;
  height: number;
}

export interface JumpPlatform {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  kind: 'blue' | 'green';
}

export interface JumpSnapshot {
  state: JumpRunState;
  score: number;
  best: number;
  player: JumpPlayer;
  cameraY: number;
  platforms: JumpPlatform[];
  jumps: number;
}

export interface JumpModelOptions {
  seed?: number;
  best?: number;
}

export interface JumpModel {
  start(): void;
  pause(): void;
  resume(): void;
  step(seconds: number, direction?: number): void;
  getState(): JumpSnapshot;
}

const C = JUMP_CONSTANTS;

// Coordinates are world-space pixels, +y downward. No DOM, clock, or storage here.
export function createJumpModel(options: JumpModelOptions = {}): JumpModel {
  const initialSeed = (Number(options.seed) >>> 0) || 0xB1B12026;
  let state: JumpRunState = 'ready';
  let best = Math.max(0, Math.floor(Number(options.best) || 0));
  let seed: number;
  let player: JumpPlayer;
  let platforms: JumpPlatform[];
  let cameraY: number;
  let score: number;
  let jumps: number;
  let accumulator: number;
  let nextId: number;
  let highestFoot: number;

  function random(): number {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  }

  function generate(): void {
    let last = platforms[platforms.length - 1];
    while (last && last.y > cameraY - C.height) {
      const id = nextId++;
      const width = id < 4 ? 116 : 100 + Math.floor(random() * 17);
      // Max rise 82 < v²/(2g) = 108.3. Max center shift 82; never a blind leap.
      const gap = id < 4 ? 72 : 70 + Math.floor(random() * 13);
      const previousCenter = last.x + last.width / 2;
      const center = id === 1 ? 210 : id === 2 ? 252 : id === 3 ? 194 :
        clamp(previousCenter + (random() * 2 - 1) * 82, 65, C.width - 65);
      last = { id, x: center - width / 2, y: last.y - gap, width, height: 12,
        kind: id % 3 === 0 ? 'blue' : 'green' };
      platforms.push(last);
    }
    platforms = platforms.filter(platform => platform.y < cameraY + C.height + 100).slice(-C.maxPlatforms);
  }

  function reset(): void {
    seed = initialSeed;
    cameraY = 0;
    score = 0;
    jumps = 0;
    accumulator = 0;
    nextId = 1;
    highestFoot = C.spawnY;
    player = {
      x: (C.width - C.playerWidth) / 2,
      y: C.spawnY - C.playerHeight,
      vx: 0,
      vy: 0,
      width: C.playerWidth,
      height: C.playerHeight,
    };
    platforms = [{ id: 0, x: 135, y: C.spawnY, width: 150, height: 14, kind: 'blue' }];
    generate();
  }

  function start(): void {
    reset();
    state = 'playing';
    player.vy = -C.bounce;
    jumps = 1;
  }

  function pause(): void {
    if (state !== 'playing') return;
    state = 'paused';
    accumulator = 0;
  }

  function resume(): void {
    if (state !== 'paused') return;
    state = 'playing';
    accumulator = 0;
  }

  function tick(direction: number): void {
    const p = player;
    const dt = C.step;
    const oldFoot = p.y + p.height;
    const target = direction * C.speed;
    const change = C.acceleration * dt;
    p.vx += clamp(target - p.vx, -change, change);
    p.x += p.vx * dt;
    if (p.x < -p.width / 2) p.x += C.width;
    if (p.x > C.width - p.width / 2) p.x -= C.width;
    p.y += p.vy * dt + C.gravity * dt * dt / 2;
    p.vy += C.gravity * dt;
    const newFoot = p.y + p.height;
    if (p.vy > 0) {
      // Crossed tops only: no underside/side snaps. Highest crossed platform wins.
      const landed = platforms.filter(platform => oldFoot <= platform.y + 0.001 && newFoot >= platform.y &&
        [-C.width, 0, C.width].some(offset => p.x + offset + p.width - 9 > platform.x &&
          p.x + offset + 9 < platform.x + platform.width)).sort((a, b) => a.y - b.y)[0];
      if (landed) {
        p.y = landed.y - p.height;
        p.vy = -C.bounce;
        jumps++;
      }
    }
    highestFoot = Math.min(highestFoot, p.y + p.height);
    score = Math.max(score, Math.floor((C.spawnY - highestFoot) / 10));
    best = Math.max(best, score);
    const targetCamera = Math.min(cameraY, p.y - C.cameraLine);
    cameraY += (targetCamera - cameraY) * (1 - Math.exp(-12 * dt));
    generate();
    if (p.y > cameraY + C.height + 40) {
      state = 'gameover';
      accumulator = 0;
      p.vx = 0;
    }
  }

  function step(seconds: number, direction = 0): void {
    if (state !== 'playing' || !Number.isFinite(seconds) || seconds <= 0) return;
    accumulator += Math.min(seconds, 0.1);
    const axis = clamp(Number(direction) || 0, -1, 1);
    while (accumulator + 1e-10 >= C.step && state === 'playing') {
      accumulator -= C.step;
      tick(axis);
    }
  }

  function getState(): JumpSnapshot {
    return {
      state,
      score,
      best,
      player: { ...player },
      cameraY,
      platforms: platforms.map(platform => ({ ...platform })),
      jumps,
    };
  }

  reset();
  return Object.freeze({ start, pause, resume, step, getState });
}
