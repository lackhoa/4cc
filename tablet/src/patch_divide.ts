// A drawn line divides a patch (plan-shape-over-patches.md, step 2 and 3 of the prototype).
// A line whose two ends lie on the border of one patch cuts that patch in two: each piece
// is the border from one end to the other, one way round, closed by the line.
//
// An end lies on the border when it is a vertex where the border's loop goes from one
// line to the next (a corner, or a smooth knot), or a vertex pinned on a border line
// strictly inside the part of that line the loop uses (Q6 B: the app pins it there).
// A piece then uses part of that border line, from the pin to the line's end; the old
// border line itself is not split, so the neighbour patch beyond it keeps its border.
//
// A patch stores only the set of its lines, and its loop is found again every frame by
// chain_into_loop. So a divide is accepted only when that search, run on each piece's
// lines, finds the very border meant here; and when each piece has three or four sides,
// so it gets a surface. Five sides or more is refused until there is a surface for them
// (Q10); two sides would be a lens along one side of the patch, refused too.

import { Patch, PatchId, StrokeId, TabletDocument, VertexId, add_patch, add_straight_stroke, add_vertex, bezier_point, drop_surface_pins_of_missing_patches, enforce_smooth_knots_of_stroke, set_stroke_world_handle_offsets, patch_layer, pin_by_vertex, pin_vertex_to_stroke, store_patch_layer_unless_all_lines_are_on_it, stroke_by_id, stroke_control_points, vertex_by_id, vertex_position } from "./document";
import { OrientedStroke, Side, chain_into_loop, cut_loop_into_sides, patch_surface_grid, resolve_patch_fill, segment_lifted_onto_patch, side_piece_at } from "./patch";
import { V3, v3_add, v3_length, v3_lerp, v3_scale, v3_sub } from "./math";

// Where an end of the line sits on the patch's loop: at the start of loop[index] (pin_t
// null), or on loop[index]'s line at the pin's parameter, strictly inside its piece.
type EndOnLoop = { vertex: VertexId; index: number; pin_t: number | null };

function locate_end_on_loop(tablet_document: TabletDocument, loop: readonly OrientedStroke[], vertex: VertexId): EndOnLoop | null {
  for (let index = 0; index < loop.length; index++) {
    if (loop[index].start.vertex === vertex) return { vertex, index, pin_t: null };
  }
  const pin = pin_by_vertex(tablet_document, vertex);
  if (pin === null) return null;
  for (let index = 0; index < loop.length; index++) {
    const piece = loop[index];
    if (piece.stroke.id !== pin.host_stroke) continue;
    const low = Math.min(piece.start.t, piece.end.t);
    const high = Math.max(piece.start.t, piece.end.t);
    if (pin.t > low && pin.t < high) return { vertex, index, pin_t: pin.t };
  }
  return null;
}

// The border from `from` to `to`, walking the loop forward.
function border_between(loop: readonly OrientedStroke[], from: EndOnLoop, to: EndOnLoop): OrientedStroke[] {
  const count = loop.length;
  const pieces: OrientedStroke[] = [];
  let index = from.index;
  if (from.pin_t !== null) {
    // Not both pins on this one piece: patch_divide refuses that first.
    const piece = loop[index];
    pieces.push(oriented(piece, { vertex: from.vertex, t: from.pin_t }, piece.end));
    index = (index + 1) % count;
  }
  for (let step = 0; step <= count; step++) {
    const piece = loop[index];
    if (index === to.index) {
      if (to.pin_t !== null) pieces.push(oriented(piece, piece.start, { vertex: to.vertex, t: to.pin_t }));
      return pieces;
    }
    pieces.push(piece);
    index = (index + 1) % count;
  }
  return pieces;
}

function oriented(piece: OrientedStroke, start: OrientedStroke["start"], end: OrientedStroke["end"]): OrientedStroke {
  return { stroke: piece.stroke, start, end, reversed: end.t < start.t };
}

// A loop as a set of (line, part of it), to compare two loops whatever their start and
// direction.
function loop_key(loop: readonly OrientedStroke[]): string {
  return loop
    .map((piece) => `${piece.stroke.id}:${Math.min(piece.start.t, piece.end.t).toFixed(6)}-${Math.max(piece.start.t, piece.end.t).toFixed(6)}`)
    .sort()
    .join(" ");
}

