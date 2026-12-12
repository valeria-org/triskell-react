/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TriskelGraph, type TriskelGraphHandle, type TriskelCanvasHandle, type EdgeKind } from 'triskell-react';
import { createScene, unpackScene, type GraphScene } from 'triskell-react/canvas';
import { Accelerated } from './Accelerated';
import acceleratedSource from './Accelerated.tsx?raw';
import { Surface } from './performance';
import { connections, kinds as edgeKinds, sizes, type Built } from './stress';
import 'triskell-react/style.css';
import './showcase.css';
import { examples, type Example } from './graphs';
import { Branch } from './Branch';
import { draw } from './coordinates';
import reactSource from './Branch.tsx?raw';
import canvasSource from './coordinates.ts?raw';

const repository = 'https://github.com/valeria-org/triskell-react';
const paths = {
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  external: 'M6 18 18 6M6 6h12v12',
  down: 'm6 9 6 6 6-6',
  fit: 'M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5M8 8h8v8H8z',
  plus: 'M5 12h14M12 5v14', minus: 'M5 12h14',
  close: 'M5 5l14 14M5 19 19 5',
  copy: 'M8 8h12v13H8zM15 5V3H3v13h2',
  target: 'M12 2v4m0 12v4M2 12h4m12 0h4M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  pan: 'M12 2v20M2 12h20m-4-4 4 4-4 4M8 6l4-4 4 4M6 8l-4 4 4 4m2 2 4 4 4-4',
};
function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

const exampleFiles = [
  { title: 'GPU', file: 'Accelerated.tsx', code: acceleratedSource },
  { title: 'SVG', file: 'Branch.tsx', code: reactSource },
  { title: 'Canvas', file: 'coordinates.ts', code: canvasSource },
];

function CanvasDemo() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) draw(ctx);
  }, []);
  return <canvas ref={canvas} aria-label="Two branches joining at one return block"/>;
}

