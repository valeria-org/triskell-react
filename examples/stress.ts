/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { CfgBlock, CfgEdge } from 'triskell-react';
import type { PackedScene } from 'triskell-react/canvas';

export const sizes = [2000, 10000, 50000, 100000];

export interface Built {
  data: PackedScene;
  links: Uint32Array;
  buildMs: number;
}

// Preserve caller edge order independently of the layout's routing order.
export const kinds = ['flow', 'taken', 'not_taken', 'back'] as const;
export function connections(edges: readonly CfgEdge[]) {
  const links = new Uint32Array(edges.length * 3);
  edges.forEach(({ from, to, kind = 'flow' }, i) => {
    links[3 * i] = from;
    links[3 * i + 1] = to;
    links[3 * i + 2] = kinds.indexOf(kind);
  });
  return links;
}

/** One source, parallel lanes of diamonds and loops, one common exit. */
export function stressGraph(count: number) {
  if (!Number.isInteger(count) || count < 32) throw new RangeError('Expected at least 32 blocks');
  const blocks: CfgBlock[] = [], edges: CfgEdge[] = [];
  function add(line: string) {
    const id = blocks.length;
    blocks.push({ id, label: 'B' + id, lines: [line] });
    return id;
  }
  function connect(from: number, to: number, kind: CfgEdge['kind'] = 'flow') {
    edges.push({ from, to, kind });
  }

  const width = 2 ** Math.floor(Math.log2(Math.sqrt(count) / 2));
  let tails = [add('select lane')];
  while (tails.length < width) {
    tails = tails.flatMap(parent => {
      const left = add('test mask'), right = add('test mask');
      connect(parent, left, 'not_taken');
      connect(parent, right, 'taken');
      return [left, right];
    });
  }
  const remaining = count - blocks.length - (width - 1);
  for (let lane = 0; lane < width; lane++) {
    let n = Math.floor(remaining / width) + Number(lane < remaining % width);
    let tail = tails[lane]!;
    for (let r = 0; n >= 4; r++, n -= 4) {
      const branch = add('if (x > ' + r + ')'), left = add('x += 1'), right = add('x -= 1');
      const repeat = (lane + r) % 4 === 3;
      const join = add(repeat ? 'if (retry)' : 'merge x');
      connect(tail, branch);
      connect(branch, left, 'not_taken');
      connect(branch, right, 'taken');
      connect(left, join);
      connect(right, join);
      if (repeat) connect(join, branch, 'back');
      tail = join;
    }
    while (n-- > 0) {
      const next = add('accumulate x');
      connect(tail, next);
      tail = next;
    }
    tails[lane] = tail;
  }
  while (tails.length > 1) {
    const merged = [];
    for (let i = 0; i < tails.length; i += 2) {
      const id = add(tails.length === 2 ? 'return x' : 'merge lanes');
      connect(tails[i]!, id);
      connect(tails[i + 1]!, id);
      merged.push(id);
    }
    tails = merged;
  }
  return { blocks, edges, entry: 0 };
}
