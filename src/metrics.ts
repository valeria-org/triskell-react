/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { CfgBlock } from './TriskelGraph.js';

/** Text geometry the default sizing assumes; `style.css` draws at it. */
export const BLOCK_METRICS = {
  /** Width of one monospace character at the default font. */
  charWidth: 6.8,
  /** Distance between two body lines. */
  lineHeight: 16,
  /** Inner padding left of the text. */
  padX: 8,
  minWidth: 180,
} as const;

/** The size a block gets when the caller does not give one: room for every line. */
export function blockSize(block: CfgBlock): { width: number; height: number } {
  const lines = block.lines ?? [];
  const longest = lines.reduce((most, line) => Math.max(most, line.length), block.label.length);
  return {
    width: block.width ?? Math.max(BLOCK_METRICS.minWidth, longest * BLOCK_METRICS.charWidth + 2 * BLOCK_METRICS.padX + 2),
    height: block.height ?? 20 + lines.length * BLOCK_METRICS.lineHeight + 10,
  };
}