export type PatchDivide = { patch: Patch; line: StrokeId; pieces: [StrokeId[], StrokeId[]] };
export type PatchDivideRefusal = { reason: string };

// How `line_id` would divide `patch`, or why it does not, in words for the status line.
// Changes nothing.
export function patch_divide(tablet_document: TabletDocument, patch: Patch, line_id: StrokeId): PatchDivide | PatchDivideRefusal {
  if (patch.strokes.includes(line_id)) return { reason: "the line is already on the patch's border" };
  const line = stroke_by_id(tablet_document, line_id);
  if (line.p0_vertex === line.p3_vertex) return { reason: "the line is closed on itself" };
  const loop = chain_into_loop(patch.strokes.map((id) => stroke_by_id(tablet_document, id)), tablet_document);
  if (loop === null) return { reason: "the patch's border is not one loop" };
  const start = locate_end_on_loop(tablet_document, loop, line.p0_vertex);
  const end = locate_end_on_loop(tablet_document, loop, line.p3_vertex);
  if (start === null || end === null) return { reason: "an end of the line is not on the patch's border" };
  if (start.pin_t !== null && end.pin_t !== null && start.index === end.index) {
    return { reason: "both ends of the line are on one border line" };
  }
  const line_forward: OrientedStroke = { stroke: line, start: { vertex: line.p0_vertex, t: 0 }, end: { vertex: line.p3_vertex, t: 1 }, reversed: false };
  const line_backward: OrientedStroke = { stroke: line, start: { vertex: line.p3_vertex, t: 1 }, end: { vertex: line.p0_vertex, t: 0 }, reversed: true };
  // Piece one: the border from the line's end round to its start, then the line.
  // Piece two: the border from the start round to the end, then the line back.
  const piece_loops = [
    [...border_between(loop, end, start), line_forward],
    [...border_between(loop, start, end), line_backward],
  ];
  const pieces: StrokeId[][] = [];
  for (const piece_loop of piece_loops) {
    const sides = cut_loop_into_sides(piece_loop, tablet_document);
    if (sides === null) return { reason: "a piece would have no corner" };
    // A piece with five or more sides is one patch with bends (step 8, Q4 B): no refusal
    // for the number of sides, only for no fill (below).
    if (sides.length < 3) return { reason: "the line runs along one side of the patch" };
    const stroke_ids = [...new Set(piece_loop.map((piece) => piece.stroke.id))];
    // The app finds a patch's loop again from its lines alone: it must find this one.
    const found = chain_into_loop(stroke_ids.map((id) => stroke_by_id(tablet_document, id)), tablet_document);
    if (found === null || loop_key(found) !== loop_key(piece_loop)) return { reason: "a piece's border would be read differently from its lines" };
    if (resolve_patch_fill({ id: -1, strokes: stroke_ids }, tablet_document) === null) return { reason: "a piece would get no surface" };
    pieces.push(stroke_ids);
  }
  return { patch, line: line_id, pieces: [pieces[0], pieces[1]] };
}

// The patch a newly drawn line divides: the one whose border both its ends are on. When
// more than one would do (the ends are on lines two patches share), the one whose surface
// passes nearest the line's middle. Null with the reason when none.
export function patch_divided_by_line(tablet_document: TabletDocument, line_id: StrokeId): PatchDivide | PatchDivideRefusal | null {
  const line = stroke_by_id(tablet_document, line_id);
  const ends = [line.p0_vertex, line.p3_vertex];
  const middle = v3_lerp(vertex_position(tablet_document, ends[0]), vertex_position(tablet_document, ends[1]), 0.5);
  let best: { divide: PatchDivide; distance: number } | null = null;
  let refusal: PatchDivideRefusal | null = null;
  for (const patch of tablet_document.patches) {
    if (patch.strokes.includes(line_id)) continue;
    const result = patch_divide(tablet_document, patch, line_id);
    if ("reason" in result) {
      // Only a patch with both ends on its border is worth a word on the status line.
      // A patch whose border is broken says nothing about this line either (it showed
      // "not one loop" after every free line drawn anywhere, 2026-12-12).
      if (!result.reason.startsWith("an end of the line") && result.reason !== "the patch's border is not one loop") refusal ??= result;
      continue;
    }
    const distance = distance_to_surface(tablet_document, patch, middle);
    if (best === null || distance < best.distance) best = { divide: result, distance };
  }
  return best?.divide ?? refusal;
}

