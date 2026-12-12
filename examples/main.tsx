/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TriskelGraph, blockSize, type TriskelGraphHandle, type EdgeKind } from 'triskell-react';
import { layout } from 'triskell-react/layout';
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
  { title: 'React', file: 'Branch.tsx', code: reactSource },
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
      ? <div className="preview">{tab.title === 'React' ? <Branch/> : <CanvasDemo/>}</div>
      : <pre key={tab.file}><code>{tab.code}</code></pre>}
    <a href={repository + '/blob/main/examples/' + tab.file}>{tab.file} on GitHub <Icon name="external"/></a>
  </dialog>;
}

const kinds: Record<EdgeKind, string> = { taken: 'True', not_taken: 'False', flow: 'Flow', back: 'Loop' };

function Explorer({ sample, choose }: { sample: Example; choose: (sample: Example) => void }) {
  const { entry, edges, blocks } = sample;
  const graph = useRef<TriskelGraphHandle>(null);
  const [selected, select] = useState(entry);
  const [zoom, setZoom] = useState(1);
  // Use the layout-only API with exactly the dimensions and ports used by the React view.
  const positions = useMemo(() => layout(
    blocks.map(block => ({ id: block.id, ...blockSize(block) })),
    edges.map(({ from, to, kind }, id) => ({ id, from, to,
      port: kind === 'taken' ? 1 : kind === 'not_taken' ? -1 : 0 })),
    entry,
  ), [sample]);
  const active = blocks.find(b => b.id === selected)!;
  const point = positions.nodes.find(n => n.id === selected)!;
  const outgoing = edges.filter(e => e.from === selected);
  const incoming = edges.filter(e => e.to === selected);
  const overview = blocks.length < 100;
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { if (overview) graph.current?.fit(); });
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(frame.current!);
    return () => { observer.disconnect(); cancelAnimationFrame(raf); };
  }, [overview]);
  function visit(id: number) {
    select(id);
    if (!overview || zoom > 1.65) graph.current?.reveal(id);
  }
  return <main>
    <div className="workspace">
      <div className="legend" aria-label="Edge colours">
        {Object.entries(kinds).map(([key, text]) => <span className={key} key={key}><i/>{text}</span>)}
      </div>
      <div className="drawing" ref={frame}>
        <TriskelGraph ref={graph} blocks={blocks} edges={edges} entry={entry} label={sample.title}
          selected={selected} onSelect={select} onZoom={setZoom} minZoom={0.005} maxZoom={2.75}
          style={{ height: '100%' }} />
      </div>
      <div className="bottom">
        <div className="zoom">
          <button title="Zoom out" aria-label="Zoom out" onClick={() => graph.current?.zoomBy(0.8)}><Icon name="minus"/></button>
          <output>{Math.round(zoom * 100)}%</output>
          <button title="Zoom in" aria-label="Zoom in" onClick={() => graph.current?.zoomBy(1.25)}><Icon name="plus"/></button>
          <button title="Fit graph" onClick={() => graph.current?.fit()}><Icon name="fit"/>Fit</button>
        </div>
        <span className="hint"><Icon name="pan"/> Drag to pan · Scroll to zoom</span>
      </div>
    </div>
    <aside aria-label="Graph inspector">
      <section>
        <label htmlFor="sample">Example</label>
        <div className="select">
          <select id="sample" value={examples.indexOf(sample)} onChange={e => choose(examples[Number(e.target.value)]!)}>
            {examples.map((s, i) => <option value={i} key={s.title}>{s.title}</option>)}
          </select><Icon name="down"/>
        </div>
        <p>{sample.summary}</p>
        <div className="stats">
          <div><strong>{blocks.length}</strong>Blocks</div>
          <div><strong>{edges.length}</strong>Edges</div>
          <div><strong>{positions.regions}</strong>Regions</div>
        </div>
      </section>
      <section>
        <label htmlFor="block">Selected block</label>
        <div className="blockRow">
          <div className="select">
            <select id="block" value={selected} onChange={e => visit(Number(e.target.value))}>
              {blocks.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select><Icon name="down"/>
          </div>
          <button className="focus" aria-label="Centre selected block" title="Centre selected block"
            onClick={() => graph.current?.reveal(selected)}><Icon name="target"/></button>
        </div>
        <div className="details">
          <code>{active.lines?.join('\n')}</code>
          <small>x {Math.round(point.x)} &nbsp; y {Math.round(point.y)}</small>
        </div>
        <div className="routeTitle">Outgoing</div>
        {!outgoing.length && <span className="muted">End of routine</span>}
        {outgoing.map(({ kind = 'flow', to }, i) => <button key={i} className={'route ' + kind} onClick={() => visit(to)}>
          <i/>{kinds[kind]}<strong>B{to}</strong><Icon name="arrow"/>
        </button>)}
        <div className="routeTitle">Incoming</div>
        {!incoming.length && <span className="muted">Entry point</span>}
        <div className="sources">{incoming.map(({ from }, i) => <button key={i} onClick={() => visit(from)}>B{from}</button>)}</div>
      </section>
      <footer>
        <a href={import.meta.env.PROD ? './notices.txt' : repository + '/blob/main/LICENSE'}>MPL 2.0 &amp; notices</a>
        <a href="https://github.com/triskellib/triskel">Based on triskel <Icon name="external"/></a>
      </footer>
    </aside>
  </main>;
}

function App() {
  const [sample, choose] = useState(() => examples[matchMedia('(max-width: 840px)').matches ? 1 : 0]!);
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
    <Explorer key={sample.title} sample={sample} choose={choose} />
    {showCode && <Code close={() => toggle(false)}/>}
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
