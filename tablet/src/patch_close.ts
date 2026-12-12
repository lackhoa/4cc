// A drawn line closes a loop with an open border line, and the loop becomes a patch
// (plan-shape-over-patches.md Q17, step 14). This is how a surface is extended past its
// edge by drawing only: draw lines out from the edge, and the line that comes back to it
// makes the patch.
//
// An open border line is a part of a line that exactly one patch has on its border. The
// loop is searched only through the line just drawn: from its end back to its start, over
// the parts of lines between the points on them (line ends and pinned points), on the new
// line's layer. Each part may be on no patch (a loose line) or on one (an open border); a
// part two patches share is inside the surface and never used. The loop must have at least
// one open part, so a ring of loose lines alone makes nothing.
//
// The loop with the fewest lines is taken. If two have as few, the shorter one round. If
// those few are refused (a piece rule below), nothing is made: a longer loop is not tried,
// since it may run round the far side of the patch it is meant to extend.
//
// Refused, as for a divide piece: a loop that is not 3 or 4 sides, one that the app would
// read differently from its lines, one with no surface. Also refused, so that a line drawn
// on top of a patch does not get a patch over it (Claude, 2026-12-12, not in Q17):
// the new patch lies on the same side of the open border as the patch already there.

import { Patch, PatchId, StrokeId, TabletDocument, VertexId, Stroke, VertexPin, add_patch, patch_layer, stroke_by_id } from "./document";
import { OrientedStroke, chain_into_loop, cut_loop_into_sides, patch_surface_grid, resolve_patch_fill, stroke_drawn_point } from "./patch";
import { copy_patch_properties } from "./patch_divide";
import { V3, v3, v3_add, v3_dot, v3_length, v3_scale, v3_sub } from "./math";

// The longest loop searched, in parts of lines. A patch has 3 or 4 sides; a side can be
// several parts, joined at smooth knots or pins.
const MAX_LOOP_PARTS = 10;

// A part of a line between two neighbouring points on it (Junction t's).
type Part = { stroke: Stroke; from: { vertex: VertexId; t: number }; to: { vertex: VertexId; t: number }; patches: Patch[] };

export type PatchClose = { line: StrokeId; strokes: StrokeId[]; neighbour: Patch };
export type PatchCloseRefusal = { reason: string };

// The parts of every line on `layer`, and the patches each lies on.
function parts_on_layer(tablet_document: TabletDocument, layer: Stroke["layer"]): Part[] {
  const pins_by_host = new Map<StrokeId, VertexPin[]>();
  for (const pin of tablet_document.vertex_pins) {
    const list = pins_by_host.get(pin.host_stroke);
    if (list === undefined) pins_by_host.set(pin.host_stroke, [pin]);
    else list.push(pin);
  }
  // The pieces each patch's border uses, by line.
  const covering = new Map<StrokeId, { low: number; high: number; patch: Patch }[]>();
  for (const patch of tablet_document.patches) {
    const strokes = patch.strokes.map((id) => stroke_by_id(tablet_document, id));
    if (strokes.some((stroke) => stroke.layer !== layer)) continue;
    const loop = chain_into_loop(strokes, tablet_document);
    if (loop === null) continue;
    for (const piece of loop) {
      const range = { low: Math.min(piece.start.t, piece.end.t), high: Math.max(piece.start.t, piece.end.t), patch };
      const list = covering.get(piece.stroke.id);
      if (list === undefined) covering.set(piece.stroke.id, [range]);
      else list.push(range);
    }
  }
  const parts: Part[] = [];
  for (const stroke of tablet_document.strokes) {
    if (stroke.layer !== layer) continue;
    if (stroke.p0_vertex === stroke.p3_vertex) continue;
    const points = [{ vertex: stroke.p0_vertex, t: 0 }, { vertex: stroke.p3_vertex, t: 1 }];
    for (const pin of pins_by_host.get(stroke.id) ?? []) points.push({ vertex: pin.vertex, t: pin.t });
    points.sort((a, b) => a.t - b.t);
    for (let i = 0; i + 1 < points.length; i++) {
      const from = points[i];
      const to = points[i + 1];
      if (to.t - from.t < 1e-9) continue;
      const middle = (from.t + to.t) / 2;
      const patches = [...new Set((covering.get(stroke.id) ?? []).filter((range) => range.low <= middle && middle <= range.high).map((range) => range.patch))];
      parts.push({ stroke, from, to, patches });
    }
  }
  return parts;
}

