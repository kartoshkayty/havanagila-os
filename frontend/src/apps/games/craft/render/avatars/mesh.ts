export type SkinLayout = 'classic' | 'slim' | 'legacy';

export const AVATAR_HEIGHT = 1.8;
const PIXEL = AVATAR_HEIGHT / 32;
export const NECK_HEIGHT = 24 * PIXEL;
export const SHOULDER_HEIGHT = 22 * PIXEL;
export const HIP_HEIGHT = 12 * PIXEL;
export const SHOULDER_X: Record<SkinLayout, number> = { classic: 6 * PIXEL, slim: 5.5 * PIXEL, legacy: 6 * PIXEL };
export const VERTEX_FLOATS = 8;

export const AvatarPart = { Torso: 0, Head: 1, PositiveArm: 2, NegativeArm: 3, PositiveLeg: 4, NegativeLeg: 5 } as const;
type AvatarPart = (typeof AvatarPart)[keyof typeof AvatarPart];
type Point = readonly [number, number, number];
type Quad = readonly [Point, Point, Point, Point];
type AtlasPosition = readonly [number, number];

function createMesh(layout: SkinLayout): number[] {
  const vertices: number[] = [];
  const textureHeight = layout === 'legacy' ? 32 : 64;
  const arm = layout === 'slim' ? 3 : 4;

  function quad(points: Quad, u: number, v: number, width: number, height: number, shade: number,
    part: AvatarPart, overlay: boolean, mirror: boolean, flipWinding = false): void {
    // Inset a fraction of a texel to avoid sampling across islands at the seams.
    const near = (u + 0.01) / 64;
    const far = (u + width - 0.01) / 64;
    const left = mirror ? far : near;
    const right = mirror ? near : far;
    const top = (v + 0.01) / textureHeight;
    const bottom = (v + height - 0.01) / textureHeight;
    const order = flipWinding ? [0, 1, 2, 0, 2, 3] as const : [0, 3, 2, 0, 2, 1] as const;
    for (const corner of order) {
      const [x, y, z] = points[corner];
      vertices.push(x * PIXEL, y * PIXEL, z * PIXEL, corner === 0 || corner === 3 ? left : right,
        corner < 2 ? top : bottom, shade, part, Number(overlay));
    }
  }

  function box(part: AvatarPart, min: Point, size: Point, [u, v]: AtlasPosition, inflate = 0, mirror = false): void {
    const [w, h, d] = size;
    const x0 = min[0] - inflate, x1 = min[0] + w + inflate;
    const y0 = min[1] - inflate, y1 = min[1] + h + inflate;
    const z0 = min[2] - inflate, z1 = min[2] + d + inflate;
    const overlay = inflate > 0;
    // Atlas order around each cuboid: right (+X), front (-Z), left (-X), back (+Z).
    // A legacy left limb uses the right limb's pixels reflected through X.
    quad([[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]],
      mirror ? u + d + w : u, v + d, d, h, 0.87, part, overlay, mirror);
    quad([[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]],
      u + d, v + d, w, h, 0.98, part, overlay, mirror);
    quad([[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]],
      mirror ? u : u + d + w, v + d, d, h, 0.81, part, overlay, mirror);
    quad([[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]],
      u + 2 * d + w, v + d, w, h, 0.86, part, overlay, mirror);
    quad([[x1, y1, z1], [x0, y1, z1], [x0, y1, z0], [x1, y1, z0]],
      u + d, v, w, d, 1, part, overlay, mirror);
    quad([[x1, y0, z1], [x0, y0, z1], [x0, y0, z0], [x1, y0, z0]],
      u + d + w, v, w, d, 0.72, part, overlay, mirror, true);
  }

  const { Head, Torso, PositiveArm, NegativeArm, PositiveLeg, NegativeLeg } = AvatarPart;
  box(Head, [-4, 24, -4], [8, 8, 8], [0, 0]);
  box(Torso, [-4, 12, -2], [8, 12, 4], [16, 16]);
  box(PositiveArm, [4, 12, -2], [arm, 12, 4], [40, 16]);
  box(PositiveLeg, [0, 0, -2], [4, 12, 4], [0, 16]);
  if (layout === 'legacy') {
    // The 64×32 format has no second limb or clothing islands. Omit its hat
    // layer because old PNGs sometimes filled that unused island with opaque color.
    box(NegativeArm, [-4 - arm, 12, -2], [arm, 12, 4], [40, 16], 0, true);
    box(NegativeLeg, [-4, 0, -2], [4, 12, 4], [0, 16], 0, true);
    return vertices;
  }
  box(NegativeArm, [-4 - arm, 12, -2], [arm, 12, 4], [32, 48]);
  box(NegativeLeg, [-4, 0, -2], [4, 12, 4], [16, 48]);

  box(Head, [-4, 24, -4], [8, 8, 8], [32, 0], 0.5);
  box(Torso, [-4, 12, -2], [8, 12, 4], [16, 32], 0.25);
  box(PositiveArm, [4, 12, -2], [arm, 12, 4], [40, 32], 0.25);
  box(PositiveLeg, [0, 0, -2], [4, 12, 4], [0, 32], 0.25);
  box(NegativeArm, [-4 - arm, 12, -2], [arm, 12, 4], [48, 48], 0.25);
  box(NegativeLeg, [-4, 0, -2], [4, 12, 4], [0, 48], 0.25);
  return vertices;
}

export function avatarMeshes() {
  const classic = createMesh('classic');
  const slim = createMesh('slim');
  const legacy = createMesh('legacy');
  return {
    data: new Float32Array([...classic, ...slim, ...legacy]),
    ranges: {
      classic: { first: 0, count: classic.length / VERTEX_FLOATS },
      slim: { first: classic.length / VERTEX_FLOATS, count: slim.length / VERTEX_FLOATS },
      legacy: { first: (classic.length + slim.length) / VERTEX_FLOATS, count: legacy.length / VERTEX_FLOATS },
    },
  };
}
