import { Block } from '../blocks';
import { WORLD_HEIGHT, WORLD_SIZE } from '../world';
import type { VoxelWorld } from '../world';
import { TILE_SIZE, tileForFace } from './materials';

export const CHUNK_SIZE = 8;
const CHUNKS_ACROSS = Math.ceil(WORLD_SIZE / CHUNK_SIZE);
export const BYTES_PER_VERTEX = 6;
const MAX_FACES = CHUNK_SIZE * CHUNK_SIZE * WORLD_HEIGHT * 6;

type Vec = readonly [number, number, number];
interface Face {
  readonly normal: Vec;
  readonly origin: Vec;
  readonly right: Vec;
  readonly down: Vec;
  readonly light: number;
}

// Counterclockwise from outside. Texture rows always run down the vertical sides.
export const FACES = [
  { normal: [0, 1, 0], origin: [0, 1, 1], right: [1, 0, 0], down: [0, 0, -1], light: 255 },
  { normal: [0, -1, 0], origin: [0, 0, 0], right: [1, 0, 0], down: [0, 0, 1], light: 133 },
  { normal: [1, 0, 0], origin: [1, 1, 0], right: [0, 0, 1], down: [0, -1, 0], light: 183 },
  { normal: [-1, 0, 0], origin: [0, 1, 1], right: [0, 0, -1], down: [0, -1, 0], light: 221 },
  { normal: [0, 0, 1], origin: [1, 1, 1], right: [-1, 0, 0], down: [0, -1, 0], light: 190 },
  { normal: [0, 0, -1], origin: [0, 1, 0], right: [1, 0, 0], down: [0, -1, 0], light: 212 },
] as const satisfies readonly Face[];
export const FACE_CORNERS = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
export const FACE_TRIANGLES = [0, 1, 2, 0, 2, 3] as const;

export function quadIndices(): Uint16Array<ArrayBuffer> {
  // Even the loose bound of six faces per voxel is only 49,152 indexed vertices.
  const indices = new Uint16Array(MAX_FACES * FACE_TRIANGLES.length);
  for (let face = 0; face < MAX_FACES; face++) {
    let offset = face * FACE_TRIANGLES.length;
    for (const corner of FACE_TRIANGLES) indices[offset++] = face * FACE_CORNERS.length + corner;
  }
  return indices;
}

function cornerLight(world: VoxelWorld, face: Face, x: number, y: number, z: number, u: number, v: number): number {
  const [rx, ry, rz] = face.right;
  const [dx, dy, dz] = face.down;
  const sideU = u * 2 - 1;
  const sideV = v * 2 - 1;
  const ux = rx * sideU, uy = ry * sideU, uz = rz * sideU;
  const vx = dx * sideV, vy = dy * sideV, vz = dz * sideV;
  const a = world.get(x + ux, y + uy, z + uz) === Block.Air ? 0 : 1;
  const b = world.get(x + vx, y + vy, z + vz) === Block.Air ? 0 : 1;
  const c = a && b ? 1 : world.get(x + ux + vx, y + uy + vy, z + uz + vz) === Block.Air ? 0 : 1;
  return Math.round(face.light * (1 - (a + b + c) * 0.075));
}

function meshChunk(world: VoxelWorld, x0: number, z0: number, data: Uint8Array): number {
  let offset = 0;
  const x1 = Math.min(WORLD_SIZE, x0 + CHUNK_SIZE);
  const z1 = Math.min(WORLD_SIZE, z0 + CHUNK_SIZE);
  for (let y = 0; y < WORLD_HEIGHT; y++) {
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) {
        const block = world.get(x, y, z);
        if (block === Block.Air) continue;
        const variation = (Math.imul(x, 79) ^ Math.imul(z, 157) ^ Math.imul(y, 109)) >>> 2;
        for (const face of FACES) {
          const [nx, ny, nz] = face.normal;
          if (world.get(x + nx, y + ny, z + nz) !== Block.Air) continue;
          const [ox, oy, oz] = face.origin;
          const [rx, ry, rz] = face.right;
          const [dx, dy, dz] = face.down;
          const tile = tileForFace(block, ny);
          const flip = variation & tile.variation;
          for (const [u, v] of FACE_CORNERS) {
            data[offset++] = x + ox + rx * u + dx * v;
            data[offset++] = y + oy + ry * u + dy * v;
            data[offset++] = z + oz + rz * u + dz * v;
            data[offset++] = tile.u + (u ^ (flip & 1)) * TILE_SIZE;
            data[offset++] = tile.v + (v ^ (flip >> 1)) * TILE_SIZE;
            data[offset++] = cornerLight(world, face, x + nx, y + ny, z + nz, u, v);
          }
        }
      }
    }
  }
  return offset;
}

