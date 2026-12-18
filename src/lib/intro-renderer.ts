/**
 * Canvas-2D renderer for the futuristic blue 4-stage RIVET intro.
 * Projects a miniature 3D retail network (towers, grid, feedback cards, cobalt neural hub)
 * followed by a brushed chrome & electric-cobalt RIVET reveal. Zero external dependencies.
 */
import {
  FALCON_REVEAL,
  FEEDBACK_SNIPPETS,
  LETTER_LOCK_TIMES,
  LIGHT_SWEEP,
  LOGO_IMPACT_TIME,
  SNIPPET_TRAVEL,
  WORDMARK,
  INTRO_COLORS as C,
  backdropAlpha,
  clamp01,
  easeInOutCubic,
  easeOutCubic,
  letterProgress,
  logoAlpha,
  span,
} from './intro-timeline';

type V3 = [number, number, number];
export interface IntroRenderer {
  render(t: number): void;
  resize(): void;
  dispose(): void;
}

const FONT_STACK = '"Manrope Variable", Manrope, "Segoe UI", system-ui, sans-serif';
const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
const lerp = (a: number, b: number, x: number) => a + (b - a) * x;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Store {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  on: number;
}
interface Mote {
  x: number;
  y: number;
  z: number;
  s: number;
  cobalt: boolean;
  ph: number;
}

function buildWorld() {
  const r = rng(20261212);
  const stores: Store[] = [];
  for (let i = 0; i < 14; i++) {
    const ang = i * 2.399963;
    const rad = 1.35 * Math.sqrt(i + 0.9);
    stores.push({
      x: Math.cos(ang) * rad + (r() - 0.5) * 0.35,
      z: Math.sin(ang) * rad + (r() - 0.5) * 0.35,
      w: 0.7 + r() * 0.45,
      d: 0.62 + r() * 0.4,
      h: 0.52 + r() * 0.98,
      on: 0.45 + i * 0.1 + r() * 0.08,
    });
  }
  const edges: [number, number][] = [];
  const seen = new Set<string>();
  stores.forEach((a, i) => {
    stores
      .map((b, j) => ({ j, d: Math.hypot(a.x - b.x, a.z - b.z) }))
      .filter((o) => o.j !== i)
      .sort((p, q) => p.d - q.d)
      .slice(0, 2)
      .forEach((o) => {
        const k = i < o.j ? `${i}-${o.j}` : `${o.j}-${i}`;
        if (!seen.has(k)) {
          seen.add(k);
          edges.push([i, o.j]);
        }
      });
  });
  const motes: Mote[] = Array.from({ length: 84 }, () => ({
    x: (r() - 0.5) * 18,
    y: r() * 5,
    z: (r() - 0.5) * 18,
    s: 0.65 + r() * 1.35,
    cobalt: r() < 0.35,
    ph: r() * 6.28,
  }));
  return { stores, edges, motes };
}