// The "split patches" button for one line (plan-five-sided-patch-surface.md step 5a, Q23 A):
// the patch with both of the line's ends on its border is replaced by its two pieces, and
// the line is bent onto the surface the patch had (Q24 A). The line is a border now, so it
// is no longer on surface. Changes nothing when refused.
// A line from one side of a four-sided patch to the next side is divided with the added
// line (step 7, Q5 B): three pieces, the three-sided one first. That is tried first: the
// plain divide also takes such a line (step 8), as a three-sided and a five-sided piece.
// When the added line is refused, the plain divide is still tried (a corner case; the
// simplest thing).
export function apply_split_patch(
  tablet_document: TabletDocument, line_id: StrokeId,
): { patch: PatchId; pieces: PatchId[] } | PatchDivideRefusal {
  const with_added = divide_with_added_line_by_line(tablet_document, line_id);
  if (with_added !== null && !("reason" in with_added)) {
    const made = make_divide_with_added_line(tablet_document, with_added.patch.id, line_id, with_added.added);
    // The same steps on the copy succeeded (divide_with_added_line), so this one does too.
    if ("reason" in made) throw new Error(`divide with an added line: ${made.reason}`);
    return { patch: with_added.patch.id, pieces: made.pieces };
  }
  const divide = patch_divided_by_line(tablet_document, line_id);
  if (divide !== null && !("reason" in divide)) {
    delete stroke_by_id(tablet_document, line_id).on_surface;
    const pieces = apply_patch_divide(tablet_document, divide);
    return { patch: divide.patch.id, pieces };
  }
  return divide ?? with_added ?? { reason: "the line's ends are not on one patch's border" };
}

// The patch a line divides with an added line, as patch_divided_by_line finds one for a
// plain divide: the nearest to the line's middle when more than one would do.
function divide_with_added_line_by_line(tablet_document: TabletDocument, line_id: StrokeId): DivideWithAddedLine | PatchDivideRefusal | null {
  const line = stroke_by_id(tablet_document, line_id);
  const middle = v3_lerp(vertex_position(tablet_document, line.p0_vertex), vertex_position(tablet_document, line.p3_vertex), 0.5);
  let best: { divide: DivideWithAddedLine; distance: number } | null = null;
  let refusal: PatchDivideRefusal | null = null;
  for (const patch of tablet_document.patches) {
    if (patch.strokes.includes(line_id)) continue;
    const result = divide_with_added_line(tablet_document, patch, line_id);
    if (result === null) continue;
    if ("reason" in result) {
      refusal ??= result;
      continue;
    }
    const distance = distance_to_surface(tablet_document, patch, middle);
    if (best === null || distance < best.distance) best = { divide: result, distance };
  }
  return best?.divide ?? refusal;
}

// The added line (plan-five-sided-patch-surface.md Q5 B, step 6). A line from one side of a
// four-sided patch to the side next to it cuts off a corner and would leave a five-sided
// piece. The app adds a second line instead: from the end of the drawn line that lies
// farther from that corner, measured along the border, across to the opposite side, where
// the old surface's grid line from that end arrives. Three pieces: three sides, four, four.
// The far end is a point pinned on the border line there, or the knot already there.
export type AddedLine = { start: VertexId; far: { stroke: StrokeId; t: number } | { vertex: VertexId } };

// Where a vertex sits on a patch's sides: side `side`, side parameter u in [0, 1) as
// side_point reads it (each piece of a side an equal share). u = 0 is the side's first
// corner. Null when it is not on the border.
function locate_on_sides(tablet_document: TabletDocument, sides: readonly Side[], vertex: VertexId): { side: number; u: number } | null {
  for (let side = 0; side < sides.length; side++) {
    const pieces = sides[side];
    for (let index = 0; index < pieces.length; index++) {
      if (pieces[index].start.vertex === vertex) return { side, u: index / pieces.length };
    }
  }
  const pin = pin_by_vertex(tablet_document, vertex);
  if (pin === null) return null;
  for (let side = 0; side < sides.length; side++) {
    const pieces = sides[side];
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index];
      if (piece.stroke.id !== pin.host_stroke) continue;
      const low = Math.min(piece.start.t, piece.end.t), high = Math.max(piece.start.t, piece.end.t);
      if (!(pin.t > low && pin.t < high)) continue;
      const local = (pin.t - piece.start.t) / (piece.end.t - piece.start.t);
      return { side, u: (index + local) / pieces.length };
    }
  }
  return null;
}

