/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { InputEdge, InputNode, LaidOutEdge, TriskelLayout } from './index.js';

/**
 * Group edge indices by endpoint in one contiguous buffer. A chain then
 * needs four typed arrays instead of two small JS arrays per block.
 */
function adjacency(n: number, valid: number[], endpoint: Uint32Array) {
  const offsets = new Uint32Array(n + 1);
  const ids = new Uint32Array(valid.length);
  for (const e of valid) offsets[endpoint[e]!]!++;
  for (let v = 1; v <= n; ++v) offsets[v]! += offsets[v - 1]!;
  // Offsets start as exclusive ends. Fill backwards for stable input order.
  for (let i = valid.length - 1; i >= 0; --i) {
    const e = valid[i]!;
    const v = endpoint[e]!;
    offsets[v]!--;
    ids[offsets[v]!] = e;
  }
  function sort(compare: (a: number, b: number) => number) {
    for (let v = 0; v < n; ++v) {
      const start = offsets[v]!;
      const end = offsets[v + 1]!;
      if (end - start < 2) continue;
      if (end - start === 2) {
        // A conditional branch is common enough to skip the subarray allocation.
        const a = ids[start]!;
        const b = ids[start + 1]!;
        if (compare(a, b) > 0) {
          ids[start] = b;
          ids[start + 1] = a;
        }
      } else ids.subarray(start, end).sort(compare);
    }
  }
  return { offsets, ids, sort };
}

type Adjacency = ReturnType<typeof adjacency>;

/**
 * Iterative reverse postorder. Explore the rightmost port first so that
 * reversing the finish order puts the left branch before the right one.
 * Number each unreachable component separately to keep the entry first.
 */
function traversal(out: Adjacency, incoming: Adjacency, target: Uint32Array, entry: number): number[] {
  const remaining = out.offsets.slice(1);
  const visited = new Uint8Array(remaining.length);
  const stack: number[] = [];
  const order: number[] = [];

  function push(v: number) {
    visited[v] = 1;
    stack.push(v);
  }
  function visit(root: number) {
    if (visited[root]) return;
    const start = order.length;
    push(root);
    while (stack.length) {
      const v = stack[stack.length - 1]!;
      if (remaining[v] === out.offsets[v]) {
        order.push(stack.pop()!);
        continue;
      }
      remaining[v]!--;
      const edge = out.ids[remaining[v]!]!;
      const child = target[edge]!;
      if (!visited[child]) push(child);
    }
    for (let l = start, r = order.length - 1; l < r; ++l, --r) {
      const save = order[l]!;
      order[l] = order[r]!;
      order[r] = save;
    }
  }
  visit(entry);
  for (let v = 0; v < visited.length; v++) if (incoming.offsets[v] === incoming.offsets[v + 1]) visit(v);
  for (let v = 0; v < visited.length; v++) visit(v);
  return order;
}

/** Add space for busy channels, but don't let a switch with thousands of arms dominate the height. */
function gutter(tracks: number): number {
  return 40 + Math.min(96, Math.max(0, tracks - 2) * 8);
}

/**
 * Layered layout for large inputs. Skips SESE decomposition (regions = 0)
 * and crossing minimisation. Edges may cross other edges, but all turns
 * lie in reserved gutters and no line runs through a block. Work and
 * storage are linear apart from sorting the incident edges at each node.
 *
 * Node IDs must be unique and dimensions positive and finite. As in layout(),
 * absent endpoints are skipped and a missing entry defaults to the first node.
 */
