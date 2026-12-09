// Right-hand card: verdict stamp, live readouts, small multiples, event log,
// and the after-action summary when a run ends.
import type { Simulation, TrialResult } from '../sim';
import { h, fmtClock } from './dom';

interface Series { key: string; label: string; unit: string; data: number[]; ref?: number; refColor?: string; min?: number; max?: number }

const INK = '#1d3557', SIGNAL = '#ff5a14';

export class Telemetry {
  readonly el: HTMLElement;
  private stamp: HTMLElement;
  private note: HTMLElement;
  private cells = new Map<string, HTMLElement>();
  private series: Series[];
  private canvases: HTMLCanvasElement[] = [];
  private capVals: HTMLElement[] = [];
  private log: HTMLOListElement;
  private brief: HTMLElement;
  private lastSample = -1;
  private loggedEvents = 0;
  private state: 'standby' | 'flight' | 'done' = 'standby';

  constructor() {
    this.stamp = h('span', { class: 'stamp standby' }, 'Standby');
    this.note = h('span', { class: 'status-note' }, 'Set the world, then run.');
    const readouts = h('div', { class: 'readouts' });
    for (const [k, label] of [['msl', 'Alt MSL'], ['agl', 'Alt AGL'], ['vz', 'Climb'], ['gs', 'Gnd spd'], ['as', 'Air spd'], ['hdg', 'Heading'],
      ['wind', 'Wind'], ['batt', 'Battery'], ['pwr', 'Power'], ['wp', 'Waypoint'], ['xte', 'X-track'], ['dist', 'Distance']] as const) {
      const b = h('b', {}, '—');
      const cell = h('div', {}, h('span', {}, label), b);
      this.cells.set(k, cell);
      readouts.append(cell);
    }
    this.series = [
      { key: 'agl', label: 'Height AGL', unit: 'm', data: [], min: 0 },
      { key: 'gs', label: 'Ground speed', unit: 'm/s', data: [], min: 0 },
      { key: 'wind', label: 'Wind at drone', unit: 'm/s', data: [], min: 0 },
      { key: 'batt', label: 'Battery', unit: '%', data: [], ref: 20, refColor: '#c0362c', min: 0, max: 100 },
    ];
    const mult = h('div', { class: 'multiples' });
    for (const s of this.series) {
      const cv = h('canvas');
      const val = h('b', {}, '—');
      this.canvases.push(cv); this.capVals.push(val);
      mult.append(h('figure', {}, h('figcaption', {}, s.label, val), cv));
    }
    this.log = h('ol', { class: 'log' });
    this.brief = h('section', { class: 'brief' });

    this.el = h('aside', { class: 'card telemetry' },
      h('h2', {}, 'Telemetry', h('small', { id: 'tm-drone' }, 'D1 · quadrotor')),
      h('section', {}, h('div', { class: 'stamp-wrap' }, this.stamp, this.note), readouts),
      this.brief,
      h('section', {}, h('h3', {}, 'Traces'), mult),
      h('section', {}, h('h3', {}, 'Mission log'), this.log),
    );
  }

  reset() {
    this.series.forEach(s => (s.data = []));
    this.lastSample = -1;
    this.loggedEvents = 0;
    this.state = 'standby';
    this.log.innerHTML = '';
    this.brief.classList.remove('show');
    this.setStamp('standby', 'Standby');
    this.note.textContent = 'Set the world, then run.';
    this.draw();
  }

  private setStamp(cls: string, text: string, thud = false) {
    this.stamp.className = `stamp ${cls}`;
    this.stamp.textContent = text;
    if (thud) { void this.stamp.offsetWidth; this.stamp.classList.add('thud'); }
  }

