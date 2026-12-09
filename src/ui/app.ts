// App shell: owns the world/sim lifecycle and wires the renderer to the chart UI.
import * as THREE from 'three';
import {
  Simulation, World, defaultWorldSpec, defaultRoute, defaultDroneParams, waypointController,
  type SimConfig, type TerrainKind, type WorldSpec,
} from '../sim';
import { Stage, type CameraMode } from '../render/stage';
import { TerrainView } from '../render/terrainView';
import { ObstacleView } from '../render/obstacleView';
import { SwarmView } from '../render/droneView';
import { RouteView } from '../render/routeView';
import { WindView } from '../render/windView';
import { Telemetry } from './telemetry';
import { h, slider, fmtClock } from './dom';
import { decodeHeightmap } from './heightmap';
import { setLabelZoom } from '../render/labels';

const KINDS: { kind: TerrainKind; label: string }[] = [
  { kind: 'mountains', label: 'Mountain' }, { kind: 'dunes', label: 'Dunes' }, { kind: 'coastline', label: 'Coast' },
  { kind: 'valley', label: 'Valley' }, { kind: 'urban', label: 'Urban' }, { kind: 'imported', label: 'Import…' },
];
const SPEEDS = [1, 2, 4, 8, 16, 32];

export class App {
  private stage: Stage;
  private spec: WorldSpec;
  private world!: World;
  private sim!: Simulation;
  private mission!: SimConfig['mission'];
  private simSeed = 1001;
  private terrainView: TerrainView | null = null;
  private obstacleView: ObstacleView | null = null;
  private swarm = new SwarmView();
  private route = new RouteView();
  private wind = new WindView();
  private telemetry = new Telemetry();
  private running = false;
  private timeScale = 4;
  private acc = 0;
  private last = performance.now();
  private editing = false;
  private showWind = true;
  private imported: { heights: Float32Array; res: number; name: string } | null = null;
  private importRange = { minM: 0, maxM: 450 };
  private ui: Record<string, HTMLElement> = {};
  private telemetryTick = 0;

  constructor(private root: HTMLElement) {
    const viewport = h('div', { id: 'viewport' });
    root.append(viewport);
    this.stage = new Stage(viewport);
    this.stage.scene.add(this.swarm.group, this.route.group, this.wind.group);
    viewport.append(h('div', { class: 'grain' }), this.neatline());

    this.spec = defaultWorldSpec('mountains', 7);
    this.buildUI();
    this.rebuildWorld();
    this.stage.setMode('orbit');
    this.bindKeys();
    this.bindPicking(viewport);
    requestAnimationFrame(this.frame);
    (window as unknown as { skyforge: App }).skyforge = this;
  }

  // ───────────────────────── world & sim lifecycle

  private rebuildWorld(keepRoute = false) {
    const spec = this.spec;
    if (spec.terrain.kind === 'imported' && this.imported) {
      spec.terrain.imported = { heights: this.imported.heights, res: this.imported.res, ...this.importRange };
    }
    this.world = new World(spec);
    this.terrainView?.dispose(); this.obstacleView?.dispose();
    if (this.terrainView) this.stage.scene.remove(this.terrainView.group);
    if (this.obstacleView) this.stage.scene.remove(this.obstacleView.group);
    this.terrainView = new TerrainView(this.world.terrain);
    this.obstacleView = new ObstacleView(this.world.obstacles);
    this.stage.scene.add(this.terrainView.group, this.obstacleView.group);
    this.stage.fitTo(this.world.terrain.size, this.terrainView.baseY, this.world.terrain.max);
    this.wind.setWorld(this.world);
    if (!keepRoute || !this.mission) {
      const base = defaultRoute(this.world, spec.terrain.seed);
      this.mission = this.mission ? { ...base, cruiseAGL: this.mission.cruiseAGL, cruiseSpeed: this.mission.cruiseSpeed } : base;
    }
    this.updateTitle();
    this.resetSim();
  }

