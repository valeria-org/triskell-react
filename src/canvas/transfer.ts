/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

import type { EdgeKind } from '../TriskelGraph.js';
import type { Prepared } from './model.js';

const kinds = ['flow', 'taken', 'not_taken', 'back'] as const satisfies readonly EdgeKind[];

/** A single-use snapshot for passing a prepared scene between worker and UI. */
export interface PackedScene {
  width: number;
  height: number;
  level?: string;
  maxWidth: number;
  maxHeight: number;
  nodeIndex: Prepared['nodeIndex'];
  edgeIndex: Prepared['edgeIndex'];
  /** ID, width and height in layout order. Coordinates are in the node index. */
  nodes: Float64Array;
  regions?: Float64Array;
  /** Label followed by body lines for each node, with UTF-16 boundaries. */
  text: string;
  ends: Uint32Array;
  lines: Uint32Array;
  edgeKinds: Uint8Array;
  directions: Uint8Array;
}

/**
 * Pack in the worker and call postMessage(data, transfer). Sending the
 * transfer list detaches the spatial indices. Retire the sender's scene
 * after that call. No per-block, per-edge or per-point objects are cloned.
 */
export function packScene(p: Prepared): { data: PackedScene; transfer: ArrayBuffer[] } {
  const { width, height, maxWidth, maxHeight, nodeIndex, edgeIndex } = p;
  const nodes = new Float64Array(3 * p.nodes.length);
  const lines = new Uint32Array(p.nodes.length);
  const parts: string[] = [];
  let regions: Float64Array | undefined;
  for (let i = 0; i < p.nodes.length; i++) {
    const n = p.nodes[i]!;
    nodes[3 * i] = n.id;
    nodes[3 * i + 1] = n.w;
    nodes[3 * i + 2] = n.h;
    if (n.region !== undefined) {
      regions ??= new Float64Array(p.nodes.length).fill(NaN);
      regions[i] = n.region ?? Infinity;
    }
    parts.push(n.label);
    lines[i] = n.body.length;
    for (const line of n.body) parts.push(line);
  }
  const ends = new Uint32Array(parts.length);
  let length = 0;
  for (let i = 0; i < parts.length; i++) ends[i] = length += parts[i]!.length;

  // Each segment's index already stores its exact min/max coordinates.
  // Two direction bits tell which corner was the start, even for diagonals.
  const edgeKinds = new Uint8Array(p.layout.edges.length);
  const directions = new Uint8Array(edgeIndex.boxes.length / 4);
  let segment = 0;
  for (let i = 0; i < p.layout.edges.length; i++) {
    const edge = p.layout.edges[i]!;
    edgeKinds[i] = kinds.indexOf(edge.kind);
    for (let j = 1; j < edge.points.length; j++) {
      const a = edge.points[j - 1]!, b = edge.points[j]!;
      directions[segment++] = (a[0] > b[0] ? 1 : 0) | (a[1] > b[1] ? 2 : 0);
    }
  }

  const data = {
    width, height, level: p.layout.level, maxWidth, maxHeight, nodeIndex, edgeIndex,
    nodes, regions, text: parts.join(''), ends, lines, edgeKinds, directions,
  };
  const views: ArrayBufferView[] = [nodes, lines, ends, edgeKinds, directions];
  if (regions) views.push(regions);
  for (const index of [nodeIndex, edgeIndex]) {
    views.push(index.boxes, index.order, ...index.levels);
    if (index.owners) views.push(index.owners);
    if (index.stamps) views.push(index.stamps);
    if (index.routes) views.push(index.routes.order, ...index.routes.levels);
  }
  return { data, transfer: views.map(v => v.buffer as ArrayBuffer) };
}

/** Restore the public geometry and ID map, reusing both spatial trees unchanged. */
export function unpackScene(data: PackedScene): Prepared {
  const { width, height, level, maxWidth, maxHeight, nodeIndex, edgeIndex } = data;
  const nodes = new Array<Prepared['nodes'][number]>(nodeIndex.itemCount);
  const byId = new Map<number, number>();
  let piece = 0, offset = 0;
  const read = () => {
    const start = offset;
    offset = data.ends[piece++]!;
    return data.text.slice(start, offset);
  };
  for (let i = 0; i < nodeIndex.itemCount; i++) {
    const id = data.nodes[3 * i]!;
    const label = read();
    const body = new Array<string>(data.lines[i]!);
    for (let j = 0; j < body.length; j++) body[j] = read();
    const node: Prepared['nodes'][number] = {
      id, label, body, x: nodeIndex.boxes[4 * i]!, y: nodeIndex.boxes[4 * i + 1]!,
      w: data.nodes[3 * i + 1]!, h: data.nodes[3 * i + 2]!,
    };
    const region = data.regions?.[i];
    if (region !== undefined && !Number.isNaN(region)) node.region = region === Infinity ? null : region;
    nodes[i] = node;
    byId.set(id, i);
  }

  const edges = new Array<Prepared['layout']['edges'][number]>(edgeIndex.itemCount);
  const { boxes, owners } = edgeIndex;
  let segment = 0;
  for (let i = 0; i < edgeIndex.itemCount; i++) {
    const start = segment;
    while (owners![segment] === i) segment++;
    const points = new Array<[number, number]>(segment - start + 1);
    for (let j = start; j < segment; j++) {
      const b = j * 4;
      const direction = data.directions[j]!;
      const dx = (direction & 1) << 1;
      const dy = direction & 2;
      if (j === start) points[0] = [boxes[b + dx]!, boxes[b + 1 + dy]!];
      points[j - start + 1] = [boxes[b + 2 - dx]!, boxes[b + 3 - dy]!];
    }
    edges[i] = { kind: kinds[data.edgeKinds[i]!]!, points };
  }
  return {
    layout: { width, height, level, nodes, edges },
    nodes, byId, width, height, maxWidth, maxHeight, nodeIndex, edgeIndex,
  };
}
