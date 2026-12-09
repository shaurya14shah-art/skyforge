# Skyforge

A virtual proving ground for drones and swarms: build a world, fly a mission, run it many times, read the brief.
Vite + TypeScript + Three.js, no backend.

```bash
npm install
npm run dev                 # http://localhost:5193
npm run check:determinism   # runs trials in Node, proves replay-by-seed
node scripts/capture.mjs    # headless contact sheet → captures/sheet.png (dev server must be running)
```

Keys: `Space` run/pause · `R` reset · `1/2/3` orbit/follow/chart camera · `W` wind streaks · `E` edit route (click relief to add waypoints).

## Layout

```
src/sim/      pure, deterministic sim core — no three, no DOM (runs in Node / workers / a server)
  terrain.ts    heightfield, 5 procedural kinds + imported, triangle-exact sampling
  world.ts      terrain + obstacles (collision volumes, spatial grid) + raycasts
  weather.ts    wind field: boundary layer, advected gusts, orographic lift, lee turbulence
  drone.ts      quadrotor point-mass: thrust/tilt limits, attitude lag, drag, battery from actuator-disk power
  controller.ts the swarm controller API: init(info) / tick(self, messages, sensors) → { velocityCommand, message }
  controllers/  built-in controllers (waypoint follower for M1)
  sim.ts        fixed 50 Hz step, 10 Hz controller tick, ground-truth scoring, verdicts
src/render/   Three.js sand table: contour-banded terrain, plinth, sea, obstacles, drones, route, wind
src/ui/       chart-style shell: setup card, telemetry + small multiples, transport, after-action
```

Rule: `src/sim` never imports from `src/render` or `src/ui`.

## Determinism

Every random draw comes from a seeded `Rng` stream (`rng.ts`), forked per subsystem so adding draws in one place
never shifts another. Live weather changes are recorded with their step number (`sim.weatherChanges`) so a replay
can reapply them. `npm run check:determinism` runs each terrain twice with the same seed (bit-identical) and once
with a different seed (diverges). Sim speed: ~5,000× real time for one drone.

## Status

- **M1 done** — terrain (mountain, dunes, coast, valley, urban, PNG/JPG heightmap import), obstacles, wind field,
  one drone flying a waypoint route with terrain following and obstacle pop-up, orbit/follow/chart cameras,
  telemetry, verdict stamp and after-action table.
- Next: **M2** — 20-drone boids swarm with limited radio range (`NeighbourMessage` plumbing is already in the API).
- Not yet: GeoTIFF / 16-bit DEM import (8-bit canvas decode only), rain/fog/night/temperature effects (fields exist in
  `WeatherSpec`), web workers, Monaco editor, reports/PDF.
