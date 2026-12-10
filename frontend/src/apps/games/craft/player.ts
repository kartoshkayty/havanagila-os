import { Block } from './blocks';
import { WORLD_HEIGHT, WORLD_SIZE, type VoxelWorld } from './world';

export type Vec3 = { x: number; y: number; z: number };
export interface Camera extends Vec3 { yaw: number; pitch: number; }
export interface PlayerState extends Camera { vx: number; vy: number; vz: number; grounded: boolean; }

type Axis = keyof Vec3;
type Movement = { forward: number; strafe: number; jump: boolean };

const halfWidth = 0.30;
const bodyHeight = 1.80;
const eyeHeight = 1.62;
const lowestFeet = 1;
// Leave room to stand and jump on a block at the world's build limit.
const highestFeet = WORLD_HEIGHT + 4;
// Server poses use protobuf float32; allow contact coordinates rounded on the wire.
const epsilon = 1e-5;
export const MAX_PITCH = Math.PI / 2 - 0.025;
export const WALK_SPEED = 5.2;
// Keep in sync with the server's travel budget in limits.go.
export const MAX_HORIZONTAL_SPEED = 10;
const groundAcceleration = 10;
const groundFriction = 6;
const stopSpeed = 1.4;
const airAcceleration = 12;
const airWishSpeed = 1.2;
const gravity = 24;
const jumpSpeed = 8.4;
const fallSpeed = 18;
const maxFrame = 0.125;
const maxStep = 1 / 120;

export function playerAtPose(world: VoxelWorld, { x, y, z, yaw, pitch }: Camera): PlayerState {
  const pose = { x, y, z, yaw, pitch };
  return { ...pose, vx: 0, vy: 0, vz: 0, grounded: hasSupport(world, pose) };
}

export function spawnPlayer(world: VoxelWorld): PlayerState {
  const x = 32.5;
  const z = 36.5;
  // Find the top of the central column even if the original meadow was edited.
  for (let y = WORLD_HEIGHT - 1; y > 0; y -= 1) {
    if (world.get(Math.floor(x), y, Math.floor(z)) !== Block.Air) {
      return playerAtPose(world, { x, y: y + 1, z, yaw: 0, pitch: -0.14 });
    }
  }
  return playerAtPose(world, { x, y: lowestFeet, z, yaw: 0, pitch: -0.14 });
}

export function playerCamera({ x, y, z, yaw, pitch }: PlayerState): Camera {
  return { x, y: y + eyeHeight, z, yaw, pitch };
}

export function lookDirection({ yaw, pitch }: Pick<Camera, 'yaw' | 'pitch'>): Vec3 {
  const horizontal = Math.cos(pitch);
  return { x: Math.sin(yaw) * horizontal, y: Math.sin(pitch), z: -Math.cos(yaw) * horizontal };
}

export function intersectsPlayer(player: PlayerState, x: number, y: number, z: number): boolean {
  return player.x + halfWidth > x + epsilon && player.x - halfWidth < x + 1 - epsilon
    && player.y + bodyHeight > y + epsilon && player.y < y + 1 - epsilon
    && player.z + halfWidth > z + epsilon && player.z - halfWidth < z + 1 - epsilon;
}

function playerCells(player: Vec3) {
  return {
    minX: Math.floor(player.x - halfWidth + epsilon),
    maxX: Math.floor(player.x + halfWidth - epsilon),
    minY: Math.floor(player.y + epsilon),
    maxY: Math.floor(player.y + bodyHeight - epsilon),
    minZ: Math.floor(player.z - halfWidth + epsilon),
    maxZ: Math.floor(player.z + halfWidth - epsilon),
  };
}

export function playerFits(world: VoxelWorld, player: PlayerState): boolean {
  const { x, y, z, yaw, pitch, vx, vy, vz } = player;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
    || !Number.isFinite(yaw) || !Number.isFinite(pitch) || !Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)
    || x < halfWidth - epsilon || x > WORLD_SIZE - halfWidth + epsilon
    || z < halfWidth - epsilon || z > WORLD_SIZE - halfWidth + epsilon
    || y < lowestFeet || y > highestFeet) return false;
  const { minX, maxX, minY, maxY, minZ, maxZ } = playerCells(player);
  for (let z = minZ; z <= maxZ; z += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        if (world.get(x, y, z) !== Block.Air) return false;
      }
    }
  }
  return true;
}

export function hasSupport(world: VoxelWorld, player: Vec3): boolean {
  const layer = Math.round(player.y);
  if (Math.abs(player.y - layer) > epsilon) return false;
  const { minX, maxX, minZ, maxZ } = playerCells(player);
  for (let z = minZ; z <= maxZ; z += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if (world.get(x, layer - 1, z) !== Block.Air) return true;
    }
  }
  return false;
}

