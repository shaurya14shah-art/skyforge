// Canvas-drawn text for labels that live inside the 3D scene.
import * as THREE from 'three';
import { CSS_FONT_MONO } from './palette';

export interface TextOpts {
  size?: number;          // px on the canvas
  color?: string;
  weight?: number;
  font?: string;
  pad?: number;
  bg?: string | null;
  border?: string | null;
}

export function textCanvas(text: string, o: TextOpts = {}) {
  const size = o.size ?? 48, pad = o.pad ?? Math.round(size * 0.35);
  const font = `${o.weight ?? 600} ${size}px ${o.font ?? CSS_FONT_MONO}`;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + pad * 2;
  const h = Math.ceil(size * 1.3) + pad * 2;
  c.width = w; c.height = h;
  ctx.font = font;
  if (o.bg) { ctx.fillStyle = o.bg; ctx.fillRect(0, 0, w, h); }
  if (o.border) { ctx.strokeStyle = o.border; ctx.lineWidth = Math.max(2, size / 14); ctx.strokeRect(1.5, 1.5, w - 3, h - 3); }
  ctx.fillStyle = o.color ?? '#1d3557';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, w / 2, h / 2 + size * 0.04);
  return c;
}

/** A label lying flat on the table (rotated into the ground plane), world-sized. */
export function flatLabel(text: string, heightM: number, o: TextOpts = {}) {
  const c = textCanvas(text, o);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const aspect = c.width / c.height;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(heightM * aspect, heightM), mat);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/** A billboard label whose on-screen size stays roughly constant. */
export function spriteLabel(text: string, o: TextOpts = {}) {
  const c = textCanvas(text, o);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, sizeAttenuation: false });
  const s = new THREE.Sprite(mat);
  const hPx = 0.024;
  s.userData.base = [hPx * c.width / c.height, hPx];
  s.scale.set(s.userData.base[0] * zoomK, s.userData.base[1] * zoomK, 1);
  s.renderOrder = 10;
  SPRITES.add(s);
  mat.addEventListener('dispose', () => SPRITES.delete(s));
  return s;
}

const SPRITES = new Set<THREE.Sprite>();
let zoomK = 1;
export function setLabelZoom(k: number) {
  if (Math.abs(k - zoomK) < 1e-3) return;
  zoomK = k;
  for (const s of SPRITES) s.scale.set(s.userData.base[0] * k, s.userData.base[1] * k, 1);
}
