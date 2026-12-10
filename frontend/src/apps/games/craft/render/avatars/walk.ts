import { Block } from '../../blocks';
import type { VoxelWorld } from '../../world';

interface WalkSample {
  id: number;
  nickname: string;
  x: number;
  y: number;
  z: number;
}

interface Walk {
  nickname: string;
  x: number;
  y: number;
  z: number;
  at: number;
  frame: number;
  resumeAt: number;
  strength: number;
  stride: number;
  armA: number;
  armB: number;
  rateA: number;
  rateB: number;
}

const TURN = 2 * Math.PI;
const STRIDE = TURN / 2.3; // One left/right cycle per 2.3 blocks of travel.
const MIN_SPEED = 0.12;
const FULL_SPEED = 3.8;
const MAX_SAMPLE_GAP = 200;
const SNAP_COOLDOWN = 120; // Let a suspicious position change finish interpolating.
const CONTACT = 0.01;
// Same footprint as the local player, with a small tolerance for voxel edges.
const FOOTPRINT = 0.30 - 1e-5;

function onGround(world: VoxelWorld, x: number, y: number, z: number): boolean {
  const layer = Math.round(y);
  if (Math.abs(y - layer) > CONTACT) return false;
  const left = Math.floor(x - FOOTPRINT), right = Math.floor(x + FOOTPRINT);
  const front = Math.floor(z - FOOTPRINT), back = Math.floor(z + FOOTPRINT);
  const below = layer - 1;
  return world.get(left, below, front) !== Block.Air ||
    (right !== left && world.get(right, below, front) !== Block.Air) ||
    (back !== front && (world.get(left, below, back) !== Block.Air ||
      (right !== left && world.get(right, below, back) !== Block.Air)));
}

function seededUnit(id: number, salt: number): number {
  let hash = Math.imul(id ^ salt, 0x45d9f3b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0x1_0000_0000;
}

export function createAvatarWalk() {
  const tracks = new Map<number, Walk>();
  let world: VoxelWorld | null = null;
  let frame = 0;
  let now = 0;
  let seen = 0;

  return {
    beginFrame(nextWorld: VoxelWorld, time: number): void {
      if (world !== nextWorld) tracks.clear();
      world = nextWorld;
      now = time;
      frame += 1;
      seen = 0;
    },
    observe({ id, nickname, x, y, z }: WalkSample): Walk {
      let track = tracks.get(id);
      if (track?.frame !== frame) seen += 1;
      if (!track || track.nickname !== nickname) {
        const side = id & 1;
        // Separate rate bands keep the arms from falling into a synchronized loop.
        track = { nickname, x, y, z, at: now, frame, resumeAt: 0, strength: 0, stride: side * Math.PI,
          armA: TURN * seededUnit(id, 0x32f5a2d3), armB: TURN * seededUnit(id, 0x7415275b),
          rateA: 1.25 + 0.8 * side + 0.4 * seededUnit(id, 0x21650a25),
          rateB: 2.05 - 0.8 * side + 0.4 * seededUnit(id, 0x5e32c6d1) };
        tracks.set(id, track);
        return track;
      }
      track.frame = frame;
      const elapsed = now - track.at;
      if (elapsed === 0) return track;
      const dx = x - track.x, dy = Math.abs(y - track.y), dz = z - track.z;
      track.x = x;
      track.y = y;
      track.z = z;
      track.at = now;
      if (elapsed < 0 || elapsed > MAX_SAMPLE_GAP) {
        track.strength = track.resumeAt = 0;
        return track;
      }

      // Network poses are already interpolated. A fast jump in position is not a stride.
      // Allow headroom over 4.6 blocks/s for unevenly spaced network updates.
      const seconds = elapsed / 1000;
      const distance = Math.hypot(dx, dz);
      if (distance > Math.min(1.35, 9 * seconds + 0.012) || dy > 24 * seconds + 0.06) {
        track.strength = 0;
        track.resumeAt = now + SNAP_COOLDOWN;
        return track;
      }
      let target = 0;
      const speed = distance / seconds;
      if (world && now >= track.resumeAt && speed > MIN_SPEED && dy <= CONTACT && onGround(world, x, y, z)) {
        target = Math.min(1, (speed - MIN_SPEED) / (FULL_SPEED - MIN_SPEED));
        track.stride = (track.stride + distance * STRIDE) % TURN;
        track.armA = (track.armA + distance * track.rateA) % TURN;
        track.armB = (track.armB + distance * track.rateB) % TURN;
      }
      // Freeze the cadence as soon as travel stops, then ease back to the rest pose.
      if (target !== track.strength) {
        const rate = target > track.strength ? 16 : 20;
        track.strength += (target - track.strength) * -Math.expm1(-rate * seconds);
        if (target === 0 && track.strength < 0.01) track.strength = 0;
      }
      return track;
    },
    endFrame(): void {
      if (tracks.size === seen) return;
      for (const [id, track] of tracks) if (track.frame !== frame) tracks.delete(id);
    },
    clear(): void {
      tracks.clear();
      world = null;
    },
  };
}

const REST_ROTATIONS = new Float32Array([1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0]);

function rotation(out: Float32Array, offset: number, angle: number): void {
  out[offset] = Math.cos(angle);
  out[offset + 1] = Math.sin(angle);
}

export function writeWalkRotations({ stride, armA, armB, strength }: Walk, reducedMotion: boolean, out: Float32Array): void {
  if (strength === 0) {
    out.set(REST_ROTATIONS);
    return;
  }
  const step = Math.sin(stride);
  // Each vec4 stores pitch (cos, sin) and roll (cos, sin). Legs mirror one pitch.
  rotation(out, 0, 0.53 * step * strength);
  out[2] = out[3] = 0;
  if (reducedMotion) {
    rotation(out, 4, -0.18 * step * strength);
    rotation(out, 8, 0.18 * step * strength);
    out[6] = out[10] = 1;
    out[7] = out[11] = 0;
    return;
  }
  // Seeded, independent waves mix a little counter-swing with forward/back
  // sweeps and outward fans. The travel phase, not random frames, drives them.
  rotation(out, 4, (-0.28 * step + 0.59 * Math.sin(armA) + 0.16 * Math.sin(2 * armA + 1.1)) * strength);
  rotation(out, 8, (0.28 * step + 0.59 * Math.sin(armB) + 0.16 * Math.sin(2 * armB - 0.9)) * strength);
  rotation(out, 6, (0.34 + 0.29 * Math.sin(armA + 1.85)) * strength);
  rotation(out, 10, -(0.34 + 0.29 * Math.sin(armB - 1.35)) * strength);
}
