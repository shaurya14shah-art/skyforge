// The simulation: fixed-step, seeded, no rendering, no DOM. Runs identically in
// the browser main thread, a Web Worker, or Node.
import { Rng, hashStr } from './rng';
import { World, type WorldSpec } from './world';
import { makeDrone, stepDrone, type DroneParams, type DroneState } from './drone';
import type { ControllerFactory, MissionBrief, NeighbourMessage, Sensors, SwarmController } from './controller';
import { dist2d, v3, type Vec3 } from './math';

export interface SimConfig {
  seed: number;
  world: WorldSpec;
  mission: MissionBrief & { home: { x: number; y: number }; timeLimit: number };
  drone: DroneParams;
  droneCount: number;
  controller: ControllerFactory;
  dt?: number;
  controlHz?: number;
}

export type SimEventKind = 'weather' | 'takeoff' | 'waypoint' | 'complete' | 'crash' | 'depleted' | 'lost' | 'timeout';
export interface SimEvent { t: number; kind: SimEventKind; drone: number; text: string }

export interface DroneTrack {
  /** Ground-truth waypoint progress, judged by the sim (not the controller). */
  reached: number;
  reachedAt: number[];
  crossTrackSum: number;
  crossTrackMax: number;
  samples: number;
  minAGL: number;
  note: string;
}

export interface TrialResult {
  seed: number;
  verdict: 'PASS' | 'DEGRADED' | 'FAIL';
  reason: string;
  completion: number;
  time: number;
  batteryLeft: number;
  collisions: number;
  dronesLost: number;
  meanCrossTrack: number;
  maxCrossTrack: number;
  minAGL: number;
  distance: number;
}

const GPS_SIGMA = 1.2;

export class Simulation {
  readonly world: World;
  readonly drones: DroneState[] = [];
  readonly tracks: DroneTrack[] = [];
  readonly events: SimEvent[] = [];
  readonly dt: number;
  readonly controlHz: number;
  t = 0;
  stepCount = 0;
  done = false;
  private ctrls: SwarmController[] = [];
  private noise: Rng;
  private gpsBias: Vec3[] = [];
  private windTmp = v3();
  private controlEvery: number;

  constructor(readonly cfg: SimConfig, world?: World) {
    this.world = world ?? new World(cfg.world);
    this.dt = cfg.dt ?? 0.02;
    this.controlHz = cfg.controlHz ?? 10;
    this.controlEvery = Math.max(1, Math.round(1 / (this.dt * this.controlHz)));
    const root = new Rng(cfg.seed);
    this.noise = root.fork(hashStr('sensor-noise'));
    const ctrlRng = root.fork(hashStr('controller'));

    const terrain = this.world.terrain;
    const map = { elevation: (x: number, y: number) => terrain.groundAt(x, y), size: terrain.size };
    const { home } = cfg.mission;

    for (let i = 0; i < cfg.droneCount; i++) {
      const ring = Math.ceil(Math.sqrt(i));
      const ang = i * 2.399963;
      const hx = home.x + Math.cos(ang) * ring * 6, hy = home.y + Math.sin(ang) * ring * 6;
      const d = makeDrone(i, v3(hx, hy, terrain.groundAt(hx, hy) + 2), cfg.drone);
      this.drones.push(d);
      this.tracks.push({ reached: 0, reachedAt: [], crossTrackSum: 0, crossTrackMax: 0, samples: 0, minAGL: Infinity, note: '' });
      this.gpsBias.push(v3(this.noise.gauss() * 0.8, this.noise.gauss() * 0.8, this.noise.gauss() * 1.2));
      const c = cfg.controller();
      const r = ctrlRng.fork(i);
      c.init({
        id: i, swarmSize: cfg.droneCount, mission: cfg.mission,
        limits: { maxSpeed: cfg.drone.maxSpeed, maxClimb: cfg.drone.maxClimb, maxDescent: cfg.drone.maxDescent },
        controlHz: this.controlHz, map, random: () => r.next(),
      });
      this.ctrls.push(c);
    }
    this.log('takeoff', -1, `${cfg.droneCount} airframe${cfg.droneCount > 1 ? 's' : ''} launched from home`);
  }

  private log(kind: SimEventKind, drone: number, text: string) {
    this.events.push({ t: this.t, kind, drone, text });
  }