// A loop as a set of (line, part of it), to compare two loops whatever their start and
// direction (as patch_divide's).
function loop_key(loop: readonly OrientedStroke[]): string {
  return loop
    .map((piece) => `${piece.stroke.id}:${Math.min(piece.start.t, piece.end.t).toFixed(6)}-${Math.max(piece.start.t, piece.end.t).toFixed(6)}`)
    .sort()
    .join(" ");
}

// Neighbouring parts of one line, walked the same way, joined into one piece: the app reads
// a patch's loop with each line used once (chain_into_loop). Null when a line comes back
// later in the loop, which the app could not read.
function join_parts(walk: { part: Part; forward: boolean }[]): OrientedStroke[] | null {
  const pieces: OrientedStroke[] = [];
  for (const { part, forward } of walk) {
    const start = forward ? part.from : part.to;
    const end = forward ? part.to : part.from;
    const last = pieces[pieces.length - 1];
    if (last !== undefined && last.stroke === part.stroke && last.reversed === !forward && last.end.vertex === start.vertex) {
      last.end = end;
      continue;
    }
    pieces.push({ stroke: part.stroke, start, end, reversed: !forward });
  }
  if (pieces.length > 1 && pieces[0].stroke === pieces[pieces.length - 1].stroke) return null;
  const seen = new Set<StrokeId>();
  for (const piece of pieces) {
    if (seen.has(piece.stroke.id)) return null;
    seen.add(piece.stroke.id);
  }
  return pieces;
}

function piece_length(tablet_document: TabletDocument, piece: OrientedStroke): number {
  let length = 0;
  let previous = stroke_drawn_point(piece.stroke, tablet_document, piece.start.t);
  for (let i = 1; i <= 8; i++) {
    const point = stroke_drawn_point(piece.stroke, tablet_document, piece.start.t + ((piece.end.t - piece.start.t) * i) / 8);
    length += v3_length(v3_sub(point, previous));
    previous = point;
  }
  return length;
}

function mean(points: V3[]): V3 {
  let sum = v3(0, 0, 0);
  for (const point of points) sum = v3_add(sum, point);
  return v3_scale(sum, 1 / Math.max(1, points.length));
}

// Whether the loop lies across `part` from `neighbour`, not on top of it: seen from the
// part's middle, square to the part, the loop's middle and the neighbour's surface middle
// point away from each other, or at least not the same way. A cap across the open end of a
// tube is square to the tube's side, and passes.
function is_across_from(tablet_document: TabletDocument, loop: readonly OrientedStroke[], part: Part, neighbour: Patch): boolean {
  const grid = patch_surface_grid(neighbour, tablet_document);
  if (grid === null) return true;
  const middle_t = (part.from.t + part.to.t) / 2;
  const middle = stroke_drawn_point(part.stroke, tablet_document, middle_t);
  const along = v3_sub(stroke_drawn_point(part.stroke, tablet_document, part.to.t), stroke_drawn_point(part.stroke, tablet_document, part.from.t));
  const along_length = v3_length(along);
  const square_to_part = (direction: V3): V3 => {
    if (along_length < 1e-12) return direction;
    const unit = v3_scale(along, 1 / along_length);
    return v3_sub(direction, v3_scale(unit, v3_dot(direction, unit)));
  };
  const loop_points: V3[] = [];
  for (const piece of loop) for (let i = 0; i < 4; i++) loop_points.push(stroke_drawn_point(piece.stroke, tablet_document, piece.start.t + ((piece.end.t - piece.start.t) * i) / 4));
  const toward_loop = square_to_part(v3_sub(mean(loop_points), middle));
  const toward_neighbour = square_to_part(v3_sub(mean(grid.positions.flat()), middle));
  const lengths = v3_length(toward_loop) * v3_length(toward_neighbour);
  if (lengths < 1e-12) return true;
  return v3_dot(toward_loop, toward_neighbour) / lengths < 0.5;
}

