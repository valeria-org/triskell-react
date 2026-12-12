/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/** draw.ts `edgePath`: only the on-screen part of an edge is stroked. */

import { afterEach, expect, test, vi } from 'vitest';

import { drawFrame, edgePath, legendOf, type Palette } from '../src/canvas/draw.js';
import { createGpuRenderer } from '../src/canvas/webgl.js';
import { createRenderer } from '../src/canvas/renderer.js';
import { hitTest, lodAt, onScreen, prepare, prepareLayout, visibleCounts, zoomAt, type CanvasLayout } from '../src/canvas/model.js';

/** The sink's calls, as `M x y` / `L x y`. */
function record(pts: [number, number][], view = { x0: 0, y0: 0, x1: 100, y1: 100 }, minLen = 0, period = 0): string[] {
  const out: string[] = [];
  edgePath({ moveTo: (x, y) => out.push(`M ${x} ${y}`), lineTo: (x, y) => out.push(`L ${x} ${y}`) }, pts, view, minLen, period);
  return out;
}

test('an edge wholly on screen is one stroke, point for point', () => {
  expect(record([[10, 10], [10, 50], [60, 50], [60, 90]])).toEqual(['M 10 10', 'L 10 50', 'L 60 50', 'L 60 90']);
});

test('the parts off screen are not drawn: a segment is cut at the view, and an edge that leaves and returns is two strokes', () => {
  // Down from far above, across, off to the right and back in further down.
  const pts: [number, number][] = [[50, -100000], [50, 20], [500, 20], [500, 60], [40, 60]];
  expect(record(pts)).toEqual(['M 50 0', 'L 50 20', 'L 100 20', 'M 100 60', 'L 40 60']);
});

test('an edge that only passes by the view is not drawn at all', () => {
  expect(record([[-50, -50], [-50, 500], [500, 500]])).toEqual([]);
});

test('sub-pixel steps are merged, never leaving a gap, and the edge still ends where it ends', () => {
  const pts: [number, number][] = [[10, 10], [10, 10.2], [10.3, 10.2], [10.3, 10.5], [10.3, 60]];
  expect(record(pts, undefined, 1)).toEqual(['M 10 10', 'L 10.3 60']);
  // Merged steps are carried into the next real one: no corner a pixel's fraction wide is drawn.
  const away: [number, number][] = [[10, 10], [10, 10.4], [10, 10.6], [500, 10.6]];
  expect(record(away, undefined, 1)).toEqual(['M 10 10', 'L 100 10.6']);
  // The same where the edge leaves the view: the merged step is part of the stroke to the edge, then the next run starts afresh.
  const back: [number, number][] = [[10, 10], [10, 10.4], [-50, 10.4], [-50, 40], [20, 40]];
  expect(record(back, undefined, 1)).toEqual(['M 10 10', 'L 0 10.4', 'M 0 40', 'L 20 40']);
});

test('dashes stay put as the view pans: a cut segment starts a whole number of periods from its own start', () => {
  // A vertical segment from y = -95; the view starts at y = 0; the period is 10, so the stroke starts at y = -5.
  expect(record([[50, -95], [50, 50]], undefined, 0, 10)).toEqual(['M 50 -5', 'L 50 50']);
  const panned = record([[50, -95], [50, 50]], { x0: 0, y0: 3, x1: 100, y1: 103 }, 0, 10);
  expect(panned).toEqual(['M 50 -5', 'L 50 50']);
});

test('layout order, noncontiguous IDs and edge indices survive preparation', () => {
  const p = prepare(
    [{ id: 17, label: 'first' }, { id: 3, label: 'last', lines: ['line'] }],
    [{ from: 4, to: 5 }, { from: 17, to: 3, kind: 'taken' }],
    {
      width: 300, height: 100, regions: 1,
      nodes: [
        { id: 3, x: 200, y: 0, width: 100, height: 60 },
        { id: 17, x: 0, y: 0, width: 100, height: 60 },
      ],
      edges: [{ id: 1, points: [{ x: 100, y: 30 }, { x: 200, y: 30 }] }],
    },
  );
  expect(p.byId.get(17)).toBe(1);
  expect(p.nodes[0]?.body).toEqual(['line']);
  expect(p.layout.edges).toEqual([{ kind: 'taken', points: [[100, 30], [200, 30]] }]);
  expect(hitTest(p, 0, 60)).toBe(17);
  expect(hitTest(p, 300, 30)).toBe(3);
  expect(hitTest(p, 150, 30)).toBeNull();
  expect(onScreen(p, { x: 140, y: 10, scale: 2 }, 40, 100)).toEqual({ nodes: [], edges: [0] });
});

