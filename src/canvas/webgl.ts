/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { Palette } from './draw.js';
import { lodAt, METRICS, type Prepared, type Size, type Viewport } from './model.js';

export interface GpuRenderer {
  draw(vp: Viewport, size: Size): void;
  dispose(): void;
}

// One instanced quad per segment or block. All dimensions in the shaders
// are CSS pixels until the final clip-space transform.
const vertexSource = `#version 300 es
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 geometry;
layout(location = 2) in vec2 style;
uniform vec2 origin;
uniform vec2 viewport;
uniform float zoom;
uniform float pixel;
out vec2 local;
flat out vec2 extent;
flat out int kind;
flat out float phase;
void main() {
  kind = int(style.x);
  phase = 0.0;
  vec2 start = (geometry.xy - origin) * zoom;
  vec2 pos;
  if (kind < 4) {
    vec2 delta = (geometry.zw - geometry.xy) * zoom;
    float len = length(delta);
    vec2 axis = delta / max(0.00001, len);
    float radius = max(0.5, 0.65 * zoom);
    // Keep interpolation near the viewport even on very long return edges.
    // The projected screen interval contains every potentially visible pixel.
    float middle = dot(0.5 * viewport - start, axis);
    float span = dot(0.5 * viewport, abs(axis)) + radius + pixel;
    float lo = clamp(middle - span, 0.0, len);
    float hi = clamp(middle + span, 0.0, len);
    extent = vec2(hi - lo, radius);
    phase = mod(style.y * zoom + lo, 10.0);
    local = vec2(corner.x * extent.x, 0.0) + (2.0 * corner - 1.0) * (radius + pixel);
    pos = (start + lo * axis) + local.x * axis + local.y * vec2(-axis.y, axis.x);
  } else {
    extent = max(vec2(1.0), geometry.zw * zoom) * 0.5;
    local = (2.0 * corner - 1.0) * (extent + 0.5 * max(1.0, zoom) + pixel);
    pos = start + extent + local;
  }
  gl_Position = vec4(pos / viewport * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
}`;

const fragmentSource = `#version 300 es
precision highp float;
precision highp int;
in vec2 local;
flat in vec2 extent;
flat in int kind;
flat in float phase;
uniform float zoom;
uniform float pixel;
uniform float header;
uniform vec4 palette[8];
out vec4 color;

float coverage(float d) { return clamp(0.5 - d / pixel, 0.0, 1.0); }

void main() {
  color = palette[kind];
  if (kind < 4) {
    if (kind == 3 && mod(phase + local.x, 10.0) >= 6.0) discard;
    // Round joins hide the seams between separately instanced segments.
    float overhang = max(0.0, max(-local.x, local.x - extent.x));
    color.a *= coverage(length(vec2(overhang, local.y)) - extent.y);
  } else {
    float radius = zoom < 0.2 ? 0.0 : min(4.0 * zoom, min(extent.x, extent.y));
    vec2 q = abs(local) - extent + radius;
    float d = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
    if (kind == 4) {
      // The 2D layer adds the selection ring and dashed region outlines.
      if (local.y + extent.y < header) color = palette[6];
      float halfStroke = 0.5 * max(1.0, zoom);
      color = mix(palette[7], color, coverage(d + halfStroke));
      d -= halfStroke;
    }
    color.a *= coverage(d);
  }
}`;

const kinds = { flow: 0, taken: 1, not_taken: 2, back: 3 } as const;
const quad = [0, 0, 1, 0, 0, 1, 1, 1];
const stride = 6; // geometry, palette index, cumulative length for dashes

