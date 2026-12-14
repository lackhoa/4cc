// Auto patch (~/notes/tasks/autodraw_auto_patch/plan-auto-patch.md): a line made with the line
// button that closes a free loop makes a patch there by itself. This brings back, without its
// limits, the patch_close.ts of plan-shape-over-patches.md Q17 (git 2dd40f2b, removed
// 2026-12-12): any free loop counts now, not only one beside a patch (Q1 A).
//
// Since Q5 A (2026-12-13) a merge of two points can make one too, when one of them is a loose
// end (merge_closing_line).
//
// Names (accepted in the plan):
// - closing line: the line that closed the loop: the new line of the line button, or the line
//   that ended on the loose end of a merge.
// - loose end: a point that is the end of exactly one line, and is not pinned to a line.
// - part: the stretch of a line between two neighbouring points on it (its ends and the
//   points pinned to it).
// - free loop: a closed ring of parts through the closing line that no patch fills, and that
//   does not lie on a patch already there.
//
// The search walks parts on the closing line's layer, from one end of the closing line back
// to the other, over at most MAX_LOOP_PARTS parts. A part with two or more patches is inside
// a surface and never used. A line has two sides, so at most two auto patches are made, one
// on each side (Q2 A); on each side the loop with the fewest parts wins, then the shortest
// way round, and if that one is refused nothing is made on that side.

import { Patch, Stroke, StrokeId, TabletDocument, VertexId, VertexPin, add_patch, stroke_by_id } from "./document";
import { OrientedStroke, SurfaceGrid, chain_into_loop, cut_loop_into_sides,loop_normal, patch_surface_grid, resolve_patch_fill, stroke_drawn_point } from "./patch";
import { V3, v3, v3_add, v3_dot, v3_length, v3_scale, v3_sub } from "./math";

// The line that ends on `vertex` when it is a loose end, else null.
function loose_end_line(tablet_document: TabletDocument, vertex: VertexId): StrokeId | null {
  if (tablet_document.vertex_pins.some((pin) => pin.vertex === vertex)) return null;
  const lines = tablet_document.strokes.filter((stroke) => stroke.p0_vertex === vertex || stroke.p3_vertex === vertex);
  return lines.length === 1 ? lines[0].id : null;
}

// The closing line of a merge of `vertex` into `target_vertex` (Q5 A), asked before the
// merge: the line of whichever point is a loose end, the removed point's first when both are
// (the loops through the two lines are then the same). Null when neither is: a merge of two
// points with two or more lines each makes no auto patch. No loop went through a loose end's
// line before the merge, so every loop the search finds through it is one the merge made.
export function merge_closing_line(tablet_document: TabletDocument, vertex: VertexId, target_vertex: VertexId): StrokeId | null {
  return loose_end_line(tablet_document, vertex) ?? loose_end_line(tablet_document, target_vertex);
}

// The longest loop searched, closing line included. No patch in skull-zanatomy has more than
// 8 parts on its border (facts F6).
const MAX_LOOP_PARTS = 10;

// The most sides an auto patch may have; a loop with more is refused (refusal_reason).
const MAX_AUTO_PATCH_SIDES = 4;

// A part of a line, and the patches whose border runs along it.
type Part = { stroke: Stroke; from: { vertex: VertexId; t: number }; to: { vertex: VertexId; t: number }; patches: Patch[] };
type Walk = { part: Part; forward: boolean }[];

// What the search decided for one side of the closing line. `strokes` is the patch to make
// (closing line first, so the patch takes its layer); `reason` says why the side's loop
// was refused. Exported for the node check.
export type AutoPatchSide = { strokes: StrokeId[]; loop: OrientedStroke[] } | { reason: string; loop: OrientedStroke[] };

