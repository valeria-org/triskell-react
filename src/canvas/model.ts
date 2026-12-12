/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { CfgBlock, CfgEdge, EdgeKind } from '../TriskelGraph.js';
import type { TriskelLayout } from '../layout/index.js';

export const METRICS = { font: 11, charW: 6.8, lineH: 16, headerH: 20, padX: 18 } as const;

export type Lod = 'text' | 'labels' | 'boxes';
export const LOD_TEXT = 0.65;
export const LOD_LABELS = 0.3;

export function lodAt(scale: number): Lod {
  return scale >= LOD_TEXT ? 'text' : scale >= LOD_LABELS ? 'labels' : 'boxes';
}

/** Graph coordinates at the canvas's top-left corner, and CSS px per graph unit. */
export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

export interface Size {
  w: number;
  h: number;
  dpr: number;
}

export interface CanvasNode {
  id: number;
  label: string;
  body?: readonly string[] | null;
  /** A collapsed region stands in for its contents. */
  region?: number | null;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CanvasEdge {
  kind: EdgeKind;
  /** Each entry is [x, y] in graph units. */
  points: readonly (readonly number[])[];
}

export interface CanvasLayout {
  width: number;
  height: number;
  /** Optional 'listing' mode highlights the mnemonic of each instruction. */
  level?: string;
  nodes: readonly CanvasNode[];
  edges: readonly CanvasEdge[];
}

type RoutedEdge = { kind: EdgeKind; points: readonly (readonly [number, number])[] };

export interface Prepared {
  layout: Omit<CanvasLayout, 'edges'> & { edges: readonly RoutedEdge[] };
  nodes: readonly (CanvasNode & { body: readonly string[] })[];
  width: number;
  height: number;
  byId: Map<number, number>;
  /** Maximum node dimensions for rejecting all labels at small scales. */
  maxWidth: number;
  maxHeight: number;
  nodeIndex: BoxIndex;
  edgeIndex: BoxIndex;
}

// Interleave ten bits of x and y to group neighbouring boxes in Morton order.
// Grouping never rounds the actual coordinates used by the visibility test.
function spread(x: number): number {
  x = (x | (x << 8)) & 0x00ff00ff;
  x = (x | (x << 4)) & 0x0f0f0f0f;
  x = (x | (x << 2)) & 0x33333333;
  return (x | (x << 1)) & 0x55555555;
}

const FANOUT = 16;

/**
 * Packed, static bounding-box hierarchy. A long segment costs one leaf no
 * matter how many screens it spans. Indexing the individual segments of
 * a U-shaped edge avoids drawing it everywhere inside the U.
 */
interface BoxIndex {
  boxes: Float64Array;
  itemCount: number;
  owners?: Uint32Array;
  order: Uint32Array;
  levels: Float64Array[];
  /** One leaf per edge for exact counts without deduplicating entire subtrees. */
  routes?: { order: Uint32Array; levels: Float64Array[] };
  stamps?: Uint32Array;
  generation: number;
}

// Keep this plain data so a worker can transfer the built tree directly.
function indexBoxes(boxes: Float64Array, itemCount: number, owners?: Uint32Array): BoxIndex {
  const n = boxes.length / 4;
  const order = new Uint32Array(n);
  const levels: Float64Array[] = [];
  const stamps = owners ? new Uint32Array(itemCount) : undefined;
  const tree: BoxIndex = { boxes, itemCount, owners, order, levels, stamps, generation: 0 };
  if (!n) return tree;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let b = 0; b < boxes.length; b += 4) {
    x0 = Math.min(x0, boxes[b]!);
    y0 = Math.min(y0, boxes[b + 1]!);
    x1 = Math.max(x1, boxes[b + 2]!);
    y1 = Math.max(y1, boxes[b + 3]!);
  }
  const sx = 1023 / Math.max(x1 - x0, 1);
  const sy = 1023 / Math.max(y1 - y0, 1);
  const keys = new Uint32Array(n);
  const buckets = new Uint32Array(1024);
  const high = new Uint32Array(1024);
  for (let i = 0; i < n; i++) {
    const b = i * 4;
    const x = ((boxes[b]! + boxes[b + 2]!) / 2 - x0) * sx;
    const y = ((boxes[b + 1]! + boxes[b + 3]!) / 2 - y0) * sy;
    const key = spread(x) | (spread(y) << 1);
    keys[i] = key;
    buckets[key & 1023]!++;
    high[key >>> 10]!++;
  }
  // Two stable ten-bit counting passes keep construction linear in the
  // number of segments and use only typed arrays, even for large graphs.
  for (let i = 1; i < buckets.length; i++) {
    buckets[i]! += buckets[i - 1]!;
    high[i]! += high[i - 1]!;
  }
  const lowOrder = new Uint32Array(n);
  for (let i = n - 1; i >= 0; i--) lowOrder[--buckets[keys[i]! & 1023]!] = i;
  for (let i = n - 1; i >= 0; i--) {
    const id = lowOrder[i]!;
    order[--high[keys[id]! >>> 10]!] = id;
  }
  buildLevels(boxes, order, levels);
  if (owners) {
    // Keep only first segments in Morton order. Each start indexes the
    // original contiguous run of boxes, so no geometry or sort is repeated.
    const starts = new Uint32Array(itemCount);
    let cursor = 0;
    for (let i = 0; i < order.length; i++) {
      const k = order[i]!;
      if (k === 0 || owners[k] !== owners[k - 1]) starts[cursor++] = k;
    }
    tree.routes = { order: starts, levels: [] };
    buildLevels(boxes, starts, tree.routes.levels, owners);
  }
  return tree;
}

