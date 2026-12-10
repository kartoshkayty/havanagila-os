// Original Havana Craft art: a copper-capped explorer with a coral scarf.
// Draw into the same skin islands as the regular 64×64 model.
export function fallbackPixels(): Uint8Array {
  const pixels = new Uint8Array(64 * 64 * 4);
  type Color = readonly [number, number, number];
  const hair = [89, 56, 52] as const;
  const cap = [164, 90, 56] as const;
  const band = [244, 172, 96] as const;
  const skin = [207, 152, 109] as const;
  const cheek = [190, 121, 86] as const;
  const ink = [49, 38, 50] as const;
  const scarf = [224, 107, 90] as const;
  const shadow = [140, 62, 68] as const;
  const jacket = [68, 131, 127] as const;
  const pants = [48, 84, 91] as const;
  const boots = [50, 54, 66] as const;

  function fill(x: number, y: number, width: number, height: number, [r, g, b]: Color): void {
    for (let dy = 0; dy < height; dy += 1) {
      for (let dx = 0; dx < width; dx += 1) {
        const i = ((y + dy) * 64 + x + dx) * 4;
        pixels[i] = r;
        pixels[i + 1] = g;
        pixels[i + 2] = b;
        pixels[i + 3] = 255;
      }
    }
  }

  function box(x: number, y: number, w: number, h: number, d: number, color: Color): void {
    fill(x + d, y, 2 * w, d, color);
    fill(x, y + d, 2 * (w + d), h, color);
  }

  box(0, 0, 8, 8, 8, hair);
  fill(8, 0, 8, 8, cap);
  fill(0, 8, 32, 2, cap);
  fill(0, 10, 32, 1, band);
  fill(8, 11, 8, 5, skin);
  fill(7, 12, 1, 3, cheek);
  fill(16, 12, 1, 3, cheek);
  fill(10, 11, 1, 2, ink);
  fill(13, 11, 1, 2, ink);
  fill(11, 14, 2, 1, cheek);
  fill(8, 15, 8, 1, scarf);

  box(16, 16, 8, 12, 4, jacket);
  fill(16, 20, 24, 2, scarf);
  fill(22, 22, 4, 1, shadow);
  fill(24, 22, 2, 4, scarf);
  fill(26, 25, 1, 2, band);
  fill(21, 28, 2, 1, band);
  fill(16, 30, 24, 2, pants);

  for (const [x, y] of [[40, 16], [32, 48]] as const) {
    box(x, y, 4, 12, 4, jacket);
    fill(x, y + 11, 16, 2, pants);
    fill(x, y + 13, 16, 3, skin);
    fill(x + 8, y, 4, 4, skin);
  }
  for (const [x, y] of [[0, 16], [16, 48]] as const) {
    box(x, y, 4, 12, 4, pants);
    fill(x, y + 12, 16, 4, boots);
    fill(x + 8, y, 4, 4, boots);
    fill(x + 4, y + 14, 4, 1, cap);
  }
  return pixels;
}
