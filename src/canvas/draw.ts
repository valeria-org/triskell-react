/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * One frame of the graph on a 2D canvas, only what is on screen.
 * Level of detail by scale (model.ts `lodAt`): `text` draws block cards with
 * their body lines; below that, screen-space labels and line counts over
 * greeked bars. Blocks and edges are batched into one path per style so a
 * 2k-node graph is a handful of fills and strokes.
 */

import type { EdgeKind } from '../TriskelGraph.js';
import { lodAt, METRICS, onScreen, visibleCounts, type CanvasLayout, type Lod, type Prepared, type Size, type Viewport } from './model.js';
export interface MiniFrame {
  w: number;
  h: number;
  s: number;
  ox: number;
  oy: number;
}

/** The theme's colours, read from the CSS custom properties (styles.css). */
export interface Palette {
  mono: string;
  bg: string;
  node: string;
  header: string;
  collapsed: string;
  border: string;
  ink: string;
  ink2: string;
  ink3: string;
  ink4: string;
  accent: string;
  /** Disassembly mnemonic colour, as in the listing. */
  mnemonic: string;
  edge: Record<EdgeKind, string>;
}

export function readPalette(el: Element): Palette {
  const s = getComputedStyle(el);
  const v = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback;
  return {
    mono: v('--tg-mono', v('--font-code', 'ui-monospace, Consolas, monospace')),
    bg: v('--tg-bg', v('--graph-bg', v('--bg', '#0d0f13'))),
    node: v('--tg-block', v('--graph-node', v('--p2', '#171a20'))),
    header: v('--tg-header', v('--graph-head', v('--p3', '#1f242c'))),
    collapsed: v('--p4', '#2a3039'),
    border: v('--tg-border', v('--line2', '#313843')),
    ink: v('--tg-text', v('--ink', '#d9dee5')),
    ink2: v('--tg-label', v('--ink2', '#9aa3af')),
    ink3: v('--ink3', '#69727e'),
    ink4: v('--ink4', '#444b55'),
    accent: v('--tg-accent', v('--accent', '#a66ee8')),
    mnemonic: v('--syn-mnemonic', v('--ink', '#d9dee5')),
    edge: {
      flow: v('--tg-flow', v(EDGE_STYLE.flow.css, EDGE_STYLE.flow.fallback)),
      taken: v('--tg-taken', v(EDGE_STYLE.taken.css, EDGE_STYLE.taken.fallback)),
      not_taken: v('--tg-not-taken', v(EDGE_STYLE.not_taken.css, EDGE_STYLE.not_taken.fallback)),
      back: v('--tg-back', v(EDGE_STYLE.back.css, EDGE_STYLE.back.fallback)),
    },
  };
}

/** Edge styles and legend labels, shared by the canvas and the legend. */
export const EDGE_STYLE: Record<EdgeKind, { css: string; fallback: string; label: string; hint: string; dashed?: true }> = {
  flow: { css: '--ink3', fallback: '#69727e', label: 'jump', hint: 'An unconditional jump or a fall-through' },
  taken: { css: '--green', fallback: '#5cc08f', label: 'taken', hint: 'A conditional branch, when the condition holds' },
  not_taken: { css: '--red', fallback: '#e2706a', label: 'not taken', hint: 'A conditional branch, when the condition fails (the fall-through)' },
  back: { css: '--violet', fallback: '#ad93e6', label: 'back edge', hint: 'A jump back to an earlier block: a loop', dashed: true },
};

export interface FrameStats {
  lod: Lod;
  nodes: number;
  edges: number;
}

export const KINDS: readonly EdgeKind[] = ['flow', 'taken', 'not_taken', 'back'];
/** Edge kinds present (in drawing order), and whether any collapsed region is drawn. */
export function legendOf(p: { layout: Pick<CanvasLayout, 'edges'>; nodes: CanvasLayout['nodes'] }): { kinds: EdgeKind[]; collapsed: boolean } {
  const seen = new Set(p.layout.edges.map((e) => e.kind));
  return { kinds: KINDS.filter((k) => seen.has(k)), collapsed: p.nodes.some((n) => n.region != null) };
}
/** A back edge's dash and gap, screen px. */
const DASH = [6, 4] as const;
const DASH_PERIOD = DASH[0] + DASH[1];

