// World = terrain + obstacles + weather. Obstacles carry simple collision volumes.
import { Rng } from './rng';
import { Terrain, type TerrainSpec } from './terrain';
import { WindField, type WeatherSpec, defaultWeather } from './weather';

export type ObstacleKind = 'building' | 'tower' | 'tree';

export interface Obstacle {
  id: number;
  kind: ObstacleKind;
  x: number; y: number;
  /** Ground elevation at the base. */
  base: number;
  /** Height above base. */
  h: number;
  /** Box half-extents (buildings) — for towers/trees only `r` is used. */
  hw: number; hd: number;
  /** Rotation about up, radians (buildings). */
  rot: number;
  /** Collision radius for towers/trees. */
  r: number;
}

export interface WorldSpec {
  terrain: TerrainSpec;
  weather: WeatherSpec;
  /** 0..1 multiplier on auto-placed obstacles. */
  obstacleDensity: number;
}

export function defaultWorldSpec(kind: TerrainSpec['kind'] = 'mountains', seed = 7): WorldSpec {
  return {
    terrain: { kind, seed, size: 2400, res: 161 },
    weather: defaultWeather(),
    obstacleDensity: 1,
  };
}

/** Uniform grid over obstacles for fast proximity queries. */
class ObstacleGrid {
  private cells = new Map<number, Obstacle[]>();
  constructor(private cellSize: number, private half: number) {}
  private key(cx: number, cy: number) { return cy * 4096 + cx; }
  private cellOf(v: number) { return Math.floor((v + this.half) / this.cellSize); }
  insert(o: Obstacle) {
    const ext = Math.max(o.hw, o.hd, o.r) + 2;
    for (let cy = this.cellOf(o.y - ext); cy <= this.cellOf(o.y + ext); cy++)
      for (let cx = this.cellOf(o.x - ext); cx <= this.cellOf(o.x + ext); cx++) {
        const k = this.key(cx, cy);
        let arr = this.cells.get(k);
        if (!arr) { arr = []; this.cells.set(k, arr); }
        arr.push(o);
      }
  }
  at(x: number, y: number): Obstacle[] | undefined {
    return this.cells.get(this.key(this.cellOf(x), this.cellOf(y)));
  }
}

export class World {
  readonly terrain: Terrain;
  readonly obstacles: Obstacle[];
  wind: WindField;
  private grid: ObstacleGrid;

  constructor(readonly spec: WorldSpec) {
    this.terrain = new Terrain(spec.terrain);
    this.obstacles = placeObstacles(this.terrain, spec.terrain.seed, spec.obstacleDensity);
    this.grid = new ObstacleGrid(60, this.terrain.half + 200);
    for (const o of this.obstacles) this.grid.insert(o);
    this.wind = new WindField(spec.weather, this.terrain, spec.terrain.seed);
  }

  /** Swap the weather (terrain and obstacles stay). */
  setWeather(w: WeatherSpec) {
    this.spec.weather = w;
    this.wind = new WindField(w, this.terrain, this.spec.terrain.seed);
  }

  /** Is the point inside an obstacle's collision volume (inflated by `pad`)? */
  obstacleAt(x: number, y: number, z: number, pad = 0): Obstacle | null {
    const list = this.grid.at(x, y);
    if (!list) return null;
    for (const o of list) {
      if (z < o.base - 1 || z > o.base + o.h + pad) continue;
      if (o.kind === 'building') {
        const c = Math.cos(-o.rot), s = Math.sin(-o.rot);
        const dx = x - o.x, dy = y - o.y;
        const lx = dx * c - dy * s, ly = dx * s + dy * c;
        if (Math.abs(lx) <= o.hw + pad && Math.abs(ly) <= o.hd + pad) return o;
      } else {
        // trees taper: radius shrinks with height
        const frac = o.kind === 'tree' ? 1 - (z - o.base) / o.h : 1;
        const rr = o.r * Math.max(frac, 0.15) + pad;
        if ((x - o.x) ** 2 + (y - o.y) ** 2 <= rr * rr) return o;
      }
    }
    return null;
  }

  /** Solid if below ground/sea or inside an obstacle. */
  solidAt(x: number, y: number, z: number, pad = 0): boolean {
    if (z <= this.terrain.groundAt(x, y) + pad) return true;
    return this.obstacleAt(x, y, z, pad) !== null;
  }

  /** Downward rangefinder: distance to terrain or the top of an obstacle below. */
  rangeDown(x: number, y: number, z: number, maxRange: number): number {
    let d = z - this.terrain.groundAt(x, y);
    const list = this.grid.at(x, y);
    if (list) for (const o of list) {
      const top = o.base + o.h;
      if (top < z && z - top < d && this.obstacleAt(x, y, top - 0.5) === o) d = z - top;
    }
    return d <= maxRange ? d : NaN;
  }

  /** March a ray; returns distance to first hit or `maxRange` if clear. */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxRange: number, stepM = 2): number {
    for (let d = stepM; d <= maxRange; d += stepM) {
      if (this.solidAt(ox + dx * d, oy + dy * d, oz + dz * d)) return d;
    }
    return maxRange;
  }
}

