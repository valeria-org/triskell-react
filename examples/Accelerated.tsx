/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { useRef, useState } from 'react';
import { TriskelCanvas, type TriskelCanvasHandle } from 'triskell-react';
import 'triskell-react/style.css';

const blocks = [
  { id: 0, label: 'Sign test', lines: ['if (x < 0)'] },
  { id: 1, label: 'Keep', lines: ['value = x'] },
  { id: 2, label: 'Negate', lines: ['value = -x'] },
  { id: 3, label: 'Return', lines: ['return value'] },
];
const edges = [
  { from: 0, to: 1, kind: 'not_taken' },
  { from: 0, to: 2, kind: 'taken' },
  { from: 1, to: 3 },
  { from: 2, to: 3 },
] as const;

export function Accelerated() {
  const view = useRef<TriskelCanvasHandle>(null);
  const [selected, select] = useState(0);
  return (
    <>
      <button onClick={() => view.current?.fit()}>Fit graph</button>
      <button onClick={() => view.current?.reveal(selected)}>Go to selection</button>
      <TriskelCanvas ref={view} blocks={blocks} edges={edges} entry={0}
        selected={selected} onSelect={select} initialView="fit" style={{ height: 420 }} />
    </>
  );
}
