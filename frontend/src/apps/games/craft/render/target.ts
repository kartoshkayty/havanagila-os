import { FACE_CORNERS, FACE_TRIANGLES, FACES } from './mesh';
import { TILE_SIZE } from './materials';

const WIRE_PAD = 0.004;
const CRACK_PAD = 0.003;
const SEGMENTS = [
  [0, 1], [1, 3], [3, 2], [2, 0],
  [4, 5], [5, 7], [7, 6], [6, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
] as const;

// Each frame keeps the existing cracks and grows the next branches, on the
// same texel grid as the terrain. Geometry keeps the edges pixel-sharp.
const CRACK_STAGES = [
  [[7, 8], [8, 8], [8, 7], [8, 6], [7, 9], [6, 9]],
  [[8, 5], [7, 5], [7, 4], [6, 4], [9, 8], [10, 8], [10, 9], [6, 10]],
  [[6, 3], [6, 2], [5, 2], [5, 1], [11, 9], [11, 10], [12, 10], [6, 11], [5, 11]],
  [[4, 1], [4, 0], [9, 6], [10, 6], [10, 5], [11, 5], [12, 11], [13, 11], [5, 12], [4, 12]],
  [[11, 4], [12, 4], [12, 3], [13, 3], [14, 11], [14, 12], [15, 12], [4, 13], [4, 14], [3, 14]],
  [[13, 2], [14, 2], [15, 2], [6, 5], [5, 5], [5, 6], [4, 6], [3, 6], [3, 7], [2, 7], [1, 7], [0, 7], [3, 15]],
] as const;
const CRACK_PIXELS = CRACK_STAGES.flat(1);
let accumulated = 0;
const CRACK_COUNTS = CRACK_STAGES.map(stage => accumulated += stage.length * FACE_TRIANGLES.length);

export const TARGET_WIRE_VERTICES = SEGMENTS.length * 2;
export const TARGET_CRACK_VERTICES = CRACK_PIXELS.length * FACE_TRIANGLES.length;

export function crackVertexCount(progress: number): number {
  if (!Number.isFinite(progress) || progress <= 0) return 0;
  const stage = Math.ceil(Math.min(1, progress) * CRACK_COUNTS.length) - 1;
  return CRACK_COUNTS[stage] ?? 0;
}

function padded(value: number): number {
  return value === 0 ? -WIRE_PAD : 1 + WIRE_PAD;
}

export function targetVertices(): Float32Array<ArrayBuffer> {
  const vertices: number[] = [];
  for (const pair of SEGMENTS) {
    for (const corner of pair) {
      vertices.push(padded(corner & 1), padded((corner >> 1) & 1), padded(corner >> 2));
    }
  }
  for (const { origin: [ox, oy, oz], right: [rx, ry, rz], down: [dx, dy, dz], normal: [nx, ny, nz] } of FACES) {
    for (const [x, y] of CRACK_PIXELS) {
      for (const index of FACE_TRIANGLES) {
        const [u, v] = FACE_CORNERS[index];
        const s = (x + u) / TILE_SIZE;
        const t = (y + v) / TILE_SIZE;
        vertices.push(ox + rx * s + dx * t + nx * CRACK_PAD, oy + ry * s + dy * t + ny * CRACK_PAD,
          oz + rz * s + dz * t + nz * CRACK_PAD);
      }
    }
  }
  return new Float32Array(vertices);
}