test('segment index excludes a wide detour and counts intersecting segments only once per edge', () => {
  const p = prepareLayout({
    width: 1_000_000, height: 1_000_000, nodes: [],
    edges: [
      { kind: 'back', points: [[0, 0], [1e6, 0], [1e6, 1e6], [0, 1e6]] },
      { kind: 'flow', points: [[0, 600], [575, 600], [575, 655], [600, 655], [600, 1e6]] },
    ],
  });
  const vp = { x: 500, y: 500, scale: 1 };
  expect(onScreen(p, vp, 300, 300)).toEqual({ nodes: [], edges: [1] });
  expect(visibleCounts(p, vp, 300, 300)).toEqual({ nodes: 0, edges: 1 });
  expect(visibleCounts(p, { x: 0, y: 0, scale: 0.0001 }, 100, 100)).toEqual({ nodes: 0, edges: 2 });
});

test('packed hierarchies agree with a linear visibility test at arbitrary positions', () => {
  const nodes = Array.from({ length: 4333 }, (_, i) => ({
    id: 10 + i, label: '', x: i * 271 % 10000 - 2500, y: i * 1531 % 5000 - 750, w: 60 + i % 11, h: 40,
  }));
  const edges = nodes.map(({ x, y }) => ({
    kind: 'flow' as const, points: [[x, y], [x, y + 100], [x + 125, y + 100]],
  }));
  const p = prepareLayout({ nodes, edges, width: 10000, height: 5000 });
  for (let i = 0; i < 80; ++i) {
    const x = i * 307 % 11500 - 3000, y = i * 51 - 900, scale = 0.35 + (i % 5) * 0.3;
    const r = x + 250 / scale, b = y + 150 / scale, pad = 8 / scale;
    const seen = onScreen(p, { x, y, scale }, 250, 150);
    const candidates: number[] = [], routes: number[] = [];
    let hit = null;
    nodes.forEach((n, j) => {
      if (n.x <= r && n.x + n.w >= x && n.y <= b && n.y + n.h >= y) candidates.push(j);
      if (n.x <= x && n.x + n.w >= x && n.y <= y && n.y + n.h >= y) hit = n.id;
      if ((n.x >= x - pad && n.x <= r + pad && n.y <= b + pad && n.y + 100 >= y - pad) ||
          (n.x + 125 >= x - pad && n.x <= r + pad && n.y + 100 >= y - pad && n.y + 100 <= b + pad))
        routes.push(j);
    });
    expect(seen.nodes.sort((a, b) => a - b)).toEqual(candidates);
    expect(seen.edges.sort((a, b) => a - b)).toEqual(routes);
    expect(hitTest(p, x, y)).toBe(hit);
    expect(visibleCounts(p, { x, y, scale }, 250, 150)).toEqual({ nodes: candidates.length, edges: routes.length });
  }
});

test('LOD thresholds and zoom around a fixed cursor use CSS pixels', () => {
  expect([0.01, 0.3, 0.65, 2].map(lodAt)).toEqual(['boxes', 'labels', 'text', 'text']);
  const before = { x: 120, y: -300, scale: 0.5 };
  expect(zoomAt(before, 2, 60, 120)).toEqual({ x: 210, y: -120, scale: 2 });
});

const layout: CanvasLayout = {
  nodes: [
    { id: 28, x: 50, y: 0, w: 250, h: 45, label: 'first', body: ['ABC  mov r0, r1'] },
    { id: 12, x: 50, y: 85, w: 250, h: 40, label: 'second', region: 0 },
  ],
  edges: [{ kind: 'back', points: [[175, 45], [175, 85]] }],
  level: 'listing', width: 350, height: 125,
};

function context() {
  vi.stubGlobal('Path2D', class { rect() {} });
  return {
    setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn(), fill: vi.fn(), stroke: vi.fn(), setLineDash: vi.fn(),
    fillText: vi.fn(), measureText: vi.fn(() => ({ width: 24 })),
  };
}
afterEach(() => vi.unstubAllGlobals());

