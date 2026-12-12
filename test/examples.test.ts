/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { describe, expect, test } from 'vitest';
import { examples } from '../examples/graphs';
import { positions } from '../examples/coordinates';

describe('showcase', () => {
  for (const example of examples) {
    test(example.title + ' has unique blocks and navigable edges', () => {
      const ids = new Set(example.blocks.map(b => b.id));
      expect(ids.size).toBe(example.blocks.length);
      expect(ids.has(example.entry)).toBe(true);
      for (const edge of example.edges) {
        expect(ids.has(edge.from) && ids.has(edge.to)).toBe(true);
      }
    });
  }

  test('the complete routine is available for inspection', () => {
    const real = examples.find(e => e.title === 'ImGui routine')!;
    expect(real.blocks).toHaveLength(319);
    expect(real.edges).toHaveLength(468);
  });

  test('the standalone Canvas example places false to the left of true', () => {
    expect(positions.edges).toHaveLength(4);
    const x = (id: number) => positions.nodes.find(n => n.id === id)!.x;
    expect(x(1)).toBeLessThan(x(2));
  });
});
