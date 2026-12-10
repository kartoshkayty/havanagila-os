import { Block } from './blocks';
import type { Vec3 } from './player';
import { inWorld, WORLD_HEIGHT, WORLD_SIZE, type VoxelWorld } from './world';

export type VoxelHit = { x: number; y: number; z: number; normal: Vec3; block: Block; distance: number };

type Axis = keyof Vec3;
const defaultReach = 6;
const axes = ['x', 'y', 'z'] as const;
const limits = { x: WORLD_SIZE, y: WORLD_HEIGHT, z: WORLD_SIZE };

function worldEntry(origin: Vec3, direction: Vec3, reach: number): { point: Vec3; distance: number } | null {
  // Skip the empty space outside the map, including for very long requested reaches.
  const near = { x: -Infinity, y: -Infinity, z: -Infinity };
  let exit = reach;
  for (const axis of axes) {
    const o = origin[axis];
    const d = direction[axis];
    const limit = limits[axis];
    if (d === 0) {
      if (o < 0 || o >= limit) return null;
      continue;
    }
    const a = -o / d;
    const b = (limit - o) / d;
    near[axis] = Math.min(a, b);
    exit = Math.min(exit, Math.max(a, b));
  }
  const distance = Math.max(0, near.x, near.y, near.z);
  if (distance > exit) return null;
  if (distance === 0) return { point: origin, distance };

  const point: Vec3 = { x: 0, y: 0, z: 0 };
  for (const axis of axes) {
    const d = direction[axis];
    const limit = limits[axis];
    // Snap entry faces to their exact coordinates to eliminate rounding drift.
    point[axis] = near[axis] === distance ? (d > 0 ? 0 : limit)
      : Math.max(0, Math.min(limit, origin[axis] + distance * d));
  }
  return { point, distance };
}

function firstCell(origin: number, step: number): number {
  const cell = Math.floor(origin) || 0;
  // On a face, start in the cell the ray enters instead of the one behind it.
  return step < 0 && origin === cell ? cell - 1 : cell;
}

function nextFace(origin: number, velocity: number, step: number, cell: number): number {
  return step === 0 ? Infinity : (cell + (step > 0 ? 1 : 0) - origin) / velocity;
}

export function traceVoxels(world: VoxelWorld, origin: Vec3, direction: Vec3, reach = defaultReach): VoxelHit | null {
  if (!Number.isFinite(reach) || reach < 0 || !Number.isFinite(origin.x)
    || !Number.isFinite(origin.y) || !Number.isFinite(origin.z)) return null;
  const scale = Math.max(Math.abs(direction.x), Math.abs(direction.y), Math.abs(direction.z));
  if (!Number.isFinite(scale) || scale === 0) return null;
  const scaled = { x: direction.x / scale, y: direction.y / scale, z: direction.z / scale };
  const length = Math.hypot(scaled.x, scaled.y, scaled.z);
  const dx = scaled.x / length;
  const dy = scaled.y / length;
  const dz = scaled.z / length;
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  const sz = Math.sign(dz);

  const entry = worldEntry(origin, { x: dx, y: dy, z: dz }, reach);
  if (!entry) return null;
  const { point, distance: entryDistance } = entry;
  let x = firstCell(point.x, sx);
  let y = firstCell(point.y, sy);
  let z = firstCell(point.z, sz);
  let tx = nextFace(point.x, dx, sx, x);
  let ty = nextFace(point.y, dy, sy, y);
  let tz = nextFace(point.z, dz, sz, z);
  let enteredBy: Axis | null = sx !== 0 && Number.isInteger(point.x) ? 'x'
    : sy !== 0 && Number.isInteger(point.y) ? 'y'
    : sz !== 0 && Number.isInteger(point.z) ? 'z' : null;
  let distance = 0;

  while (inWorld(x, y, z)) {
    const block = world.get(x, y, z);
    if (block !== Block.Air) {
      const normal = { x: enteredBy === 'x' ? -sx : 0, y: enteredBy === 'y' ? -sy : 0, z: enteredBy === 'z' ? -sz : 0 };
      return { x, y, z, normal, block, distance: entryDistance + distance };
    }
    distance = Math.min(tx, ty, tz);
    if (distance > reach - entryDistance) return null;

    // Equal crossing times enter the diagonal cell: do not select cells merely grazed
    // at an edge/corner. Pick x, then y, then z for the reported face on a tie.
    const tolerance = distance * (2 * Number.EPSILON);
    const crossX = tx - distance <= tolerance;
    const crossY = ty - distance <= tolerance;
    const crossZ = tz - distance <= tolerance;
    enteredBy = crossX ? 'x' : crossY ? 'y' : 'z';
    if (crossX) { x += sx; tx = nextFace(point.x, dx, sx, x); }
    if (crossY) { y += sy; ty = nextFace(point.y, dy, sy, y); }
    if (crossZ) { z += sz; tz = nextFace(point.z, dz, sz, z); }
  }
  return null;
}
