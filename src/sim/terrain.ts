// Heightfield terrain. Pure data + sampling; the renderer builds its mesh from the
// same grid and triangulation, so what you see is exactly what the drones hit.
import { Noise } from './noise';
import { Rng } from './rng';
import { clamp, smoothstep } from './math';

export type TerrainKind = 'mountains' | 'dunes' | 'coastline' | 'valley' | 'urban' | 'imported';

export interface TerrainSpec {
  kind: TerrainKind;
  seed: number;
  /** Side length of the square map in metres. */
  size: number;
  /** Vertices per side. */
  res: number;
  /** For kind 'imported': normalised heights (0..1), row-major, `importRes` per side. */
  imported?: { heights: Float32Array; res: number; minM: number; maxM: number };
}

export class Terrain {
  readonly size: number;
  readonly res: number;
  readonly cell: number;
  readonly half: number;
  readonly heights: Float32Array;
  readonly seaLevel: number | null;
  readonly kind: TerrainKind;
  min = Infinity;
  max = -Infinity;

  constructor(spec: TerrainSpec) {
    this.size = spec.size;
    this.res = spec.res;
    this.cell = spec.size / (spec.res - 1);
    this.half = spec.size / 2;
    this.kind = spec.kind;
    this.heights = new Float32Array(spec.res * spec.res);
    this.seaLevel = spec.kind === 'coastline' ? 0 : null;
    generate(this, spec);
    for (const h of this.heights) { if (h < this.min) this.min = h; if (h > this.max) this.max = h; }
  }

  /** World x (east) of grid column i. */
  gx(i: number) { return -this.half + i * this.cell; }
  /** World y (north) of grid row j. */
  gy(j: number) { return -this.half + j * this.cell; }
  h(i: number, j: number) { return this.heights[j * this.res + i]; }

  inside(x: number, y: number, margin = 0) {
    return Math.abs(x) <= this.half - margin && Math.abs(y) <= this.half - margin;
  }

  /**
   * Height at (x, y), interpolated over the same two triangles per cell the renderer
   * draws: diagonal from (i+1, j) to (i, j+1).
   */
  heightAt(x: number, y: number): number {
    const fx0 = clamp((x + this.half) / this.cell, 0, this.res - 1.0001);
    const fy0 = clamp((y + this.half) / this.cell, 0, this.res - 1.0001);
    const i = Math.floor(fx0), j = Math.floor(fy0);
    const fx = fx0 - i, fy = fy0 - j;
    const r = this.res, H = this.heights;
    const h00 = H[j * r + i], h10 = H[j * r + i + 1], h01 = H[(j + 1) * r + i], h11 = H[(j + 1) * r + i + 1];
    if (fx + fy <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fy;
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fy);
  }

  /** Surface gradient (dh/dx, dh/dy) by central difference. */
  gradientAt(x: number, y: number): [number, number] {
    const e = this.cell * 0.75;
    return [
      (this.heightAt(x + e, y) - this.heightAt(x - e, y)) / (2 * e),
      (this.heightAt(x, y + e) - this.heightAt(x, y - e)) / (2 * e),
    ];
  }

  /** Effective ground: terrain, or the sea surface where there is one. */
  groundAt(x: number, y: number) {
    const h = this.heightAt(x, y);
    return this.seaLevel !== null && h < this.seaLevel ? this.seaLevel : h;
  }
}

