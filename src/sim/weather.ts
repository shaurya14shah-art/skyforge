// Wind field: mean wind + height profile + advected gusts + terrain effects
// (orographic lift on windward slopes, sink and rotor turbulence on the lee side).
// Rain / fog / night / temperature are declared here so the config shape is stable;
// they start affecting sensors and battery in milestone 3.
import { Noise } from './noise';
import type { Terrain } from './terrain';
import { DEG, clamp, type Vec3 } from './math';

export interface WeatherSpec {
  /** Mean wind speed at 30 m AGL, m/s. */
  windSpeed: number;
  /** Direction the wind blows FROM, degrees clockwise from north. */
  windFromDeg: number;
  /** 0..1 gust intensity. */
  gusts: number;
  /** 0..1 terrain-induced turbulence near ridges. */
  turbulence: number;
  rain: number;      // 0..1  (M3)
  fog: number;       // 0..1  (M3)
  night: boolean;    //       (M3)
  temperatureC: number; //    (M3)
}

export const defaultWeather = (): WeatherSpec => ({
  windSpeed: 6, windFromDeg: 250, gusts: 0.35, turbulence: 0.5,
  rain: 0, fog: 0, night: false, temperatureC: 15,
});

export class WindField {
  private n: Noise;
  private mean: { x: number; y: number };

  constructor(readonly spec: WeatherSpec, private terrain: Terrain, seed: number) {
    this.n = new Noise(seed ^ 0x77a1d);
    const to = (spec.windFromDeg + 180) * DEG;
    this.mean = { x: Math.sin(to) * spec.windSpeed, y: Math.cos(to) * spec.windSpeed };
  }

  /** Wind velocity (m/s, ENU) at a point and time. Writes into `out`. */
  at(x: number, y: number, z: number, t: number, out: Vec3): Vec3 {
    const s = this.spec;
    const ground = this.terrain.groundAt(x, y);
    const agl = Math.max(z - ground, 0.5);

    // Power-law boundary layer, normalised to 30 m.
    const profile = clamp(Math.pow(agl / 30, 0.16), 0.3, 1.4);

    // Gusts advect with the mean flow so they sweep across the map visibly.
    const ax = (x - this.mean.x * t) / 260, ay = (y - this.mean.y * t) / 260;
    const g = this.n.noise3(ax, ay, t * 0.04);
    const gustMag = 1 + s.gusts * (0.9 * Math.max(g, -0.4) + 0.15);
    const veer = s.gusts * 0.35 * this.n.noise3(ax * 0.5 + 31, ay * 0.5, t * 0.02);
    const cv = Math.cos(veer), sv = Math.sin(veer);
    let wx = (this.mean.x * cv - this.mean.y * sv) * profile * gustMag;
    let wy = (this.mean.x * sv + this.mean.y * cv) * profile * gustMag;

    // Terrain: slope-driven vertical motion and lee rotor turbulence.
    const [gx, gy] = this.terrain.gradientAt(x, y);
    const slope = Math.hypot(gx, gy);
    const upslope = wx * gx + wy * gy; // >0 windward (lift), <0 lee (sink)
    const decay = Math.exp(-agl / 90);
    let wz = clamp(upslope * decay * 0.45, -0.35 * s.windSpeed - 0.5, 0.45 * s.windSpeed + 0.5);

    if (s.turbulence > 0 && slope > 0.05) {
      const lee = upslope < 0 ? 1.6 : 0.6;
      const amp = s.turbulence * s.windSpeed * Math.min(slope, 1.2) * Math.exp(-agl / 70) * lee * 0.55;
      const tx = x / 45, ty = y / 45, tz = z / 45, tt = t * 0.9;
      wx += amp * this.n.noise3(tx, ty, tz + tt);
      wy += amp * this.n.noise3(tx + 17.3, ty, tz - tt);
      wz += amp * 0.6 * this.n.noise3(tx, ty + 41.7, tz + tt * 1.3);
    }

    out.x = wx; out.y = wy; out.z = wz;
    return out;
  }

  get meanVector() { return this.mean; }
}
