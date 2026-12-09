// Merge patches across lines (plan-merge-patches-and-one-word-merge.md Q1, Q3, Q5 option A):
// each selected line that has a patch on both sides goes, and the two patches beside it
// become one. A ring of lines between two rows of patches is one selection: every pair
// across the ring merges, and the lengthwise lines stay.
//
// All or nothing: merge_patches_refusal_reason runs the whole merge on a copy of the
// document first, and refuses (in plain words, as join_refusal_reason does) when any line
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

import { Patch, PatchId, StrokeId, TabletDocument, VertexId, add_patch, delete_stroke, drop_surface_pins_of_missing_patches, pins_on_stroke, stroke_by_id } from "./document";
import { resolve_patch_fill } from "./patch";

export type PatchesMergedAcrossLines = {
  merged_patch_ids: PatchId[]; // one new patch per group, in document order
  merged_from: PatchId[][]; // the ids of the patches each new patch was made from
  removed_line_end_vertices: VertexId[]; // the end vertices of the removed lines, each once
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
    // A line two patches of the group share stays inside the merged patch unless it goes too.
    for (const patch of group) {
      for (const stroke_id of patch.strokes) {
        if (selected.has(stroke_id)) continue;
        const other = group.find((other_patch) => other_patch !== patch && other_patch.strokes.includes(stroke_id));
        if (other !== undefined) return `line ${stroke_id} also lies between patches ${patch.id} and ${other.id}, and is not selected`;
      }
    }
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
    // Bone name: the one name of the group, or none (Q3; two names were refused).
    const names = bone_names_of_patches(group);
    if (names.length === 1) merged.converted_from_reference_bone = names[0];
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
  return { merged_patch_ids, merged_from, removed_line_end_vertices };
}

// Why "merge patches" refuses these lines, or null when it may run. The merge runs on a
// copy of the document first: every merged patch must have a fill there, and every other
// patch that has a fill now must keep it.
export function merge_patches_refusal_reason(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): string | null {
  const lines = unique_line_ids(line_ids);
  const selection_refusal = selection_refusal_reason(tablet_document, lines);
  if (selection_refusal !== null) return selection_refusal;

  const trial_document = structuredClone(tablet_document);
  const trial_patches = [...trial_document.patches];
  const has_fill = trial_patches.map((patch) => resolve_patch_fill(patch, trial_document) !== null);
  const lines_of_patch = trial_patches.map((patch) => patch.strokes.join(", "));
  const merged = merge_patches_across_lines_unchecked(trial_document, lines);
  for (let i = 0; i < merged.merged_patch_ids.length; i++) {
    const patch = trial_document.patches.find((candidate) => candidate.id === merged.merged_patch_ids[i])!;
    if (resolve_patch_fill(patch, trial_document) === null) {
      return `the patch made from patches ${merged.merged_from[i].join(", ")} would have no fill (a patch fills only with 2, 3 or 4 sides)`;
    }
  }
  for (let i = 0; i < trial_patches.length; i++) {
    if (!has_fill[i] || !trial_document.patches.includes(trial_patches[i])) continue;
    if (resolve_patch_fill(trial_patches[i], trial_document) === null) return `the patch between lines ${lines_of_patch[i]} would lose its fill`;
  }
  return null;
}

// "merge patches": the merge, or null (and no change) when it is refused
// (merge_patches_refusal_reason).
export function merge_patches_across_lines(tablet_document: TabletDocument, line_ids: readonly StrokeId[]): PatchesMergedAcrossLines | null {
  if (merge_patches_refusal_reason(tablet_document, line_ids) !== null) return null;
  return merge_patches_across_lines_unchecked(tablet_document, line_ids);
}