// The parts of every line on `layer`, and the patches each lies on. A patch whose loop does
// not chain, or that gets no fill, counts as no patch.
function parts_on_layer(tablet_document: TabletDocument, layer: Stroke["layer"]): Part[] {
  const pins_by_host = new Map<StrokeId, VertexPin[]>();
  for (const pin of tablet_document.vertex_pins) {
    const list = pins_by_host.get(pin.host_stroke);
    if (list === undefined) pins_by_host.set(pin.host_stroke, [pin]);
    else list.push(pin);
  }
  // The stretch of each line a patch's border uses.
  const covering = new Map<StrokeId, { low: number; high: number; patch: Patch }[]>();
  for (const patch of tablet_document.patches) {
    const strokes = patch.strokes.map((id) => stroke_by_id(tablet_document, id));
    if (!strokes.some((stroke) => stroke.layer === layer)) continue;
    const loop = chain_into_loop(strokes, tablet_document);
    if (loop === null || resolve_patch_fill(patch, tablet_document) === null) continue;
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

// A loop as a set of (line, stretch of it), to compare two loops whatever their start and
// direction.
function loop_key(loop: readonly OrientedStroke[]): string {
  return loop
    .map((piece) => `${piece.stroke.id}:${Math.min(piece.start.t, piece.end.t).toFixed(6)}-${Math.max(piece.start.t, piece.end.t).toFixed(6)}`)
    .sort()
    .join(" ");
}

// Neighbouring parts of one line, walked the same way, joined into one piece: a patch stores
// each line once and chain_into_loop reads it so. Null when a line comes back later in the
// loop, which a patch cannot say.
function join_parts(walk: Walk): OrientedStroke[] | null {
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

// The surface close to `middle`: the mean of the grid points nearest it (a tenth of them,
// at least four). The whole surface's middle misleads on a folded one: on skull-zanatomy's
// skin, four patches each side of a sharp fold have their middles on the same side of the
// shared line, and the old test refused their loops as lying on top.
function surface_near(grid: SurfaceGrid, middle: V3): V3 {
  const points = grid.positions.flat();
  const by_distance = points.map((point) => ({ point, distance: v3_length(v3_sub(point, middle)) })).sort((a, b) => a.distance - b.distance);
  return mean(by_distance.slice(0, Math.max(4, Math.ceil(points.length / 10))).map(({ point }) => point));
}

// Whether the loop lies across `part` from `patch`, not on top of it: seen from the part's
// middle, square to the part, the loop's surface and the patch's surface near the part do not
// point the same way. A cap across the open end of a tube is square to the tube's side, and
// passes. (After is_across_from of the removed patch_close.ts, which used the middles of the
// whole loop and the whole patch.)
function is_across_from(tablet_document: TabletDocument, loop_strokes: readonly StrokeId[], part: Part, patch: Patch): boolean {
  const grid = patch_surface_grid(patch, tablet_document);
  const loop_grid = patch_surface_grid({ id: -1, strokes: [...loop_strokes] }, tablet_document);
  if (grid === null || loop_grid === null) return true;
  const middle = stroke_drawn_point(part.stroke, tablet_document, (part.from.t + part.to.t) / 2);
  const along = v3_sub(stroke_drawn_point(part.stroke, tablet_document, part.to.t), stroke_drawn_point(part.stroke, tablet_document, part.from.t));
  const along_length = v3_length(along);
  const square_to_part = (direction: V3): V3 => {
    if (along_length < 1e-12) return direction;
    const unit = v3_scale(along, 1 / along_length);
    return v3_sub(direction, v3_scale(unit, v3_dot(direction, unit)));
  };
  const toward_loop = square_to_part(v3_sub(surface_near(loop_grid, middle), middle));
  const toward_patch = square_to_part(v3_sub(surface_near(grid, middle), middle));
  const lengths = v3_length(toward_loop) * v3_length(toward_patch);
  if (lengths < 1e-12) return true;
  return v3_dot(toward_loop, toward_patch) / lengths < 0.5;
}

// Every loop through the closing line, closing line first, walked from its p0 to its p3 and
// back over free parts, each point visited once. Changes nothing.
function loops_through(tablet_document: TabletDocument, line: Stroke, parts: Part[]): { walk: Walk; loop: OrientedStroke[] | null }[] {
  const parts_at = new Map<VertexId, Part[]>();
  for (const part of parts) {
    if (part.stroke === line || part.patches.length > 1) continue;
    for (const vertex of [part.from.vertex, part.to.vertex]) {
      const list = parts_at.get(vertex);
      if (list === undefined) parts_at.set(vertex, [part]);
      else list.push(part);
    }
  }
  const line_piece: OrientedStroke = { stroke: line, start: { vertex: line.p0_vertex, t: 0 }, end: { vertex: line.p3_vertex, t: 1 }, reversed: false };
  const found: { walk: Walk; loop: OrientedStroke[] | null }[] = [];
  const walk: Walk = [];
  const visited = new Set<VertexId>([line.p3_vertex]);
  const search = (vertex: VertexId): void => {
    if (vertex === line.p0_vertex) {
      const joined = join_parts(walk);
      found.push({ walk: [...walk], loop: joined === null ? null : [line_piece, ...joined] });
      return;
    }
    if (walk.length + 1 >= MAX_LOOP_PARTS) return;
    for (const part of parts_at.get(vertex) ?? []) {
      // A part is used once; with each point visited once only a two-part loop could reuse
      // one (out and back along the same part), which encloses nothing.
      if (walk.some((step) => step.part === part)) continue;
      const forward = part.from.vertex === vertex;
      const next = forward ? part.to.vertex : part.from.vertex;
      if (visited.has(next)) continue;
      visited.add(next);
      walk.push({ part, forward });
      search(next);
      walk.pop();
      visited.delete(next);
    }
  };
  search(line.p3_vertex);
  return found;
}

// Why the loop may not become a patch, or null when it may.
function refusal_reason(tablet_document: TabletDocument, walk: Walk, loop: OrientedStroke[]): string | null {
  const stroke_ids = loop.map((piece) => piece.stroke.id);
  const fill = resolve_patch_fill({ id: -1, strokes: stroke_ids }, tablet_document);
  if (fill === null) return "the loop would get no surface";
  // At most four sides (Khoa, 2026-12-14): a bigger loop is left for a patch by hand. Sides as
  // the fill counts them, runs between corners, so a knotted chain of lines is one side.
  const side_count = cut_loop_into_sides(loop, tablet_document)?.length ?? 0;
  if (side_count > MAX_AUTO_PATCH_SIDES) return `the loop has ${side_count} sides`;
  const read_back = chain_into_loop(stroke_ids.map((id) => stroke_by_id(tablet_document, id)), tablet_document);
  if (read_back === null || loop_key(read_back) !== loop_key(loop)) return "the loop would be read differently from its lines";
  for (const { part } of walk) {
    if (part.patches.length === 1 && !is_across_from(tablet_document, stroke_ids, part, part.patches[0])) return `the loop lies on patch ${part.patches[0].id}`;
  }
  const key = [...stroke_ids].sort((a, b) => a - b).join(",");
  if (tablet_document.patches.some((patch) => [...patch.strokes].sort((a, b) => a - b).join(",") === key)) return "a patch has these lines already";
  return null;
}

// The decision for each side of `line_id` that has a loop: none, one or two entries. Changes
// nothing. Two sides with the same set of lines (a ring of two lines cut by the closing line)
// give one patch: a patch stores lines, not parts, so the second is refused.
export function auto_patch_sides(tablet_document: TabletDocument, line_id: StrokeId): AutoPatchSide[] {
  const line = stroke_by_id(tablet_document, line_id);
  if (line.p0_vertex === line.p3_vertex) return [];
  const parts = parts_on_layer(tablet_document, line.layer);
  const line_parts = parts.filter((part) => part.stroke === line);
  // A line with a point pinned on it, or one already on a patch, is not a new closing line.
  if (line_parts.length !== 1 || line_parts[0].patches.length > 0) return [];
  // Each loop with its parts count, its length, and its normal; a loop with no area has no
  // side and is no loop.
  const candidates: { walk: Walk; loop: OrientedStroke[] | null; normal: V3; parts: number; length: number }[] = [];
  for (const { walk, loop } of loops_through(tablet_document, line, parts)) {
    const pieces = loop ?? [{ stroke: line, start: { vertex: line.p0_vertex, t: 0 }, end: { vertex: line.p3_vertex, t: 1 }, reversed: false }, ...walk.map(({ part, forward }) => ({ stroke: part.stroke, start: forward ? part.from : part.to, end: forward ? part.to : part.from, reversed: !forward }))];
    const normal = loop_normal(tablet_document, pieces);
    if (normal === null) continue;
    candidates.push({ walk, loop, normal, parts: walk.length + 1, length: pieces.reduce((sum, piece) => sum + piece_length(tablet_document, piece), 0) });
  }
  if (candidates.length === 0) return [];
  candidates.sort((a, b) => a.parts - b.parts || a.length - b.length);
  // All loops are walked along the closing line the same way, so two on opposite sides turn
  // opposite ways and their normals point apart (facts F4).
  const first = candidates[0];
  const other = candidates.find((candidate) => v3_dot(candidate.normal, first.normal) < 0);
  const sides: AutoPatchSide[] = [];
  const made_keys = new Set<string>();
  for (const best of other === undefined ? [first] : [first, other]) {
    if (best.loop === null) {
      sides.push({ reason: "the loop uses a line twice", loop: [] });
      continue;
    }
    const reason = refusal_reason(tablet_document, best.walk, best.loop);
    if (reason !== null) {
      sides.push({ reason, loop: best.loop });
      continue;
    }
    const strokes = best.loop.map((piece) => piece.stroke.id);
    const key = [...strokes].sort((a, b) => a - b).join(",");
    if (made_keys.has(key)) {
      sides.push({ reason: "the other side has the same lines", loop: best.loop });
      continue;
    }
    made_keys.add(key);
    sides.push({ strokes, loop: best.loop });
  }
  return sides;
}

// Make the auto patches for `line_id`, at the end of the document's patches. Their ids, in
// order; none when no free loop goes through the line.
export function add_auto_patches(tablet_document: TabletDocument, line_id: StrokeId): Patch["id"][] {
  const ids: Patch["id"][] = [];
  for (const side of auto_patch_sides(tablet_document, line_id)) {
    if ("strokes" in side) ids.push(add_patch(tablet_document, side.strokes));
  }
  return ids;
}
