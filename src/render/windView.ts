// Wind made visible: short ink streaks advected through the live wind field.
// Purely visual — uses Math.random, never touches sim state.
import * as THREE from 'three';
import type { World } from '../sim';
import { PAL } from './palette';

const N = 420;

export class WindView {
  readonly group = new THREE.Group();
  private pos = new Float32Array(N * 4 * 3);
  private col = new Float32Array(N * 4 * 4);
  private px = new Float32Array(N); private py = new Float32Array(N); private pz = new Float32Array(N);
  private life = new Float32Array(N); private maxLife = new Float32Array(N);
  private lines: THREE.Mesh;
  private tmp = { x: 0, y: 0, z: 0 };
  private world: World | null = null;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 0; i < N; i++) { const a = i * 4; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    g.setIndex(idx);
    // tapered strokes: quads, wide at the head, fading to a point at the tail
    this.lines = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 4;
    this.group.add(this.lines);
  }

  setWorld(w: World) {
    this.world = w;
    for (let i = 0; i < N; i++) this.spawn(i, true);
  }

  private spawn(i: number, scatter: boolean) {
    const t = this.world!.terrain;
    const S = t.size * 0.5;
    this.px[i] = (Math.random() * 2 - 1) * S;
    this.py[i] = (Math.random() * 2 - 1) * S;
    this.pz[i] = t.groundAt(this.px[i], this.py[i]) + 15 + Math.random() * 130;
    this.maxLife[i] = 3 + Math.random() * 4;
    this.life[i] = scatter ? Math.random() * this.maxLife[i] : 0;
  }

  update(dt: number, simT: number, visible: boolean, scale = 1) {
    this.group.visible = visible;
    if (!visible || !this.world) return;
    const w = this.world, t = w.terrain;
    const ink = new THREE.Color(PAL.ink);
    for (let i = 0; i < N; i++) {
      this.life[i] += dt;
      if (this.life[i] > this.maxLife[i] || !t.inside(this.px[i], this.py[i])) { this.spawn(i, false); }
      const v = w.wind.at(this.px[i], this.py[i], this.pz[i], simT, this.tmp);
      this.px[i] += v.x * dt * 6; this.py[i] += v.y * dt * 6; this.pz[i] += v.z * dt * 6;
      const g = t.groundAt(this.px[i], this.py[i]);
      if (this.pz[i] < g + 8) this.pz[i] = g + 8;
      const tail = 9;
      const hx = this.px[i], hy = this.pz[i], hz = -this.py[i];
      const tx = hx - v.x * tail, ty = hy - v.z * tail, tz = hz + v.y * tail;
      let nx = -(hz - tz), nz = hx - tx;
      const nl = Math.hypot(nx, nz) || 1;
      const wHead = 1.8 * scale, wTail = 0.4 * scale;
      nx /= nl; nz /= nl;
      const o = i * 12;
      const P = this.pos;
      P[o] = hx + nx * wHead; P[o + 1] = hy; P[o + 2] = hz + nz * wHead;
      P[o + 3] = hx - nx * wHead; P[o + 4] = hy; P[o + 5] = hz - nz * wHead;
      P[o + 6] = tx + nx * wTail; P[o + 7] = ty; P[o + 8] = tz + nz * wTail;
      P[o + 9] = tx - nx * wTail; P[o + 10] = ty; P[o + 11] = tz - nz * wTail;
      const lf = this.life[i] / this.maxLife[i];
      const a = Math.sin(Math.PI * lf) * 0.85;
      const c = i * 16;
      for (let k = 0; k < 4; k++) {
        const q = c + k * 4;
        this.col[q] = ink.r; this.col[q + 1] = ink.g; this.col[q + 2] = ink.b; this.col[q + 3] = k < 2 ? a : 0;
      }
    }
    const g = this.lines.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }
}
