/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { layout } from 'triskell-react/layout';

// Supply the measured size of each block in your renderer.
const nodes = [0, 1, 2, 3].map(id => ({ id, width: 164, height: 60 }));
const edges = [
  { id: 0, from: 0, to: 1, port: -1 }, // false, left
  { id: 1, from: 0, to: 2, port: 1 },  // true, right
  { id: 2, from: 1, to: 3 },
  { id: 3, from: 2, to: 3 },
];

export const positions = layout(nodes, edges, 0);

// Draw edges first, then place the blocks over the paths.
export function draw(ctx: CanvasRenderingContext2D) {
  ctx.canvas.width = Math.ceil(positions.width);
  ctx.canvas.height = Math.ceil(positions.height);
  for (const { points } of positions.edges) {
    ctx.beginPath();
    for (const { x, y } of points) ctx.lineTo(x, y);
    ctx.stroke();
  }
  for (const { id, x, y, width, height } of positions.nodes) {
    ctx.strokeRect(x, y, width, height);
    ctx.fillText('Block ' + id, x + 12, y + 24);
  }
}
