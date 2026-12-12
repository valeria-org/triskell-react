/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { createScene, packScene } from 'triskell-react/canvas';
import { connections, stressGraph, type Built } from './stress';

self.onmessage = ({ data: count }: MessageEvent<number>) => {
  const { blocks, edges, entry } = stressGraph(count);
  const links = connections(edges);
  const start = performance.now();
  const scene = createScene(blocks, edges, entry, 'large');
  const buildMs = performance.now() - start;
  const { data, transfer } = packScene(scene.prepared);
  const result: Built = { data, links, buildMs };
  self.postMessage(result, { transfer: [...transfer, links.buffer] });
};
