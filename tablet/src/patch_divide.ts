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

import { Patch, PatchId, StrokeId, TabletDocument, VertexId, add_patch, drop_surface_pins_of_missing_patches, patch_layer, pin_by_vertex, store_patch_layer_unless_all_lines_are_on_it, stroke_by_id, vertex_position } from "./document";
import { OrientedStroke, chain_into_loop, cut_loop_into_sides, patch_surface_grid, resolve_patch_fill } from "./patch";
import { V3, v3_length, v3_lerp, v3_sub } from "./math";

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

export type PatchDivide = { patch: Patch; pieces: [StrokeId[], StrokeId[]] };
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
    if (sides.length >= 5) return { reason: `a piece would have ${sides.length} sides; patches with five or more sides have no surface yet` };
    if (sides.length < 3) return { reason: "the line runs along one side of the patch" };
    const stroke_ids = [...new Set(piece_loop.map((piece) => piece.stroke.id))];
    // The app finds a patch's loop again from its lines alone: it must find this one.
    const found = chain_into_loop(stroke_ids.map((id) => stroke_by_id(tablet_document, id)), tablet_document);
    if (found === null || loop_key(found) !== loop_key(piece_loop)) return { reason: "a piece's border would be read differently from its lines" };
    if (resolve_patch_fill({ id: -1, strokes: stroke_ids }, tablet_document) === null) return { reason: "a piece would get no surface" };
    pieces.push(stroke_ids);
  }
  return { patch, pieces: [pieces[0], pieces[1]] };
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
      if (!result.reason.startsWith("an end of the line")) refusal ??= result;
      continue;
    }
    const distance = distance_to_surface(tablet_document, patch, middle);
    if (best === null || distance < best.distance) best = { divide: result, distance };
  }
  return best?.divide ?? refusal;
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
export function apply_patch_divide(tablet_document: TabletDocument, divide: PatchDivide): [PatchId, PatchId] {
  const old = divide.patch;
  const layer = patch_layer(old, tablet_document);
  const ids: PatchId[] = [];
  const made: Patch[] = [];
  for (const stroke_ids of divide.pieces) {
    ids.push(add_patch(tablet_document, stroke_ids));
    const piece = tablet_document.patches.pop()!; // add_patch appends: moved into the old patch's place below
    store_patch_layer_unless_all_lines_are_on_it(piece, layer, tablet_document);
    if (old.fill_color !== undefined) piece.fill_color = { ...old.fill_color };
    if (old.is_one_sided === true) piece.is_one_sided = true;
    if (old.converted_from_reference_bone !== undefined) piece.converted_from_reference_bone = old.converted_from_reference_bone;
    if (old.is_set_to_no_bone === true) piece.is_set_to_no_bone = true;
    made.push(piece);
  }
  const position = tablet_document.patches.indexOf(old);
  tablet_document.patches.splice(position, 1, ...made);
  drop_surface_pins_of_missing_patches(tablet_document);
  return [ids[0], ids[1]];
}
