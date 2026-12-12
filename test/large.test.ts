/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { describe, expect, test } from 'vitest';
import { layoutLarge, type InputNode, type InputEdge, type LaidOutNode, type Point } from '../src/layout/index.js';
import routine from './fixtures/routine.json';

function nodes(n: number): InputNode[] {
  return Array.from({ length: n }, (_, id) => ({ id, width: 75 + (id * 17) % 115, height: 31 + (id * 13) % 100 }));
}

function edgeList(pairs: [number, number][]): InputEdge[] {
  return pairs.map(([from, to], i) => ({ from, to, id: 100 + i * 7 }));
}

function crosses(a: Point, b: Point, n: LaidOutNode): boolean {
  return Math.min(a.x, b.x) < n.x + n.width && Math.max(a.x, b.x) > n.x &&
    Math.min(a.y, b.y) < n.y + n.height && Math.max(a.y, b.y) > n.y;
}

// Exhaustively check intersections only on small inputs. Scale tests below
// deliberately don't spend quadratic time verifying an otherwise fast layout.
function check(input: InputNode[], edges: InputEdge[], entry = 0) {
  const result = layoutLarge(input, edges, entry);
  const placed = new Map(result.nodes.map(n => [n.id, n]));
  const valid = edges.filter(e => placed.has(e.from) && placed.has(e.to));
  expect(result.nodes.map(n => n.id)).toEqual(input.map(n => n.id));
  expect(result.edges.map(e => e.id)).toEqual(valid.map(e => e.id));
  expect(result.regions).toBe(0);
  expect(Number.isFinite(result.width + result.height)).toBe(true);
  for (const n of result.nodes) {
    if (!(n.x >= 0 && n.y >= 0 && n.x + n.width <= result.width && n.y + n.height <= result.height))
      throw Error('Block outside bounds ' + n.id);
    for (const other of result.nodes) {
      if (other !== n && crosses(n, { x: n.x + n.width, y: n.y + n.height }, other))
        throw Error('Overlapping blocks ' + n.id + ', ' + other.id);
    }
  }
  for (const [i, edge] of result.edges.entries()) {
    const source = placed.get(valid[i]!.from)!;
    const target = placed.get(valid[i]!.to)!;
    const first = edge.points[0]!;
    const last = edge.points.at(-1)!;
    if (!(first.y === source.y + source.height && first.x > source.x && first.x < source.x + source.width))
      throw Error('Edge detached at source ' + edge.id);
    if (!(last.y === target.y && last.x > target.x && last.x < target.x + target.width))
      throw Error('Edge detached at target ' + edge.id);
    for (let k = 1; k < edge.points.length; k++) {
      const a = edge.points[k - 1]!;
      const b = edge.points[k]!;
      if (!(b.x >= 0 && b.y >= 0 && b.x <= result.width && b.y <= result.height))
        throw Error('Edge outside bounds ' + edge.id);
      if ((a.x === b.x) === (a.y === b.y)) throw Error('Diagonal or empty segment on edge ' + edge.id);
      for (const n of result.nodes) if (crosses(a, b, n)) throw Error('Edge ' + edge.id + ' cuts block ' + n.id);
    }
  }
  return result;
}