export function createIntroRenderer(canvas: HTMLCanvasElement): IntroRenderer | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const world = buildWorld();
  const mobile = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 640px)').matches === true;
  let W = 0,
    H = 0,
    dpr = 1;
  let lowQuality = mobile;
  let sprites: { canvas: HTMLCanvasElement; w: number; h: number; ox: number; oy: number; x: number; y: number }[] = [];
  let falconLayer: HTMLCanvasElement | null = null;
  const falconImg: HTMLImageElement | null = typeof Image !== 'undefined' ? new Image() : null;
  if (falconImg) {
    falconImg.decoding = 'async';
    falconImg.src = '/brand/falcon.png';
  }
  let logoLayer: HTMLCanvasElement | null = null;
  let spritesFor = '';
  let slow = 0,
    frames = 0,
    lastT = -1;
  let disposed = false;

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2);
    W = Math.max(2, Math.round((rect.width || window.innerWidth) * dpr));
    H = Math.max(2, Math.round((rect.height || window.innerHeight) * dpr));
    canvas.width = W;
    canvas.height = H;
    spritesFor = '';
  };

  const cam = { yaw: 0, pitch: 0.62, dist: 14, F: 1, cx: 0, cy: 0 };
  const setCamera = (t: number) => {
    const portrait = H > W * 1.1;
    cam.yaw = -0.5 + t * 0.04;
    cam.pitch = 0.66 - 0.06 * easeInOutCubic(span(t, 4.8, 7.8));
    cam.dist = (portrait ? 27 : 21.5) - (portrait ? 6.5 : 5.8) * easeInOutCubic(span(t, 0, 8.0));
    cam.F = Math.min(W, H * (portrait ? 0.9 : 1.55)) * 1.02;
    cam.cx = W / 2;
    cam.cy = H * (portrait ? 0.5 : 0.54);
  };

  const project = (p: V3) => {
    const c = Math.cos(cam.yaw),
      s = Math.sin(cam.yaw);
    const x1 = p[0] * c - p[2] * s,
      z1 = p[0] * s + p[2] * c;
    const cp = Math.cos(cam.pitch),
      sp = Math.sin(cam.pitch);
    const y2 = p[1] * cp - z1 * sp,
      z2 = p[1] * sp + z1 * cp;
    const zc = z2 + cam.dist;
    const k = cam.F / Math.max(0.5, zc);
    return { x: cam.cx + x1 * k, y: cam.cy - y2 * k, k, z: zc };
  };

  const glow = (x: number, y: number, r: number, color: string, a: number) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(color, a));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };

  const poly = (pts: { x: number; y: number }[], fill: string, stroke?: string) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(1, dpr * 0.8);
      ctx.stroke();
    }
  };

  const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  const HUB: V3 = [0, 3.3, 0];
  const topOf = (s: Store): V3 => [s.x, s.h + 0.12, s.z];
  const arc = (a: V3, b: V3, u: number): V3 => [
    lerp(a[0], b[0], u),
    lerp(a[1], b[1], u) + Math.sin(u * Math.PI) * 1.1,
    lerp(a[2], b[2], u),
  ];

  const drawBackdrop = (t: number) => {
    const a = backdropAlpha(t);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = C.midnight;
    ctx.fillRect(0, 0, W, H);
    const lift = 0.25 + 0.55 * easeInOutCubic(span(t, 4.8, 8.2));
    const g = ctx.createRadialGradient(W / 2, H * 0.48, 0, W / 2, H * 0.48, Math.max(W, H) * 0.72);
    g.addColorStop(0, rgba(C.steel, 0.75 * lift + 0.18));
    g.addColorStop(0.55, rgba(C.navy, 0.35));
    g.addColorStop(1, rgba(C.charcoal, 0.96));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  };

  const drawGround = (t: number, alpha: number) => {
    const fade = easeOutCubic(span(t, 0, 1.3)) * alpha;
    if (fade <= 0.01) return;
    ctx.lineWidth = Math.max(1, dpr * 0.6);
    for (let i = -9; i <= 9; i++) {
      for (const horizontal of [true, false]) {
        const a = project(horizontal ? [-9, 0, i] : [i, 0, -9]);
        const b = project(horizontal ? [9, 0, i] : [i, 0, 9]);
        ctx.strokeStyle = rgba(C.glow, 0.12 * fade * Math.max(0, 1 - Math.abs(i) / 9.5));
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
    const c = project([0, 0, 0]);
    glow(c.x, c.y, (cam.F * 0.58) / cam.dist * 4, C.cobalt, 0.45 * fade);
  };

  const drawRoads = (t: number, alpha: number) => {
    world.edges.forEach(([i, j], n) => {
      const a = world.stores[i],
        b = world.stores[j];
      const p = easeOutCubic(span(t, 0.45 + n * 0.05, 1.9 + n * 0.05));
      if (p <= 0) return;
      const A = project([a.x, 0.01, a.z]);
      const B = project([lerp(a.x, b.x, p), 0.01, lerp(a.z, b.z, p)]);
      ctx.strokeStyle = rgba(C.pale, 0.28 * alpha);
      ctx.lineWidth = Math.max(1, dpr);
      ctx.beginPath();
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
      ctx.stroke();
    });
  };

  const drawBuildings = (t: number, alpha: number) => {
    const order = world.stores.map((s, i) => ({ s, i, z: project([s.x, 0, s.z]).z })).sort((p, q) => q.z - p.z);
    order.forEach(({ s, i }) => {
      const grow = easeOutCubic(span(t, 0.15 + i * 0.07, 1.45 + i * 0.07));
      if (grow <= 0) return;
      const h = s.h * grow,
        hw = s.w / 2,
        hd = s.d / 2;
      const c: V3[] = [
        [-hw, -hd],
        [hw, -hd],
        [hw, hd],
        [-hw, hd],
      ].map(([dx, dz]) => [s.x + dx, 0, s.z + dz] as V3);
      const base = c.map((p) => project(p));
      const top = c.map((p) => project([p[0], h, p[2]]));
      ctx.save();
      ctx.globalAlpha = alpha;
      const sides = [0, 1, 2, 3].map((k) => ({ k, z: (base[k].z + base[(k + 1) % 4].z) / 2 })).sort((p, q) => q.z - p.z);
      sides.forEach(({ k }, idx) => {
        const n = (k + 1) % 4;
        const col = ['#0f2038', '#142a48', '#12243f', '#19355a'][k];
        poly([base[k], base[n], top[n], top[k]], col, rgba(C.glow, idx > 1 ? 0.34 : 0.16));
      });
      poly(top, '#1e3e68', rgba(C.pale, 0.55));
      ctx.restore();
    });
  };

  const beaconIntensity = (s: Store, t: number, pulse: number) =>
    easeOutCubic(span(t, s.on, s.on + 0.45)) * (0.75 + 0.25 * Math.sin(t * 2.2 + s.on * 5)) + pulse;

  const absorbPulse = (si: number, t: number) => {
    let p = 0;
    FEEDBACK_SNIPPETS.forEach((f) => {
      if (f.store % world.stores.length !== si) return;
      const at = f.at + SNIPPET_TRAVEL;
      if (t >= at && t < at + 0.7) p += (1 - (t - at) / 0.7) * 1.1;
    });
    return p;
  };

  const drawBeacons = (t: number, alpha: number) => {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    world.stores.forEach((s, i) => {
      const k = beaconIntensity(s, t, absorbPulse(i, t));
      if (k <= 0.02) return;
      const P = project(topOf(s));
      glow(P.x, P.y, P.k * 0.34, C.glow, Math.min(0.8, 0.4 * k) * alpha);
      ctx.fillStyle = rgba(C.pale, Math.min(1, 0.92 * k) * alpha);
      ctx.beginPath();
      ctx.arc(P.x, P.y, Math.max(1.5, P.k * 0.045), 0, Math.PI * 2);
      ctx.fill();
      if (!lowQuality) {
        const G = project([s.x, 0.02, s.z]);
        glow(G.x, G.y, P.k * 0.55, C.cobalt, 0.14 * k * alpha);
      }
    });
    ctx.restore();
  };

  const drawMotes = (t: number, alpha: number) => {
    const count = lowQuality ? 38 : world.motes.length;
    ctx.save();
    for (let i = 0; i < count; i++) {
      const m = world.motes[i];
      const P = project([m.x + Math.sin(t * 0.25 + m.ph) * 0.35, (m.y + t * 0.1 * m.s) % 5, m.z + Math.cos(t * 0.22 + m.ph) * 0.35]);
      const fade = clamp01(P.k / (cam.F / cam.dist)) * 0.52 * alpha * easeOutCubic(span(t, 0.1, 1.3));
      ctx.fillStyle = m.cobalt ? rgba(C.glow, fade) : rgba(C.frost, fade * 0.65);
      ctx.beginPath();
      ctx.arc(P.x, P.y, Math.max(0.8, m.s * dpr * 0.78), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  const drawFeedback = (t: number, alpha: number) => {
    const fs = (mobile ? 11 : 13) * dpr;
    FEEDBACK_SNIPPETS.forEach((f, idx) => {
      const store = world.stores[f.store % world.stores.length];
      const u = (t - f.at) / SNIPPET_TRAVEL;
      if (u < 0 || u > 1.15) return;
      const ang = idx * 1.45 + 0.6;
      const start: V3 = [store.x + Math.cos(ang) * 3.1, 2.5 + (idx % 3) * 0.45, store.z + Math.sin(ang) * 3.1];
      const end = topOf(store);
      const e = easeInOutCubic(clamp01(u));
      const pos = arc(start, end, e);
      const P = project(pos);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let k = 1; k <= (lowQuality ? 6 : 11); k++) {
        const q = project(arc(start, end, Math.max(0, e - k * 0.036)));
        ctx.fillStyle = rgba(C.glow, (0.48 - k * 0.038) * alpha * clamp01(u * 3));
        ctx.beginPath();
        ctx.arc(q.x, q.y, Math.max(0.8, (3.0 - k * 0.2) * dpr * 0.6), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      const appear = easeOutCubic(span(u, 0, 0.2));
      const absorb = 1 - span(u, 0.78, 1.0);
      const a = appear * absorb * alpha;
      if (a <= 0.01) return;
      const sc = clamp01(P.k / (cam.F / cam.dist)) * 0.34 + 0.8;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(P.x, P.y - 14 * dpr);
      ctx.scale(sc * (0.94 + 0.06 * appear), sc * (0.94 + 0.06 * appear));
      ctx.font = `600 ${fs}px ${FONT_STACK}`;
      const tw = ctx.measureText(f.text).width,
        pw = tw + 26 * dpr,
        ph = fs * 2.1;
      roundRect(-pw / 2, -ph / 2, pw, ph, 8 * dpr);
      ctx.fillStyle = rgba(C.navy, 0.88);
      ctx.fill();
      ctx.strokeStyle = rgba(C.glow, 0.42);
      ctx.lineWidth = dpr;
      ctx.stroke();
      ctx.fillStyle = C.glow;
      ctx.fillRect(-pw / 2 + 6 * dpr, -ph / 2 + 7 * dpr, 2.5 * dpr, ph - 14 * dpr);
      ctx.fillStyle = C.frost;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(f.text, -pw / 2 + 15 * dpr, 1 * dpr);
      ctx.restore();
    });
  };

  const drawIntelligence = (t: number, alpha: number) => {
    const form = easeInOutCubic(span(t, 4.9, 7.2));
    if (form <= 0) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    world.edges.forEach(([i, j], n) => {
      const p = easeOutCubic(span(t, 4.9 + n * 0.08, 6.4 + n * 0.08));
      if (p <= 0) return;
      const a = project(topOf(world.stores[i])),
        b0 = world.stores[j];
      const b = project([lerp(world.stores[i].x, b0.x, p), lerp(world.stores[i].h, b0.h, p) + 0.12, lerp(world.stores[i].z, b0.z, p)]);
      for (const [lw, la] of [
        [4.2, 0.12],
        [1.5, 0.78],
      ]) {
        ctx.strokeStyle = rgba(C.glow, la * alpha);
        ctx.lineWidth = lw * dpr * 0.6;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    });
    world.stores.forEach((s, i) => {
      const t0 = 5.1 + (i % 7) * 0.24;
      const loop = ((t - t0) / 1.45) % 1;
      if (t < t0 || t > 8.2) return;
      const pos = arc(topOf(s), HUB, loop < 0 ? loop + 1 : loop);
      const P = project(pos);
      glow(P.x, P.y, 9 * dpr, C.glow, 0.52 * alpha);
      ctx.fillStyle = rgba(C.frost, 0.92 * alpha);
      ctx.beginPath();
      ctx.arc(P.x, P.y, 1.6 * dpr, 0, Math.PI * 2);
      ctx.fill();
    });
    const H0 = project(HUB),
      G = project([0, 0, 0]);
    ctx.strokeStyle = rgba(C.cobalt, 0.34 * form * alpha);
    ctx.lineWidth = dpr;
    ctx.beginPath();
    ctx.moveTo(G.x, G.y);
    ctx.lineTo(H0.x, H0.y);
    ctx.stroke();
    glow(H0.x, H0.y, H0.k * (0.85 + 1.85 * form), C.cobalt, (0.28 + 0.5 * form) * alpha);
    ctx.strokeStyle = rgba(C.glow, 0.72 * form * alpha);
    ctx.lineWidth = 1.4 * dpr;
    for (let r = 0; r < 3; r++) {
      ctx.beginPath();
      ctx.ellipse(H0.x, H0.y, H0.k * (0.35 + r * 0.22) * form, H0.k * (0.35 + r * 0.22) * form * 0.45, t * (r % 2 ? -0.55 : 0.75), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = rgba(C.frost, alpha);
    ctx.beginPath();
    ctx.arc(H0.x, H0.y, Math.max(2, H0.k * 0.07) * form, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const buildSprites = () => {
    const portrait = H > W * 1.1;
    const targetW = Math.min(W * (portrait ? 0.86 : 0.62), 1040 * dpr);
    const meas = document.createElement('canvas').getContext('2d');
    if (!meas) return;
    meas.font = `800 100px ${FONT_STACK}`;
    const units = WORDMARK.map((l) => meas.measureText(l).width / 100);
    const gapU = 0.17;
    const fs = targetW / (units.reduce((a, b) => a + b, 0) + gapU * 4);
    const depth = Math.max(6, fs * 0.075);
    const pad = Math.ceil(fs * 0.12);
    const totalW = targetW;
    let x = (W - totalW) / 2;
    const baseY = H * (portrait ? 0.42 : 0.41) + fs * 0.36;
    sprites = WORDMARK.map((l, i) => {
      const lw = units[i] * fs;
      const cw = Math.ceil(lw + pad * 2 + depth),
        ch = Math.ceil(fs * 1.1 + pad * 2 + depth);
      const cv = document.createElement('canvas');
      cv.width = cw;
      cv.height = ch;
      const g = cv.getContext('2d')!;
      g.font = `800 ${fs}px ${FONT_STACK}`;
      g.textBaseline = 'alphabetic';
      const bx = pad,
        by = pad + fs * 0.9;

      for (let d = Math.ceil(depth); d >= 1; d--) {
        const gr = g.createLinearGradient(0, by - fs * 0.8, 0, by);
        gr.addColorStop(0, '#1e3a63');
        gr.addColorStop(1, '#060c18');
        g.fillStyle = gr;
        g.fillText(l, bx + d * 0.55, by + d * 0.8);
      }
      g.strokeStyle = '#070D19';
      g.lineWidth = Math.max(2, fs * 0.02);
      g.lineJoin = 'round';
      g.strokeText(l, bx, by);

      const layer = document.createElement('canvas');
      layer.width = cw;
      layer.height = ch;
      const f = layer.getContext('2d')!;
      f.font = g.font;
      f.textBaseline = 'alphabetic';
      const fg = f.createLinearGradient(0, by - fs * 0.8, 0, by);
      fg.addColorStop(0, '#F1F6FF');
      fg.addColorStop(0.38, '#C8DCFA');
      fg.addColorStop(0.65, '#96B5E2');
      fg.addColorStop(0.88, '#D7E7FF');
      fg.addColorStop(1, '#6E95C9');
      f.fillStyle = fg;
      f.fillText(l, bx, by);
      f.globalCompositeOperation = 'source-atop';
      const blueRim = f.createLinearGradient(0, by - fs * 0.3, 0, by);
      blueRim.addColorStop(0, rgba(C.glow, 0));
      blueRim.addColorStop(1, rgba(C.glow, 0.32));
      f.fillStyle = blueRim;
      f.fillRect(0, 0, cw, ch);
      g.drawImage(layer, 0, 0);
      g.globalCompositeOperation = 'source-over';
      g.strokeStyle = 'rgba(241,246,255,0.65)';
      g.lineWidth = Math.max(1, fs * 0.008);
      g.strokeText(l, bx - 0.5, by - 0.5);
      const sp = { canvas: cv, w: cw, h: ch, ox: pad + lw / 2, oy: by - fs * 0.36, x: x + lw / 2, y: baseY - fs * 0.36 };
      x += lw + gapU * fs;
      return sp;
    });
    logoLayer = document.createElement('canvas');
    logoLayer.width = W;
    logoLayer.height = H;
    spritesFor = `${W}x${H}`;
  };

  const FLY: { dx: number; dy: number; s: number; rot: number; yaw: number }[] = [
    { dx: -0.82, dy: 0.08, s: 1.0, rot: -0.4, yaw: 1.1 },
    { dx: 0.08, dy: -0.95, s: 1.0, rot: 0.3, yaw: -1.0 },
    { dx: 0, dy: 0.12, s: 2.2, rot: 0, yaw: 0.7 },
    { dx: 0.16, dy: 0.95, s: 1.0, rot: -0.3, yaw: 1.0 },
    { dx: 0.82, dy: -0.08, s: 1.0, rot: 0.4, yaw: -1.1 },
  ];

  const drawLogo = (t: number) => {
    if (t < LETTER_LOCK_TIMES[0] - 0.55) return;
    if (spritesFor !== `${W}x${H}`) buildSprites();
    if (!logoLayer || !sprites.length) return;
    const lc = logoLayer.getContext('2d')!;
    lc.setTransform(1, 0, 0, 1, 0, 0);
    lc.clearRect(0, 0, W, H);
    sprites.forEach((sp, i) => {
      const { flight, locked, settle } = letterProgress(i, t);
      if (flight <= 0) return;
      const fy = FLY[i];
      const draw = (f: number, a: number) => {
        const x = lerp(sp.x + fy.dx * W * 0.45, sp.x, f);
        const y = lerp(sp.y + fy.dy * H * 0.45, sp.y, f) + (locked ? Math.sin(settle * Math.PI * 2) * (1 - settle) * 3.5 * dpr : 0);
        const sc = lerp(fy.s, 1, f);
        lc.save();
        lc.globalAlpha = a * clamp01(f * 3);
        lc.translate(x, y);
        lc.rotate(fy.rot * (1 - f));
        lc.scale(Math.max(0.08, Math.abs(Math.cos(fy.yaw * (1 - f)))) * sc, sc);
        lc.drawImage(sp.canvas, -sp.ox, -sp.oy);
        lc.restore();
      };
      if (!locked && !lowQuality) {
        draw(Math.max(0, flight - 0.12), 0.12);
      }
      draw(flight, 1);
    });

    const sw = span(t, LIGHT_SWEEP.start, LIGHT_SWEEP.end);
    if (sw > 0 && sw < 1) {
      const x0 = sprites[0].x - sprites[0].w / 2,
        x1 = sprites[sprites.length - 1].x + sprites[sprites.length - 1].w / 2;
      const cx = lerp(x0 - 110 * dpr, x1 + 110 * dpr, easeInOutCubic(sw));
      lc.save();
      lc.globalCompositeOperation = 'source-atop';
      const g = lc.createLinearGradient(cx - 105 * dpr, 0, cx + 105 * dpr, 0);
      g.addColorStop(0, rgba(C.glow, 0));
      g.addColorStop(0.5, rgba(C.frost, 0.92));
      g.addColorStop(1, rgba(C.glow, 0));
      lc.fillStyle = g;
      lc.fillRect(0, 0, W, H);
      lc.restore();
    }

    const logoFadeOut = 1 - easeInOutCubic(span(t, FALCON_REVEAL.start - 0.1, FALCON_REVEAL.start + 0.72));
    const la = logoAlpha(t) * logoFadeOut;
    if (la <= 0.01) return;
    const zoomPass = lerp(1, 1.18, easeInOutCubic(span(t, FALCON_REVEAL.start - 0.1, FALCON_REVEAL.start + 0.72)));

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const bloom = easeOutCubic(span(t, LOGO_IMPACT_TIME, 9.8)) * la * backdropAlpha(t);
    if (bloom > 0) glow(W / 2, sprites[0].y, W * 0.36, C.cobalt, 0.22 * bloom);
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = la;
    ctx.translate(W / 2, H / 2);
    ctx.scale(zoomPass, zoomPass);
    ctx.translate(-W / 2, -H / 2);
    ctx.drawImage(logoLayer, 0, 0);
    ctx.restore();

    const ta = easeOutCubic(span(t, 8.65, 9.4)) * la;
    if (ta > 0.01) {
      const text = 'RETAIL INCIDENT INTELLIGENCE';
      const size = Math.max(11 * dpr, sprites[0].h * 0.1);
      ctx.save();
      ctx.globalAlpha = ta;
      ctx.translate(W / 2, H / 2);
      ctx.scale(zoomPass, zoomPass);
      ctx.translate(-W / 2, -H / 2);
      ctx.font = `700 ${size}px ${FONT_STACK}`;
      ctx.fillStyle = C.pale;
      ctx.textBaseline = 'middle';
      const track = size * 0.4;
      const widths = [...text].map((ch) => ctx.measureText(ch).width);
      const total = widths.reduce((a, b) => a + b, 0) + track * (text.length - 1);
      let px = W / 2 - total / 2;
      const py = sprites[0].y + sprites[0].h * 0.42;
      [...text].forEach((ch, k) => {
        ctx.fillText(ch, px, py);
        px += widths[k] + track;
      });
      ctx.restore();
    }
  };

  /** Netflix-style dramatic Falcon crest zoom, volumetric light streaks, and metallic wing sheen. */
  const drawFalconReveal = (t: number) => {
    if (t < FALCON_REVEAL.start) return;
    const appear = easeOutCubic(span(t, FALCON_REVEAL.start, FALCON_REVEAL.impact));
    const settle = easeInOutCubic(span(t, FALCON_REVEAL.impact, FALCON_REVEAL.end));
    const exitDim = 1 - 0.18 * easeInOutCubic(span(t, FALCON_REVEAL.end - 0.55, FALCON_REVEAL.end));
    const alpha = clamp01(appear * 1.15) * exitDim;
    if (alpha <= 0.01) return;

    const cx = W / 2;
    const cy = H * 0.46;

    // 1. Volumetric radial cobalt + warm-amber Netflix-inspired ribbons behind crest
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const aura = appear * exitDim;
    glow(cx, cy, Math.min(W, H) * 0.42, C.cobalt, 0.34 * aura);
    glow(cx + Math.min(W, H) * 0.07, cy + Math.min(W, H) * 0.03, Math.min(W, H) * 0.22, '#F59E0B', 0.16 * aura);

    if (!lowQuality) {
      const rayCount = 7;
      for (let i = 0; i < rayCount; i++) {
        const u = i / (rayCount - 1) - 0.5;
        const spread = lerp(0.18, 0.58, appear);
        const rx = cx + u * W * spread;
        const rayH = H * lerp(0.32, 0.88, appear);
        const g = ctx.createLinearGradient(rx, cy - rayH / 2, rx, cy + rayH / 2);
        const col = i % 3 === 1 ? '#F97316' : i % 2 === 0 ? C.glow : C.cobalt;
        g.addColorStop(0, rgba(col, 0));
        g.addColorStop(0.5, rgba(col, (0.14 - Math.abs(u) * 0.12) * aura));
        g.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = g;
        ctx.fillRect(rx - 8 * dpr, cy - rayH / 2, 16 * dpr, rayH);
      }
    }
    ctx.restore();

    // 2. Surge zoom curve: horizon -> overshoot punch -> crisp lock -> continuous Netflix forward push
    const baseW = Math.min(W * 0.52, 420 * dpr);
    const aspect = falconImg && falconImg.naturalWidth > 0 ? falconImg.naturalHeight / falconImg.naturalWidth : 265 / 512;
    const baseH = baseW * aspect;
    const surgeScale =
      t < FALCON_REVEAL.impact
        ? lerp(0.24, 1.08, appear)
        : lerp(1.08, 1.0, clamp01(span(t, FALCON_REVEAL.impact, FALCON_REVEAL.impact + 0.45))) + settle * 0.12;
    const tiltRad = lerp(-0.14, 0, easeOutCubic(span(t, FALCON_REVEAL.start, FALCON_REVEAL.impact + 0.25)));

    const loaded = falconImg && falconImg.complete && falconImg.naturalWidth > 0;
    if (loaded) {
      if (!falconLayer || falconLayer.width !== Math.ceil(baseW) || falconLayer.height !== Math.ceil(baseH)) {
        falconLayer = document.createElement('canvas');
        falconLayer.width = Math.max(1, Math.ceil(baseW));
        falconLayer.height = Math.max(1, Math.ceil(baseH));
      }
      const fc = falconLayer.getContext('2d')!;
      fc.setTransform(1, 0, 0, 1, 0, 0);
      fc.clearRect(0, 0, falconLayer.width, falconLayer.height);
      fc.drawImage(falconImg, 0, 0, falconLayer.width, falconLayer.height);

      // Diagonal specular light sweep masked cleanly inside the Falcon silhouette
      const sw = span(t, FALCON_REVEAL.sweepStart, FALCON_REVEAL.sweepEnd);
      if (sw > 0 && sw < 1) {
        const sx = lerp(-falconLayer.width * 0.4, falconLayer.width * 1.4, easeInOutCubic(sw));
        fc.save();
        fc.globalCompositeOperation = 'source-atop';
        const sg = fc.createLinearGradient(sx - 90 * dpr, 0, sx + 90 * dpr, falconLayer.height * 0.45);
        sg.addColorStop(0, rgba(C.glow, 0));
        sg.addColorStop(0.5, rgba(C.frost, 0.78));
        sg.addColorStop(1, rgba(C.glow, 0));
        fc.fillStyle = sg;
        fc.fillRect(0, 0, falconLayer.width, falconLayer.height);
        fc.restore();
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(cx, cy);
      ctx.rotate(tiltRad);
      ctx.scale(surgeScale, surgeScale);
      ctx.drawImage(falconLayer, -falconLayer.width / 2, -falconLayer.height / 2);
      ctx.restore();
    }

    // Eye flare sparkle right as Falcon locks
    const eyeGlint = Math.sin(span(t, FALCON_REVEAL.impact - 0.1, FALCON_REVEAL.impact + 0.95) * Math.PI);
    if (eyeGlint > 0.02) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      glow(cx + baseW * 0.305 * surgeScale, cy - baseH * 0.075 * surgeScale, 28 * dpr * eyeGlint, C.glow, 0.7 * eyeGlint);
      ctx.restore();
    }

    // Lockup caption underneath the Falcon crest
    const capAlpha = easeOutCubic(span(t, FALCON_REVEAL.impact - 0.1, FALCON_REVEAL.impact + 0.6)) * exitDim;
    if (capAlpha > 0.01) {
      const capY = cy + (baseH * surgeScale) / 2 + 28 * dpr;
      const titleSize = Math.max(15 * dpr, Math.min(W, H) * 0.026);
      ctx.save();
      ctx.globalAlpha = capAlpha;
      ctx.font = `800 ${titleSize}px ${FONT_STACK}`;
      ctx.fillStyle = C.frost;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('R I V E T', cx, capY);
      ctx.restore();
    }
  };

  const render = (t: number) => {
    if (disposed || W === 0) return;
    const t0 = performance.now();
    t = Math.max(0, t);
    setCamera(t);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    drawBackdrop(t);
    const worldA = backdropAlpha(t) * (1 - 0.78 * easeInOutCubic(span(t, 7.2, 8.6)));
    if (worldA > 0.01) {
      drawGround(t, worldA);
      drawRoads(t, worldA);
      drawBuildings(t, worldA);
      drawMotes(t, worldA);
      drawBeacons(t, worldA);
      drawIntelligence(t, worldA);
      drawFeedback(t, worldA);
    }
    drawLogo(t);
    drawFalconReveal(t);
    if (t !== lastT) {
      frames++;
      if (performance.now() - t0 > 22) slow++;
      lastT = t;
    }
    if (!lowQuality && frames > 40 && slow / frames > 0.5) lowQuality = true;
  };

  resize();
  return {
    render,
    resize,
    dispose() {
      disposed = true;
      sprites = [];
      logoLayer = null;
      falconLayer = null;
    },
  };
}