  private resetSim() {
    const cfg: SimConfig = {
      seed: this.simSeed, world: this.spec, mission: this.mission,
      drone: defaultDroneParams(), droneCount: 1, controller: waypointController,
    };
    this.sim = new Simulation(cfg, this.world);
    this.sim.setWeather(this.spec.weather);
    this.running = false;
    this.acc = 0;
    this.swarm.reset();
    this.route.build(this.mission, this.world.terrain);
    this.telemetry.reset();
    this.telemetry.update(this.sim, false);
    this.syncTransport();
  }

  private applyWeather() {
    // Live: logged in the sim with its step, so the run stays replayable.
    this.sim.setWeather(this.spec.weather);
    this.updateRose();
  }

  // ───────────────────────── frame loop

  private frame = (now: number) => {
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    const sim = this.sim;

    if (this.running && !sim.done) {
      this.acc += dt * this.timeScale;
      let n = Math.floor(this.acc / sim.dt);
      if (n > 6000) { n = 6000; this.acc = 0; }
      for (let i = 0; i < n && !sim.done; i++) sim.step();
      this.acc -= n * sim.dt;
    }
    if (sim.done && this.running) { this.running = false; this.syncTransport(); }

    const scale = this.stage.markerScale();
    this.swarm.sync(sim.drones, this.world.terrain, scale);
    this.route.setReached(sim.tracks[0]?.reached ?? 0);
    const d = sim.drones[0];
    const focus = d ? new THREE.Vector3(d.pos.x, d.pos.z, -d.pos.y) : undefined;
    this.stage.update(dt, focus);
    this.wind.update(dt * Math.min(this.timeScale, 4) * (this.running ? 1 : 0.5), sim.t, this.showWind, scale);
    // non-attenuated sprites grow as the FOV narrows (chart mode) — counter that
    setLabelZoom(Math.tan((this.stage.camera.fov / 2) * Math.PI / 180) / Math.tan(16 * Math.PI / 180));

    if (++this.telemetryTick % 4 === 0 || sim.done) this.telemetry.update(sim, this.running);
    this.ui.clock.innerHTML = `<small>T+</small>${fmtClock(sim.t)}`;
    this.stage.render();
    requestAnimationFrame(this.frame);
  };

  // ───────────────────────── controls

  run() {
    if (this.sim.done) this.resetSim();
    this.running = !this.running;
    if (this.running && this.editing) this.setEditing(false);
    this.syncTransport();
  }

  setCamera(mode: CameraMode) {
    const d = this.sim.drones[0];
    this.stage.setMode(mode, d ? new THREE.Vector3(d.pos.x, d.pos.z, -d.pos.y) : undefined, d?.heading ?? 0);
    this.ui.camBtns.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  }

  private setEditing(on: boolean) {
    this.editing = on;
    this.ui.editBtn.classList.toggle('on', on);
    this.ui.editHint.style.display = on ? 'block' : 'none';
    document.getElementById('viewport')!.classList.toggle('editing', on);
    if (on) { this.running = false; this.syncTransport(); if (this.stage.mode !== 'chart') this.setCamera('chart'); }
  }

  private syncTransport() {
    const b = this.ui.runBtn;
    if (!b) return;
    b.innerHTML = this.running ? '❚❚ Pause' : this.sim?.done ? '↻ Rerun' : '▶ Run';
    b.classList.toggle('signal', !this.running);
  }