// Length along a side from side parameter u0 to u1, by sampling.
function side_length_between(tablet_document: TabletDocument, side: Side, u0: number, u1: number): number {
  const samples = 32;
  let total = 0;
  let previous: V3 | null = null;
  for (let i = 0; i <= samples; i++) {
    const { oriented, t } = side_piece_at(side, u0 + ((u1 - u0) * i) / samples);
    const point = bezier_point(stroke_control_points(oriented.stroke, tablet_document), t);
    if (previous !== null) total += v3_length(v3_sub(point, previous));
    previous = point;
  }
  return total;
}

// The added line for `line_id` across `patch`, or null when the divide needs none: the
// patch has not four sides, an end is at a corner, or the ends are not on sides next to
// each other. Changes nothing.
export function added_line_of_divide(tablet_document: TabletDocument, patch: Patch, line_id: StrokeId): AddedLine | null {
  const loop = chain_into_loop(patch.strokes.map((id) => stroke_by_id(tablet_document, id)), tablet_document);
  if (loop === null) return null;
  const sides = cut_loop_into_sides(loop, tablet_document);
  if (sides === null || sides.length !== 4) return null;
  const line = stroke_by_id(tablet_document, line_id);
  const ends = [line.p0_vertex, line.p3_vertex].map((vertex) => ({ vertex, at: locate_on_sides(tablet_document, sides, vertex) }));
  if (ends.some((end) => end.at === null || end.at.u === 0)) return null;
  const [a, b] = ends as { vertex: VertexId; at: { side: number; u: number } }[];
  // The corner cut off is where the first side (in the loop's order) ends and the next begins.
  let before: typeof a, after: typeof a;
  if (b.at.side === (a.at.side + 1) % 4) [before, after] = [a, b];
  else if (a.at.side === (b.at.side + 1) % 4) [before, after] = [b, a];
  else return null;
  const before_distance = side_length_between(tablet_document, sides[before.at.side], before.at.u, 1);
  const after_distance = side_length_between(tablet_document, sides[after.at.side], 0, after.at.u);
  // Equal: the line's first end, so the choice does not depend on the loop's start.
  const start = before_distance > after_distance || (before_distance === after_distance && before === a) ? before : after;
  // The grid line u = const (or v = const) of the four-sided fill runs from side k at u to
  // the opposite side at 1 - u (fill_surface_function reads sides 2 and 3 backwards).
  const opposite = sides[(start.at.side + 2) % 4];
  const scaled = (1 - start.at.u) * opposite.length;
  const index = Math.min(Math.floor(scaled), opposite.length - 1);
  const local = scaled - index;
  const piece = opposite[index];
  if (local < 1e-9) return { start: start.vertex, far: { vertex: piece.start.vertex } };
  return { start: start.vertex, far: { stroke: piece.stroke.id, t: piece.start.t + (piece.end.t - piece.start.t) * local } };
}