interface Batch {
  start: number;
  end: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Counting sort by paint order and spatial cell. Each instance lives in a
 * single cell, even when it crosses millions of graph units. Cull using the
 * actual union of bounds, not the cell boundary. Keep long segments separate
 * so that a single loop cannot make every local edge in its cell visible.
 */
function pack(p: Prepared) {
  let total = p.nodes.length;
  for (const e of p.layout.edges) total += Math.max(0, e.points.length - 1);
  const cells = Math.min(1024, Math.max(1, Math.ceil(total / 512)));
  const cols = Math.max(1, Math.min(cells, Math.round(Math.sqrt(cells * p.width / Math.max(1, p.height)))));
  const rows = Math.ceil(cells / cols);
  const sx = cols / Math.max(1, p.width);
  const sy = rows / Math.max(1, p.height);
  const groups: (Batch | undefined)[] = new Array(10 * rows * cols);
  const data = new Float32Array(quad.length + total * stride);
  data.set(quad);

  function add(write: boolean, kind: number, x: number, y: number, u: number, v: number, phase: number) {
    const x2 = kind < 4 ? u : x + u;
    const y2 = kind < 4 ? v : y + v;
    const col = Math.min(cols - 1, Math.max(0, Math.floor(0.5 * (x + x2) * sx)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor(0.5 * (y + y2) * sy)));
    const long = kind < 4 && (Math.abs(u - x) * sx > 1 || Math.abs(v - y) * sy > 1);
    // Two buckets for each of the four line styles, then blocks and regions.
    const bucket = kind < 4 ? 2 * kind + Number(long) : kind + 4;
    const key = (bucket * rows + row) * cols + col;
    if (!write) {
      const b = groups[key] ??= { start: 0, end: 0, left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
      b.left = Math.min(b.left, x, x2);
      b.top = Math.min(b.top, y, y2);
      b.right = Math.max(b.right, x, x2);
      b.bottom = Math.max(b.bottom, y, y2);
      b.end++;
      return;
    }
    let i = quad.length + groups[key]!.end++ * stride;
    data[i++] = x;
    data[i++] = y;
    data[i++] = u;
    data[i++] = v;
    data[i++] = kind;
    data[i] = phase;
  }

  function visit(write: boolean) {
    for (const { points, kind } of p.layout.edges) {
      let phase = 0;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!, b = points[i]!;
        if (a[0] === b[0] && a[1] === b[1]) continue;
        add(write, kinds[kind], a[0], a[1], b[0], b[1], phase);
        if (write && kind === 'back') phase += Math.hypot(b[0] - a[0], b[1] - a[1]);
      }
    }
    for (const n of p.nodes) add(write, n.region == null ? 4 : 5, n.x, n.y, n.w, n.h, 0);
  }

  visit(false);
  const batches: Batch[] = [];
  let offset = 0;
  for (const group of groups) {
    if (!group) continue;
    const count = group.end;
    group.start = group.end = offset;
    offset += count;
    batches.push(group);
  }
  visit(true);
  return { data, batches };
}

// Resolve the same CSS colours as the 2D canvas, once per palette.
function colors(p: Palette) {
  const values = [p.edge.flow, p.edge.taken, p.edge.not_taken, p.edge.back,
    p.node, p.collapsed, p.header, p.border, p.bg];
  const canvas = document.createElement('canvas');
  canvas.width = values.length;
  canvas.height = 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas color conversion unavailable');
  values.forEach((value, i) => {
    ctx.fillStyle = value;
    ctx.fillRect(i, 0, 1, 1);
  });
  return Float32Array.from(ctx.getImageData(0, 0, values.length, 1).data, v => v / 255);
}

/** Owns a dedicated canvas. The caller composites text and selection above it. */
export function createGpuRenderer(
  canvas: HTMLCanvasElement, p: Prepared, pal: Palette, preferHardware = false,
): GpuRenderer | null {
  const context = canvas.getContext('webgl2', {
    depth: false, stencil: false, antialias: false, failIfMajorPerformanceCaveat: preferHardware,
  });
  if (!context || context.isContextLost()) return null;
  const gl = context;
  // Some browsers still return a software context with the caveat flag.
  // Avoid uploading a whole graph to a CPU rasterizer in automatic mode.
  if (preferHardware) {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    if (/swiftshader|llvmpipe|softpipe|software rasterizer|microsoft basic render driver/i.test(renderer)) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return null;
    }
  }

  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  const vao = gl.createVertexArray();
  function dispose() {
    gl.useProgram(null);
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
  }
  if (!program || !buffer || !vao) {
    dispose();
    return null;
  }

  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('WebGL shader allocation failed');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader); // retained while attached
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'WebGL link failed');
    gl.useProgram(program);
    const loc = (name: string) => gl.getUniformLocation(program, name);
    const origin = loc('origin'), viewport = loc('viewport');
    const zoom = loc('zoom'), pixel = loc('pixel'), header = loc('header');
    const rgba = colors(pal);
    gl.uniform4fv(loc('palette[0]'), rgba.subarray(0, 32));
    const alpha = rgba[35]!;
    gl.clearColor(rgba[32]! * alpha, rgba[33]! * alpha, rgba[34]! * alpha, alpha);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const { data, batches } = pack(p);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL upload failed');
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (const attr of [1, 2]) {
      gl.enableVertexAttribArray(attr);
      gl.vertexAttribDivisor(attr, 1);
    }
    const drawRange = (start: number, end: number) => {
      const bytes = 4 * (quad.length + stride * start);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 4 * stride, bytes);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 4 * stride, bytes + 16);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, end - start);
    };
    return {
      dispose,
      draw(vp, size) {
        const { x, y, scale } = vp;
        const { w, h, dpr } = size;
        if (!(scale > 0 && w > 0 && h > 0 && dpr > 0)) return;
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(origin, x, y);
        gl.uniform2f(viewport, w, h);
        gl.uniform1f(zoom, scale);
        gl.uniform1f(pixel, 1 / dpr);
        gl.uniform1f(header, lodAt(scale) === 'text' ? METRICS.headerH * scale : 0);

        const margin = 3 + 3 / scale;
        const right = x + w / scale + margin;
        const bottom = y + h / scale + margin;
        // Submit neighbouring visible cells in one call. Fitting the entire
        // graph submits a single range, regardless of the number of nodes.
        let start = 0, end = 0;
        for (const b of batches) {
          if (b.left > right || b.top > bottom || b.right < x - margin || b.bottom < y - margin) continue;
          if (b.start !== end) {
            if (start < end) drawRange(start, end);
            start = b.start;
          }
          end = b.end;
        }
        if (start < end) drawRange(start, end);
      },
    };
  } catch (error) {
    dispose();
    console.warn('Graph GPU initialization failed. Falling back to Canvas 2D.', error);
    return null;
  }
}
