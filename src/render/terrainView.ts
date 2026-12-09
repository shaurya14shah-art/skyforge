// Sand-table terrain: low-poly heightfield with hypsometric bands, ink contour lines
// and a map grid painted on; stratified plinth walls; hatched sea; coordinate
// labels printed on the paper around it.
import * as THREE from 'three';
import type { Terrain } from '../sim';
import { PAL } from './palette';
import { flatLabel } from './labels';

export const GRID_M = 200;

export function contourInterval(relief: number) {
  for (const c of [2, 5, 10, 20, 25, 50, 100, 200]) if (relief / c <= 26) return c;
  return 500;
}

export class TerrainView {
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh;
  readonly baseY: number;
  readonly interval: number;

  constructor(private terrain: Terrain) {
    const t = terrain;
    const relief = Math.max(t.max - t.min, 10);
    this.interval = contourInterval(relief);
    this.baseY = Math.min(t.min, t.seaLevel ?? Infinity) - 90 - relief * 0.12;

    this.mesh = this.buildSurface();
    this.group.add(this.mesh);
    this.group.add(this.buildWalls());
    if (t.seaLevel !== null) this.group.add(this.buildSea());
    this.group.add(this.buildBase());
    this.group.add(this.buildEdgeLabels());
  }

  private buildSurface() {
    const t = this.terrain, r = t.res;
    const pos = new Float32Array(r * r * 3);
    for (let j = 0; j < r; j++) for (let i = 0; i < r; i++) {
      const k = (j * r + i) * 3;
      pos[k] = t.gx(i); pos[k + 1] = t.h(i, j); pos[k + 2] = -t.gy(j);
    }
    const idx = new Uint32Array((r - 1) * (r - 1) * 6);
    let n = 0;
    for (let j = 0; j < r - 1; j++) for (let i = 0; i < r - 1; i++) {
      const a = j * r + i, b = a + 1, c = a + r, d = c + 1; // a=00 b=10 c=01 d=11 (matches sim)
      idx[n++] = a; idx[n++] = b; idx[n++] = c;
      idx[n++] = d; idx[n++] = c; idx[n++] = b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();

    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, metalness: 0, flatShading: true });
    const u = {
      uMinH: { value: t.min }, uMaxH: { value: t.max }, uInterval: { value: this.interval },
      uGrid: { value: GRID_M }, uSea: { value: t.seaLevel ?? -1e6 },
      uLow: { value: new THREE.Color(0xece3cc) }, uMid: { value: new THREE.Color(0xdccca6) },
      uHigh: { value: new THREE.Color(0xc8b48a) }, uTop: { value: new THREE.Color(0xf0ebdf) },
      uInk: { value: new THREE.Color(PAL.ink) },
    };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vWPos;
uniform float uMinH, uMaxH, uInterval, uGrid, uSea;
uniform vec3 uLow, uMid, uHigh, uTop, uInk;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
{
  float h = vWPos.y;
  float span = max(uMaxH - uMinH, 1.0);
  float bandIdx = floor(h / uInterval);
  float bt = clamp((bandIdx * uInterval - uMinH) / span, 0.0, 1.0);
  vec3 col = bt < 0.5 ? mix(uLow, uMid, bt * 2.0)
           : bt < 0.86 ? mix(uMid, uHigh, (bt - 0.5) / 0.36)
           : mix(uHigh, uTop, (bt - 0.86) / 0.14);
  col *= 1.0 - 0.03 * mod(bandIdx, 2.0);

  float f = h / uInterval;
  float fw = fwidth(f);
  float d = abs(fract(f + 0.5) - 0.5) / max(fw, 1e-4);
  float isIndex = 1.0 - step(0.5, abs(mod(floor(f + 0.5), 5.0)));
  float lw = mix(0.7, 1.6, isIndex);
  float line = 1.0 - smoothstep(lw * 0.5, lw * 0.5 + 0.9, d);
  line *= 1.0 - smoothstep(0.3, 0.75, fw);
  col = mix(col, uInk, line * mix(0.5, 0.85, isIndex));

  vec2 g = vWPos.xz / uGrid;
  vec2 gw = max(fwidth(g), vec2(1e-4));
  vec2 gd = abs(fract(g + 0.5) - 0.5) / gw;
  float gl = 1.0 - smoothstep(0.3, 1.2, min(gd.x, gd.y));
  col = mix(col, uInk, gl * 0.2);

  if (uSea > -1e5) {
    float sd = abs(h - uSea - 0.4) / max(fwidth(h), 1e-4);
    col = mix(col, uInk, (1.0 - smoothstep(0.8, 2.2, sd)) * 0.9);
  }
  diffuseColor.rgb = col;
}`);
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = 'terrain';
    return mesh;
  }

  /** Four plinth walls from the terrain edge down to the base. */
  private buildWalls() {
    const t = this.terrain, r = t.res, sea = t.seaLevel;
    const pos: number[] = [], ground: number[] = [], idx: number[] = [];
    const side = (pts: [number, number, number][]) => {
      const start = pos.length / 3;
      for (const [x, y, h] of pts) {
        const top = sea !== null ? Math.max(h, sea) : h;
        pos.push(x, top, -y, x, this.baseY, -y);
        ground.push(h, h);
      }
      for (let k = 0; k < pts.length - 1; k++) {
        const a = start + k * 2, b = a + 1, c = a + 2, d = a + 3;
        idx.push(a, b, c, b, d, c);
      }
    };
    const S = [], N = [], W = [], E = [];
    for (let i = 0; i < r; i++) {
      S.push([t.gx(i), t.gy(0), t.h(i, 0)] as [number, number, number]);
      N.push([t.gx(r - 1 - i), t.gy(r - 1), t.h(r - 1 - i, r - 1)] as [number, number, number]);
      W.push([t.gx(0), t.gy(r - 1 - i), t.h(0, r - 1 - i)] as [number, number, number]);
      E.push([t.gx(r - 1), t.gy(i), t.h(r - 1, i)] as [number, number, number]);
    }
    side(S); side(E); side(N); side(W);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aGround', new THREE.Float32BufferAttribute(ground, 1));
    g.setIndex(idx);
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, side: THREE.DoubleSide });
    const u = {
      uA: { value: new THREE.Color(0xd8c7a0) }, uB: { value: new THREE.Color(0xcab58a) },
      uInk: { value: new THREE.Color(PAL.ink) }, uSeaC: { value: new THREE.Color(PAL.sea) },
      uBase: { value: this.baseY }, uStrata: { value: Math.max(12, (t.max - this.baseY) / 9) },
    };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aGround;\nvarying float vGround;\nvarying vec3 vWPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvGround = aGround;\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vGround;\nvarying vec3 vWPos;\nuniform vec3 uA, uB, uInk, uSeaC;\nuniform float uBase, uStrata;')
        .replace('#include <color_fragment>', `#include <color_fragment>
{
  float y = vWPos.y;
  // wavy strata, like layered sand
  float wob = sin((vWPos.x + vWPos.z) * 0.013) * uStrata * 0.18 + sin((vWPos.x - vWPos.z) * 0.031) * uStrata * 0.07;
  float s = (y - uBase + wob) / uStrata;
  float band = floor(s);
  vec3 col = mod(band, 2.0) < 1.0 ? uA : uB;
  float fw = max(fwidth(s), 1e-4);
  float edge = abs(fract(s + 0.5) - 0.5) / fw;
  col = mix(col, uInk, (1.0 - smoothstep(0.4, 1.3, edge)) * 0.35);
  if (y > vGround + 0.01) {
    col = uSeaC;
    float hz = abs(fract(y / 4.0) - 0.5) / max(fwidth(y / 4.0), 1e-4);
    col = mix(col, uInk, (1.0 - smoothstep(0.3, 1.0, hz)) * 0.25);
  }
  // darker foot
  col *= mix(0.82, 1.0, smoothstep(uBase, uBase + uStrata * 0.6, y));
  diffuseColor.rgb = col;
}`);
    };
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    return mesh;
  }

  private buildSea() {
    const t = this.terrain;
    const g = new THREE.PlaneGeometry(t.size, t.size, 1, 1);
    g.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({ color: PAL.sea, roughness: 0.6, metalness: 0 });
    const u = { uInk: { value: new THREE.Color(PAL.seaInk) } };
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nuniform vec3 uInk;')
        .replace('#include <color_fragment>', `#include <color_fragment>
{
  float k = (vWPos.x + vWPos.z) / 14.0;
  float d = abs(fract(k) - 0.5) / max(fwidth(k), 1e-4);
  float hatch = 1.0 - smoothstep(0.3, 1.1, d);
  diffuseColor.rgb = mix(diffuseColor.rgb, uInk, hatch * 0.28);
}`);
    };
    const m = new THREE.Mesh(g, mat);
    m.position.y = (t.seaLevel ?? 0) + 0.25;
    m.receiveShadow = true;
    return m;
  }

  private buildBase() {
    const t = this.terrain;
    const lip = 26, depth = 14;
    const g = new THREE.BoxGeometry(t.size + lip * 2, depth, t.size + lip * 2);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: PAL.ink, roughness: 0.85 }));
    m.position.y = this.baseY - depth / 2;
    m.castShadow = true; m.receiveShadow = true;
    return m;
  }

  private buildEdgeLabels() {
    const t = this.terrain, g = new THREE.Group();
    const y = this.baseY - 14 + 0.6;
    const off = t.half + 95;
    for (let v = 0; v <= t.size + 1e-6; v += GRID_M) {
      const txt = String(Math.round(v / 100)).padStart(2, '0');
      const p = -t.half + v;
      for (const [x, z] of [[p, off], [p, -off], [-off, -p], [off, -p]]) {
        const l = flatLabel(txt, 44, { color: '#1d3557', size: 64, weight: 600 });
        l.position.set(x, y, z);
        g.add(l);
      }
    }
    // tick marks from the base to the labels
    const ticks: number[] = [];
    for (let v = 0; v <= t.size + 1e-6; v += GRID_M) {
      const p = -t.half + v;
      const a = t.half + 30, b = t.half + 62;
      ticks.push(p, y, a, p, y, b, p, y, -a, p, y, -b, -a, y, p, -b, y, p, a, y, p, b, y, p);
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3));
    g.add(new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ color: PAL.ink, transparent: true, opacity: 0.7 })));
    // compass N on the north edge
    const n = flatLabel('N', 80, { color: '#ff5a14', size: 96, weight: 700 });
    n.position.set(0, y, -(t.half + 190));
    g.add(n);
    return g;
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach(x => x.dispose());
      else if (mat) {
        (mat as THREE.MeshBasicMaterial).map?.dispose();
        mat.dispose();
      }
    });
  }
}
