/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { expect, test } from 'vitest';
import { hitTest, onScreen, prepareLayout, visibleCounts, type Prepared } from '../src/canvas/model.js';
import { packScene, unpackScene } from '../src/canvas/transfer.js';

function transferScene(p: Prepared) {
  const { data, transfer } = packScene(p);
  expect(new Set(transfer).size).toBe(transfer.length);
  const received = structuredClone(data, { transfer });
  expect(transfer.every(buffer => !buffer.byteLength)).toBe(true);
  const restored = unpackScene(received);
  expect(restored.nodeIndex).toBe(received.nodeIndex);
  expect(restored.edgeIndex).toBe(received.edgeIndex);
  return restored;
}

test('round trip preserves text, regions, sparse IDs and the direction of arbitrary polylines', () => {
  const base = { x: 10.1, y: -3, w: 60.125, h: 20.25 };
  const p = prepareLayout({
    width: 900, height: 700, level: 'listing',
    nodes: [
      { ...base, id: -17, label: '🌲', body: ['', 'a\nb', '文\0字'] },
      { ...base, id: 2 ** 41, label: '', body: [], region: null },
      { ...base, id: 555, label: 'chapter', body: [''], region: 0 },
    ],
    edges: [
      { kind: 'flow', points: [[2, 0], [1, 0], [2, 0], [2, 0], [2, 3], [2, 2]] },
      { kind: 'back', points: [[0, 0], [2, 2], [3, 1], [1, 5], [0, -0.5]] },
      { kind: 'taken', points: [[6, 8], [5, 6]] },
      { kind: 'not_taken', points: [[0, 0], [0, 5]] },
    ],
  });
  const result = transferScene(p);
  expect(result.layout).toEqual(p.layout);
  expect(result.byId).toEqual(p.byId);
  expect(hitTest(result, 17, 0)).toBe(555);
  expect(visibleCounts(result, { x: 1, y: -3, scale: 1 }, 100, 100)).toEqual({ nodes: 3, edges: 4 });
});

test('a transferred hierarchy remains usable after queries on the worker side', () => {
  const nodes = Array.from({ length: 10_000 }, (_, i) =>
    ({ id: i + 7, label: String(i), x: i % 100 * 100, y: Math.floor(i / 100) * 100, w: 50, h: 50 }));
  const edges = nodes.map(({ x, y }) => ({
    kind: 'flow' as const, points: [[x, y], [x + 25, y], [x + 25, y + 100]],
  }));
  const p = prepareLayout({ nodes, edges, width: 10000, height: 10000 });
  const vp = { x: 100, y: 120, scale: 0.4 };
  const expected = onScreen(p, vp, 100, 80);
  const restored = transferScene(p);
  expect(onScreen(restored, vp, 100, 80)).toEqual(expected);
  expect(hitTest(restored, 100, 120)).toBe(108);
  expect(visibleCounts(restored, { x: 0, y: 0, scale: 0.01 }, 100, 100)).toEqual({ nodes: 10_000, edges: 10_000 });
});

test('empty scenes also transfer', () => {
  const restored = transferScene(prepareLayout({ nodes: [], edges: [], width: 0, height: 0 }));
  expect(hitTest(restored, 0, 0)).toBeNull();
  expect(onScreen(restored, { x: 0, y: 0, scale: 1 }, 800, 600)).toEqual({ nodes: [], edges: [] });
});

test('overview counts skip complete groups and deduplicate partially visible routes after transfer', () => {
  // An incomplete last group at every level, including routes that leave
  // the view and return, or go around it without ever entering it.
  const nodes = Array.from({ length: 4273 }, (_, id) => ({
    id, label: '', x: id % 64 * 100, y: Math.floor(id / 64) * 100, w: 70, h: 60,
  }));
  const edges = nodes.map(({ id, x, y }) => ({
    kind: 'flow' as const,
    points: id % 61 === 0 ? [[0, 0], [7000, 0], [7000, 7000], [0, 7000]]
      : id % 7 === 0 ? [[x, y], [x, 0], [x + 25, 0], [x + 25, y]]
      : [[x, y], [x + 100, y]],
  }));
  const scene = transferScene(prepareLayout({ nodes, edges, width: 7000, height: 7000 }));
  for (const [x, y] of [[-300, -100], [1000, 725], [1650, 1900], [-600, 650]] as const) {
    const vp = { x, y, scale: 0.1 };
    const seen = onScreen(scene, vp, 590, 570);
    expect(visibleCounts(scene, vp, 590, 570)).toEqual({ nodes: seen.nodes.length, edges: seen.edges.length });
  }
});
