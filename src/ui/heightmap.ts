// Heightmap import: any greyscale image (PNG/JPG) → normalised heights.
// Canvas decoding gives 8 bits per channel; 16-bit PNG and GeoTIFF DEM decoding
// come with the world-builder milestone.
export async function decodeHeightmap(file: File, res = 257): Promise<{ heights: Float32Array; res: number; name: string }> {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = res; c.height = res;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  // centre-crop to square
  const side = Math.min(bmp.width, bmp.height);
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, res, res);
  const px = ctx.getImageData(0, 0, res, res).data;
  const heights = new Float32Array(res * res);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < res * res; i++) {
    const v = 0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2];
    heights[i] = v; if (v < lo) lo = v; if (v > hi) hi = v;
  }
  const span = Math.max(hi - lo, 1e-6);
  for (let i = 0; i < heights.length; i++) heights[i] = (heights[i] - lo) / span;
  // light 3x3 blur to soften 8-bit terracing
  const out = new Float32Array(heights.length);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
    let s = 0, n = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const x = i + di, y = j + dj;
      if (x < 0 || y < 0 || x >= res || y >= res) continue;
      s += heights[y * res + x]; n++;
    }
    out[j * res + i] = s / n;
  }
  return { heights: out, res, name: file.name };
}