  private sense(d: DroneState): Sensors {
    const b = this.gpsBias[d.id];
    // slow random-walk bias + white noise
    b.x += this.noise.gauss() * 0.02; b.y += this.noise.gauss() * 0.02; b.z += this.noise.gauss() * 0.03;
    const gpsPos = v3(
      d.pos.x + b.x + this.noise.gauss() * GPS_SIGMA * 0.5,
      d.pos.y + b.y + this.noise.gauss() * GPS_SIGMA * 0.5,
      d.pos.z + b.z + this.noise.gauss() * GPS_SIGMA * 0.8,
    );
    const w = this.world;
    const range = 60;
    const hs = Math.hypot(d.vel.x, d.vel.y);
    const hx = hs > 0.5 ? d.vel.x / hs : Math.sin(d.heading), hy = hs > 0.5 ? d.vel.y / hs : Math.cos(d.heading);
    const forward = w.raycast(d.pos.x, d.pos.y, d.pos.z, hx, hy, 0, range, 3);
    const c = Math.cos(0.35), s = Math.sin(0.35);
    const forwardDown = w.raycast(d.pos.x, d.pos.y, d.pos.z, hx * c, hy * c, -s, range, 3);
    return {
      gps: { position: gpsPos, accuracy: GPS_SIGMA, valid: true },
      altitudeAGL: w.rangeDown(d.pos.x, d.pos.y, d.pos.z, 120) + this.noise.gauss() * 0.15,
      proximity: { forward, forwardDown, range },
    };
  }

  step() {
    if (this.done) return;
    const { dt, world, cfg } = this;
    const control = this.stepCount % this.controlEvery === 0;
    const none: NeighbourMessage[] = [];

    for (const d of this.drones) {
      if (d.status !== 'flying' && d.status !== 'depleted') continue;
      if (control && d.status === 'flying') {
        const sensors = this.sense(d);
        const out = this.ctrls[d.id].tick({
          id: d.id, t: this.t, position: sensors.gps.position,
          velocity: v3(d.vel.x + this.noise.gauss() * 0.1, d.vel.y + this.noise.gauss() * 0.1, d.vel.z + this.noise.gauss() * 0.1),
          heading: d.heading, battery: d.batteryWh / cfg.drone.batteryWh,
        }, none, sensors);
        const vc = out.velocityCommand;
        d.cmd.x = Number.isFinite(vc.x) ? vc.x : 0;
        d.cmd.y = Number.isFinite(vc.y) ? vc.y : 0;
        d.cmd.z = Number.isFinite(vc.z) ? vc.z : 0;
        if (out.note !== undefined) this.tracks[d.id].note = out.note;
      }
      const wind = world.wind.at(d.pos.x, d.pos.y, d.pos.z, this.t, this.windTmp);
      const wasDepleted = d.status === 'depleted';
      stepDrone(d, cfg.drone, { x: wind.x, y: wind.y, z: wind.z }, dt);
      if (!wasDepleted && d.status === 'depleted') this.log('depleted', d.id, `D${d.id + 1} battery depleted — falling`);
      this.judge(d);
    }

    this.t += dt;
    this.stepCount++;
    this.checkEnd();
  }

  /** Ground-truth scoring and collision checks for one drone. */
  private judge(d: DroneState) {
    const w = this.world, tr = this.tracks[d.id], m = this.cfg.mission;
    const ground = w.terrain.groundAt(d.pos.x, d.pos.y);
    const agl = d.pos.z - ground;

    if (!w.terrain.inside(d.pos.x, d.pos.y)) {
      d.status = 'lost'; d.crashReason = 'left the test range';
      this.log('lost', d.id, `D${d.id + 1} left the test range`);
      return;
    }
    if (agl <= this.cfg.drone.radius) {
      const speed = Math.hypot(d.vel.x, d.vel.y, d.vel.z);
      const wasSea = w.terrain.seaLevel !== null && w.terrain.heightAt(d.pos.x, d.pos.y) < w.terrain.seaLevel;
      if (this.t < 3 && d.vel.z >= -1) { d.pos.z = ground + this.cfg.drone.radius + 0.01; d.vel.z = Math.max(d.vel.z, 0); return; }
      const wasDepleted = d.status === 'depleted';
      d.status = 'crashed';
      d.crashReason = wasDepleted ? 'fell after battery depletion' : wasSea ? 'ditched in the sea' : speed > 2.5 ? `terrain impact at ${speed.toFixed(1)} m/s` : 'settled onto terrain';
      d.pos.z = ground + 0.3;
      this.log('crash', d.id, `D${d.id + 1} ${d.crashReason}`);
      return;
    }
    const ob = w.obstacleAt(d.pos.x, d.pos.y, d.pos.z, this.cfg.drone.radius);
    if (ob) {
      d.status = 'crashed';
      d.crashReason = `struck ${ob.kind} #${ob.id}`;
      this.log('crash', d.id, `D${d.id + 1} ${d.crashReason}`);
      return;
    }
    if (d.status !== 'flying') return;

    if (this.t > 3) tr.minAGL = Math.min(tr.minAGL, agl);
    const wps = m.waypoints;
    if (tr.reached < wps.length) {
      const target = wps[tr.reached];
      const prev = tr.reached === 0 ? m.home : wps[tr.reached - 1];
      // cross-track error against the planned leg
      const lx = target.x - prev.x, ly = target.y - prev.y;
      const L = Math.hypot(lx, ly) || 1;
      const xt = Math.abs((d.pos.x - prev.x) * ly - (d.pos.y - prev.y) * lx) / L;
      tr.crossTrackSum += xt; tr.samples++;
      if (xt > tr.crossTrackMax) tr.crossTrackMax = xt;
      if (dist2d(d.pos, target) < m.arriveRadius) {
        tr.reached++; tr.reachedAt.push(this.t);
        this.log('waypoint', d.id, `D${d.id + 1} reached WP${tr.reached}`);
        if (tr.reached === wps.length) this.log('complete', d.id, `D${d.id + 1} route complete`);
      }
    }
  }

