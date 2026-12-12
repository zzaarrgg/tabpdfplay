/**
 * How much to enlarge a system crop before sending it to Claude.
 *
 * At screenshot resolution (string spacing ~13.5 px) the beams in the rhythm row are only
 * 1-2 px thick and Claude miscounts them in dense groups. Doubling such crops fixed that in
 * testing (sample 1, bar 5) and was also faster. Crops are scaled by a whole number so
 * nearest-neighbour upscaling keeps every line evenly thick, aiming for ~27 px string
 * spacing, and kept under a width limit so they aren't simply shrunk back by the API.
 */
export const TARGET_SPACING = 27;
export const MAX_SCALED_WIDTH = 2000;

export function parseScale(spacing: number, width: number): number {
  let scale = Math.min(3, Math.max(1, Math.round(TARGET_SPACING / spacing)));
  while (scale > 1 && width * scale > MAX_SCALED_WIDTH) scale--;
  return scale;
}

/** Nearest-neighbour upscale of RGBA pixels by a whole-number factor. */
export function upscale(
  src: { width: number; height: number; data: Uint8Array | Uint8ClampedArray },
  factor: number,
): { width: number; height: number; data: Uint8Array } {
  const width = src.width * factor;
  const height = src.height * factor;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcRow = Math.floor(y / factor) * src.width;
    for (let x = 0; x < width; x++) {
      const s = (srcRow + Math.floor(x / factor)) * 4;
      data.set(src.data.subarray(s, s + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}
