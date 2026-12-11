// What the document command line tool (document_cli.ts) does to a document, apart from
// loading and saving it: show a piece, check the document, move pieces to another layer.

import { bones_changed_by_edit, set_bone_making } from "./bone_making_record";
import { Layer, Patch, PatchId, StrokeId, TabletDocument, VertexId, stroke_by_id } from "./document";
import { broken_references } from "./main_model_bone_part";
import { on_surface_stroke_samples, patch_by_id, resolve_patch_fill } from "./patch";
import { SelectionSnapshot, describe_selection } from "./selection_readout";

export type PieceKind = "patch" | "line" | "point";
export const PIECE_KINDS: readonly PieceKind[] = ["patch", "line", "point"];

const NOTHING_SELECTED: SelectionSnapshot = {
  stroke: null,
  selected_handle: null,
  extra_strokes: [],
  is_on_mirrored_side: false,
  vertex: null,
  extra_vertex: null,
  patch: null,
  extra_patch: null,
  hot: null,
};

function require_patch(tablet_document: TabletDocument, patch_id: PatchId): Patch {
  const patch = patch_by_id(tablet_document, patch_id);
  if (patch === null) throw new Error(`there is no patch ${patch_id}`);
  return patch;
}

function require_line(tablet_document: TabletDocument, stroke_id: StrokeId): void {
  if (!tablet_document.strokes.some((stroke) => stroke.id === stroke_id)) throw new Error(`there is no line ${stroke_id}`);
}

function require_point(tablet_document: TabletDocument, vertex_id: VertexId): void {
  if (!tablet_document.vertices.some((vertex) => vertex.id === vertex_id)) throw new Error(`there is no point ${vertex_id}`);
}

// "arm: line 3 4; skin: line 5": the patch's lines by layer.
function patch_lines_by_layer_text(tablet_document: TabletDocument, patch: Patch): string {
  const stroke_ids_by_layer = new Map<Layer, StrokeId[]>();
  for (const stroke_id of patch.strokes) {
    const layer = stroke_by_id(tablet_document, stroke_id).layer;
    const stroke_ids = stroke_ids_by_layer.get(layer);
    if (stroke_ids === undefined) stroke_ids_by_layer.set(layer, [stroke_id]);
    else stroke_ids.push(stroke_id);
  }
  return [...stroke_ids_by_layer].map(([layer, stroke_ids]) => `${layer}: line ${stroke_ids.join(" ")}`).join("; ");
}

// The page's own readout of the piece; for a patch, also of each of its lines (their layer,
// and the other patches they bound).
export function piece_text(tablet_document: TabletDocument, kind: PieceKind, id: number): string {
  if (kind === "line") {
    require_line(tablet_document, id);
    return describe_selection(tablet_document, { ...NOTHING_SELECTED, stroke: id });
  }
  if (kind === "point") {
    require_point(tablet_document, id);
    return describe_selection(tablet_document, { ...NOTHING_SELECTED, vertex: id });
  }
  const patch = require_patch(tablet_document, id);
  const patch_index = tablet_document.patches.indexOf(patch);
  const texts = [describe_selection(tablet_document, { ...NOTHING_SELECTED, patch: patch_index })];
  for (const stroke_id of patch.strokes) {
    require_line(tablet_document, stroke_id);
    texts.push(`  ${describe_selection(tablet_document, { ...NOTHING_SELECTED, stroke: stroke_id })}`);
  }
  return texts.join("\n");
}

// Everything broken in the document, one line each; empty = nothing.
export function document_problems(tablet_document: TabletDocument): string[] {
  const problems = [...broken_references(tablet_document)];
  // NOTE: the checks below look the patch's lines and points up, which fails on a missing one.
  if (problems.length > 0) {
    problems.push("(patch layers and fills are not checked until the problems above are fixed)");
    return problems;
  }
  for (const patch of tablet_document.patches) {
    const layers = new Set(patch.strokes.map((stroke_id) => stroke_by_id(tablet_document, stroke_id).layer));
    // A patch that stores its layer has a borrowed line, of another layer.
    if (layers.size > 1 && patch.layer === undefined) problems.push(`patch ${patch.id} has lines on more than one layer (${patch_lines_by_layer_text(tablet_document, patch)})`);
    if (resolve_patch_fill(patch, tablet_document) === null) problems.push(`patch ${patch.id} has no fill: its lines do not close into a surface`);
  }
  return problems;
}

// Puts the given lines, and every line of the given patches, on `layer`. Points have no
// layer of their own: they follow the lines ending on them. Returns the ids of the lines
// that changed layer. A patch left with lines on two layers is for document_problems to find.
// Of a patch that stores its layer, only the lines on that layer move: its borrowed line stays.
export function move_to_layer(tablet_document: TabletDocument, layer: Layer, patch_ids: PatchId[], stroke_ids: StrokeId[]): StrokeId[] {
  const all_stroke_ids = new Set<StrokeId>();
  for (const patch_id of patch_ids) {
    const patch = require_patch(tablet_document, patch_id);
    for (const stroke_id of patch.strokes) {
      if (patch.layer !== undefined && stroke_by_id(tablet_document, stroke_id).layer !== patch.layer) continue;
      all_stroke_ids.add(stroke_id);
    }
    if (patch.layer !== undefined) patch.layer = layer;
  }
  for (const stroke_id of stroke_ids) all_stroke_ids.add(stroke_id);

  const moved_stroke_ids: StrokeId[] = [];
  for (const stroke_id of all_stroke_ids) {
    require_line(tablet_document, stroke_id);
    const stroke = stroke_by_id(tablet_document, stroke_id);
    if (stroke.layer === layer) continue;
    stroke.layer = layer;
    moved_stroke_ids.push(stroke_id);
  }
  return moved_stroke_ids;
}

// As on the page: an edit of the main model marks every bone it touched "edited by hand".
export function mark_bones_edited(before: TabletDocument, after: TabletDocument): string[] {
  const bone_names = [...bones_changed_by_edit(before, after)];
  const now = new Date();
  for (const bone_name of bone_names) set_bone_making(after, bone_name, "edited by hand", now);
  return bone_names;
}

// The on-surface lines that the edit makes follow another shape: such a line lies on the
// nearest patch of its own layer, so moving it or the patches around it reshapes it.
export function reshaped_on_surface_lines(before: TabletDocument, after: TabletDocument): StrokeId[] {
  const reshaped: StrokeId[] = [];
  for (const stroke of after.strokes) {
    if (stroke.on_surface !== true) continue;
    const stroke_before = stroke_by_id(before, stroke.id);
    const samples_before = JSON.stringify(on_surface_stroke_samples(stroke_before, before));
    const samples_after = JSON.stringify(on_surface_stroke_samples(stroke, after));
    if (samples_before !== samples_after) reshaped.push(stroke.id);
  }
  return reshaped;
}
