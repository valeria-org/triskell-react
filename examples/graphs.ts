/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { CfgBlock, CfgEdge } from 'triskell-react';
import routine from '../test/fixtures/routine.json';

export interface Example {
  title: string;
  summary: string;
  entry: number;
  blocks: CfgBlock[];
  edges: CfgEdge[];
}

const block = (id: number, label: string, line: string): CfgBlock =>
  ({ id, label: 'B' + id + '  ·  ' + label, lines: [line], width: 154, height: 54 });

function branch(from: number, no: number, yes: number): CfgEdge[] {
  return [{ from, to: no, kind: 'not_taken' }, { from, to: yes, kind: 'taken' }];
}

export const examples: Example[] = [
  {
    title: 'Quadrant classifier',
    summary: 'Follow two nested decisions to find which quadrant contains a point.',
    entry: 0,
    blocks: [
      block(0, 'Entry', 'if (x >= 0)'),
      block(1, 'West', 'if (y >= 0)'),
      block(2, 'East', 'if (y >= 0)'),
      block(3, 'Southwest', 'region = "SW"'),
      block(4, 'Northwest', 'region = "NW"'),
      block(5, 'Southeast', 'region = "SE"'),
      block(6, 'Northeast', 'region = "NE"'),
      block(7, 'Exit', 'return region'),
    ],
    edges: [...branch(0, 1, 2), ...branch(1, 3, 4), ...branch(2, 5, 6),
      ...[3, 4, 5, 6].map(from => ({ from, to: 7 }))],
  },
  {
    title: 'Absolute value',
    summary: 'Compare the two paths through a sign test. Both branches return at the same block.',
    entry: 0,
    blocks: [
      block(0, 'Sign test', 'if (x < 0)'), block(1, 'Keep', 'value = x'),
      block(2, 'Negate', 'value = -x'), block(3, 'Exit', 'return value'),
    ],
    edges: [...branch(0, 1, 2), { from: 1, to: 3 }, { from: 2, to: 3 }],
  },
  {
    title: 'Countdown loop',
    summary: 'The dashed edge revisits the condition after each iteration. A zero count exits the loop.',
    entry: 0,
    blocks: [
      block(0, 'Entry', 'n = 10'), block(1, 'Check', 'if (n == 0)'),
      block(2, 'Decrement', 'n = n - 1'), block(3, 'Exit', 'return n'),
    ],
    edges: [{ from: 0, to: 1 }, ...branch(1, 2, 3), { from: 2, to: 1, kind: 'back' }],
  },
  {
    title: 'ImGui routine',
    summary: 'A real Dear ImGui example routine. Use the block selector to jump to a readable view, or fit the full graph.',
    entry: routine.nodes.find(node => node.entry)!.id,
    blocks: routine.nodes.map(node => block(node.id, node.entry ? 'Entry' : 'Basic block',
      node.instructions + (node.instructions === 1 ? ' instruction' : ' instructions'))).sort((a, b) => a.id - b.id),
    edges: routine.edges.map(({ from, to, kind }) => ({ from, to,
      kind: kind === 'taken' || kind === 'not_taken' ? kind : 'flow' })),
  },
];