function generate(t: Terrain, spec: TerrainSpec) {
  const n = new Noise(spec.seed);
  const n2 = new Noise(spec.seed ^ 0x5bd1e995);
  const rng = new Rng(spec.seed ^ 0x1234567);
  const S = t.size;
  const res = t.res;
  const H = t.heights;

  const each = (f: (x: number, y: number, u: number, v: number) => number) => {
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
      const x = t.gx(i), y = t.gy(j);
      H[j * res + i] = f(x, y, x / S + 0.5, y / S + 0.5);
    }
  };

  switch (spec.kind) {
    case 'mountains': {
      const k = 2.1 / S;
      each((x, y) => {
        const ridge = n.ridged2(x * k, y * k, 5);
        const base = n2.fbm2(x * k * 0.6, y * k * 0.6, 4) * 0.5 + 0.5;
        return 40 + ridge * 360 * (0.45 + base * 0.75) + base * 60;
      });
      break;
    }
    case 'dunes': {
      const ang = rng.range(0, Math.PI);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const k = 1 / S;
      each((x, y) => {
        const along = x * ca + y * sa, across = -x * sa + y * ca;
        const warp = n.fbm2(x * k * 2, y * k * 2, 3) * 140;
        const phase = (along + warp) / 170;
        const f = phase - Math.floor(phase);
        // asymmetric profile: long windward slope, steep slip face
        const profile = f < 0.78 ? Math.pow(f / 0.78, 1.4) : 1 - smoothstep(0.78, 1, f);
        const crestMod = 0.55 + 0.45 * n2.fbm2(across * k * 3, along * k * 1.5, 3);
        return 25 + profile * 38 * crestMod + n.fbm2(x * k * 6, y * k * 6, 3) * 5 + n2.fbm2(x * k * 1.2, y * k * 1.2, 2) * 18;
      });
      break;
    }
    case 'coastline': {
      const ang = rng.range(0, Math.PI * 2);
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const k = 1 / S;
      each((x, y) => {
        const d = (x * ca + y * sa) / S; // -0.5..0.5 across the map, sea on negative side
        const shoreWarp = n.fbm2(x * k * 2.5, y * k * 2.5, 5) * 0.22;
        const s = d + shoreWarp + 0.08;
        const land = smoothstep(-0.02, 0.35, s);
        const hills = (n2.fbm2(x * k * 3, y * k * 3, 5) * 0.5 + 0.5) * 210 * land;
        const cliff = smoothstep(-0.005, 0.02, s) * 28;
        const seabed = -40 * smoothstep(0, -0.3, s);
        return s < 0 ? seabed - 2 : cliff + hills + 1;
      });
      break;
    }
    case 'valley': {
      const k = 1 / S;
      const vertical = rng.next() < 0.5;
      const phase0 = rng.range(0, Math.PI * 2);
      each((x, y) => {
        const a = vertical ? x : y, b = vertical ? y : x;
        const meander = Math.sin(b / S * 5.2 + phase0) * S * 0.08 + n.fbm2(b * k * 2, 0.5, 3) * S * 0.12;
        const dx = Math.abs(a - meander) / S; // 0 at valley centre
        const walls = smoothstep(0.05, 0.42, dx);
        const ridges = (n2.ridged2(x * k * 3, y * k * 3, 5)) * 260;
        const floor = 30 + n.fbm2(x * k * 5, y * k * 5, 3) * 6 + b / S * 30;
        return floor + walls * (180 + ridges * walls);
      });
      break;
    }
    case 'urban': {
      const k = 1 / S;
      each((x, y) => {
        const hill = Math.exp(-((x - S * 0.32) ** 2 + (y + S * 0.3) ** 2) / (2 * (S * 0.16) ** 2)) * 90;
        return 12 + n.fbm2(x * k * 1.5, y * k * 1.5, 3) * 10 + hill;
      });
      // Flatten city blocks into terraces so buildings sit on level pads.
      const block = 120;
      for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
        const x = t.gx(i), y = t.gy(j);
        if (Math.abs(x) < S * 0.3 && Math.abs(y) < S * 0.3) {
          const bx = Math.floor(x / block), by = Math.floor(y / block);
          const cx = (bx + 0.5) * block, cy = (by + 0.5) * block;
          const target = 12 + n.fbm2(cx * k * 1.5, cy * k * 1.5, 3) * 10;
          const idx = j * res + i;
          H[idx] = H[idx] * 0.25 + target * 0.75;
        }
      }
      break;
    }
    case 'imported': {
      const im = spec.imported!;
      const ir = im.res;
      each((_x, _y, u, v) => {
        // image row 0 is the north edge
        const fx = u * (ir - 1), fy = (1 - v) * (ir - 1);
        const i0 = Math.floor(clamp(fx, 0, ir - 1.0001)), j0 = Math.floor(clamp(fy, 0, ir - 1.0001));
        const ax = fx - i0, ay = fy - j0;
        const a = im.heights[j0 * ir + i0], b = im.heights[j0 * ir + i0 + 1];
        const c = im.heights[(j0 + 1) * ir + i0], d = im.heights[(j0 + 1) * ir + i0 + 1];
        const hNorm = (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
        return im.minM + hNorm * (im.maxM - im.minM);
      });
      break;
    }
  }
}
