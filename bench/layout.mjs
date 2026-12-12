/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

// Run after npm run build, e.g. node --expose-gc bench/layout.mjs 50000.
// Measures layout only. Input creation, worker transfer, indexing and drawing
// are deliberately outside each interval.
import { layoutLarge } from 'triskell-react/layout';
import { strict as assert } from 'node:assert';

const count = Number(process.argv[2] ?? 50000);
assert(Number.isSafeInteger(count) && count >= 4, 'Expected a block count of at least four');
const blocks = Array.from({ length: count }, (_, id) => ({ id, width: 160, height: 52 }));

function measure(shape) {
  const edges = [];
  function connect(from, to, port = 0) {
    edges.push({ id: edges.length, from, to, port });
  }
  if (shape === 'switch') {
    for (let i = 1; i < count - 1; i++) {
      connect(0, i, -i);
      connect(i, count - 1);
    }
  } else if (shape === 'diamonds') {
    let i = 0;
    for (; i + 3 < count; i += 3) {
      connect(i, i + 1, -1);
      connect(i, i + 2, 1);
      connect(i + 1, i + 3);
      connect(i + 2, i + 3);
    }
    for (; i + 1 < count; ++i) connect(i, i + 1);
  } else {
    for (let i = 1; i < count; i++) {
      connect(i - 1, i);
      if (shape === 'loops') {
        if (i % 3 === 0) connect(i, i - 3);
        if (i % 5 === 0 && i + 8 < count) connect(i, i + 8);
      }
    }
  }
  function trial() {
    global.gc?.();
    const start = performance.now();
    const result = layoutLarge(blocks, edges, 0);
    const elapsed = performance.now() - start;
    assert.equal(result.nodes.length, count);
    assert.equal(result.edges.length, edges.length);
    return elapsed;
  }
  const firstMs = trial();
  const times = Array.from({ length: 7 }, trial).sort((a, b) => a - b);
  return { shape, blocks: count, edges: edges.length, firstMs: +firstMs.toFixed(1), medianMs: +times[3].toFixed(1) };
}

console.log(process.version, process.platform, process.arch);
console.table(['chain', 'diamonds', 'switch', 'loops'].map(measure));