  private bindKeys() {
    window.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (e.code === 'Space') { e.preventDefault(); this.run(); }
      else if (e.key === '1') this.setCamera('orbit');
      else if (e.key === '2') this.setCamera('follow');
      else if (e.key === '3') this.setCamera('chart');
      else if (e.key === 'r') this.resetSim();
      else if (e.key === 'w') { this.showWind = !this.showWind; this.ui.windBtn.classList.toggle('on', this.showWind); }
      else if (e.key === 'e') this.setEditing(!this.editing);
    });
  }

  /** Click (not drag) on the relief in edit mode appends a waypoint. */
  private bindPicking(vp: HTMLElement) {
    let down: { x: number; y: number } | null = null;
    vp.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    vp.addEventListener('pointerup', (e) => {
      if (!this.editing || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5 || !this.terrainView) return;
      const r = vp.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, this.stage.camera);
      const hit = ray.intersectObject(this.terrainView.mesh, false)[0];
      if (!hit) return;
      this.mission = { ...this.mission, waypoints: [...this.mission.waypoints, { x: Math.round(hit.point.x), y: Math.round(-hit.point.z) }] };
      this.resetSim();
    });
  }

  // ───────────────────────── UI construction

  private neatline() {
    const letters = 'ABCDEFGHJK'.split('');
    const nums = '1234567'.split('');
    const refs = (cls: string, arr: string[]) => h('div', { class: `refs ${cls}` }, ...arr.map(x => h('span', {}, x)));
    return h('div', { class: 'neatline' }, refs('top', letters), refs('bottom', letters), refs('left', nums), refs('right', nums));
  }

  private updateTitle() {
    const t = this.world.terrain;
    const kind = this.spec.terrain.kind === 'imported' ? (this.imported?.name ?? 'imported') : this.spec.terrain.kind;
    this.ui.sheet.textContent = `${kind.toUpperCase()} · ${this.spec.terrain.seed}`;
    this.ui.relief.textContent = `${Math.round(t.min)}–${Math.round(t.max)} m`;
    this.ui.ci.textContent = `${this.terrainView?.interval ?? '—'} m`;
    this.ui.obs.textContent = String(this.world.obstacles.length);
  }

  private updateRose() {
    const w = this.spec.weather;
    this.ui.roseArrow.setAttribute('transform', `rotate(${w.windFromDeg + 180} 28 28)`);
    this.ui.roseText.textContent = `${w.windSpeed.toFixed(0)} m/s`;
  }

  private buildUI() {
    // title block
    const dd = (k: string) => (this.ui[k] = h('dd', {}, '—'));
    const title = h('header', { class: 'card titleblock' },
      h('div', {}, h('div', { class: 'name' }, 'Sky', h('em', {}, 'forge')), h('div', { class: 'sub' }, 'Proving ground · Sheet 01')),
      h('dl', {}, h('dt', {}, 'Sheet'), dd('sheet'), h('dt', {}, 'Relief'), dd('relief'), h('dt', {}, 'Contours'), dd('ci'), h('dt', {}, 'Obstacles'), dd('obs')),
    );

    // ── setup card
    const seg = h('div', { class: 'seg' });
    const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', style: 'display:none' }) as HTMLInputElement;
    const importRange = h('div', { class: 'import-range' });
    const minIn = h('input', { type: 'number', value: this.importRange.minM, step: 10, title: 'lowest elevation (m)' }) as HTMLInputElement;
    const maxIn = h('input', { type: 'number', value: this.importRange.maxM, step: 10, title: 'highest elevation (m)' }) as HTMLInputElement;
    const onRange = () => { this.importRange = { minM: +minIn.value, maxM: Math.max(+maxIn.value, +minIn.value + 5) }; if (this.spec.terrain.kind === 'imported') this.rebuildWorld(); };
    minIn.addEventListener('change', onRange); maxIn.addEventListener('change', onRange);
    importRange.append(h('div', {}, h('label', { class: 'hint' }, 'low (m)'), minIn), h('div', {}, h('label', { class: 'hint' }, 'high (m)'), maxIn));

    const selectKind = (kind: TerrainKind) => {
      this.spec.terrain.kind = kind;
      seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.kind === kind));
      importRange.classList.toggle('show', kind === 'imported');
      this.rebuildWorld();
    };
    for (const k of KINDS) {
      const b = h('button', { 'data-kind': k.kind, class: k.kind === this.spec.terrain.kind ? 'on' : '' }, k.label);
      b.addEventListener('click', () => (k.kind === 'imported' ? fileInput.click() : selectKind(k.kind)));
      seg.append(b);
    }
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      this.imported = await decodeHeightmap(f);
      selectKind('imported');
    });

    const seedIn = h('input', { type: 'number', value: this.spec.terrain.seed }) as HTMLInputElement;
    seedIn.addEventListener('change', () => { this.spec.terrain.seed = Math.floor(+seedIn.value) || 1; this.rebuildWorld(); });
    const reroll = h('button', { class: 'btn', title: 'new terrain seed' }, '⚄');
    reroll.addEventListener('click', () => { this.spec.terrain.seed = 1 + Math.floor(Math.random() * 99999); seedIn.value = String(this.spec.terrain.seed); this.rebuildWorld(); });

    const W = this.spec.weather;
    const roseArrow = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    roseArrow.innerHTML = '<path d="M28 9 L33 27 L28 23 L23 27 Z" fill="#ff5a14" stroke="#1d3557" stroke-width="1"/><line x1="28" y1="23" x2="28" y2="47" stroke="#1d3557" stroke-width="1.5"/>';
    const rose = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    rose.setAttribute('viewBox', '0 0 56 56');
    rose.innerHTML = '<circle cx="28" cy="28" r="26" fill="none" stroke="#1d3557" stroke-width="1"/><circle cx="28" cy="28" r="21" fill="none" stroke="rgba(29,53,87,.3)" stroke-dasharray="1.5 3"/>' +
      '<text x="28" y="7.5" text-anchor="middle" font-size="7" font-family="IBM Plex Mono" font-weight="600" fill="#1d3557">N</text>';
    rose.append(roseArrow);
    this.ui.roseArrow = roseArrow as unknown as HTMLElement;
    const roseText = h('div', { class: 'hint' });
    this.ui.roseText = roseText;

    const sWind = slider('Wind', 0, 20, 0.5, W.windSpeed, v => `${v.toFixed(1)}`, v => { W.windSpeed = v; this.applyWeather(); });
    const sDir = slider('From', 0, 355, 5, W.windFromDeg, v => `${String(v).padStart(3, '0')}°`, v => { W.windFromDeg = v; this.applyWeather(); });
    const sGust = slider('Gusts', 0, 1, 0.05, W.gusts, v => `${Math.round(v * 100)}%`, v => { W.gusts = v; this.applyWeather(); });
    const sTurb = slider('Ridge turb.', 0, 1, 0.05, W.turbulence, v => `${Math.round(v * 100)}%`, v => { W.turbulence = v; this.applyWeather(); });

    const editBtn = h('button', { class: 'btn' }, 'Edit');
    editBtn.addEventListener('click', () => this.setEditing(!this.editing));
    const clearBtn = h('button', { class: 'btn' }, 'Clear');
    clearBtn.addEventListener('click', () => { this.mission = { ...this.mission, waypoints: [] }; this.resetSim(); this.setEditing(true); });
    const autoBtn = h('button', { class: 'btn' }, 'Auto');
    autoBtn.addEventListener('click', () => {
      this.mission = { ...defaultRoute(this.world, this.spec.terrain.seed + Math.floor(Math.random() * 1000)), cruiseAGL: this.mission.cruiseAGL, cruiseSpeed: this.mission.cruiseSpeed };
      this.resetSim();
    });
    const editHint = h('div', { class: 'hint', style: 'display:none' }, 'Click the relief to add waypoints.');
    this.ui.editBtn = editBtn; this.ui.editHint = editHint;
    const sAgl = slider('Cruise AGL', 15, 120, 5, 45, v => `${v} m`, v => { this.mission = { ...this.mission, cruiseAGL: v }; this.resetSim(); });
    const sSpd = slider('Cruise spd', 3, 15, 0.5, 12, v => `${v.toFixed(1)}`, v => { this.mission = { ...this.mission, cruiseSpeed: v }; this.resetSim(); });

    const trialIn = h('input', { type: 'number', value: this.simSeed }) as HTMLInputElement;
    trialIn.addEventListener('change', () => { this.simSeed = Math.floor(+trialIn.value) || 1; this.resetSim(); });
    const trialRoll = h('button', { class: 'btn', title: 'new trial seed' }, '⚄');
    trialRoll.addEventListener('click', () => { this.simSeed = 1 + Math.floor(Math.random() * 99999); trialIn.value = String(this.simSeed); this.resetSim(); });

    const setup = h('aside', { class: 'card setup' },
      h('h2', {}, 'Test setup', h('small', {}, 'M1 · single airframe')),
      h('section', {}, h('h3', {}, 'Terrain'), seg, fileInput, importRange,
        h('div', { class: 'seedrow' }, h('label', {}, 'World seed'), seedIn, reroll)),
      h('section', {}, h('h3', {}, 'Wind'), h('div', { class: 'windrose' }, rose, h('div', {}, sDir.row, roseText)), sWind.row, sGust.row, sTurb.row),
      h('section', {}, h('h3', {}, 'Mission · waypoint transit'), h('div', { class: 'btns' }, autoBtn, editBtn, clearBtn), editHint, sAgl.row, sSpd.row,
        h('div', { class: 'seedrow' }, h('label', {}, 'Trial seed'), trialIn, trialRoll)),
    );

    // ── transport
    const runBtn = h('button', { class: 'btn signal run' }, '▶ Run');
    runBtn.addEventListener('click', () => this.run());
    const resetBtn = h('button', { class: 'btn' }, 'Reset', h('kbd', {}, 'R'));
    resetBtn.addEventListener('click', () => this.resetSim());
    const speed = h('div', { class: 'speed' });
    for (const s of SPEEDS) {
      const b = h('button', { class: `btn ${s === this.timeScale ? 'on' : ''}` }, `${s}×`);
      b.addEventListener('click', () => { this.timeScale = s; speed.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); });
      speed.append(b);
    }
    const camBtns = h('div', {});
    for (const [m, label, key] of [['orbit', 'Orbit', '1'], ['follow', 'Follow', '2'], ['chart', 'Chart', '3']] as const) {
      const b = h('button', { class: `btn ${m === 'orbit' ? 'on' : ''}`, 'data-mode': m }, label, h('kbd', {}, key));
      b.addEventListener('click', () => this.setCamera(m));
      camBtns.append(b);
    }
    const windBtn = h('button', { class: 'btn on', title: 'wind streaks' }, 'Wind', h('kbd', {}, 'W'));
    windBtn.addEventListener('click', () => { this.showWind = !this.showWind; windBtn.classList.toggle('on', this.showWind); });
    const clock = h('div', { class: 'clock' });
    Object.assign(this.ui, { runBtn, clock, camBtns, windBtn });
    const transport = h('footer', { class: 'card transport' },
      h('div', {}, runBtn, resetBtn), clock, speed, camBtns, h('div', {}, windBtn));

    // ── legend
    const legend = h('div', { class: 'card legend' },
      h('span', {}, h('i', { style: 'background:#ff5a14;clip-path:polygon(50% 0,100% 100%,50% 70%,0 100%)' }), 'Airframe'),
      h('span', {}, h('i', { style: 'border-top:2px dashed #1d3557;height:0;margin-top:4px' }), 'Planned route'),
      h('span', {}, h('i', { style: 'border:2px solid #1d3557;border-radius:50%;width:10px;height:10px' }), 'Waypoint'),
      h('span', {}, h('i', { style: 'background:linear-gradient(90deg,transparent,#48688f);height:2px;margin-top:4px' }), 'Wind'),
      h('span', {}, h('i', { style: 'background:#f6f1e4;border:1px solid #1d3557' }), 'Structure'),
      h('span', {}, h('i', { style: 'background:#1d3557;width:4px;margin:0 13px 0 7px' }), 'Mast'),
      h('div', { class: 'scale' }, h('div', { class: 'bar' }, h('span'), h('span'), h('span'), h('span')), h('div', { class: 'nums' }, h('span', {}, '0'), h('span', {}, '200'), h('span', {}, '400 m'))),
    );

    this.root.append(title, setup, this.telemetry.el, transport, legend);
    this.updateRose();
  }
}
