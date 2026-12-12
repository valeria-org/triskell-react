/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { useRef, useState, type RefObject } from 'react';
import { TriskelCanvas, type TriskelCanvasHandle, type CanvasFrame } from 'triskell-react';
import type { Backend, GraphScene, Viewport } from 'triskell-react/canvas';

interface Run {
  origin: Viewport;
  step: number;
  last: number;
  intervals: number[];
  draws: number[];
}

function percentile95(values: number[]) {
  return values.sort((a, b) => a - b)[Math.ceil(.95 * values.length) - 1]!;
}

interface Props {
  graph: RefObject<TriskelCanvasHandle>;
  scene: GraphScene;
  title: string;
  backend: Backend | 'auto';
  selected: number;
  select: (id: number) => void;
  onZoom: (scale: number) => void;
  start: number;
  buildMs: number;
}

export function Surface({ graph, scene, title, backend, selected, select, onZoom, start, buildMs }: Props) {
  const meter = useRef<HTMLDivElement>(null);
  const info = useRef<HTMLElement>(null);
  const visible = useRef<HTMLElement>(null);
  const ready = useRef<HTMLElement>(null);
  const run = useRef<Run>();
  const [moving, setMoving] = useState(false);
  const [result, setResult] = useState<{ fps: number; p95: number; cpu: number }>();
  const count = scene.prepared.nodes.length;
  function animate() {
    const view = graph.current!;
    setMoving(true);
    setResult(undefined);
    run.current = { origin: view.getViewport(), step: -8, last: 0, intervals: [], draws: [] };
    view.panBy(0, 0);
  }
  function frame(stats: CanvasFrame) {
    const now = performance.now();
    const el = meter.current!;
    if (!el.dataset.readyMs) {
      const ms = now - start;
      el.dataset.readyMs = ms.toFixed(2);
      ready.current!.textContent = Math.round(ms) + ' ms';
    }
    if (el.dataset.backend !== stats.backend) {
      el.dataset.backend = stats.backend;
      info.current!.textContent = stats.backend === 'webgl2' ? 'WebGL 2' : 'Canvas 2D';
    }
    if (el.dataset.visible !== String(stats.nodes)) {
      el.dataset.visible = String(stats.nodes);
      visible.current!.textContent = stats.nodes.toLocaleString('en-US') + ' in view';
    }
    if (el.dataset.scale !== String(stats.viewport.scale)) el.dataset.scale = String(stats.viewport.scale);

    const r = run.current;
    if (!r) return;
    if (r.step > 0) {
      r.intervals.push(now - r.last);
      r.draws.push(stats.drawMs);
    }
    r.last = now;
    if (r.step === 120) {
      run.current = undefined;
      graph.current!.setViewport(r.origin);
      setResult({ fps: 120000 / r.intervals.reduce((a, b) => a + b, 0),
        p95: percentile95(r.intervals), cpu: percentile95(r.draws) });
      setMoving(false);
      return;
    }
    const t = ++r.step * Math.PI / 60;
    const { x, y, scale } = r.origin;
    graph.current!.setViewport({ x: x + 120 * Math.sin(t) / scale,
      y: y + 120 * (1 - Math.cos(t)) / scale, scale });
  }
  return <>
    <TriskelCanvas ref={graph} scene={scene} backend={backend} selected={selected}
      initialView={count < 100 ? 'fit' : 'entry'} onSelect={select} onZoom={onZoom}
      onFrame={frame} label={title} style={{ height: '100%' }} maxZoom={2.75}/>
    <div id="metrics" ref={meter} data-count={count} data-build-ms={buildMs.toFixed(2)}>
      <div className="readings">
        <strong ref={info}/><span ref={visible}/>
        <span title="Layout and spatial indexing">Build <b>{buildMs.toFixed(1)} ms</b></span>
        <span title="From selection to the first submitted frame">Ready <b ref={ready}/></span>
      </div>
      <button id="run-pan" disabled={moving} onClick={animate}>{moving ? 'Panning…' : 'Test pan'}</button>
      {result && <output id="pan-result" data-p95={result.p95} data-fps={result.fps} data-draw-ms={result.cpu}
        title="120 frames at this zoom. CPU time measures drawing commands only.">
        {result.fps.toFixed(1)} fps · p95 {result.p95.toFixed(1)} ms · CPU p95 {result.cpu.toFixed(1)} ms
      </output>}
    </div>
  </>;
}
