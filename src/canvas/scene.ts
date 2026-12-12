/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { CfgBlock, CfgEdge } from '../TriskelGraph.js';
import { blockSize } from '../metrics.js';
import { layout, layoutLarge } from '../layout/index.js';
import { prepare, type Prepared } from './model.js';

export type LayoutMode = 'auto' | 'regions' | 'large';

export interface GraphScene {
  prepared: Prepared;
  entry: number;
  regions: number;
  algorithm: Exclude<LayoutMode, 'auto'>;
}

/** Lay out and index a graph once. Runs in a worker or on the main thread. */
export function createScene(
  blocks: readonly CfgBlock[], edges: readonly CfgEdge[], entry: number, mode: LayoutMode = 'auto',
): GraphScene {
  const algorithm = mode === 'auto' ? (blocks.length >= 1000 || edges.length >= 3000 ? 'large' : 'regions') : mode;
  const place = algorithm === 'large' ? layoutLarge : layout;
  const result = place(
    blocks.map(b => ({ id: b.id, ...blockSize(b) })),
    edges.map(({ from, to, kind }, id) => ({ id, from, to,
      port: kind === 'not_taken' ? -1 : kind === 'taken' ? 1 : 0 })),
    entry,
  );
  return { prepared: prepare(blocks, edges, result), regions: result.regions, algorithm, entry };
}