  private checkEnd() {
    const m = this.cfg.mission;
    const flying = this.drones.filter(d => d.status === 'flying' || d.status === 'depleted');
    const allDone = this.tracks.every((tr, i) => tr.reached >= m.waypoints.length || this.drones[i].status !== 'flying');
    if (flying.length === 0 || allDone) this.done = true;
    if (this.t >= m.timeLimit && !this.done) {
      this.done = true;
      this.log('timeout', -1, `time limit ${m.timeLimit}s reached`);
    }
  }

  /** Score the trial. Thresholds are mission success criteria. */
  result(): TrialResult {
    const m = this.cfg.mission, n = this.drones.length, wpN = m.waypoints.length;
    const lost = this.drones.filter(d => d.status === 'crashed' || d.status === 'lost' || d.status === 'depleted').length;
    const collisions = this.drones.filter(d => d.status === 'crashed').length;
    const completion = this.tracks.reduce((s, tr) => s + tr.reached / wpN, 0) / n;
    const battery = this.drones.reduce((s, d) => s + d.batteryWh / this.cfg.drone.batteryWh, 0) / n;
    const xtSamples = this.tracks.reduce((s, tr) => s + tr.samples, 0) || 1;
    const meanXT = this.tracks.reduce((s, tr) => s + tr.crossTrackSum, 0) / xtSamples;
    const maxXT = Math.max(...this.tracks.map(tr => tr.crossTrackMax));
    const minAGL = Math.min(...this.tracks.map(tr => tr.minAGL));
    let verdict: TrialResult['verdict'] = 'PASS', reason = 'route flown within tolerances';
    if (lost > 0 || completion < 1) {
      verdict = 'FAIL';
      const d = this.drones.find(d => d.crashReason);
      reason = d?.crashReason ?? (completion < 1 ? `only ${Math.round(completion * 100)}% of waypoints reached` : 'drone lost');
    } else if (battery < 0.2 || maxXT > 40 || minAGL < 8) {
      verdict = 'DEGRADED';
      reason = battery < 0.2 ? 'battery reserve below 20%' : maxXT > 40 ? `cross-track excursion ${maxXT.toFixed(0)} m` : `terrain clearance fell to ${minAGL.toFixed(1)} m`;
    }
    return {
      seed: this.cfg.seed, verdict, reason, completion, time: this.t, batteryLeft: battery,
      collisions, dronesLost: lost, meanCrossTrack: meanXT, maxCrossTrack: maxXT, minAGL,
      distance: this.drones.reduce((s, d) => s + d.distance, 0) / n,
    };
  }

  /**
   * Change the weather mid-run. Logged with its step number so a replay that
   * applies the same change at the same step reproduces the trial exactly.
   */
  setWeather(w: import('./weather').WeatherSpec) {
    this.world.setWeather({ ...w });
    this.weatherChanges.push({ step: this.stepCount, weather: { ...w } });
    if (this.stepCount > 0) this.log('weather', -1, `wind set to ${w.windSpeed.toFixed(0)} m/s from ${w.windFromDeg.toFixed(0)}°`);
  }
  readonly weatherChanges: { step: number; weather: import('./weather').WeatherSpec }[] = [];

  runToEnd(maxSteps = 5_000_000): TrialResult {
    for (let i = 0; i < maxSteps && !this.done; i++) this.step();
    return this.result();
  }

  /** Order-sensitive hash of the full drone state — used to prove determinism. */
  stateHash(): string {
    let h = 2166136261;
    const mix = (v: number) => {
      const f = Math.round(v * 1e6);
      h = Math.imul(h ^ (f & 0xffffffff), 16777619);
      h = Math.imul(h ^ Math.floor(f / 4294967296), 16777619);
    };
    for (const d of this.drones) { mix(d.pos.x); mix(d.pos.y); mix(d.pos.z); mix(d.vel.x); mix(d.vel.y); mix(d.vel.z); mix(d.batteryWh); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
}