function buildLevels(boxes: Float64Array, order: Uint32Array, levels: Float64Array[], owners?: Uint32Array) {
  let src = boxes;
  do {
    const size = src === boxes ? order.length : src.length / 4;
    const level = new Float64Array(Math.ceil(size / FANOUT) * 4);
    for (let b = 0; b < level.length; b += 4) {
      const end = Math.min(size, (b / 4 + 1) * FANOUT);
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (let i = b / 4 * FANOUT; i < end; i++) {
        const first = src === boxes ? order[i]! : i;
        let k = first;
        do {
          const j = k++ * 4;
          left = Math.min(left, src[j]!);
          top = Math.min(top, src[j + 1]!);
          right = Math.max(right, src[j + 2]!);
          bottom = Math.max(bottom, src[j + 3]!);
        } while (src === boxes && owners && owners[k] === owners[first]);
      }
      level[b] = left;
      level[b + 1] = top;
      level[b + 2] = right;
      level[b + 3] = bottom;
    }
    levels.push(level);
    src = level;
  } while (src.length > 4);
}

/** Fully contained groups contribute their size in one step. Only boundary
 * groups require a scan, testing all segments until the first hit per route. */
function countVisible(tree: BoxIndex, x0: number, y0: number, x1: number, y1: number): number {
  const { boxes, owners } = tree;
  const { levels, order } = tree.routes ?? tree;
  let count = 0;
  function visit(level: number, group: number, span: number) {
    if (level < 0) {
      const end = Math.min(order.length, (group + 1) * FANOUT);
      for (let i = group * FANOUT; i < end; i++) {
        const first = order[i]!;
        let k = first;
        do {
          const b = k++ * 4;
          if (boxes[b]! <= x1 && boxes[b + 1]! <= y1 && boxes[b + 2]! >= x0 && boxes[b + 3]! >= y0) {
            count++;
            break;
          }
        } while (owners && owners[k] === owners[first]);
      }
      return;
    }
    const src = levels[level]!;
    const end = Math.min(src.length / 4, (group + 1) * FANOUT);
    for (let i = group * FANOUT; i < end; i++) {
      const b = i * 4;
      if (src[b]! > x1 || src[b + 1]! > y1 || src[b + 2]! < x0 || src[b + 3]! < y0) continue;
      if (src[b]! >= x0 && src[b + 1]! >= y0 && src[b + 2]! <= x1 && src[b + 3]! <= y1) {
        count += Math.min(span, order.length - i * span);
      } else visit(level - 1, i, span / FANOUT);
    }
  }
  if (levels.length) visit(levels.length - 1, 0, FANOUT ** levels.length);
  return count;
}

/** Omit `out` for counts only. A complete overview then takes constant time. */
function query(tree: BoxIndex, x0: number, y0: number, x1: number, y1: number, out?: number[]): number {
  if (!out) return countVisible(tree, x0, y0, x1, y1);
  const { boxes, levels, order, owners, stamps } = tree;
  const root = levels[levels.length - 1];
  if (!root) return 0;
  if (root[0]! >= x0 && root[1]! >= y0 && root[2]! <= x1 && root[3]! <= y1) {
    for (let i = 0; i < tree.itemCount; i++) out.push(i);
    return tree.itemCount;
  }
  // A generation stamp deduplicates visible edge segments without a Set
  // or a graph-sized clear on every pan.
  if (++tree.generation > 0xffffffff) {
    stamps?.fill(0);
    tree.generation = 1;
  }
  const generation = tree.generation;
  let count = 0;
  const visit = (level: number, group: number) => {
    const src = level < 0 ? boxes : levels[level]!;
    const end = Math.min(src.length / 4, (group + 1) * FANOUT);
    for (let i = group * FANOUT; i < end; i++) {
      const index = level < 0 ? order[i]! : i;
      const b = index * 4;
      if (src[b]! > x1 || src[b + 1]! > y1 || src[b + 2]! < x0 || src[b + 3]! < y0) continue;
      if (level >= 0) {
        visit(level - 1, index);
      } else {
        const item = owners ? owners[index]! : index;
        if (stamps) {
          if (stamps[item] === generation) continue;
          stamps[item] = generation;
        }
        out.push(item);
        count++;
      }
    }
  };
  visit(levels.length - 1, 0);
  return count;
}