function moveAxis(world: VoxelWorld, player: PlayerState, axis: Axis, distance: number): boolean {
  if (distance === 0) return false;
  const vertical = axis === 'y';
  const proposed = player[axis] + distance;
  const low = vertical ? lowestFeet : halfWidth;
  const high = vertical ? highestFeet : WORLD_SIZE - halfWidth;
  let allowed = Math.max(low, Math.min(high, proposed));
  player[axis] = allowed;

  // Each substep moves less than one voxel, so the destination AABB cannot skip a face.
  const { minX, maxX, minY, maxY, minZ, maxZ } = playerCells(player);
  const positive = distance > 0;
  const margin = vertical ? (positive ? bodyHeight : 0) : halfWidth;
  for (let z = minZ; z <= maxZ; z += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        if (world.get(x, y, z) === Block.Air) continue;
        const cell = axis === 'x' ? x : axis === 'y' ? y : z;
        allowed = positive ? Math.min(allowed, cell - margin) : Math.max(allowed, cell + 1 + margin);
      }
    }
  }
  player[axis] = allowed;
  return allowed !== proposed;
}

function friction(player: PlayerState, step: number): void {
  const speed = Math.hypot(player.vx, player.vz);
  if (speed === 0) return;
  const scale = Math.max(0, 1 - Math.max(speed, stopSpeed) * groundFriction * step / speed);
  player.vx *= scale;
  player.vz *= scale;
}

function accelerate(player: PlayerState, dirX: number, dirZ: number, wishSpeed: number, grounded: boolean, step: number): void {
  // Cap only the component along the wish direction, like Source. A strafe
  // can add a perpendicular component without discarding existing momentum.
  const limit = grounded ? wishSpeed : Math.min(wishSpeed, airWishSpeed);
  const remaining = limit - player.vx * dirX - player.vz * dirZ;
  if (remaining <= 0) return;
  const delta = Math.min(remaining, (grounded ? groundAcceleration : airAcceleration) * wishSpeed * step);
  player.vx += delta * dirX;
  player.vz += delta * dirZ;
  const speed = Math.hypot(player.vx, player.vz);
  if (speed > MAX_HORIZONTAL_SPEED) {
    player.vx *= MAX_HORIZONTAL_SPEED / speed;
    player.vz *= MAX_HORIZONTAL_SPEED / speed;
  }
}

// Return the precise contact pose even when a held jump leaves the ground
// again in the same frame. The server needs that sample for fall damage.
export function stepPlayer(world: VoxelWorld, player: PlayerState, seconds: number, input: Movement): Camera | null {
  if (!Number.isFinite(seconds) || seconds <= 0 || !playerFits(world, player)) return null;
  const dt = Math.min(seconds, maxFrame);
  const steps = Math.ceil(dt / maxStep);
  const step = dt / steps;
  const forward = Number.isFinite(input.forward) ? Math.min(1, Math.max(-1, input.forward)) : 0;
  const strafe = Number.isFinite(input.strafe) ? Math.min(1, Math.max(-1, input.strafe)) : 0;
  const magnitude = Math.hypot(forward, strafe);
  const sin = Math.sin(player.yaw);
  const cos = Math.cos(player.yaw);
  const dirX = magnitude ? (sin * forward + cos * strafe) / magnitude : 0;
  const dirZ = magnitude ? (-cos * forward + sin * strafe) / magnitude : 0;
  const wishSpeed = Math.min(1, magnitude) * WALK_SPEED;
  let landing: Camera | null = null;
  for (let i = 0; i < steps; i += 1) {
    const supported = player.vy <= 0 && hasSupport(world, player);
    const jumping = supported && input.jump;
    const grounded = supported && !jumping;
    // An immediate hop bypasses ground friction and keeps its takeoff speed.
    if (jumping) player.vy = jumpSpeed;
    if (grounded) friction(player, step);
    if (wishSpeed) accelerate(player, dirX, dirZ, wishSpeed, grounded, step);
    if (moveAxis(world, player, 'x', player.vx * step)) player.vx = 0;
    if (moveAxis(world, player, 'z', player.vz * step)) player.vz = 0;
    player.vy = Math.max(-fallSpeed, Math.min(jumpSpeed, player.vy) - gravity * step);
    if (moveAxis(world, player, 'y', player.vy * step)) player.vy = 0;
    player.grounded = player.vy <= 0 && hasSupport(world, player);
    if (!supported && player.grounded) {
      const { x, y, z, yaw, pitch } = player;
      landing = { x, y, z, yaw, pitch };
    }
  }
  return landing;
}