function Code({ close }: { close: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const [tab, change] = useState(exampleFiles[0]!);
  const [preview, show] = useState(false);
  const [feedback, notify] = useState('Copy');
  useEffect(() => { box.current?.showModal(); }, []);
  useEffect(() => {
    const id = setTimeout(() => notify('Copy'), 2300);
    return () => clearTimeout(id);
  }, [feedback]);
  async function copy() {
    try { await navigator.clipboard.writeText(tab.code); notify('Copied'); }
    catch { notify('Select code to copy'); }
  }
  return <dialog ref={box} onClose={close} aria-label="Example code">
    <div className="dialogHead">
      <h2>Absolute value example</h2>
      <button aria-label="Close" onClick={() => box.current?.close()}><Icon name="close"/></button>
    </div>
    <p>Install with <code>npm install git+https://github.com/valeria-org/triskell-react.git</code></p>
    <div className="tabs">
      {exampleFiles.map(file => <button key={file.title} aria-pressed={tab === file}
        onClick={() => { change(file); notify('Copy'); }}>{file.title}</button>)}
      <button className="previewToggle" aria-pressed={preview} onClick={() => show(!preview)}>{preview ? 'Source' : 'Run example'}</button>
      {!preview && <button onClick={copy} aria-live="polite"><Icon name="copy"/>{feedback}</button>}
    </div>
    {preview
      ? <div className="preview">{tab.title === 'GPU' ? <Accelerated/> : tab.title === 'SVG' ? <Branch/> : <CanvasDemo/>}</div>
      : <pre key={tab.file}><code>{tab.code}</code></pre>}
    <a href={repository + '/blob/main/examples/' + tab.file}>{tab.file} on GitHub <Icon name="external"/></a>
  </dialog>;
}

const kinds: Record<EdgeKind, string> = { taken: 'True', not_taken: 'False', flow: 'Flow', back: 'Loop' };

interface Loaded {
  scene: GraphScene;
  links: Uint32Array;
  buildMs: number;
}
function loadSample(sample: Example): Loaded {
  const { blocks, edges, entry } = sample;
  const before = performance.now();
  const scene = createScene(blocks, edges, entry);
  return { scene, buildMs: performance.now() - before, links: connections(edges) };
}
function inspect({ scene, links }: Loaded, id: number) {
  const outgoing: { kind: EdgeKind; to: number }[] = [], incoming: number[] = [];
  for (let i = 0; i < links.length; i += 3) {
    if (links[i] === id) outgoing.push({ kind: edgeKinds[links[i + 2]!]!, to: links[i + 1]! });
    if (links[i + 1] === id) incoming.push(links[i]!);
  }
  const p = scene.prepared;
  return { active: p.nodes[p.byId.get(id)!]!, outgoing, incoming };
}
type Mode = 'auto' | 'canvas2d' | 'svg';
type Choice = { id: number; mode: Mode; start: number };

function Explorer({ choice: { id, mode, start }, choose }: { choice: Choice; choose: (choice: Choice) => void }) {
  const sample = examples[id];
  const title = sample?.title ?? id.toLocaleString('en-US') + ' blocks';
  const [data, load] = useState<Loaded | null>(() => sample ? loadSample(sample) : null);
  const [error, fail] = useState(false);
  const [selected, select] = useState(sample?.entry ?? Math.floor(id / 2));
  const [zoom, setZoom] = useState(1);
  const canvas = useRef<TriskelCanvasHandle>(null);
  const svg = useRef<TriskelGraphHandle>(null);
  const frame = useRef<HTMLDivElement>(null);
  const detail = useMemo(() => data ? inspect(data, selected) : null, [data, selected]);
  const small = sample && sample.blocks.length < 100;
  const graph = mode === 'svg' ? svg : canvas;

  useEffect(() => {
    if (sample) return;
    const worker = new Worker(new URL('./stress.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: result }: MessageEvent<Built>) => {
      const prepared = unpackScene(result.data);
      load({ scene: { prepared, algorithm: 'large', entry: 0, regions: 0 },
        links: result.links, buildMs: result.buildMs });
      worker.terminate();
    };
    worker.onerror = () => { fail(true); worker.terminate(); };
    worker.postMessage(id);
    return () => worker.terminate();
  }, [sample, id]);
  useLayoutEffect(() => {
    if (!data) return;
    if (!sample) canvas.current?.reveal(selected);
    if (!small || mode !== 'svg') return;
    const observer = new ResizeObserver(() => svg.current?.fit());
    observer.observe(frame.current!);
    return () => observer.disconnect();
    // Only reposition on a fresh scene or a change of renderer.
  }, [data, sample, mode, small]);
  function visit(block: number) {
    select(block);
    if (!small || zoom > 1.65) graph.current?.reveal(block);
  }
  function change(next: number, renderer: Mode) {
    choose({ id: next, mode: !examples[next] && renderer === 'svg' ? 'auto' : renderer, start: performance.now() });
  }
  return <main>
    <div className="workspace">
      <div className="legend" aria-label="Edge colours">
        {Object.entries(kinds).map(([key, text]) => <span className={key} key={key}><i/>{text}</span>)}
      </div>
      <div className="drawing" ref={frame}>
        {mode === 'svg' && sample
          ? <TriskelGraph ref={svg} blocks={sample.blocks} edges={sample.edges} entry={sample.entry} label={title}
              selected={selected} onSelect={select} onZoom={setZoom} minZoom={0.005} maxZoom={2.75}
              style={{ height: '100%' }} />
          : data ? <Surface key={mode} graph={canvas} scene={data.scene} title={title} backend={mode === 'svg' ? 'auto' : mode}
              select={select} selected={selected} onZoom={setZoom} start={start} buildMs={data.buildMs}/>
          : <div className="waiting" role="status">{error ? 'Could not load the graph. Choose another example.' : 'Building ' + title + '…'}</div>}
      </div>
      <div className="bottom">
        <div className="zoom">
          <button title="Zoom out" aria-label="Zoom out" onClick={() => graph.current?.zoomBy(0.8)}><Icon name="minus"/></button>
          <output>{+(zoom * 100).toFixed(zoom < .1 ? 2 : 0)}%</output>
          <button title="Zoom in" aria-label="Zoom in" onClick={() => graph.current?.zoomBy(1.25)}><Icon name="plus"/></button>
          <button title="Fit graph" onClick={() => graph.current?.fit()}><Icon name="fit"/>Fit</button>
        </div>
        <span className="hint"><Icon name="pan"/> Drag to pan · Scroll to zoom</span>
      </div>
    </div>
    <aside aria-label="Graph inspector">
      <section>
        <div className="choose">
          <button aria-pressed={!!sample} onClick={() => change(0, mode)}>Examples</button>
          <button aria-pressed={!sample} onClick={() => change(10000, mode)}>Stress test</button>
        </div>
        <label htmlFor="sample">{sample ? 'Example' : 'Stress graph'}</label>
        <div className="select">
          <select id="sample" value={id} onChange={e => change(Number(e.target.value), mode)}>
            <optgroup label="Examples">
              {examples.map((s, i) => <option value={i} key={s.title}>{s.title}</option>)}
            </optgroup>
            <optgroup label="Stress tests">
              {sizes.map(n => <option value={n} key={n}>{n.toLocaleString('en-US')} blocks</option>)}
            </optgroup>
          </select><Icon name="down"/>
        </div>
        <p>{sample?.summary ?? 'Parallel branches, loops and a shared exit. Fit the full graph or enter a block ID to jump to it.'}</p>
        {data && <div className="stats">
          <div><strong>{data.scene.prepared.nodes.length.toLocaleString('en-US')}</strong>Blocks</div>
          <div><strong>{(data.links.length / 3).toLocaleString('en-US')}</strong>Edges</div>
          {sample && <div><strong>{data.scene.regions}</strong>Regions</div>}
        </div>}
        <label htmlFor="backend">Renderer</label>
        <div className="select">
          <select id="backend" value={mode} disabled={!data} onChange={e => change(id, e.target.value as Mode)}>
            <option value="auto">Auto · prefer WebGL 2</option><option value="canvas2d">Canvas 2D</option>
            {sample && <option value="svg">SVG</option>}
          </select><Icon name="down"/>
        </div>
      </section>
      {detail && <section>
        <label htmlFor="block">Selected block</label>
        <div className="blockRow">
          {sample ? <div className="select">
            <select id="block" value={selected} onChange={e => visit(Number(e.target.value))}>
              {sample.blocks.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select><Icon name="down"/>
          </div> : <form onSubmit={event => {
            event.preventDefault();
            visit(Number(new FormData(event.currentTarget).get('block')));
          }}>
            <span>B</span><input key={selected} name="block" id="block" type="number" min={0} max={id - 1} required defaultValue={selected}/>
            <button type="submit">Go</button>
          </form>}
          <button className="focus" aria-label="Centre selected block" title="Centre selected block"
            onClick={() => graph.current?.reveal(selected)}><Icon name="target"/></button>
        </div>
        <div className="details">
          <code>{detail.active.body.join('\n')}</code>
          <small>x {Math.round(detail.active.x)} &nbsp; y {Math.round(detail.active.y)}</small>
        </div>
        <div className="routeTitle">Outgoing</div>
        {!detail.outgoing.length && <span className="muted">End of routine</span>}
        {detail.outgoing.map(({ kind, to }, i) => <button key={i} className={'route ' + kind} onClick={() => visit(to)}>
          <i/>{kinds[kind]}<strong>B{to}</strong><Icon name="arrow"/>
        </button>)}
        <div className="routeTitle">Incoming</div>
        {!detail.incoming.length && <span className="muted">Entry point</span>}
        <div className="sources">{detail.incoming.map((from, i) => <button key={i} onClick={() => visit(from)}>B{from}</button>)}</div>
      </section>}
      <footer>
        <a href={import.meta.env.PROD ? './notices.txt' : repository + '/blob/main/LICENSE'}>MPL 2.0 &amp; notices</a>
        <a href="https://github.com/triskellib/triskel">Based on triskel <Icon name="external"/></a>
      </footer>
    </aside>
  </main>;
}

function App() {
  const [choice, choose] = useState<Choice>(() => {
    const count = Number(new URLSearchParams(location.search).get('blocks'));
    const id = sizes.includes(count) ? count : matchMedia('(max-width: 840px)').matches ? 1 : 0;
    return { id, mode: 'auto', start: performance.now() };
  });
  const [showCode, toggle] = useState(false);
  return <>
    <header>
      <svg className="logo" viewBox="0 0 34 32" width="32" height="32" fill="currentColor" aria-hidden="true">
        <path d="M17 7v7M5 25V14h24v11" stroke="currentColor" strokeWidth="2.5" fill="none"/>
        <rect x="11" width="12" height="9" rx="2"/><rect y="22" width="10" height="9" rx="2"/><rect x="24" y="22" width="10" height="9" rx="2"/>
      </svg>
      <h1>triskell<span>-react</span></h1>
      <span className="subtitle">Control flow explorer</span>
      <a href={repository}>GitHub <Icon name="external"/></a>
      <button className="primary" onClick={() => toggle(true)}><Icon name="code"/>View code</button>
    </header>
    <Explorer key={choice.id} choice={choice} choose={choose} />
    {showCode && <Code close={() => toggle(false)}/>}
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