/** What {@link edgePath} draws into: a canvas path, or a test's record of it. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
}

/**
 * One edge's polyline, clipped to `view` (graph units). A canvas strokes and
 * dashes the whole of every path regardless of clip, and routed edges can run
 * for hundreds of thousands of units, so clipping here keeps raster work
 * proportional to the screen. Segments shorter than `minLen` merge into the
 * next. With dashes (`period`, graph units), a clipped start snaps back to a
 * whole period so the dashes don't crawl as the view pans.
 */
export function edgePath(
  sink: PathSink,
  pts: readonly (readonly [number, number])[],
  view: { x0: number; y0: number; x1: number; y1: number },
  minLen: number,
  period: number,
): void {
  /** The last point given to the sink. */
  let penX = NaN;
  let penY = NaN;
  /** Where the polyline is: the last visible segment's end (ahead of the pen while a step is merged). */
  let curX = NaN;
  let curY = NaN;
  let pending = false;
  const flush = () => {
    if (!pending) return;
    sink.lineTo(curX, curY);
    penX = curX;
    penY = curY;
    pending = false;
  };
  const last = pts.length - 1;
  for (let k = 1; k <= last; k++) {
    const ax = pts[k - 1]![0];
    const ay = pts[k - 1]![1];
    const bx = pts[k]![0];
    const by = pts[k]![1];
    const off = () => {
      flush();
      curX = NaN;
    };
    if (Math.max(ax, bx) < view.x0 || Math.min(ax, bx) > view.x1 || Math.max(ay, by) < view.y0 || Math.min(ay, by) > view.y1) {
      off();
      continue;
    }
    // Liang–Barsky: the part of a→b inside the view, as t0..t1 along it.
    const dx = bx - ax;
    const dy = by - ay;
    let t0 = 0;
    let t1 = 1;
    const side = (q: number, r: number) => {
      if (q === 0) return r >= 0;
      const t = r / q;
      if (q < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
      return true;
    };
    if (!(side(-dx, ax - view.x0) && side(dx, view.x1 - ax) && side(-dy, ay - view.y0) && side(dy, view.y1 - ay))) {
      off();
      continue;
    }
    if (period > 0 && t0 > 0) {
      const len = Math.hypot(dx, dy);
      t0 = (Math.floor((t0 * len) / period) * period) / len;
    }
    const cx = ax + dx * t0;
    const cy = ay + dy * t0;
    const ex = ax + dx * t1;
    const ey = ay + dy * t1;
    if (Number.isNaN(curX) || cx !== curX || cy !== curY) {
      flush();
      sink.moveTo(cx, cy);
      penX = cx;
      penY = cy;
    }
    curX = ex;
    curY = ey;
    // A sub-pixel step is merged into the next, unless it ends the edge or the visible part.
    if (k === last || t1 < 1 || Math.abs(ex - penX) + Math.abs(ey - penY) >= minLen) {
      sink.lineTo(ex, ey);
      penX = ex;
      penY = ey;
      pending = false;
    } else {
      pending = true;
    }
  }
  flush();
}
/** Arrowhead length, graph units. */
const HEAD = 7;
/** Corner radius, graph units; square below this scale, where it cannot be seen. */
const RADIUS = 4;
const ROUND_FROM = 0.2;
/** Screen-space labels: font px, character advance, chip height. */
const CHIP_FONT = 11;
const CHIP_CHAR = CHIP_FONT * (METRICS.charW / METRICS.font);
const CHIP_H = 16;
/** Greeked bodies: drawn from this scale, and only while this few bars are on screen. */
const GREEK_FROM = 0.1;
const GREEK_MAX = 24_000;

/** Below this threshold the graph geometry has no screen-space labels. */
export function overviewOnlyAt(p: Prepared, scale: number) {
  return scale < GREEK_FROM &&
    (p.maxHeight * scale < CHIP_H - 2 || p.maxWidth * scale < CHIP_CHAR * 4 + 10);
}

function box(path: Path2D, x: number, y: number, w: number, h: number, round: boolean): void {
  if (round && typeof path.roundRect === 'function') path.roundRect(x, y, w, h, RADIUS);
  else path.rect(x, y, w, h);
}

/** Draws `p` through `vp` on a canvas of `w`×`h` CSS px at `dpr` device px each. */
export function drawFrame(
  ctx: CanvasRenderingContext2D,
  p: Prepared,
  vp: Viewport,
  size: Size,
  pal: Palette,
  selectedId: number | null,
  /** Draw over a separate GPU layer (true) or a cached overview raster. */
  overlay: boolean | { image: HTMLCanvasElement; margin: number } = false,
): FrameStats {
  const { w, h, dpr } = size;
  const lod = lodAt(vp.scale);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // CSS backgrounds can be transparent or translucent in either backend.
  ctx.clearRect(0, 0, w, h);
  if (overlay !== true) {
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);
    if (overlay) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(overlay.image, Math.round((-vp.x * vp.scale - overlay.margin) * dpr),
        Math.round((-vp.y * vp.scale - overlay.margin) * dpr));
    }
  }

  const selected = selectedId === null ? undefined : p.byId.get(selectedId);
  const sel = selected === undefined ? undefined : p.nodes[selected];
  const selectionVisible = sel && sel.x + sel.w >= vp.x && sel.y + sel.h >= vp.y &&
    sel.x <= vp.x + w / vp.scale && sel.y <= vp.y + h / vp.scale;
  // No labels or arrows can fit. GPU geometry is resident, so there is no
  // reason to enumerate a whole graph just to draw the selection tag.
  const overviewOnly = overlay && overviewOnlyAt(p, vp.scale);
  const seen = overviewOnly ? { nodes: [], edges: [] } : onScreen(p, vp, w, h);
  const s = vp.scale * dpr;
  ctx.setTransform(s, 0, 0, s, -vp.x * s, -vp.y * s);
  const px = 1 / vp.scale; // one CSS pixel in graph units
  const round = vp.scale >= ROUND_FROM;
  const { font, charW, lineH, headerH, padX } = METRICS;

  // Edges, one path per kind, only the parts on screen (edgePath); arrowheads
  // once they are a few pixels long.
  const edges = p.layout.edges;
  const arrows = vp.scale > 0.12;
  const view = { x0: vp.x - 8 * px, y0: vp.y - 8 * px, x1: vp.x + (w + 8) * px, y1: vp.y + (h + 8) * px };
  ctx.lineJoin = 'round';
  for (const kind of KINDS) {
    if (overlay && !arrows) break;
    ctx.beginPath();
    const tips: [number, number, number][] = [];
    // Dashes in screen pixels: a dash a fraction of a pixel long is millions of dashes to raster.
    const period = kind === 'back' ? DASH_PERIOD * px : 0;
    for (const i of seen.edges) {
      const e = edges[i]!;
      if (e.kind !== kind || e.points.length < 2) continue;
      const pts = e.points;
      if (!overlay) edgePath(ctx, pts, view, 0.75 * px, period);
      if (arrows) {
        const [ax, ay] = pts[pts.length - 2]!;
        const [bx, by] = pts[pts.length - 1]!;
        if (bx >= view.x0 && bx <= view.x1 && by >= view.y0 && by <= view.y1) tips.push([bx, by, Math.atan2(by - ay, bx - ax)]);
      }
    }
    if (!overlay) {
      ctx.strokeStyle = pal.edge[kind];
      ctx.lineWidth = Math.max(px, 1.3);
      ctx.setLineDash(kind === 'back' ? [DASH[0] * px, DASH[1] * px] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (tips.length > 0) {
      ctx.beginPath();
      for (const [x, y, a] of tips) {
        ctx.moveTo(x, y);
        ctx.lineTo(x - HEAD * Math.cos(a - 0.45), y - HEAD * Math.sin(a - 0.45));
        ctx.lineTo(x - HEAD * Math.cos(a + 0.45), y - HEAD * Math.sin(a + 0.45));
        ctx.closePath();
      }
      ctx.fillStyle = pal.edge[kind];
      ctx.fill();
    }
  }

  // Nodes: blocks, then collapsed regions, as two batched paths; header bands as a third.
  const plain = new Path2D();
  const regions = new Path2D();
  const bands = new Path2D();
  for (const i of seen.nodes) {
    const n = p.nodes[i]!;
    if (overlay && n.region == null) continue;
    // At least a pixel each way, so a zoomed-out graph still shows every block.
    box(n.region != null ? regions : plain, n.x, n.y, Math.max(n.w, px), Math.max(n.h, px), round);
    if (lod === 'text' && n.region == null) bands.rect(n.x + px, n.y + px, n.w - 2 * px, Math.min(headerH, n.h) - px);
  }
  ctx.lineWidth = Math.max(px, 1);
  if (!overlay) {
    ctx.fillStyle = pal.node;
    ctx.fill(plain);
    if (lod === 'text') {
      ctx.fillStyle = pal.header;
      ctx.fill(bands);
    }
    ctx.strokeStyle = pal.border;
    ctx.stroke(plain);
    ctx.fillStyle = pal.collapsed;
    ctx.fill(regions);
  }
  ctx.strokeStyle = pal.ink3;
  ctx.setLineDash([5 * px, 3 * px]);
  ctx.stroke(regions);
  ctx.setLineDash([]);
  if (selectionVisible) {
    const ring = new Path2D();
    const g = 3 * px;
    box(ring, sel.x - g, sel.y - g, sel.w + 2 * g, sel.h + 2 * g, round);
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2 * px;
    ctx.stroke(ring);
  }

  if (lod === 'text') {
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${font}px ${pal.mono}`;
    for (const i of seen.nodes) {
      const n = p.nodes[i]!;
      const fit = charsIn(n.w);
      ctx.fillStyle = i === selected ? pal.accent : n.region != null ? pal.ink : pal.ink2;
      ctx.fillText(cut(n.label, fit), n.x + padX / 2, n.y + headerH / 2 + 1);
    }
    const vy0 = vp.y;
    const vy1 = vp.y + h / vp.scale;
    ctx.font = `400 ${font}px ${pal.mono}`;
    ctx.fillStyle = pal.ink;
    // A disassembly line is `address  mnemonic operands`, coloured like the listing.
    const asm = p.layout.level === 'listing';
    for (const i of seen.nodes) {
      const n = p.nodes[i]!;
      const body = n.body;
      const fit = charsIn(n.w);
      const top = n.y + headerH;
      const first = Math.max(0, Math.floor((vy0 - top) / lineH));
      const last = Math.min(body.length, Math.floor((n.h - headerH) / lineH), Math.ceil((vy1 - top) / lineH));
      for (let k = first; k < last; k++) {
        const line = cut(body[k]!, fit);
        const ly = top + k * lineH + lineH / 2;
        if (!asm) {
          ctx.fillText(line, n.x + padX / 2, ly);
          continue;
        }
        const a = line.indexOf('  ');
        const m = a < 0 ? -1 : line.indexOf(' ', a + 2);
        const parts: [string, string][] =
          a < 0
            ? [[line, pal.ink]]
            : [
                [line.slice(0, a + 2), pal.ink3],
                [m < 0 ? line.slice(a + 2) : line.slice(a + 2, m), pal.mnemonic],
                [m < 0 ? '' : line.slice(m), pal.ink],
              ];
        let x = n.x + padX / 2;
        for (const [text, ink] of parts) {
          if (!text) continue;
          ctx.fillStyle = ink;
          ctx.fillText(text, x, ly);
          x += ctx.measureText(text).width;
        }
      }
    }
    ctx.fillStyle = pal.ink;
    return { lod, nodes: seen.nodes.length, edges: seen.edges.length };
  }

  // Zoomed out. The body as bars where there is room and not too many of
  // them, below whatever label and summary the block's top shows.
  const summary = 2 * CHIP_H + 4; // screen px a label and a summary take at a block's top
  const room = (i: number) => {
    const n = p.nodes[i]!;
    if (i === selected || Math.floor((n.w * vp.scale - 10) / CHIP_CHAR) < 4 || n.h * vp.scale < CHIP_H - 2) return 0;
    return n.region == null && n.h * vp.scale >= summary && n.body.length > 0 ? 2 : 1;
  };
  if (vp.scale >= GREEK_FROM) {
    let bars = 0;
    for (const i of seen.nodes) bars += p.nodes[i]!.body.length;
    if (bars <= GREEK_MAX) {
      const greek = new Path2D();
      const below = (top: number) => Math.max(0, Math.ceil((top * px - headerH) / lineH));
      const skip = [0, below(CHIP_H + 2), below(summary)];
      for (const i of seen.nodes) {
        const n = p.nodes[i]!;
        if (n.region != null) continue;
        const body = n.body;
        const width = n.w - padX;
        for (let k = skip[room(i)]!; k < body.length; k++) {
          const line = body[k]!;
          const lead = line.length - line.trimStart().length;
          if (lead === line.length) continue;
          const indent = Math.min(width, lead * charW);
          greek.rect(n.x + padX / 2 + indent, n.y + headerH + k * lineH + lineH * 0.3, Math.min(width - indent, (line.length - lead) * charW), lineH * 0.4);
        }
      }
      ctx.fillStyle = pal.ink4;
      ctx.fill(greek);
    }
  }

  // Labels and summaries in screen space, where a block is big enough to hold one.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textBaseline = 'middle';
  const chips = new Path2D();
  const texts: { x: number; y: number; text: string; ink: string; weight: number }[] = [];
  for (const i of seen.nodes) {
    const r = room(i);
    if (r === 0) continue;
    const n = p.nodes[i]!;
    const sw = n.w * vp.scale;
    const sh = n.h * vp.scale;
    const chars = Math.floor((sw - 10) / CHIP_CHAR);
    const sx = (n.x - vp.x) * vp.scale;
    const sy = (n.y - vp.y) * vp.scale;
    const label = cut(n.label, chars).replace(/\s*·\s*…$/, '…');
    const lh = Math.min(CHIP_H, sh);
    chips.rect(sx + 1, sy + 1, Math.min(sw - 2, label.length * CHIP_CHAR + 10), lh - 1);
    texts.push({ x: sx + 5, y: sy + lh / 2 + 0.5, text: label, ink: n.region != null ? pal.ink : pal.ink2, weight: 600 });
    if (r === 2) {
      const lines = n.body.length;
      texts.push({ x: sx + 5, y: sy + CHIP_H + CHIP_H / 2 + 1, text: cut(`${lines} line${lines === 1 ? '' : 's'}`, chars), ink: pal.ink3, weight: 400 });
    }
  }
  ctx.fillStyle = pal.header;
  ctx.fill(chips);
  for (const weight of [600, 400]) {
    ctx.font = `${weight} ${CHIP_FONT}px ${pal.mono}`;
    for (const t of texts) {
      if (t.weight !== weight) continue;
      ctx.fillStyle = t.ink;
      ctx.fillText(t.text, t.x, t.y);
    }
  }
  // The selected block's label, always: above it, as a tag in the accent.
  if (selectionVisible) {
    const sx = (sel.x - vp.x) * vp.scale;
    const sy = (sel.y - vp.y) * vp.scale;
    const label = cut(sel.label, 48);
    const tw = label.length * CHIP_CHAR + 10;
    const ty = sy >= CHIP_H + 6 ? sy - CHIP_H - 4 : sy + sel.h * vp.scale + 4;
    ctx.fillStyle = pal.accent;
    ctx.fillRect(sx - 3, ty, tw, CHIP_H);
    ctx.font = `600 ${CHIP_FONT}px ${pal.mono}`;
    // The canvas background may be transparent over a CSS grid.
    ctx.fillStyle = pal.node;
    ctx.fillText(label, sx + 2, ty + CHIP_H / 2 + 0.5);
  }
  return overviewOnly ? { lod, ...visibleCounts(p, vp, w, h) } : { lod, nodes: seen.nodes.length, edges: seen.edges.length };
}

/** `s` cut to `n` characters, the cut marked. */
function cut(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`;
}

/**
 * The characters a node `w` wide holds. Width is often supplied as `chars × CHAR_W + PAD_X` in f32,
 * so the quotient lands a hair under a whole count (310.39999 for 43 characters): rounded to the
 * nearest hundredth first, the longest line it was sized for is never cut.
 */
export function charsIn(w: number): number {
  const { charW, padX } = METRICS;
  return Math.max(1, Math.floor(Math.round(((w - padX) / charW) * 100) / 100));
}

/** The whole graph at minimap size, drawn once per layout into an offscreen canvas that each frame copies. */
export function drawOverview(p: Prepared, f: MiniFrame, dpr: number, pal: Palette): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(f.w * dpr));
  c.height = Math.max(1, Math.round(f.h * dpr));
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const s = f.s * dpr;
  ctx.setTransform(s, 0, 0, s, f.ox * dpr, f.oy * dpr);
  const least = 1 / s;
  ctx.beginPath();
  for (const e of p.layout.edges) {
    const pts = e.points;
    if (pts.length < 2) continue;
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
  }
  ctx.strokeStyle = pal.ink4;
  ctx.lineWidth = least;
  ctx.stroke();
  for (const collapsed of [false, true]) {
    ctx.fillStyle = collapsed ? pal.ink2 : pal.ink3;
    for (const n of p.nodes) {
      if ((n.region != null) === collapsed) ctx.fillRect(n.x, n.y, Math.max(n.w, least), Math.max(n.h, least));
    }
  }
  return c;
}