/** Index an existing, routed graph. Keep the geometry immutable after preparation. */
export function prepareLayout(layout: CanvasLayout): Prepared {
  const byId = new Map<number, number>();
  const nodeBox = new Float64Array(layout.nodes.length * 4);
  let maxWidth = 0, maxHeight = 0;
  const nodes = layout.nodes.map((n, i) => {
    if (byId.has(n.id)) throw new Error('Duplicate block ID ' + n.id);
    byId.set(n.id, i);
    const b = i * 4;
    nodeBox[b] = n.x;
    nodeBox[b + 1] = n.y;
    nodeBox[b + 2] = n.x + n.w;
    nodeBox[b + 3] = n.y + n.h;
    maxWidth = Math.max(maxWidth, n.w);
    maxHeight = Math.max(maxHeight, n.h);
    return { ...n, body: n.body ?? [] };
  });
  const edges = layout.edges.filter((e): e is RoutedEdge => {
    if (e.points.length < 2) return false;
    for (const point of e.points) {
      if (point.length !== 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
        throw new Error('Expected finite [x, y] edge coordinates');
      }
    }
    return true;
  });
  const count = edges.reduce((total, e) => total + e.points.length - 1, 0);
  const segments = new Float64Array(count * 4);
  const owners = new Uint32Array(count);
  let cursor = 0;
  edges.forEach(({ points }, i) => {
    for (let k = 1; k < points.length; k++) {
      const a = points[k - 1]!, b = points[k]!;
      const j = cursor * 4;
      segments[j] = Math.min(a[0]!, b[0]!);
      segments[j + 1] = Math.min(a[1]!, b[1]!);
      segments[j + 2] = Math.max(a[0]!, b[0]!);
      segments[j + 3] = Math.max(a[1]!, b[1]!);
      owners[cursor++] = i;
    }
  });
  return {
    layout: { ...layout, nodes, edges },
    nodes, width: layout.width, height: layout.height,
    byId, maxWidth, maxHeight,
    nodeIndex: indexBoxes(nodeBox, nodes.length),
    edgeIndex: indexBoxes(segments, edges.length, owners),
  };
}

/** Adapt the public layout API. The edge IDs refer to the original input array. */
export function prepare(blocks: readonly CfgBlock[], edges: readonly CfgEdge[], layout: TriskelLayout): Prepared {
  const byId = new Map(blocks.map(b => [b.id, b]));
  return prepareLayout({
    width: layout.width, height: layout.height,
    nodes: layout.nodes.map(({ id, x, y, width, height }) => {
      const b = byId.get(id);
      if (!b) throw new Error('Missing block ' + id);
      return { id, x, y, w: width, h: height, label: b.label, body: b.lines ?? [] };
    }),
    edges: layout.edges.map(({ id, points }) => ({
      kind: edges[id]?.kind ?? 'flow',
      points: points.map(p => [p.x, p.y]),
    })),
  });
}

export function visibleCounts(p: Prepared, vp: Viewport, w: number, h: number, nodes?: number[], edges?: number[]) {
  const { x, y, scale } = vp;
  const right = x + w / scale, bottom = y + h / scale;
  const pad = 8 / scale;
  return {
    nodes: query(p.nodeIndex, x, y, right, bottom, nodes),
    edges: query(p.edgeIndex, x - pad, y - pad, right + pad, bottom + pad, edges),
  };
}

/** Visible indices refer to p.nodes and p.layout.edges, not caller IDs. */
export function onScreen(p: Prepared, vp: Viewport, w: number, h: number) {
  const nodes: number[] = [], edges: number[] = [];
  visibleCounts(p, vp, w, h, nodes, edges);
  return { nodes, edges };
}

/** Return the last (topmost) block's public ID at this graph-space point. */
export function hitTest(p: Prepared, x: number, y: number): number | null {
  const hits: number[] = [];
  query(p.nodeIndex, x, y, x, y, hits);
  let last = -1;
  for (const index of hits) if (index > last) last = index;
  return last < 0 ? null : p.nodes[last]!.id;
}

/** Zoom around a fixed point in canvas CSS pixels. */
export function zoomAt(vp: Viewport, scale: number, sx: number, sy: number): Viewport {
  const gx = vp.x + sx / vp.scale;
  const gy = vp.y + sy / vp.scale;
  return { scale, x: gx - sx / scale, y: gy - sy / scale };
}