function placeObstacles(t: Terrain, seed: number, density: number): Obstacle[] {
  const rng = new Rng(seed ^ 0x0b57ac1e);
  const out: Obstacle[] = [];
  let id = 0;
  const S = t.size;
  const onLand = (x: number, y: number) => t.seaLevel === null || t.heightAt(x, y) > t.seaLevel + 3;
  const slope = (x: number, y: number) => { const [gx, gy] = t.gradientAt(x, y); return Math.hypot(gx, gy); };

  const tree = (x: number, y: number) => {
    const h = rng.range(9, 22);
    out.push({ id: id++, kind: 'tree', x, y, base: t.heightAt(x, y), h, hw: 0, hd: 0, rot: 0, r: h * rng.range(0.22, 0.3) });
  };
  const tower = (x: number, y: number, h: number) => {
    out.push({ id: id++, kind: 'tower', x, y, base: t.heightAt(x, y), h, hw: 0, hd: 0, rot: 0, r: 2.5 });
  };
  const building = (x: number, y: number, hw: number, hd: number, h: number, rot = 0) => {
    // base at the lowest corner so the footprint never floats
    let base = Infinity;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) base = Math.min(base, t.heightAt(x + sx * hw, y + sy * hd));
    out.push({ id: id++, kind: 'building', x, y, base, h, hw, hd, rot, r: 0 });
  };

  // Highest points get radio masts (good landmarks, real collision hazards).
  const peaks: { x: number; y: number; h: number }[] = [];
  for (let k = 0; k < 400; k++) {
    const x = rng.range(-S * 0.42, S * 0.42), y = rng.range(-S * 0.42, S * 0.42);
    peaks.push({ x, y, h: t.heightAt(x, y) });
  }
  peaks.sort((a, b) => b.h - a.h);
  const masts: typeof peaks = [];
  for (const p of peaks) {
    if (masts.length >= 3) break;
    if (!onLand(p.x, p.y)) continue;
    if (masts.every(m => Math.hypot(m.x - p.x, m.y - p.y) > S * 0.25)) masts.push(p);
  }

  switch (t.kind) {
    case 'urban': {
      const block = 120, street = 22;
      for (let bx = -Math.floor(S * 0.3 / block); bx < Math.floor(S * 0.3 / block); bx++)
        for (let by = -Math.floor(S * 0.3 / block); by < Math.floor(S * 0.3 / block); by++) {
          const cx = (bx + 0.5) * block, cy = (by + 0.5) * block;
          const dCore = Math.hypot(cx, cy) / (S * 0.3);
          if (rng.next() < 0.12) { // park
            for (let k = 0; k < 6; k++) tree(cx + rng.range(-40, 40), cy + rng.range(-40, 40));
            continue;
          }
          const inner = (block - street) / 2;
          const split = rng.next() < 0.55;
          const parts = split ? [[-inner / 2, 0, inner / 2 - 3, inner - 3], [inner / 2, 0, inner / 2 - 3, inner - 3]] : [[0, 0, inner - 4, inner - 4]];
          for (const [ox, oy, hw, hd] of parts) {
            if (rng.next() > density * 1.1) continue;
            const tall = rng.next() < 0.18 * (1 - dCore) + 0.04;
            const h = tall ? rng.range(70, 140) * (1.2 - dCore * 0.6) : rng.range(12, 40) * (1.3 - dCore * 0.7);
            building(cx + ox, cy + oy, hw * rng.range(0.75, 1), hd * rng.range(0.75, 1), h);
          }
        }
      // suburbs: scattered houses + trees
      for (let k = 0; k < 140 * density; k++) {
        const x = rng.range(-S * 0.46, S * 0.46), y = rng.range(-S * 0.46, S * 0.46);
        if (Math.abs(x) < S * 0.31 && Math.abs(y) < S * 0.31) continue;
        if (rng.next() < 0.5) building(x, y, rng.range(6, 11), rng.range(5, 9), rng.range(6, 10), rng.range(0, Math.PI));
        else tree(x, y);
      }
      break;
    }
    case 'mountains': case 'valley': case 'coastline': case 'imported': {
      const lo = t.min + (t.max - t.min) * 0.05, hi = t.min + (t.max - t.min) * (t.kind === 'valley' ? 0.55 : 0.6);
      let placed = 0;
      for (let k = 0; k < 3000 && placed < 220 * density; k++) {
        const x = rng.range(-S * 0.48, S * 0.48), y = rng.range(-S * 0.48, S * 0.48);
        const h = t.heightAt(x, y);
        if (!onLand(x, y) || h < lo || h > hi || slope(x, y) > 0.75) continue;
        // clump into groves
        const cluster = rng.int(1, 4);
        for (let c = 0; c < cluster; c++) tree(x + rng.range(-18, 18), y + rng.range(-18, 18));
        placed += cluster;
      }
      if (t.kind === 'coastline') {
        // a few shore buildings and a lighthouse
        for (let k = 0; k < 500; k++) {
          const x = rng.range(-S * 0.45, S * 0.45), y = rng.range(-S * 0.45, S * 0.45);
          const h = t.heightAt(x, y);
          if (h > 4 && h < 18 && slope(x, y) < 0.15) { tower(x, y, 38); break; }
        }
        for (let k = 0, n = 0; k < 2000 && n < 26 * density; k++) {
          const x = rng.range(-S * 0.45, S * 0.45), y = rng.range(-S * 0.45, S * 0.45);
          const h = t.heightAt(x, y);
          if (h > 5 && h < 45 && slope(x, y) < 0.2) { building(x, y, rng.range(6, 14), rng.range(5, 10), rng.range(6, 14), rng.range(0, Math.PI)); n++; }
        }
      }
      for (const m of masts) tower(m.x, m.y, rng.range(45, 70));
      break;
    }
    case 'dunes': {
      for (const m of masts.slice(0, 2)) tower(m.x, m.y, rng.range(35, 55));
      for (let k = 0; k < 10 * density; k++) {
        const x = rng.range(-S * 0.4, S * 0.4), y = rng.range(-S * 0.4, S * 0.4);
        if (slope(x, y) < 0.12) building(x, y, rng.range(4, 9), rng.range(4, 9), rng.range(3, 6), rng.range(0, Math.PI));
      }
      break;
    }
  }
  return out;
}
