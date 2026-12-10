import type { Camera } from '../player';
import { WORLD_HEIGHT } from '../world';

export const FOG_START = 17;
export const FOG_END = 44;
const NEAR = 0.045;
const FAR = FOG_END + 6;
export const PANORAMA_THRESHOLD = 180;
export const PANORAMA_SECTORS = [-1, 0, 1] as const;
const panoramaHalfFov = 110 * Math.PI / 360;
export const PANORAMA_REFERENCE_TAN = Math.tan(panoramaHalfFov);
const maxPerspectiveFov = 179.5; // A single projection has an infinite image plane at exactly 180°.
const overscan = 1.015; // Sample away from the render-target borders at a sector seam.

type Vec = readonly [number, number, number];
type Plane = readonly [x: number, y: number, z: number, offset: number];

export interface ViewBasis {
  readonly eye: Vec;
  readonly forward: Vec;
  readonly right: Vec;
  readonly up: Vec;
}

export function viewLens(fov: number, aspect: number) {
  const halfFov = fov * Math.PI / 360;
  if (fov <= PANORAMA_THRESHOLD) {
    const tanX = Math.tan(Math.min(fov, maxPerspectiveFov) * Math.PI / 360);
    return { kind: 'perspective' as const, tanX, tanY: tanX / aspect };
  }

  // The panorama uses its own less distorted lens, not the singular tangent
  // at the perspective limit. The requested azimuth is exact at both edges.
  const extraAngle = halfFov - panoramaHalfFov;
  const sectorAngle = 2 * halfFov / PANORAMA_SECTORS.length;
  const verticalSlope = (PANORAMA_REFERENCE_TAN + extraAngle) / aspect;
  return {
    kind: 'panorama' as const, extraAngle, sectorAngle, verticalSlope,
    tanX: Math.tan(sectorAngle / 2) * overscan,
    tanY: verticalSlope / Math.cos(sectorAngle / 2) * overscan,
  };
}

function dot(a: Vec, b: Vec): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function scale(v: Vec, amount: number): Vec {
  return [v[0] * amount, v[1] * amount, v[2] * amount];
}

function sidePlane(forward: Vec, axis: Vec, tan: number, sign: number, eye: Vec): Plane {
  const normal: Vec = [forward[0] * tan + axis[0] * sign, forward[1] * tan + axis[1] * sign, forward[2] * tan + axis[2] * sign];
  return [normal[0], normal[1], normal[2], -dot(normal, eye)];
}

export function viewBasis(camera: Camera): ViewBasis {
  const sinYaw = Math.sin(camera.yaw);
  const cosYaw = Math.cos(camera.yaw);
  const sinPitch = Math.sin(camera.pitch);
  const cosPitch = Math.cos(camera.pitch);
  const eye: Vec = [camera.x, camera.y, camera.z];
  const forward: Vec = [sinYaw * cosPitch, sinPitch, -cosYaw * cosPitch];
  const right: Vec = [cosYaw, 0, sinYaw];
  const up: Vec = [-sinYaw * sinPitch, cosPitch, cosYaw * sinPitch];
  return { eye, forward, right, up };
}

export function turnView(basis: ViewBasis, angle: number): ViewBasis {
  if (angle === 0) return basis;
  const { eye, forward: f, right: r, up } = basis;
  const c = Math.cos(angle), s = Math.sin(angle);
  return { eye, up, forward: [f[0] * c + r[0] * s, f[1] * c + r[1] * s, f[2] * c + r[2] * s],
    right: [r[0] * c - f[0] * s, r[1] * c - f[1] * s, r[2] * c - f[2] * s] };
}

export function updateView(matrix: Float32Array, { eye, forward, right, up }: ViewBasis, tanX: number, tanY: number) {
  const clipX = scale(right, 1 / tanX);
  const clipY = scale(up, 1 / tanY);
  const clipZ = scale(forward, (FAR + NEAR) / (FAR - NEAR));
  // Column-major projection × view; the center ray is exactly `forward`.
  matrix.set([
    clipX[0], clipY[0], clipZ[0], forward[0],
    clipX[1], clipY[1], clipZ[1], forward[1],
    clipX[2], clipY[2], clipZ[2], forward[2],
    -dot(clipX, eye), -dot(clipY, eye), -dot(clipZ, eye) - 2 * FAR * NEAR / (FAR - NEAR), -dot(forward, eye),
  ]);

  const planes: readonly Plane[] = [
    sidePlane(forward, right, tanX, 1, eye),
    sidePlane(forward, right, tanX, -1, eye),
    sidePlane(forward, up, tanY, 1, eye),
    sidePlane(forward, up, tanY, -1, eye),
    [forward[0], forward[1], forward[2], -dot(forward, eye) - NEAR],
  ];

  function isChunkVisible(x: number, z: number, size: number): boolean {
    const dx = Math.max(0, x - eye[0], eye[0] - x - size);
    const dz = Math.max(0, z - eye[2], eye[2] - z - size);
    if (dx * dx + dz * dz > FOG_END * FOG_END) return false;
    const half = size / 2;
    for (const [nx, ny, nz, offset] of planes) {
      // Maximum signed distance of the chunk box to the inward-facing plane.
      if (nx * (x + half) + nz * (z + half) + offset +
          (Math.abs(nx) + Math.abs(nz)) * half + Math.max(0, ny * WORLD_HEIGHT) < 0) return false;
    }
    return true;
  }

  return { eye, forward, skyRight: scale(right, tanX), skyUp: scale(up, tanY), isChunkVisible };
}