// The divide with the added line, made in `tablet_document`: the added line is made, both
// lines are bent onto the patch's surface, the patch is divided by the added line, and the
// piece the drawn line crosses by the drawn line. Pieces: the three-sided one, the
// four-sided one beside it, the other four-sided one. Leaves the document half done when
// refused: run it on a copy first (divide_with_added_line).
function make_divide_with_added_line(
  tablet_document: TabletDocument, patch_id: PatchId, line_id: StrokeId, added: AddedLine,
): { pieces: [PatchId, PatchId, PatchId]; added_line: StrokeId } | PatchDivideRefusal {
  const patch = tablet_document.patches.find((p) => p.id === patch_id)!;
  const line = stroke_by_id(tablet_document, line_id);
  let far: VertexId;
  if ("vertex" in added.far) far = added.far.vertex;
  else {
    const host = stroke_by_id(tablet_document, added.far.stroke);
    far = add_vertex(tablet_document, bezier_point(stroke_control_points(host, tablet_document), added.far.t), vertex_by_id(tablet_document, added.start).bone_id);
    pin_vertex_to_stroke(tablet_document, far, host.id);
  }
  // The drawn line's layer and style.
  const added_line = add_straight_stroke(tablet_document, added.start, far, line.layer);
  const made = stroke_by_id(tablet_document, added_line);
  made.has_one_handle = line.has_one_handle;
  if (line.line_color !== undefined) made.line_color = { ...line.line_color };
  if (line.is_one_sided === true) made.is_one_sided = true;
  if (line.is_inhibited === true) made.is_inhibited = true;
  if (line.width_middle_offsets !== undefined) made.width_middle_offsets = [...line.width_middle_offsets];
  if (line.fade_middle_offsets !== undefined) made.fade_middle_offsets = [...line.fade_middle_offsets];
  const first = patch_divide(tablet_document, patch, added_line);
  if ("reason" in first) return { reason: `the added line: ${first.reason}` };
  bend_line_onto_patch(tablet_document, patch, added_line);
  bend_line_onto_patch(tablet_document, patch, line_id);
  delete line.on_surface;
  const halves = apply_patch_divide(tablet_document, first, false);
  for (let i = 0; i < 2; i++) {
    const half = tablet_document.patches.find((p) => p.id === halves[i])!;
    const second = patch_divide(tablet_document, half, line_id);
    if ("reason" in second) continue;
    const [one, two] = apply_patch_divide(tablet_document, second, false);
    const sides_of = (id: PatchId) => {
      const loop = chain_into_loop(tablet_document.patches.find((p) => p.id === id)!.strokes.map((s) => stroke_by_id(tablet_document, s)), tablet_document);
      return loop === null ? 0 : cut_loop_into_sides(loop, tablet_document)?.length ?? 0;
    };
    const [three_sided, beside] = sides_of(one) === 3 ? [one, two] : [two, one];
    return { pieces: [three_sided, beside, halves[1 - i]], added_line };
  }
  return { reason: "the line divides neither half the added line makes" };
}

// `sides`: each piece's number of sides, read on the copy (the added line is not in the
// document yet, so its pieces cannot be read there).
export type DivideWithAddedLine = { patch: Patch; line: StrokeId; added: AddedLine; pieces: [StrokeId[], StrokeId[], StrokeId[]]; sides: number[] };

// How the divide with the added line would come out, worked out on a copy of the
// document: the pieces' lines (the added line's id is the next stroke id). Null when the
// divide needs no added line. Changes nothing.
export function divide_with_added_line(tablet_document: TabletDocument, patch: Patch, line_id: StrokeId): DivideWithAddedLine | PatchDivideRefusal | null {
  const added = added_line_of_divide(tablet_document, patch, line_id);
  if (added === null) return null;
  const copy = JSON.parse(JSON.stringify(tablet_document)) as TabletDocument;
  const made = make_divide_with_added_line(copy, patch.id, line_id, added);
  if ("reason" in made) return made;
  const strokes_of = (id: PatchId) => copy.patches.find((p) => p.id === id)!.strokes.slice();
  const sides: number[] = [];
  for (const id of made.pieces) {
    const piece = copy.patches.find((p) => p.id === id)!;
    if (resolve_patch_fill(piece, copy) === null) return { reason: "a piece would get no surface" };
    const loop = chain_into_loop(piece.strokes.map((s) => stroke_by_id(copy, s)), copy);
    sides.push(loop === null ? 0 : cut_loop_into_sides(loop, copy)?.length ?? 0);
  }
  return { patch, line: line_id, added, pieces: [strokes_of(made.pieces[0]), strokes_of(made.pieces[1]), strokes_of(made.pieces[2])], sides };
}

function distance_to_surface(tablet_document: TabletDocument, patch: Patch, point: V3): number {
  const grid = patch_surface_grid(patch, tablet_document);
  if (grid === null) return Infinity;
  let nearest = Infinity;
  for (const row of grid.positions) for (const position of row) nearest = Math.min(nearest, v3_length(v3_sub(position, point)));
  return nearest;
}

// Replace the patch by its two pieces, in its place in the document. Both pieces take its
// layer, flat colour, one-sided flag and bone flags (Q9). A vertex held on its surface is
// let go where it is, as when a patch is deleted. Returns the pieces' ids.
// `bend` false: the line is already bent (the divide with an added line bends both lines
// onto the patch the press found, before its two divides).
export function apply_patch_divide(tablet_document: TabletDocument, divide: PatchDivide, bend = true): [PatchId, PatchId] {
  const old = divide.patch;
  if (bend) bend_line_onto_patch(tablet_document, old, divide.line);
  const layer = patch_layer(old, tablet_document);
  const ids: PatchId[] = [];
  const made: Patch[] = [];
  for (const stroke_ids of divide.pieces) {
    ids.push(add_patch(tablet_document, stroke_ids));
    const piece = tablet_document.patches.pop()!; // add_patch appends: moved into the old patch's place below
    copy_patch_properties(old, piece, layer, tablet_document);
    made.push(piece);
  }
  const position = tablet_document.patches.indexOf(old);
  tablet_document.patches.splice(position, 1, ...made);
  drop_surface_pins_of_missing_patches(tablet_document);
  return [ids[0], ids[1]];
}