  update(sim: Simulation, running: boolean) {
    const d = sim.drones[0];
    if (!d) return;
    const tr = sim.tracks[0];
    const P = sim.cfg.drone;
    const ground = sim.world.terrain.groundAt(d.pos.x, d.pos.y);
    const gs = Math.hypot(d.vel.x, d.vel.y);
    const as = Math.hypot(d.vel.x - d.wind.x, d.vel.y - d.wind.y);
    const ws = Math.hypot(d.wind.x, d.wind.y);
    const wFrom = ((Math.atan2(-d.wind.x, -d.wind.y) * 180) / Math.PI + 360) % 360;
    const batt = (d.batteryWh / P.batteryWh) * 100;
    const wps = sim.cfg.mission.waypoints;
    const xte = tr.samples ? tr.crossTrackSum / tr.samples : 0;
    const set = (k: string, v: string, unit = '', warn = false) => {
      const c = this.cells.get(k)!;
      c.classList.toggle('warn', warn);
      c.querySelector('b')!.innerHTML = `${v}<small>${unit}</small>`;
    };
    set('msl', d.pos.z.toFixed(0), 'm');
    set('agl', (d.pos.z - ground).toFixed(1), 'm', d.pos.z - ground < 10 && d.status === 'flying' && sim.t > 3);
    set('vz', (d.vel.z >= 0 ? '+' : '') + d.vel.z.toFixed(1), 'm/s');
    set('gs', gs.toFixed(1), 'm/s');
    set('as', as.toFixed(1), 'm/s', as > P.maxSpeed * 0.95);
    set('hdg', String(Math.round(((d.heading * 180) / Math.PI + 360) % 360)).padStart(3, '0'), '°');
    set('wind', `${ws.toFixed(1)}`, `/${String(Math.round(wFrom)).padStart(3, '0')}°`);
    set('batt', batt.toFixed(0), '%', batt < 20);
    set('pwr', d.power.toFixed(0), 'W');
    set('wp', `${Math.min(tr.reached + 1, wps.length)}`, `/${wps.length}`);
    set('xte', xte.toFixed(1), 'm avg');
    set('dist', (d.distance / 1000).toFixed(2), 'km');

    if (sim.t - this.lastSample >= 1 || this.lastSample < 0) {
      this.lastSample = sim.t;
      const vals = [d.pos.z - ground, gs, ws, batt];
      this.series.forEach((s, i) => { s.data.push(vals[i]); if (s.data.length > 1200) s.data.shift(); });
      this.draw();
    }

    while (this.loggedEvents < sim.events.length) {
      const e = sim.events[this.loggedEvents++];
      this.log.append(h('li', { class: e.kind }, h('time', {}, `T+${fmtClock(e.t)}`), e.text));
      this.log.scrollTop = this.log.scrollHeight;
    }

    if (!sim.done && running && this.state !== 'flight') { this.state = 'flight'; this.setStamp('flight', 'In flight'); }
    if (!sim.done) this.note.textContent = d.status === 'flying' ? tr.note || 'climbing out' : d.status;
    if (sim.done && this.state !== 'done') { this.state = 'done'; this.showResult(sim.result()); }
  }

  showResult(r: TrialResult) {
    this.setStamp(r.verdict, r.verdict, true);
    this.note.textContent = r.reason;
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    this.brief.innerHTML = '';
    this.brief.append(
      h('h3', {}, 'After-action'),
      h('table', {},
        ...[
          ['Completion', pct(r.completion)],
          ['Mission time', fmtClock(r.time)],
          ['Battery remaining', pct(r.batteryLeft)],
          ['Mean / max cross-track', `${r.meanCrossTrack.toFixed(1)} / ${r.maxCrossTrack.toFixed(0)} m`],
          ['Min terrain clearance', `${Number.isFinite(r.minAGL) ? r.minAGL.toFixed(1) : '—'} m`],
          ['Collisions / lost', `${r.collisions} / ${r.dronesLost}`],
          ['Trial seed', String(r.seed)],
        ].map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, b)))),
    );
    this.brief.classList.add('show');
  }

  private draw() {
    this.series.forEach((s, i) => {
      const cv = this.canvases[i];
      const dpr = Math.min(window.devicePixelRatio, 2);
      const W = cv.clientWidth || 120, H = cv.clientHeight || 44;
      if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
      const ctx = cv.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const d = s.data;
      const last = d[d.length - 1];
      this.capVals[i].textContent = last === undefined ? '—' : `${last.toFixed(s.unit === '%' ? 0 : 1)} ${s.unit}`;
      // faint horizontal rules
      ctx.strokeStyle = 'rgba(29,53,87,0.12)'; ctx.lineWidth = 1;
      for (let k = 1; k < 3; k++) { ctx.beginPath(); ctx.moveTo(0, (H * k) / 3 + 0.5); ctx.lineTo(W, (H * k) / 3 + 0.5); ctx.stroke(); }
      if (d.length < 2) return;
      let lo = s.min ?? Math.min(...d), hi = s.max ?? Math.max(...d);
      if (s.max === undefined) hi = Math.max(hi * 1.1, lo + 1);
      const x = (k: number) => (k / Math.max(d.length - 1, 1)) * (W - 4) + 1;
      const y = (v: number) => H - 3 - ((v - lo) / (hi - lo || 1)) * (H - 8);
      if (s.ref !== undefined) {
        ctx.setLineDash([3, 3]); ctx.strokeStyle = s.refColor ?? INK;
        ctx.beginPath(); ctx.moveTo(0, y(s.ref)); ctx.lineTo(W, y(s.ref)); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.beginPath();
      d.forEach((v, k) => (k ? ctx.lineTo(x(k), y(v)) : ctx.moveTo(x(k), y(v))));
      ctx.strokeStyle = INK; ctx.lineWidth = 1.25; ctx.stroke();
      ctx.lineTo(x(d.length - 1), H); ctx.lineTo(x(0), H); ctx.closePath();
      ctx.fillStyle = 'rgba(29,53,87,0.07)'; ctx.fill();
      ctx.fillStyle = SIGNAL;
      ctx.beginPath(); ctx.arc(x(d.length - 1), y(last), 2.6, 0, Math.PI * 2); ctx.fill();
    });
  }
}
