// Merge patches across lines (plan-merge-patches-and-one-word-merge.md Q1, Q3, Q5 option A):
// each selected line that has a patch on both sides goes, and the two patches beside it
// become one. A ring of lines between two rows of patches is one selection: every pair
// across the ring merges, and the lengthwise lines stay. The lines can also be found from
// the two patches that are to become one (lines_between_patches).
//
// All or nothing: merge_patches_refusal_reason runs the whole merge on a copy of the
// document first, and refuses (in plain words, as stroke_merge_refusal_reason does) when any line
// cannot go or a merged patch would have no fill.
//
// Patches are grouped through the selected lines (union-find), so lines that chain patches
// together (A|B and B|C) make one patch of all three; whether that fills is the fill check's
// question, like any other merge. A merged patch is a new patch (new id) in the place of the
// first of its patches in the document: the surface pins of the old patches are dropped (the
// vertex freezes where it is, as when a patch is deleted), since their (u, v) belonged to
// the old surfaces.
//
// Mirroring: the document stores one side, the other is drawn as its mirror image, so a
// patch and its mirror image are one stored patch. A midline line of a mirrored document
// has its stored patch on one side and that patch's own mirror image on the other: there
// is no second patch to merge with, and it is refused as such.

import { Patch, PatchId, Stroke, StrokeId, TabletDocument, VertexId, add_patch, delete_stroke, drop_surface_pins_of_missing_patches, garbage_collect_vertices, patch_layer, pin_by_vertex, pins_on_stroke, store_patch_layer_unless_all_lines_are_on_it, stroke_by_id, stroke_control_points, vertex_is_on_midline } from "./document";
import { V3, v3_dot, v3_length, v3_normalize, v3_sub } from "./math";
import { Junction, chain_into_loop, resolve_patch_fill } from "./patch";
import { merge_adjacent_strokes } from "./stroke_merge";

export type PatchesMergedAcrossLines = {
  merged_patch_ids: PatchId[]; // one new patch per group, in document order
  merged_from: PatchId[][]; // the ids of the patches each new patch was made from
  removed_line_end_vertices: VertexId[]; // the end vertices of the removed lines, each once
  merged_lines: LinesMergedThroughPoint[]; // step 2's line merges (empty after step 1 alone)
};

function patches_listing_line(tablet_document: TabletDocument, line_id: StrokeId): Patch[] {
  return tablet_document.patches.filter((patch) => patch.strokes.includes(line_id));
}

function unique_line_ids(line_ids: readonly StrokeId[]): StrokeId[] {
  return [...new Set(line_ids)];
}

// The patches that become one, per group: every pair of patches beside a selected line is
// in one group. Each group in document order, the groups by their first patch. Only for
// lines that have exactly two patches (the refusal checks run first).
function patch_groups_across_lines(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): Patch[][] {
  const parent = new Map<Patch, Patch>();
  const root_of = (patch: Patch): Patch => {
    let root = patch;
    while (parent.has(root)) root = parent.get(root)!;
    return root;
  };
  const patches_in_groups = new Set<Patch>();
  for (const line_id of line_ids) {
    const [patch_a, patch_b] = patches_listing_line(tablet_document, line_id);
    patches_in_groups.add(patch_a);
    patches_in_groups.add(patch_b);
    const root_a = root_of(patch_a);
    const root_b = root_of(patch_b);
    if (root_a !== root_b) parent.set(root_b, root_a);
  }
  const groups = new Map<Patch, Patch[]>();
  for (const patch of tablet_document.patches) {
    if (!patches_in_groups.has(patch)) continue;
    const root = root_of(patch);
    const group = groups.get(root);
    if (group === undefined) groups.set(root, [patch]);
    else group.push(patch);
  }
  return [...groups.values()];
}