interface Chunk {
  readonly x: number;
  readonly z: number;
  dirty: boolean;
  buffer: WebGLBuffer | null;
  count: number;
}

export function createChunkCache(gl: WebGLRenderingContext) {
  const scratch = new Uint8Array(MAX_FACES * FACE_CORNERS.length * BYTES_PER_VERTEX);
  const chunks: Chunk[] = [];
  for (let z = 0; z < CHUNKS_ACROSS; z++) {
    for (let x = 0; x < CHUNKS_ACROSS; x++) {
      chunks.push({ x: x * CHUNK_SIZE, z: z * CHUNK_SIZE, dirty: true, buffer: null, count: 0 });
    }
  }

  function reset(): void {
    for (const chunk of chunks) {
      if (chunk.buffer) gl.deleteBuffer(chunk.buffer);
      chunk.buffer = null;
      chunk.count = 0;
      chunk.dirty = true;
    }
  }

  function invalidate(x: number, z: number): void {
    if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= WORLD_SIZE || z >= WORLD_SIZE) return;
    // A one-block halo covers exposed faces and corner shading, even at chunk corners.
    const minX = Math.max(0, Math.floor((x - 1) / CHUNK_SIZE));
    const minZ = Math.max(0, Math.floor((z - 1) / CHUNK_SIZE));
    const maxX = Math.min(CHUNKS_ACROSS - 1, Math.floor((x + 1) / CHUNK_SIZE));
    const maxZ = Math.min(CHUNKS_ACROSS - 1, Math.floor((z + 1) / CHUNK_SIZE));
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cx = minX; cx <= maxX; cx++) {
        const chunk = chunks[cz * CHUNKS_ACROSS + cx];
        if (chunk) chunk.dirty = true;
      }
    }
  }

  function rebuild(chunk: Chunk, world: VoxelWorld): void {
    const bytes = meshChunk(world, chunk.x, chunk.z, scratch);
    if (bytes > 0) {
      chunk.buffer ??= gl.createBuffer();
      if (!chunk.buffer) throw new Error('Havana Craft could not allocate a WebGL chunk buffer.');
      gl.bindBuffer(gl.ARRAY_BUFFER, chunk.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, scratch.subarray(0, bytes), gl.STATIC_DRAW);
    }
    chunk.count = bytes / (BYTES_PER_VERTEX * FACE_CORNERS.length) * FACE_TRIANGLES.length;
    chunk.dirty = false;
  }

  function draw(world: VoxelWorld, isVisible: (x: number, z: number, size: number) => boolean): void {
    for (const chunk of chunks) {
      if (!isVisible(chunk.x, chunk.z, CHUNK_SIZE)) continue;
      if (chunk.dirty) rebuild(chunk, world);
      if (!chunk.buffer || chunk.count === 0) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, chunk.buffer);
      gl.vertexAttribPointer(0, 3, gl.UNSIGNED_BYTE, false, BYTES_PER_VERTEX, 0);
      gl.vertexAttribPointer(1, 2, gl.UNSIGNED_BYTE, false, BYTES_PER_VERTEX, 3);
      gl.vertexAttribPointer(2, 1, gl.UNSIGNED_BYTE, true, BYTES_PER_VERTEX, 5);
      gl.drawElements(gl.TRIANGLES, chunk.count, gl.UNSIGNED_SHORT, 0);
    }
  }

  return { draw, reset, invalidate };
}