test.each(['ANGLE (SwiftShader Device)', 'llvmpipe', 'Microsoft Basic Render Driver'])(
  'auto skips software WebGL before allocating geometry on %s', renderer => {
    const loseContext = vi.fn();
    const gl = {
      isContextLost: () => false,
      getExtension: (name: string) => name === 'WEBGL_lose_context' ? { loseContext } : null,
      getParameter: () => renderer,
      createProgram: vi.fn(),
    };
    const canvas = { getContext: () => gl } as unknown as HTMLCanvasElement;
    expect(createGpuRenderer(canvas, prepareLayout(layout), palette, true)).toBeNull();
    expect(gl.createProgram).not.toHaveBeenCalled();
    expect(loseContext).toHaveBeenCalledOnce();
  });

test('2D overview reuses a bounded raster on pan and refreshes it on zoom', () => {
  const p = prepareLayout({
    width: 20000, height: 10000, edges: [],
    nodes: Array.from({ length: 5000 }, (_, id) => ({
      id, x: id % 100 * 200, y: Math.floor(id / 100) * 200, w: 100, h: 40, label: String(id),
    })),
  });
  const foreground = { ...context(), drawImage: vi.fn() };
  const cached = context();
  const element = () => ({ getContext: () => cached, style: {}, remove: vi.fn(),
    setAttribute: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('document', { createElement: element });
  const canvas = { ...element(), getContext: () => foreground } as unknown as HTMLCanvasElement;
  const view = createRenderer(canvas, p, palette, 'canvas2d');
  view.draw({ x: 0, y: 0, scale: .01 }, size, null);
  const seen = view.draw({ x: 1000, y: 0, scale: .01 }, size, 10);
  expect(seen.nodes).toBe(4750);
  expect(cached.clearRect).toHaveBeenCalledOnce();
  expect(foreground.drawImage).toHaveBeenLastCalledWith(expect.anything(), -28, -8);
  expect(foreground.fillText).toHaveBeenCalledOnce();
  view.draw({ x: 0, y: 0, scale: .02 }, size, null);
  expect(cached.clearRect).toHaveBeenCalledTimes(2);
  view.draw({ x: 0, y: 0, scale: 1 }, size, null);
  expect(foreground.drawImage).toHaveBeenCalledTimes(3);
  view.dispose();
});

const palette = { edge: { back: '#abc' }, accent: '#abc', bg: 'transparent', node: '#123' } as Palette;
const size = { w: 400, h: 160, dpr: 2 };

test('2D path batches edges, highlights listing mnemonics and outlines collapsed regions', () => {
  const p = prepareLayout(layout);
  expect(legendOf(p)).toEqual({ kinds: ['back'], collapsed: true });
  const ctx = context();
  const stats = drawFrame(ctx as unknown as CanvasRenderingContext2D, p, { x: 0, y: 0, scale: 1 }, size, palette, 28);
  expect(stats).toEqual({ nodes: 2, edges: 1, lod: 'text' });
  expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, size.w, size.h);
  expect(ctx.clearRect.mock.invocationCallOrder[0]).toBeLessThan(ctx.fillRect.mock.invocationCallOrder[0]!);
  expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, size.w, size.h);
  expect(ctx.setLineDash).toHaveBeenCalledWith([6, 4]);
  expect(ctx.setLineDash).toHaveBeenCalledWith([5, 3]);
  expect(ctx.fillText.mock.calls.map(call => call[0])).toEqual(['first', 'second', 'ABC  ', 'mov', ' r0, r1']);
});

test('a zoomed-out GPU overlay counts visible boxes without redrawing them, except for selection', () => {
  const p = prepareLayout(layout);
  const ctx = context();
  const stats = drawFrame(ctx as unknown as CanvasRenderingContext2D, p, { x: 0, y: 0, scale: 0.02 }, size, palette, 12, true);
  expect(stats).toEqual({ nodes: 2, edges: 1, lod: 'boxes' });
  expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, size.w, size.h);
  expect(ctx.fillText.mock.calls.map(call => call[0])).toEqual(['second']);
  expect(ctx).toHaveProperty('fillStyle', palette.node);
  expect(ctx.moveTo).not.toHaveBeenCalled();
  expect(ctx.fillRect).toHaveBeenCalledTimes(1);
});
