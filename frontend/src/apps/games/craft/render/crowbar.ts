export const CROWBAR_STRIDE = 9; // Position, normal, color.
export const CROWBAR_VIEW_TAN = 0.55;
const viewDepth = 1.4;

type Vec = readonly [number, number, number];
type Section = readonly [x: number, y: number, halfWidth: number, halfDepth: number, color: Vec];

const steel: Vec = [0.60, 0.64, 0.65];
const darkSteel: Vec = [0.39, 0.42, 0.43];
const paint: Vec = [0.70, 0.21, 0.15];
const sections: readonly Section[] = [
  [0.018, -0.31, 0.025, 0.010, darkSteel],
  [0.014, -0.294, 0.034, 0.014, steel],
  [0.004, -0.251, 0.035, 0.019, steel],
  [0, -0.194, 0.027, 0.026, paint],
  [0, 0.351, 0.027, 0.026, paint],
  [-0.004, 0.413, 0.027, 0.026, paint],
  [-0.027, 0.463, 0.028, 0.026, paint],
  [-0.068, 0.496, 0.029, 0.025, paint],
  [-0.119, 0.504, 0.028, 0.024, paint],
  [-0.165, 0.483, 0.027, 0.023, paint],
  [-0.194, 0.441, 0.028, 0.022, paint],
  [-0.202, 0.392, 0.029, 0.019, steel],
  [-0.19, 0.350, 0.036, 0.013, steel],
  [-0.178, 0.333, 0.032, 0.009, steel],
];
const sides = 8;

// Sweep a beveled metal bar around the hook, with outward normals and closed ends.
export function crowbarVertices(): Float32Array<ArrayBuffer> {
  const data: number[] = [];
  const rings = sections.map(([x, y, halfWidth, halfDepth], i) => {
    const before = sections[Math.max(0, i - 1)]!, after = sections[Math.min(sections.length - 1, i + 1)]!;
    const dx = after[0] - before[0], dy = after[1] - before[1];
    const width = halfWidth / Math.hypot(dx, dy);
    return Array.from({ length: sides }, (_, j): Vec => {
      const angle = (j + 0.5) * 2 * Math.PI / sides;
      const side = Math.cos(angle) * width;
      return [x + dy * side, y - dx * side, Math.sin(angle) * halfDepth];
    });
  });

  function triangle(a: Vec, b: Vec, c: Vec, color: Vec): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    for (const vertex of [a, b, c]) data.push(...vertex, nx / length, ny / length, nz / length, ...color);
  }

  const last = rings.length - 1;
  const [bottomX, bottomY] = sections[0]!, [tipX, tipY] = sections[last]!;
  for (let j = 0; j < sides; j++) {
    const next = (j + 1) % sides;
    triangle([bottomX, bottomY, 0], rings[0]![j]!, rings[0]![next]!, steel);
    for (let i = 0; i < last; i++) {
      const below = rings[i]!, above = rings[i + 1]!, color = sections[i]![4];
      triangle(below[j]!, above[j]!, above[next]!, color);
      triangle(below[j]!, above[next]!, below[next]!, color);
    }
    triangle([tipX, tipY, 0], rings[last]![next]!, rings[last]![j]!, steel);
  }
  return new Float32Array(data);
}

export function crowbarPose(rotation: Float32Array, aspect: number, swingMs: number | null) {
  const phase = swingMs === null ? 0 : (Math.max(0, swingMs) % 360) / 360;
  const t = phase < 0.38 ? phase / 0.38 : (1 - phase) / 0.62;
  const swing = t * t * (3 - 2 * t);
  const x = -0.23 - 0.89 * swing, y = 0.38 - 0.91 * swing, z = 0.22 + 0.38 * swing;
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  // Column-major Rz × Ry × Rx, also used to turn the surface normals.
  rotation.set([
    cz * cy, sz * cy, -sy,
    cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx,
    cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx,
  ]);
  const size = Math.min(1, aspect / 0.9);
  return [
    CROWBAR_VIEW_TAN * viewDepth * aspect * (0.72 - 0.24 * swing),
    CROWBAR_VIEW_TAN * viewDepth * (-0.79 + 0.17 * swing),
    -viewDepth - 0.14 * swing,
    size,
  ] as const;
}