describe('layoutLarge', () => {
  test('keeps parallel diamonds in their own lanes across changing rank widths', () => {
    const blocks = nodes(33);
    const edges: InputEdge[] = [];
    for (let i = 0; i < 8; i++) {
      const top = 1 + i * 4, bottom = top + 3;
      for (const [from, to] of [[0, top], [top, top + 1], [top, top + 2],
        [top + 1, bottom], [top + 2, bottom]] as const) {
        edges.push({ id: edges.length, from, to });
      }
    }
    const placed = check(blocks, edges).nodes;
    for (let i = 1; i < blocks.length; i += 4) {
      const [top, left, right, bottom] = placed.slice(i, i + 4);
      for (const node of [top!, bottom!]) {
        expect(node.x).toBeGreaterThan(left!.x + left!.width);
        expect(node.x + node.width).toBeLessThan(right!.x);
      }
    }
  });

  test('preserves port and incoming order at a split and an asymmetric join', () => {
    const edges = edgeList([[0, 1], [0, 2], [1, 3], [3, 4], [2, 4]]);
    edges[0]!.port = 1;
    edges[1]!.port = -1;
    const result = check(nodes(5), edges);
    const [root, right, left, step, join] = result.nodes;
    expect(root!.y).toBeLessThan(right!.y);
    expect(left!.x).toBeLessThan(right!.x);
    expect(join!.y).toBeGreaterThan(step!.y);
    expect(result.edges[1]!.points[0]!.x).toBe(root!.x + root!.width / 4);
    expect(result.edges[0]!.points[0]!.x).toBe(root!.x + 3 * root!.width / 4);
    expect(result.edges[4]!.points).toHaveLength(6);
  });

  test('routes disconnected components, loops, parallel edges, sparse IDs and missing endpoints deterministically', () => {
    const ids = [45, 98, 1_234_567, -6, 51, 120, 310];
    const blocks = nodes(ids.length).map((b, i) => ({ ...b, id: ids[i]! }));
    const edges = edgeList([[98, 45], [98, 45], [45, 98], [45, 45], [51, -6], [-6, 51], [51, 51],
      [98, 1_234_567], [310, 98], [45, 0], [1000, 45]]);
    const result = check(blocks, edges, 98);
    expect(result.nodes[1]!.y).toBeLessThan(result.nodes[0]!.y);
    expect(result.edges[0]!.points[0]!.x).toBeLessThan(result.edges[1]!.points[0]!.x);
    expect(layoutLarge(blocks, edges, 98)).toEqual(result);
    check(blocks, edges, 0);
    expect(check([], [], 0)).toEqual({ nodes: [], edges: [], width: 0, height: 0, regions: 0 });
  });

  test('checks every block against every routed segment of the 319-block routine', () => {
    const blocks = routine.nodes.map(n => ({ id: n.id, width: 172, height: 30 + n.instructions * 16 }));
    const edges = routine.edges.map((e, id) => ({ id, from: e.from, to: e.to, port: e.kind === 'taken' ? 1 : 0 }));
    expect(check(blocks, edges, routine.nodes.find(n => n.entry)!.id).edges).toHaveLength(468);
  });

  test('does not silently corrupt invalid geometry', () => {
    expect(() => layoutLarge([...nodes(1), ...nodes(1)], [], 0)).toThrow('Duplicate');
    expect(() => layoutLarge([{ id: 1, width: NaN, height: 5 }], [], 1)).toThrow('dimensions');
  });

  test('a 50,000-block chain with nested loops uses no recursion or per-rank dummy nodes', () => {
    const blocks = nodes(50_000);
    const edges = blocks.slice(1).map(({ id }) => ({ id, from: id - 1, to: id }));
    for (let id = 100; id < blocks.length; id += 100) edges.push({ id: edges.length + 1, from: id, to: 0 });
    const result = layoutLarge(blocks, edges, 0);
    expect(result.nodes).toHaveLength(blocks.length);
    expect(result.edges).toHaveLength(edges.length);
    expect(result.nodes.every((b, i) => !i || b.y >= result.nodes[i - 1]!.y + result.nodes[i - 1]!.height)).toBe(true);
    expect(result.edges.every(e => e.points.length >= 2 && e.points.length <= 6)).toBe(true);
  }, 15_000);

  test('a 10,000-way switch keeps every target in port order and its join on a later row', () => {
    const blocks = nodes(10_002);
    const edges: InputEdge[] = [];
    for (let i = 1; i <= 10_000; ++i) {
      edges.push({ id: i, from: 0, to: i, port: -i }, { id: i + 10_000, from: i, to: 10_001 });
    }
    const result = layoutLarge(blocks, edges, 0);
    expect(result.edges).toHaveLength(20_000);
    const row = result.nodes.slice(1, -1);
    expect(row.every((b, i) => !i || row[i - 1]!.x >= b.x + b.width)).toBe(true);
    expect(row.every(b => b.y < result.nodes.at(-1)!.y)).toBe(true);
  }, 15_000);
});
