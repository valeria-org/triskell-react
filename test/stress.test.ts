/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { expect, it } from 'vitest';
import { sizes, stressGraph } from '../examples/stress';

it.each(sizes)('builds a connected stress case with exactly %i blocks', count => {
  const { blocks, edges } = stressGraph(count);
  expect(blocks.length).toBe(count);
  const reached = new Uint8Array(count), returns = new Uint8Array(count);
  reached[0] = returns[count - 1] = 1;
  for (const { from, to, kind } of edges) {
    if (kind !== 'back' && reached[from]) reached[to] = 1;
  }
  for (const { from, to, kind } of edges.reverse()) {
    if (kind !== 'back' && returns[to]) returns[from] = 1;
  }
  expect(reached.includes(0)).toBe(false);
  expect(returns.includes(0)).toBe(false);
  expect(edges.some(e => e.kind === 'back')).toBe(true);
});