// A new patch made from `from` (a divide piece, or a patch a drawn line closes beside it)
// takes its layer, flat colour, one-sided flag and bone flags.
export function copy_patch_properties(from: Patch, to: Patch, layer: ReturnType<typeof patch_layer>, tablet_document: TabletDocument): void {
  store_patch_layer_unless_all_lines_are_on_it(to, layer, tablet_document);
  if (from.fill_color !== undefined) to.fill_color = { ...from.fill_color };
  if (from.is_one_sided === true) to.is_one_sided = true;
  if (from.converted_from_reference_bone !== undefined) to.converted_from_reference_bone = from.converted_from_reference_bone;
  if (from.is_set_to_no_bone === true) to.is_set_to_no_bone = true;
}

// The dividing line, drawn straight, bent to run over the patch's surface as it was before
// the divide (Khoa, 2026-12-12: "make it curve like the patch before"): the cubic is fitted
// nearest five of its points lifted onto the surface (segment_lifted_onto_patch).
// A smooth knot at either end is re-aimed with this line leading; one drawn line across
// several patches is bent piece by piece, so the last piece bent sets each knot's tangent.
export function bend_line_onto_patch(tablet_document: TabletDocument, patch: Patch, line_id: StrokeId): void {
  const line = stroke_by_id(tablet_document, line_id);
  const p0 = vertex_position(tablet_document, line.p0_vertex);
  const p3 = vertex_position(tablet_document, line.p3_vertex);
  const fractions = [1, 2, 3, 4, 5].map((i) => i / 6);
  const lifted = segment_lifted_onto_patch(patch, tablet_document, p0, p3, fractions);
  if (lifted === null) return;
  // Each lifted point gets its t by its distance along the lifted path (the surface is laid
  // out by length along its sides, so equal steps across it are not equal steps in t).
  const path = [p0, ...lifted, p3];
  const run: number[] = [0];
  for (let i = 1; i < path.length; i++) run.push(run[i - 1] + v3_length(v3_sub(path[i], path[i - 1])));
  const total = run[run.length - 1];
  if (total < 1e-9) return;
  // With handle offsets d0, d3 the cubic is the chord at t plus b1(t) d0 + b2(t) d3; the
  // offsets that put it nearest the lifted points, least squares.
  let s11 = 0, s12 = 0, s22 = 0;
  let r1 = { x: 0, y: 0, z: 0 }, r2 = { x: 0, y: 0, z: 0 };
  lifted.forEach((point, i) => {
    const t = run[i + 1] / total;
    const b1 = 3 * (1 - t) * (1 - t) * t, b2 = 3 * (1 - t) * t * t;
    const residual = v3_sub(point, v3_lerp(p0, p3, t));
    s11 += b1 * b1; s12 += b1 * b2; s22 += b2 * b2;
    r1 = v3_add(r1, v3_scale(residual, b1));
    r2 = v3_add(r2, v3_scale(residual, b2));
  });
  // A one-handle line (what the line tool draws) keeps one handle: d0 = d3 = d, so the
  // cubic is the chord plus (b1 + b2) d, and d is fitted alone.
  if (line.has_one_handle === true) {
    const weight = s11 + 2 * s12 + s22;
    if (weight < 1e-12) return;
    const offset = v3_scale(v3_add(r1, r2), 1 / weight);
    set_stroke_world_handle_offsets(line, tablet_document, { d0: offset, d3: { ...offset } });
    enforce_smooth_knots_of_stroke(tablet_document, line_id);
    return;
  }
  const det = s11 * s22 - s12 * s12;
  if (Math.abs(det) < 1e-12) return;
  set_stroke_world_handle_offsets(line, tablet_document, {
    d0: v3_scale(v3_sub(v3_scale(r1, s22), v3_scale(r2, s12)), 1 / det),
    d3: v3_scale(v3_sub(v3_scale(r2, s11), v3_scale(r1, s12)), 1 / det),
  });
  enforce_smooth_knots_of_stroke(tablet_document, line_id);
}
