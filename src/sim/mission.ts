// Mission setup helpers: default routes generated from a seed.
import { Rng } from './rng';
import type { World } from './world';
import type { SimConfig } from './sim';

export type WaypointMission = SimConfig['mission'];

/** A loop of waypoints over interesting ground, starting near a map corner. */
export function defaultRoute(world: World, seed: number, count = 5): WaypointMission {
  const t = world.terrain;
  const rng = new Rng(seed ^ 0x5eed);
  const S = t.size;
  const ok = (x: number, y: number) =>
    (t.seaLevel === null || t.heightAt(x, y) > t.seaLevel + 4) && !world.obstacleAt(x, y, t.heightAt(x, y) + 5, 12);

  // Home: the first good spot scanning in from a corner.
  const corner = rng.int(0, 3);
  const sx = corner & 1 ? 1 : -1, sy = corner & 2 ? 1 : -1;
  let home = { x: sx * S * 0.36, y: sy * S * 0.36 };
  for (let k = 0; k < 200; k++) {
    const f = 0.38 - k * 0.0015;
    const x = sx * S * f + rng.range(-40, 40), y = sy * S * f + rng.range(-40, 40);
    if (ok(x, y)) { home = { x, y }; break; }
  }

  // Waypoints around the map on a rough circle, ending back near home.
  const wps: { x: number; y: number }[] = [];
  const a0 = Math.atan2(home.y, home.x);
  for (let i = 1; i <= count; i++) {
    const last = i === count;
    let best = { x: 0, y: 0 }, found = false;
    for (let k = 0; k < 60 && !found; k++) {
      const a = a0 + (i / (count + 0.6)) * Math.PI * 2 + rng.range(-0.25, 0.25);
      const r = last ? S * 0.12 : S * rng.range(0.18, 0.38);
      const x = last ? home.x * 0.55 + Math.cos(a) * r * 0.3 : Math.cos(a) * r;
      const y = last ? home.y * 0.55 + Math.sin(a) * r * 0.3 : Math.sin(a) * r;
      best = { x, y };
      found = ok(x, y);
    }
    wps.push({ x: Math.round(best.x), y: Math.round(best.y) });
  }
  return {
    kind: 'waypoint', waypoints: wps, home: { x: Math.round(home.x), y: Math.round(home.y) },
    cruiseAGL: 45, cruiseSpeed: 12, arriveRadius: 18, timeLimit: 900,
  };
}
