/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { forwardRef, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import type { TriskelGraphHandle, TriskelGraphProps } from './TriskelGraph.js';
import { createScene, type GraphScene, type LayoutMode } from './canvas/scene.js';
import { hitTest, zoomAt, type Size, type Viewport } from './canvas/model.js';
import { readPalette } from './canvas/draw.js';
import { createRenderer, type Backend, type RenderStats } from './canvas/renderer.js';

export interface CanvasFrame extends RenderStats {
  viewport: Viewport;
  /** Time spent issuing draw calls on the CPU, not a GPU fence or a frame interval. */
  drawMs: number;
}
export interface TriskelCanvasHandle extends TriskelGraphHandle {
  getViewport(): Viewport;
  setViewport(view: Viewport): void;
  /** Move the camera by CSS pixels without rebuilding the scene. */
  panBy(dx: number, dy: number): void;
}

type Input = Pick<TriskelGraphProps, 'blocks' | 'edges' | 'entry'>;
export type TriskelCanvasProps = Omit<TriskelGraphProps, keyof Input> & {
  backend?: Backend | 'auto';
  initialView?: 'fit' | 'entry';
  onFrame?: (stats: CanvasFrame) => void;
} & ((Input & { scene?: never; layoutMode?: LayoutMode }) |
  { scene: GraphScene; blocks?: never; edges?: never; entry?: never; layoutMode?: never });

/**
 * A viewport-sized foreground canvas over retained GPU geometry, or a single
 * 2D canvas when WebGL is unavailable. Pass a prepared scene to skip layout.
 */
export const TriskelCanvas = forwardRef<TriskelCanvasHandle, TriskelCanvasProps>(function TriskelCanvas(props, ref) {
  const { scene, blocks, edges, entry, layoutMode, backend, selected, initialView, minZoom, maxZoom } = props;
  const graph = useMemo(() => scene ?? createScene(blocks!, edges!, entry!, layoutMode),
    [scene, blocks, edges, entry, layoutMode]);
  const host = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const current = useRef(props);
  const view = useRef<Viewport>({ x: 0, y: 0, scale: 1 });
  const control = useRef<TriskelCanvasHandle & { invalidate(): void } | null>(null);
  useLayoutEffect(() => { current.current = props; });
  useLayoutEffect(() => { control.current?.invalidate(); }, [selected]);

  useLayoutEffect(() => {
    const box = host.current!, canvas = surface.current!;
    const p = graph.prepared;
    const renderer = createRenderer(canvas, p, readPalette(box), backend, invalidate);
    let frame = 0, lastZoom = -1;
    let size: Size = { w: 0, h: 0, dpr: 1 };
    let fitted = initialView === 'fit';
    const max = Math.max(0.000001, maxZoom ?? 2.5);
    function fitScale() {
      return Math.min(max, size.w / Math.max(1, p.width), size.h / Math.max(1, p.height));
    }
    function clamp(z: number) {
      return Math.min(max, Math.max(Math.min(fitScale(), minZoom ?? 0.02), z));
    }
    function paint() {
      frame = 0;
      if (!size.w || !size.h) return;
      const vp = view.current;
      const before = performance.now();
      const stats = renderer.draw(vp, size, current.current.selected ?? null);
      const drawMs = performance.now() - before;
      if (lastZoom !== vp.scale) {
        lastZoom = vp.scale;
        current.current.onZoom?.(vp.scale);
      }
      current.current.onFrame?.({ ...stats, viewport: { ...vp }, drawMs });
    }
    function invalidate() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function move(vp: Viewport, fit = false) {
      if (!Number.isFinite(vp.x) || !Number.isFinite(vp.y) || !(vp.scale > 0) || !Number.isFinite(vp.scale)) return;
      const scale = clamp(vp.scale);
      const halfW = size.w / (2 * scale), halfH = size.h / (2 * scale);
      view.current = { scale, x: Math.max(-halfW, Math.min(p.width - halfW, vp.x)),
        y: Math.max(-halfH, Math.min(p.height - halfH, vp.y)) };
      fitted = fit;
      invalidate();
    }
    function centre(x: number, y: number, scale: number, fit = false) {
      move({ x: x - size.w / (2 * scale), y: y - size.h / (2 * scale), scale }, fit);
    }
    function fit() {
      centre(p.width / 2, p.height / 2, fitScale(), true);
    }
    function reveal(id: number) {
      const index = p.byId.get(id);
      if (index === undefined) return;
      const node = p.nodes[index]!;
      centre(node.x + node.w / 2, node.y + node.h / 2, clamp(1));
    }
    function panBy(dx: number, dy: number) {
      const { x, y, scale } = view.current;
      move({ scale, x: x + dx / scale, y: y + dy / scale });
    }
    function zoomBy(factor: number, x = size.w / 2, y = size.h / 2) {
      if (factor > 0) move(zoomAt(view.current, clamp(view.current.scale * factor), x, y));
    }
    function measure() {
      const old = size;
      size = { w: box.clientWidth, h: box.clientHeight, dpr: window.devicePixelRatio || 1 };
      if (!size.w || !size.h) return;
      if (fitted || !p.nodes.length) fit();
      else if (!old.w || !old.h) reveal(p.byId.has(graph.entry) ? graph.entry : p.nodes[0]!.id);
      else panBy((old.w - size.w) / 2, (old.h - size.h) / 2);
    }
    const contacts = new Map<number, { x: number; y: number }>();
    let tap: { x: number; y: number } | null = null;
    function local(event: MouseEvent) {
      const r = canvas.getBoundingClientRect();
      return { x: (event.clientX - r.left) * size.w / r.width, y: (event.clientY - r.top) * size.h / r.height };
    }
    function down(e: PointerEvent) {
      if (e.button !== 0 && e.button !== 1) return;
      canvas.setPointerCapture(e.pointerId);
      const point = local(e);
      contacts.set(e.pointerId, point);
      tap = contacts.size === 1 && e.button === 0 ? point : null;
    }
    function drag(e: PointerEvent) {
      const before = contacts.get(e.pointerId);
      if (!before) return;
      const next = local(e);
      if (tap && Math.hypot(next.x - tap.x, next.y - tap.y) < 4) return;
      tap = null;
      contacts.set(e.pointerId, next);
      if (contacts.size === 1) panBy(before.x - next.x, before.y - next.y);
      else if (contacts.size === 2) {
        const other = [...contacts].find(([id]) => id !== e.pointerId)![1];
        const distance = Math.hypot(before.x - other.x, before.y - other.y);
        if (distance > 0) zoomBy(Math.hypot(next.x - other.x, next.y - other.y) / distance,
          (before.x + other.x) / 2, (before.y + other.y) / 2);
        panBy((before.x - next.x) / 2, (before.y - next.y) / 2);
      }
    }
    function up(e: PointerEvent) {
      if (!contacts.delete(e.pointerId)) return;
      if (tap && e.type === 'pointerup') {
        const point = local(e);
        const vp = view.current;
        const id = hitTest(p, vp.x + point.x / vp.scale, vp.y + point.y / vp.scale);
        if (id !== null) current.current.onSelect?.(id);
      }
      tap = null;
    }
    function wheel(e: WheelEvent) {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.h : 1;
      const point = local(e);
      zoomBy(Math.exp(-e.deltaY * unit / 400), point.x, point.y);
    }
    function key(e: KeyboardEvent) {
      switch (e.key) {
        case 'ArrowLeft': panBy(-80, 0); break;
        case 'ArrowRight': panBy(80, 0); break;
        case 'ArrowUp': panBy(0, -80); break;
        case 'ArrowDown': panBy(0, 80); break;
        case '+': case '=': zoomBy(1.25); break;
        case '-': zoomBy(0.8); break;
        case '0': fit(); break;
        case 'Home': reveal(graph.entry); break;
        default: return;
      }
      e.preventDefault();
    }

    control.current = { fit, reveal, zoomBy, panBy, getViewport: () => ({ ...view.current }), setViewport: move, invalidate };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    measure();
    window.addEventListener('resize', measure);
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', drag);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('lostpointercapture', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('keydown', key);
    return () => {
      control.current = null;
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', drag);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('lostpointercapture', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('keydown', key);
      window.removeEventListener('resize', measure);
      observer.disconnect();
      cancelAnimationFrame(frame);
      renderer.dispose();
    };
  }, [graph, backend, initialView, minZoom, maxZoom]);

  useImperativeHandle(ref, () => ({
    fit: () => control.current?.fit(),
    reveal: id => control.current?.reveal(id),
    zoomBy: factor => control.current?.zoomBy(factor),
    panBy: (x, y) => control.current?.panBy(x, y),
    getViewport: () => ({ ...view.current }),
    setViewport: vp => control.current?.setViewport(vp),
  }), []);
  return (
    <div className={props.className ? 'tg-surface ' + props.className : 'tg-surface'} ref={host}
      style={{ position: 'relative', overflow: 'hidden', height: 480, ...props.style }}>
      <canvas ref={surface} tabIndex={0} role="img"
        aria-label={props.label ?? 'Control flow graph, ' + graph.prepared.nodes.length + ' blocks'}
        style={{ display: 'block', position: 'relative', width: '100%', height: '100%', touchAction: 'none', cursor: 'grab' }} />
    </div>
  );
});