// The bone names the patches carry (Patch.converted_from_reference_bone), each once.
function bone_names_of_patches(patches: readonly Patch[]): string[] {
  const names: string[] = [];
  for (const patch of patches) {
    const name = patch.converted_from_reference_bone;
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names;
}

// The piece of a line a patch's loop runs along, with start.t < end.t. A patch whose loop
// does not close counts as using the whole line.
type LinePiece = { patch: Patch; start: Junction; end: Junction };

function line_piece_used_by_patch(tablet_document: TabletDocument, patch: Patch, line: Stroke): LinePiece {
  const loop = chain_into_loop(patch.strokes.map((id) => stroke_by_id(tablet_document, id)), tablet_document);
  const oriented = loop?.find((candidate) => candidate.stroke === line);
  if (oriented === undefined) {
    return { patch, start: { vertex: line.p0_vertex, t: 0 }, end: { vertex: line.p3_vertex, t: 1 } };
  }
  if (oriented.reversed) return { patch, start: oriented.end, end: oriented.start };
  return { patch, start: oriented.start, end: oriented.end };
}

// Why the patches of `group` cannot become one because of a line that two of them list and
// that is not selected, or null. Two patches that run along the same stretch of it would
// leave it inside the merged patch. Two that run along stretches end to end, meeting where
// a selected line ends, are fine: the merged patch runs along both. Stretches apart from
// each other are refused, since a loop runs along one piece of a line.
function unselected_shared_line_refusal_reason(tablet_document: TabletDocument, group: readonly Patch[], selected: ReadonlySet<StrokeId>): string | null {
  const selected_line_ends = new Set<VertexId>();
  for (const line_id of selected) {
    const line = stroke_by_id(tablet_document, line_id);
    selected_line_ends.add(line.p0_vertex);
    selected_line_ends.add(line.p3_vertex);
  }
  const line_ids = unique_line_ids(group.flatMap((patch) => patch.strokes));
  for (const line_id of line_ids) {
    if (selected.has(line_id)) continue;
    const patches = group.filter((patch) => patch.strokes.includes(line_id));
    if (patches.length < 2) continue;
    const line = stroke_by_id(tablet_document, line_id);
    const pieces = patches.map((patch) => line_piece_used_by_patch(tablet_document, patch, line));
    pieces.sort((a, b) => a.start.t - b.start.t);
    for (let i = 1; i < pieces.length; i++) {
      const before = pieces[i - 1];
      const after = pieces[i];
      const patch_ids = `patches ${before.patch.id} and ${after.patch.id}`;
      if (after.start.t < before.end.t) return `line ${line_id} also lies between ${patch_ids}, and is not selected`;
      const meet_at_selected_line = after.start.vertex === before.end.vertex && selected_line_ends.has(after.start.vertex);
      if (!meet_at_selected_line) return `${patch_ids} also lie along line ${line_id}, on pieces that do not meet at a selected line`;
    }
  }
  return null;
}

// Why these lines cannot go, from the document alone (no trial run), or null.
function selection_refusal_reason(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): string | null {
  if (line_ids.length === 0) return "no line selected";
  for (const line_id of line_ids) {
    const line = stroke_by_id(tablet_document, line_id);
    const patches = patches_listing_line(tablet_document, line_id);
    if (patches.length < 2) {
      if (tablet_document.is_mirrored_across_midline === true && line.midline === true) {
        return `line ${line_id} is on the midline: across it is the mirror image of its patch, not a patch of its own`;
      }
      return `line ${line_id} does not have a patch on both sides`;
    }
    if (patches.length > 2) return `line ${line_id} is a side of ${patches.length} patches, not of two`;
    // A point riding the line (a pin, e.g. where another line ends on its inside) would
    // lose what it hangs on.
    const pins = pins_on_stroke(tablet_document, line_id);
    if (pins.length > 0) {
      const pinned_vertex = pins[0].vertex;
      const line_of_point = tablet_document.strokes.find((stroke) => stroke.p0_vertex === pinned_vertex || stroke.p3_vertex === pinned_vertex);
      if (line_of_point !== undefined) return `a point of line ${line_of_point.id} sits on line ${line_id}, which would go`;
      return `point ${pinned_vertex} sits on line ${line_id}, which would go`;
    }
    // A patch belongs to one bone (Q3).
    const names = bone_names_of_patches(patches);
    if (names.length > 1) return `line ${line_id} lies between patches of two bones, ${names[0]} and ${names[1]}`;
  }
  const selected = new Set(line_ids);
  for (const group of patch_groups_across_lines(tablet_document, line_ids)) {
    // Through an unnamed patch, two named ones can still land in one group.
    const names = bone_names_of_patches(group);
    if (names.length > 1) return `the patches that would become one carry two bone names, ${names[0]} and ${names[1]}`;
    const shared_line_refusal = unselected_shared_line_refusal_reason(tablet_document, group, selected);
    if (shared_line_refusal !== null) return shared_line_refusal;
  }
  return null;
}

// Step 1 with no checks: each group of patches becomes one new patch, bounded by their
// lines without the selected ones, and the selected lines are deleted. The caller has
// checked merge_patches_refusal_reason (or runs this on a copy, as that does).
export function merge_patches_across_lines_unchecked(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): PatchesMergedAcrossLines {
  const lines = unique_line_ids(line_ids);
  const removed = new Set(lines);
  const removed_line_end_vertices: VertexId[] = [];
  for (const line_id of lines) {
    const line = stroke_by_id(tablet_document, line_id);
    for (const vertex of [line.p0_vertex, line.p3_vertex]) {
      if (!removed_line_end_vertices.includes(vertex)) removed_line_end_vertices.push(vertex);
    }
  }
  const merged_patch_ids: PatchId[] = [];
  const merged_from: PatchId[][] = [];
  for (const group of patch_groups_across_lines(tablet_document, lines)) {
    const strokes: StrokeId[] = [];
    for (const patch of group) {
      for (const stroke_id of patch.strokes) if (!removed.has(stroke_id) && !strokes.includes(stroke_id)) strokes.push(stroke_id);
    }
    const merged_id = add_patch(tablet_document, strokes);
    const merged = tablet_document.patches.pop()!; // add_patch appends: moved into the first patch's place below
    // The first patch's layer.
    store_patch_layer_unless_all_lines_are_on_it(merged, patch_layer(group[0], tablet_document), tablet_document);
    // Bone name: the one name of the group, or none (Q3; two names were refused).
    const names = bone_names_of_patches(group);
    if (names.length === 1) merged.converted_from_reference_bone = names[0];
    // Set to "no bone" (Patch.is_set_to_no_bone, the bone panel's "set bone") only if every
    // patch was: else the naming after bones at the end of the edit may name it from its lines.
    else if (group.every((patch) => patch.is_set_to_no_bone === true)) merged.is_set_to_no_bone = true;
    // The first patch's flat color, if it has one.
    const color = group[0].fill_color;
    if (color !== undefined) merged.fill_color = { ...color };
    // Not drawn on the mirrored side only if none of the patches was.
    if (group.every((patch) => patch.is_one_sided === true)) merged.is_one_sided = true;
    tablet_document.patches.splice(tablet_document.patches.indexOf(group[0]), 0, merged);
    tablet_document.patches = tablet_document.patches.filter((patch) => !group.includes(patch));
    merged_patch_ids.push(merged_id);
    merged_from.push(group.map((patch) => patch.id));
  }
  drop_surface_pins_of_missing_patches(tablet_document);
  // No patch lists these lines any more, so delete_stroke removes the line alone (its
  // knots go with it, and an end vertex no line uses any more).
  for (const line_id of lines) delete_stroke(tablet_document, line_id);
  // An end of a removed line that was pinned on another line (where a drawn line divided a
  // patch, plan-shape-over-patches.md Q16) and that no line ends at any more goes too: else
  // it would ride its host line as a stray point. A named point (a landmark) stays.
  const stray_pinned_ends = removed_line_end_vertices.filter((vertex) =>
    pin_by_vertex(tablet_document, vertex) !== null
    && !tablet_document.strokes.some((stroke) => stroke.p0_vertex === vertex || stroke.p3_vertex === vertex)
    && tablet_document.vertices.find((candidate) => candidate.id === vertex)?.name === undefined);
  if (stray_pinned_ends.length > 0) {
    tablet_document.vertex_pins = tablet_document.vertex_pins.filter((pin) => !stray_pinned_ends.includes(pin.vertex));
    garbage_collect_vertices(tablet_document);
  }
  return { merged_patch_ids, merged_from, removed_line_end_vertices, merged_lines: [] };
}

// Step 2 (Q2): where a removed line ended, two lines that are left and run on with a turn
// under this many degrees become one line (merge_adjacent_strokes), so the merged patch
// has fewer, longer sides. A sharper turn is a corner and stays a corner.
export const MAX_TURN_DEGREES_TO_MERGE_LINES = 30;

export type LinesMergedThroughPoint = { kept: StrokeId; removed: StrokeId; through_vertex: VertexId };

// The direction a stroke leaves `vertex` (one of its ends) in, world space: toward its
// nearer handle, or toward the next control point when that handle sits on the end.
function direction_leaving_end(tablet_document: TabletDocument, stroke: Stroke, vertex: VertexId): V3 | null {
  const { p0, p1, p2, p3 } = stroke_control_points(stroke, tablet_document);
  const [end, ...onward] = stroke.p0_vertex === vertex ? [p0, p1, p2, p3] : [p3, p2, p1, p0];
  for (const point of onward) {
    const direction = v3_sub(point, end);
    if (v3_length(direction) > 1e-9) return v3_normalize(direction);
  }
  return null;
}

// How far the line turns where `stroke_a` comes into `vertex` and `stroke_b` goes on, in
// degrees: 0 when it runs straight through, 90 at a right-angle corner.
export function turn_degrees_through_point(tablet_document: TabletDocument, stroke_a: Stroke, stroke_b: Stroke, vertex: VertexId): number | null {
  const leaving_a = direction_leaving_end(tablet_document, stroke_a, vertex);
  const leaving_b = direction_leaving_end(tablet_document, stroke_b, vertex);
  if (leaving_a === null || leaving_b === null) return null;
  const cosine = Math.max(-1, Math.min(1, -v3_dot(leaving_a, leaving_b)));
  return (Math.acos(cosine) * 180) / Math.PI;
}

// Merge the two lines through `vertex` (merge_adjacent_strokes) and let the point go: the
// merge leaves it pinned to the merged line, but no line ends there any more, and a point
// left riding the line would be one more thing in the way of later edits (and of this
// merge's own "a point sits on the line" refusal). A named point (a landmark) stays.
function merge_lines_through_point(tablet_document: TabletDocument, kept: StrokeId, removed: StrokeId, vertex: VertexId): boolean {
  if (merge_adjacent_strokes(tablet_document, kept, removed) === null) return false;
  tablet_document.vertex_pins = tablet_document.vertex_pins.filter((pin) => pin.vertex !== vertex);
  garbage_collect_vertices(tablet_document);
  return true;
}

// Step 2: at each of `vertices` (the ends of the removed lines) where exactly two lines are
// left and they turn by less than MAX_TURN_DEGREES_TO_MERGE_LINES, the two become one.
// Left alone: corners, points with a third line (or with one line, or a pinned point),
// two lines of two different bones, points on the midline of a mirrored document (the
// mirror images of the lines end there too) unless both lines are midline lines, and any
// line merge that would cost a patch its fill
// (checked right after each line merge; such a merge is undone by starting step 2 over from a copy
// taken at its start, without that point). Returns the line merges made.
//
// Starting over rather than trying each line merge on its own copy: a copy of the main model
// costs ~17 ms and a line merge ~25 ms, so one copy for the common case where none is skipped.
export function merge_lines_through_removed_line_ends(tablet_document: TabletDocument, vertices: readonly VertexId[]): LinesMergedThroughPoint[] {
  const document_before = structuredClone(tablet_document);
  const skipped = new Set<VertexId>();
  for (;;) {
    const attempt = merge_lines_through_points_until_a_fill_is_lost(tablet_document, vertices, skipped);
    if (attempt.costly_vertex === null) return attempt.merged;
    skipped.add(attempt.costly_vertex);
    copy_document_into(tablet_document, structuredClone(document_before));
  }
}

// Make `target` the same document as `source`, keeping `target` (and its arrays) the same
// objects, as undo does (history.ts restore_document_in_place): the sketchpad holds them.
function copy_document_into(target: TabletDocument, source: TabletDocument): void {
  const target_fields = target as unknown as Record<string, unknown>;
  const source_fields = source as unknown as Record<string, unknown>;
  for (const key of Object.keys(target_fields)) if (!(key in source_fields)) delete target_fields[key];
  for (const [key, value] of Object.entries(source_fields)) {
    const current = target_fields[key];
    if (Array.isArray(current) && Array.isArray(value)) {
      current.length = 0;
      for (const item of value) current.push(item);
    } else {
      target_fields[key] = value;
    }
  }
}

// One pass of step 2. Stops at the first line merge that cost a patch its fill and names its
// point (the document then has that merge done: the caller starts over).
function merge_lines_through_points_until_a_fill_is_lost(
  tablet_document: TabletDocument, vertices: readonly VertexId[], skipped: ReadonlySet<VertexId>,
): { merged: LinesMergedThroughPoint[]; costly_vertex: VertexId | null } {
  const merged: LinesMergedThroughPoint[] = [];
  for (const vertex of vertices) {
    if (skipped.has(vertex)) continue;
    if (!tablet_document.vertices.some((candidate) => candidate.id === vertex)) continue;
    if (pin_by_vertex(tablet_document, vertex) !== null) continue;
    // Counted afresh at each point: an earlier line merge here renamed or removed lines.
    const ending = tablet_document.strokes.filter((stroke) => stroke.p0_vertex === vertex || stroke.p3_vertex === vertex);
    if (ending.length !== 2) continue;
    if (ending.some((stroke) => stroke.p0_vertex === stroke.p3_vertex)) continue;
    // Two midline lines are their own mirror images, so nothing else ends at their point.
    const are_midline_lines = ending.every((stroke) => stroke.midline === true);
    if (tablet_document.is_mirrored_across_midline === true && vertex_is_on_midline(tablet_document, vertex) && !are_midline_lines) continue;
    if (ending[0].converted_from_reference_bone !== ending[1].converted_from_reference_bone) continue;
    const turn = turn_degrees_through_point(tablet_document, ending[0], ending[1], vertex);
    if (turn === null || turn >= MAX_TURN_DEGREES_TO_MERGE_LINES) continue;
    // The merged line keeps the first line's id, name and layer: a named line first, else the older.
    const [kept, removed] = [...ending].sort((a, b) => Number(b.name !== undefined) - Number(a.name !== undefined) || a.id - b.id);

    // No patch that fills now may lose its fill (e.g. a 2-sided patch with a corner here
    // would be left with one side). Only patches listing one of the two lines can change.
    const patches_that_fill = tablet_document.patches
      .filter((patch) => (patch.strokes.includes(kept.id) || patch.strokes.includes(removed.id)) && resolve_patch_fill(patch, tablet_document) !== null);
    // Set to "no bone" (Stroke.is_set_to_no_bone) if either was: both are unnamed then (the
    // names agree, and the flag never sits with a name), and the merged line must not be
    // named after bones at the end of the edit against that choice.
    const either_set_to_no_bone = kept.is_set_to_no_bone === true || removed.is_set_to_no_bone === true;
    if (!merge_lines_through_point(tablet_document, kept.id, removed.id, vertex)) continue;
    if (either_set_to_no_bone) stroke_by_id(tablet_document, kept.id).is_set_to_no_bone = true;
    const costs_a_fill = patches_that_fill.some((patch) => !tablet_document.patches.includes(patch) || resolve_patch_fill(patch, tablet_document) === null);
    if (costs_a_fill) return { merged, costly_vertex: vertex };
    merged.push({ kept: kept.id, removed: removed.id, through_vertex: vertex });
  }
  return { merged, costly_vertex: null };
}

// Steps 1 and 2 with no checks (the caller has checked merge_patches_refusal_reason, or
// runs this on a copy, as that does).
function merge_patches_and_lines_unchecked(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): PatchesMergedAcrossLines {
  const merged = merge_patches_across_lines_unchecked(tablet_document, line_ids);
  merged.merged_lines = merge_lines_through_removed_line_ends(tablet_document, merged.removed_line_end_vertices);
  return merged;
}

// Why "merge patches" refuses these lines, or null when it may run. The merge (steps 1
// and 2) runs on a copy of the document first: every merged patch must have a fill there,
// and every other patch that has a fill now must keep it. The fill is judged after step 2:
// two 4-sided patches across a line have 6 corners until the lines through the removed
// line's ends become one.
export function merge_patches_refusal_reason(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): string | null {
  return trial_merge(tablet_document, line_ids).refusal_reason;
}

// "merge patches": the merge, or null (and no change) when it is refused
// (merge_patches_refusal_reason). The trial copy becomes the document, so the merge is
// not done twice.
export function merge_patches_across_lines(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): PatchesMergedAcrossLines | null {
  const trial = trial_merge(tablet_document, line_ids);
  if (trial.refusal_reason !== null || trial.merged === null) return null;
  copy_document_into(tablet_document, trial.trial_document);
  return trial.merged;
}

// The lines that go when two patches become one: each line that both run along the same
// piece of. A line that they run along end to end (a long outline line) is not one: the
// merged patch runs along both pieces. Empty when the two do not touch along a line.
export function lines_between_patches(tablet_document: TabletDocument, patch_a: Patch, patch_b: Patch): StrokeId[] {
  return patch_a.strokes.filter((line_id) => {
    if (!patch_b.strokes.includes(line_id)) return false;
    const line = stroke_by_id(tablet_document, line_id);
    const piece_a = line_piece_used_by_patch(tablet_document, patch_a, line);
    const piece_b = line_piece_used_by_patch(tablet_document, patch_b, line);
    return piece_a.start.t < piece_b.end.t && piece_b.start.t < piece_a.end.t;
  });
}

// Why two patches cannot become one, or null when they may.
export function merge_two_patches_refusal_reason(tablet_document: TabletDocument, patch_a: Patch, patch_b: Patch): string | null {
  const lines = lines_between_patches(tablet_document, patch_a, patch_b);
  if (lines.length === 0) return "the two patches do not touch along a line";
  return merge_patches_refusal_reason(tablet_document, lines);
}

type TrialMerge = { refusal_reason: string | null; trial_document: TabletDocument; merged: PatchesMergedAcrossLines | null };

function trial_merge(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): TrialMerge {
  const lines = unique_line_ids(line_ids);
  const selection_refusal = selection_refusal_reason(tablet_document, lines);
  if (selection_refusal !== null) return { refusal_reason: selection_refusal, trial_document: tablet_document, merged: null };

  const trial_document = structuredClone(tablet_document);
  const refused = (refusal_reason: string): TrialMerge => ({ refusal_reason, trial_document, merged: null });
  const trial_patches = [...trial_document.patches];
  const has_fill = trial_patches.map((patch) => resolve_patch_fill(patch, trial_document) !== null);
  const lines_of_patch = trial_patches.map((patch) => patch.strokes.join(", "));
  const merged = merge_patches_and_lines_unchecked(trial_document, lines);
  for (let i = 0; i < merged.merged_patch_ids.length; i++) {
    const patch = trial_document.patches.find((candidate) => candidate.id === merged.merged_patch_ids[i])!;
    if (resolve_patch_fill(patch, trial_document) === null) {
      return refused(`the patch made from patches ${merged.merged_from[i].join(", ")} would have no fill (its border does not close into a loop with corners)`);
    }
  }
  for (let i = 0; i < trial_patches.length; i++) {
    if (!has_fill[i] || !trial_document.patches.includes(trial_patches[i])) continue;
    if (resolve_patch_fill(trial_patches[i], trial_document) === null) return refused(`the patch between lines ${lines_of_patch[i]} would lose its fill`);
  }
  return { refusal_reason: null, trial_document, merged };
}
