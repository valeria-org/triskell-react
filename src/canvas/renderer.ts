/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import { drawFrame, type FrameStats, type Palette } from './draw.js';
import type { Prepared, Size, Viewport } from './model.js';
import { createGpuRenderer, type GpuRenderer } from './webgl.js';

export type Backend = 'webgl2' | 'canvas2d';
export interface RenderStats extends FrameStats {
  backend: Backend;
}
export interface CanvasRenderer {
  draw(viewport: Viewport, size: Size, selected: number | null): RenderStats;
  dispose(): void;
}

/**
 * Attach to a foreground canvas in a positioned parent. The caller owns its
 * CSS size and event handlers. A non-interactive WebGL layer, when available,
 * shares its viewport. Draw calls use public block IDs, including sparse IDs.
 */
export function createRenderer(
  canvas: HTMLCanvasElement,
  scene: Prepared,
  palette: Palette,
  backend: Backend | 'auto' = 'auto',
  invalidate?: () => void,
): CanvasRenderer {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable');
  const layer = document.createElement('canvas');
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:absolute;pointer-events:none;display:block';
  const position = canvas.style.position;
  const background = canvas.style.backgroundColor;
  let gpu: GpuRenderer | null = null;
  let disposed = false;
  let last: [Viewport, Size, number | null] | undefined;
  let priorWidth = -1, priorHeight = -1;
  function enable() {
    if (disposed || backend === 'canvas2d' || !canvas.parentElement) return;
    try {
      gpu = createGpuRenderer(layer, scene, palette);
    } catch {
      gpu = null;
    }
    if (!gpu) return;
    if (getComputedStyle(canvas).position === 'static') canvas.style.position = 'relative';
    canvas.style.backgroundColor = 'transparent';
    canvas.before(layer);
    priorWidth = -1;
  }
  function disable() {
    gpu?.dispose();
    gpu = null;
    layer.remove();
    canvas.style.position = position;
    canvas.style.backgroundColor = background;
  }
  function lost(e: Event) {
    e.preventDefault();
    disable();
    if (invalidate) invalidate();
    else if (last) draw(...last);
  }
  function restored() {
    enable();
    if (invalidate) invalidate();
    else if (last) draw(...last);
  }
  function draw(viewport: Viewport, size: Size, selected: number | null): RenderStats {
    if (disposed) throw new Error('Renderer has been disposed');
    last = [viewport, size, selected];
    const { w, h, dpr } = size;
    const width = Math.max(1, Math.round(w * dpr)), height = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (gpu) {
      if (layer.width !== width) layer.width = width;
      if (layer.height !== height) layer.height = height;
      if (priorWidth !== w || priorHeight !== h) {
        priorWidth = w;
        priorHeight = h;
        layer.style.left = canvas.offsetLeft + 'px';
        layer.style.top = canvas.offsetTop + 'px';
        layer.style.width = w + 'px';
        layer.style.height = h + 'px';
      }
      gpu.draw(viewport, size);
    }
    const stats = drawFrame(ctx!, scene, viewport, size, palette, selected, !!gpu);
    return { ...stats, backend: gpu ? 'webgl2' : 'canvas2d' };
  }

  layer.addEventListener('webglcontextlost', lost);
  layer.addEventListener('webglcontextrestored', restored);
  enable();
  return {
    draw,
    dispose() {
      if (disposed) return;
      disposed = true;
      layer.removeEventListener('webglcontextlost', lost);
      layer.removeEventListener('webglcontextrestored', restored);
      const gl = gpu && layer.getContext('webgl2');
      disable();
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      last = undefined;
    },
  };
}