export function layoutLarge(nodes: InputNode[], edges: InputEdge[], entry: number): TriskelLayout {
  const n = nodes.length;
  const m = edges.length;
  if (!n) return { nodes: [], edges: [], width: 0, height: 0, regions: 0 };

  const index = new Map<number, number>();
  for (let v = 0; v < n; ++v) {
    const { id, width, height } = nodes[v]!;
    if (index.has(id)) throw new RangeError('Duplicate block ID ' + id);
    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)))
      throw new RangeError('Invalid dimensions for block ' + id);
    index.set(id, v);
  }

  const source = new Uint32Array(m);
  const target = new Uint32Array(m);
  const valid: number[] = [];
  for (let e = 0; e < m; ++e) {
    const edge = edges[e]!;
    const a = index.get(edge.from);
    const b = index.get(edge.to);
    if (a === undefined || b === undefined) continue;
    valid.push(e);
    source[e] = a;
    target[e] = b;
  }
  const out = adjacency(n, valid, source);
  const incoming = adjacency(n, valid, target);
  out.sort((a, b) => (edges[a]!.port ?? 0) - (edges[b]!.port ?? 0));

  // The maximum length of the forward paths to a block sets its rank, so
  // a join lies below even the longer arm of an asymmetric branch.
  const order = traversal(out, incoming, target, index.get(entry) ?? 0);
  const done = new Uint8Array(n);
  const rank = new Uint32Array(n);
  const inRow = new Uint32Array(n);
  const heights = new Float64Array(n);
  const column = new Uint32Array(n);
  let rows = 0;
  let widest = 0;
  for (const v of order) {
    done[v] = 1;
    const row = rank[v]!;
    column[v] = inRow[row]!++;
    widest = Math.max(widest, inRow[row]!);
    rows = Math.max(rows, row + 1);
    heights[row] = Math.max(heights[row]!, nodes[v]!.height);
    for (let i = out.offsets[v]!; i < out.offsets[v + 1]!; ++i) {
      const child = target[out.ids[i]!]!;
      if (!done[child]) rank[child] = Math.max(rank[child]!, row + 1);
    }
  }
  // Give each rank the same horizontal span. A row of parents needs to sit
  // between its pairs of children, including the pairs at the outer edges.
  // Alternate slots leave continuous vertical channels across all ranks.
  const cols = 2 * widest - 1;
  const widths = new Float64Array(cols);
  for (let v = 0; v < n; ++v) {
    const col = Math.round((2 * column[v]! + 1) * widest / inRow[rank[v]!]!) - 1;
    column[v] = col;
    widths[col] = Math.max(widths[col]!, nodes[v]!.width);
  }

  // The gutter at index r precedes row r. A direct edge turns in one
  // gutter. An edge spanning extra rows needs a vertical track too.
  const turns = new Uint32Array(rows + 1);
  const starts: number[][] = new Array(rows);
  const ends: number[][] = new Array(rows);
  const channel = new Uint32Array(m);
  for (const e of valid) {
    const a = source[e]!;
    const b = target[e]!;
    const r = rank[a]!;
    const s = rank[b]!;
    turns[r + 1]!++;
    if (s === r + 1) continue;
    turns[s]!++;
    const col = column[a]!;
    channel[e] = column[b]! > col || (column[b] === col && s > r) ? col + 1 : col;
    (starts[Math.min(r, s)] ??= []).push(e);
    (ends[Math.max(r, s)] ??= []).push(e);
  }

  // Interval colouring in rank order. Disjoint loops can reuse the same
  // track without comparing their segments or expanding a long span.
  const free: number[][] = new Array(cols + 1);
  const tracks = new Uint32Array(cols + 1);
  const lane = new Uint32Array(m);
  for (let r = 0; r < rows; ++r) {
    const opening = starts[r];
    if (opening) {
      for (const e of opening) {
        const k = channel[e]!;
        lane[e] = free[k]?.pop() ?? tracks[k]!++;
      }
    }
    // Two loops on consecutive rows may both run into the gutter between
    // them. Hold a finished track until that shared gutter has passed.
    const closing = ends[r - 1];
    if (closing) {
      for (const e of closing) (free[channel[e]!] ??= []).push(lane[e]!);
    }
  }

  const rowY = new Float64Array(rows);
  let height = 0;
  for (let r = 0; r < rows; ++r) {
    rowY[r] = height + gutter(turns[r]!);
    height = rowY[r]! + heights[r]!;
  }
  height += gutter(turns[rows]!);
  const colX = new Float64Array(cols + 1);
  let width = 0;
  for (let k = 0; k <= cols; ++k) {
    colX[k] = width + gutter(tracks[k]!);
    width = colX[k]! + (widths[k] ?? 0);
  }
  if (!Number.isFinite(width + height)) throw new RangeError('Graph dimensions overflow');
  const placed = nodes.map(({ id, width, height }, v) => {
    const k = column[v]!;
    return { id, width, height, x: colX[k]! + (widths[k]! - width) / 2, y: rowY[rank[v]!]! };
  });

  // Preserve port order at the source, and keep incoming ports in the
  // same left-to-right order as their sources (including parallel edges).
  const startX = new Float64Array(m);
  const endX = new Float64Array(m);
  function ports(list: Adjacency, xs: Float64Array) {
    for (let v = 0; v < n; ++v) {
      const p = placed[v]!;
      const start = list.offsets[v]!;
      const end = list.offsets[v + 1]!;
      for (let i = start; i < end; i++) xs[list.ids[i]!] = p.x + p.width * ((i - start + 0.5) / (end - start));
    }
  }
  ports(out, startX);
  incoming.sort((a, b) => startX[a]! - startX[b]!);
  ports(incoming, endX);

  const used = new Uint32Array(rows + 1);
  function turnY(gap: number) {
    const y = gap === 0 ? 0 : rowY[gap - 1]! + heights[gap - 1]!;
    const count = turns[gap]!;
    return y + 10 + (gutter(count) - 20) * ((used[gap]!++ + 0.5) / count);
  }
  const routes: LaidOutEdge[] = [];
  for (const e of valid) {
    const a = source[e]!;
    const b = target[e]!;
    const from = placed[a]!;
    const to = placed[b]!;
    const x = startX[e]!;
    const tx = endX[e]!;
    const points = [{ x, y: from.y + from.height }];
    const y = turnY(rank[a]! + 1);
    if (rank[b] === rank[a]! + 1) {
      if (x !== tx) points.push({ x, y }, { x: tx, y });
    } else {
      const k = channel[e]!;
      const count = tracks[k]!;
      const track = colX[k]! - 10 - (gutter(count) - 20) * ((lane[e]! + 0.5) / count);
      const ty = turnY(rank[b]!);
      points.push({ x, y }, { x: track, y }, { x: track, y: ty }, { x: tx, y: ty });
    }
    points.push({ x: tx, y: to.y });
    routes.push({ id: edges[e]!.id, points });
  }
  return { nodes: placed, edges: routes, width, height, regions: 0 };
}