// The patch that `line_id`, just drawn, closes with an open border, or why the loop that
// would is refused (in words for the status line), or null when no loop goes through it.
// Changes nothing.
export function patch_closed_by_line(tablet_document: TabletDocument, line_id: StrokeId): PatchClose | PatchCloseRefusal | null {
  const line = stroke_by_id(tablet_document, line_id);
  if (line.p0_vertex === line.p3_vertex) return null;
  const parts = parts_on_layer(tablet_document, line.layer);
  const line_parts = parts.filter((part) => part.stroke === line);
  // A line with a point pinned on it, or one already on a patch, is not one this looks at.
  if (line_parts.length !== 1 || line_parts[0].patches.length > 0) return null;
  const parts_at = new Map<VertexId, Part[]>();
  for (const part of parts) {
    if (part.stroke === line || part.patches.length > 1) continue;
    for (const vertex of [part.from.vertex, part.to.vertex]) {
      const list = parts_at.get(vertex);
      if (list === undefined) parts_at.set(vertex, [part]);
      else list.push(part);
    }
  }
  // Every loop of fewest parts from the line's end back to its start, each vertex and part
  // visited once, that has an open part. Deepened one part at a time.
  type Walk = { part: Part; forward: boolean }[];
  let found: Walk[] = [];
  const search = (vertex: VertexId, walk: Walk, visited: Set<VertexId>, depth: number): void => {
    if (vertex === line.p0_vertex) {
      if (walk.some(({ part }) => part.patches.length === 1)) found.push([...walk]);
      return;
    }
    if (walk.length === depth) return;
    for (const part of parts_at.get(vertex) ?? []) {
      const forward = part.from.vertex === vertex;
      const next = forward ? part.to.vertex : part.from.vertex;
      if (visited.has(next)) continue;
      visited.add(next);
      walk.push({ part, forward });
      search(next, walk, visited, depth);
      walk.pop();
      visited.delete(next);
    }
  };
  for (let depth = 2; depth <= MAX_LOOP_PARTS && found.length === 0; depth++) {
    search(line.p3_vertex, [], new Set([line.p3_vertex]), depth);
  }
  if (found.length === 0) return null;
  // Fewest lines, then shortest round.
  const line_piece: OrientedStroke = { stroke: line, start: { vertex: line.p0_vertex, t: 0 }, end: { vertex: line.p3_vertex, t: 1 }, reversed: false };
  const candidates: { loop: OrientedStroke[]; walk: Walk; length: number }[] = [];
  let refusal: string | null = null;
  for (const walk of found) {
    const joined = join_parts(walk);
    if (joined === null) {
      refusal ??= "the loop uses a line twice";
      continue;
    }
    const loop = [line_piece, ...joined];
    candidates.push({ loop, walk, length: loop.reduce((sum, piece) => sum + piece_length(tablet_document, piece), 0) });
  }
  if (candidates.length === 0) return { reason: refusal ?? "no loop" };
  const fewest = Math.min(...candidates.map((candidate) => candidate.loop.length));
  const best = candidates.filter((candidate) => candidate.loop.length === fewest).sort((a, b) => a.length - b.length)[0];
  const sides = cut_loop_into_sides(best.loop, tablet_document);
  if (sides === null) return { reason: "the loop would have no corner" };
  if (sides.length >= 5) return { reason: `the loop has ${sides.length} sides; patches with five or more sides have no surface yet` };
  if (sides.length < 3) return { reason: `the loop has ${sides.length} sides` };
  const stroke_ids = best.loop.map((piece) => piece.stroke.id);
  const read_back = chain_into_loop(stroke_ids.map((id) => stroke_by_id(tablet_document, id)), tablet_document);
  if (read_back === null || loop_key(read_back) !== loop_key(best.loop)) return { reason: "the loop would be read differently from its lines" };
  if (resolve_patch_fill({ id: -1, strokes: stroke_ids }, tablet_document) === null) return { reason: "the loop would get no surface" };
  const open = best.walk.find(({ part }) => part.patches.length === 1)!.part;
  const neighbour = open.patches[0];
  // A loop whose every other part is on this one patch's border lies over it. A line with
  // both ends on one patch's border goes to the divide first, so this is a second guard.
  if (best.walk.every(({ part }) => part.patches.length === 1 && part.patches[0] === neighbour)) return { reason: "the loop runs along one patch only" };
  if (!is_across_from(tablet_document, best.loop, open, neighbour)) return { reason: "the loop lies over the patch beside it" };
  return { line: line_id, strokes: stroke_ids, neighbour };
}

// Make the patch, at the end of the document's patches. It takes the neighbour's layer,
// flat colour, one-sided flag and bone flags (Q17).
export function apply_patch_close(tablet_document: TabletDocument, close: PatchClose): PatchId {
  const id = add_patch(tablet_document, close.strokes);
  const patch = tablet_document.patches[tablet_document.patches.length - 1];
  copy_patch_properties(close.neighbour, patch, patch_layer(close.neighbour, tablet_document), tablet_document);
  return id;
}
