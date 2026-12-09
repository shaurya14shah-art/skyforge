// Runs the same trial twice in Node (no DOM, no three) and checks the outcomes
// are bit-identical; then shows a different seed diverges.
import { Simulation, World, defaultWorldSpec, defaultRoute, defaultDroneParams, waypointController, type SimConfig } from '../src/sim';

function config(seed: number, kind: Parameters<typeof defaultWorldSpec>[0]): SimConfig {
  const world = defaultWorldSpec(kind, 11);
  world.weather.windSpeed = 9; world.weather.gusts = 0.6;
  const w = new World(world);
  return { seed, world, mission: defaultRoute(w, 11), drone: defaultDroneParams(), droneCount: 1, controller: waypointController };
}

let ok = true;
for (const kind of ['mountains', 'dunes', 'coastline', 'valley', 'urban'] as const) {
  const t0 = performance.now();
  const a = new Simulation(config(42, kind)); const ra = a.runToEnd();
  const ms = performance.now() - t0;
  const b = new Simulation(config(42, kind)); b.runToEnd();
  const c = new Simulation(config(43, kind)); c.runToEnd();
  const same = a.stateHash() === b.stateHash();
  const diverges = a.stateHash() !== c.stateHash();
  ok &&= same && diverges;
  console.log(`${kind.padEnd(10)} ${same ? 'REPLAY OK ' : 'MISMATCH  '} ${diverges ? 'seed-sensitive' : 'NOT SEED-SENSITIVE'}  ` +
    `${ra.verdict.padEnd(8)} t=${ra.time.toFixed(0)}s wp=${Math.round(ra.completion * 100)}% batt=${Math.round(ra.batteryLeft * 100)}% ` +
    `xt=${ra.meanCrossTrack.toFixed(1)}/${ra.maxCrossTrack.toFixed(0)}m minAGL=${ra.minAGL.toFixed(1)}m  (${ms.toFixed(0)} ms, ${(ra.time / (ms / 1000)).toFixed(0)}x realtime)  ${ra.reason}`);
}
process.exit(ok ? 0 : 1);
