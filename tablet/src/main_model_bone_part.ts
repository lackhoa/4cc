// One bone's part of the main model (plan-put-a-bone-drawing-into-the-main-model.md Q7): the
// one-bone page (test_bone_shape_cuts_page.ts) is a window onto the main model, so the server
// (vite.config.ts) takes a bone's part out of the main model's file to send it, and puts the
// page's part back in its place on every save.
//
// A bone's part is what carries its name (Stroke.converted_from_reference_bone, e.g.
// `Femur.l`): its strokes, its patches whose strokes are all its own, the vertices its strokes
// end on, and the smooth knots, vertex pins and surface pins between those. The part is a
// whole TabletDocument holding only that, under the main model's own ids, with the main
// model's three counters, so a line the page draws gets an id no item of the main model has.
//
// Ids: the part keeps the main model's ids both ways, so taking a bone out and putting it back
// changes nothing, and a save that moved one vertex changes one vertex in the file. The
// server refuses a put whose part is not the one the page was given (its revision covers the
// counters too), so a new id of the page cannot have been taken meanwhile by another save.
// replace_bone_part_of_main_model still refuses an id held by anything outside the bone,
// as a last check.
//
// Pure data: only type imports, so vite.config.ts can import this file without pulling in the
// browser's modules.

import type { Patch, Stroke, TabletDocument, Vertex, VertexPin, VertexSurfacePin, SmoothKnot } from "./document";

// The main model: the one whole-body drawing (plan Q3), fixed here.
export const MAIN_MODEL_DOCUMENT_NAME = "skull-zanatomy";

// The ids and pieces of one bone's part in a document.
type BonePartIds = {
  stroke_ids: Set<number>;
  patch_ids: Set<number>;
  vertex_ids: Set<number>;
};

function bone_part_ids(tablet_document: TabletDocument, bone_name: string): BonePartIds {
  const stroke_ids = new Set<number>();
  const vertex_ids = new Set<number>();
  for (const stroke of tablet_document.strokes) {
    if (stroke.converted_from_reference_bone !== bone_name) continue;
    stroke_ids.add(stroke.id);
    vertex_ids.add(stroke.p0_vertex);
    vertex_ids.add(stroke.p3_vertex);
  }
  const patch_ids = new Set<number>();
  for (const patch of tablet_document.patches) {
    if (patch.converted_from_reference_bone !== bone_name) continue;
    if (!patch.strokes.every((stroke_id) => stroke_ids.has(stroke_id))) continue;
    patch_ids.add(patch.id);
  }
  return { stroke_ids, patch_ids, vertex_ids };
}

function knot_is_in_part(knot: SmoothKnot, ids: BonePartIds): boolean {
  return ids.stroke_ids.has(knot.stroke_a) && ids.stroke_ids.has(knot.stroke_b) && ids.vertex_ids.has(knot.vertex);
}

function vertex_pin_is_in_part(pin: VertexPin, ids: BonePartIds): boolean {
  return ids.stroke_ids.has(pin.host_stroke) && ids.vertex_ids.has(pin.vertex);
}

function surface_pin_is_in_part(pin: VertexSurfacePin, ids: BonePartIds): boolean {
  return ids.patch_ids.has(pin.patch) && ids.vertex_ids.has(pin.vertex);
}

// A deep copy, so the part shares no object with the main model.
function copy_of<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// The bone's part of `main_model` (see the top of the file), in the main model's order. Not
// mirrored (no is_mirrored_across_midline): the one-bone page shows the bone once. No spheres,
// no animations. Empty lists when the main model has nothing for the bone.
export function bone_part_of_main_model(main_model: TabletDocument, bone_name: string): TabletDocument {
  const ids = bone_part_ids(main_model, bone_name);
  return copy_of({
    next_vertex_id: main_model.next_vertex_id,
    next_stroke_id: main_model.next_stroke_id,
    next_patch_id: main_model.next_patch_id,
    bones: main_model.bones,
    vertices: main_model.vertices.filter((vertex) => ids.vertex_ids.has(vertex.id)),
    vertex_pins: main_model.vertex_pins.filter((pin) => vertex_pin_is_in_part(pin, ids)),
    vertex_surface_pins: main_model.vertex_surface_pins.filter((pin) => surface_pin_is_in_part(pin, ids)),
    smooth_knots: main_model.smooth_knots.filter((knot) => knot_is_in_part(knot, ids)),
    strokes: main_model.strokes.filter((stroke) => ids.stroke_ids.has(stroke.id)),
    patches: main_model.patches.filter((patch) => ids.patch_ids.has(patch.id)),
    spheres: [],
    animations: [],
  });
}

// A put the main model cannot take; `message` says why in plain words, for the page.
export class BonePartRefused extends Error {}

// What a put left out of the page's part, one line each, for the server's log: what the part
// cannot hold (spheres, animations, a vertex no stroke ends on, a pin or knot on a piece not in
// the part). Empty for a part as bone_part_of_main_model gives it.
export type BonePartPutReport = { left_out: string[] };

// The page's part trimmed to what a part holds (see the top of the file), every stroke and
// patch carrying `bone_name`.
function part_as_put(page_part: TabletDocument, bone_name: string, left_out: string[]): TabletDocument {
  const part = copy_of(page_part);
  const stroke_ids = new Set(part.strokes.map((stroke) => stroke.id));
  const vertex_ids = new Set<number>();
  for (const stroke of part.strokes) {
    vertex_ids.add(stroke.p0_vertex);
    vertex_ids.add(stroke.p3_vertex);
    stroke.converted_from_reference_bone = bone_name;
    if (stroke.closes_onto_stroke !== undefined && !stroke_ids.has(stroke.closes_onto_stroke)) {
      left_out.push(`stroke ${stroke.id}: closes_onto_stroke ${stroke.closes_onto_stroke}, not in the part`);
      delete stroke.closes_onto_stroke;
    }
  }
  const patches = part.patches.filter((patch) => {
    const is_whole = patch.strokes.every((stroke_id) => stroke_ids.has(stroke_id));
    if (!is_whole) left_out.push(`patch ${patch.id}: a stroke not in the part`);
    return is_whole;
  });
  for (const patch of patches) patch.converted_from_reference_bone = bone_name;
  const patch_ids = new Set(patches.map((patch) => patch.id));
  const ids: BonePartIds = { stroke_ids, patch_ids, vertex_ids };
  const vertices = part.vertices.filter((vertex) => vertex_ids.has(vertex.id));
  if (vertices.length < part.vertices.length) left_out.push(`${part.vertices.length - vertices.length} vertex(es) no stroke ends on`);
  for (const vertex_id of vertex_ids) {
    if (!vertices.some((vertex) => vertex.id === vertex_id)) throw new BonePartRefused(`the part has a stroke ending on vertex ${vertex_id}, which it does not hold`);
  }
  const keep_in_part = <T>(items: T[], is_in_part: (item: T, ids: BonePartIds) => boolean, kind: string): T[] => {
    const kept = items.filter((item) => is_in_part(item, ids));
    if (kept.length < items.length) left_out.push(`${items.length - kept.length} ${kind} on a piece not in the part`);
    return kept;
  };
  if (part.spheres.length > 0) left_out.push(`${part.spheres.length} sphere(s)`);
  if (part.animations.length > 0) left_out.push(`${part.animations.length} animation(s)`);
  return {
    next_vertex_id: part.next_vertex_id,
    next_stroke_id: part.next_stroke_id,
    next_patch_id: part.next_patch_id,
    bones: part.bones,
    vertices,
    vertex_pins: keep_in_part(part.vertex_pins, vertex_pin_is_in_part, "vertex pin(s)"),
    vertex_surface_pins: keep_in_part(part.vertex_surface_pins, surface_pin_is_in_part, "surface pin(s)"),
    smooth_knots: keep_in_part(part.smooth_knots, knot_is_in_part, "smooth knot(s)"),
    strokes: part.strokes,
    patches,
    spheres: [],
    animations: [],
  };
}

// `items` with the old part's items replaced by `new_items`, in place: an old item the new part
// still has (same key) is replaced where it stands, an old item it lacks goes, and a new item
// goes right after the last of the old part's items (at the end when the old part had none in
// this list). So putting back the part as it was taken out gives the same list, and a changed
// item changes only its own place.
function list_with_part_replaced<T>(items: T[], is_old: (item: T) => boolean, new_items: T[], key_of: (item: T) => string): T[] {
  const new_item_by_key = new Map(new_items.map((item) => [key_of(item), item]));
  const placed_keys = new Set<string>();
  const result: T[] = [];
  let index_after_last_old = -1;
  for (const item of items) {
    if (!is_old(item)) {
      result.push(item);
      continue;
    }
    const key = key_of(item);
    const new_item = new_item_by_key.get(key);
    if (new_item !== undefined && !placed_keys.has(key)) {
      result.push(new_item);
      placed_keys.add(key);
    }
    index_after_last_old = result.length;
  }
  const unplaced = new_items.filter((item) => !placed_keys.has(key_of(item)));
  if (index_after_last_old === -1) index_after_last_old = result.length;
  result.splice(index_after_last_old, 0, ...unplaced);
  return result;
}

// Every reference in `tablet_document` that names something it does not hold, one line each.
function broken_references(tablet_document: TabletDocument): Set<string> {
  const vertex_ids = new Set(tablet_document.vertices.map((vertex) => vertex.id));
  const stroke_ids = new Set(tablet_document.strokes.map((stroke) => stroke.id));
  const patch_ids = new Set(tablet_document.patches.map((patch) => patch.id));
  const broken = new Set<string>();
  for (const stroke of tablet_document.strokes) {
    if (!vertex_ids.has(stroke.p0_vertex) || !vertex_ids.has(stroke.p3_vertex)) broken.add(`line ${stroke.id} ends on a point that is gone`);
    if (stroke.closes_onto_stroke !== undefined && !stroke_ids.has(stroke.closes_onto_stroke)) broken.add(`line ${stroke.id} closes onto line ${stroke.closes_onto_stroke}, which is gone`);
  }
  for (const patch of tablet_document.patches) {
    if (!patch.strokes.every((stroke_id) => stroke_ids.has(stroke_id))) broken.add(`patch ${patch.id} has a line that is gone`);
  }
  for (const pin of tablet_document.vertex_pins) {
    if (!vertex_ids.has(pin.vertex) || !stroke_ids.has(pin.host_stroke)) broken.add(`the pin of point ${pin.vertex} on line ${pin.host_stroke} names something gone`);
  }
  for (const pin of tablet_document.vertex_surface_pins) {
    if (!vertex_ids.has(pin.vertex) || !patch_ids.has(pin.patch)) broken.add(`the surface pin of point ${pin.vertex} on patch ${pin.patch} names something gone`);
  }
  for (const knot of tablet_document.smooth_knots) {
    if (!vertex_ids.has(knot.vertex) || !stroke_ids.has(knot.stroke_a) || !stroke_ids.has(knot.stroke_b)) broken.add(`the smooth join at point ${knot.vertex} names something gone`);
  }
  for (const sphere of tablet_document.spheres) {
    if (!vertex_ids.has(sphere.center_vertex)) broken.add(`sphere ${sphere.id} is centred on a point that is gone`);
  }
  return broken;
}

// Replaces the bone's part of `main_model` (bone_part_of_main_model) by `page_part`, in place,
// keeping the ids `page_part` has. Every stroke and patch put in carries `bone_name`, so a line
// drawn on the one-bone page belongs to the bone. The counters become the larger of the main
// model's and the part's (and above every id put in).
// Throws BonePartRefused, with `main_model` unchanged, when an id of the part is held by
// something outside the bone, or when something outside the bone (a line, a patch, a pin, a
// smooth join, a sphere) would be left naming a piece the part no longer has.
export function replace_bone_part_of_main_model(main_model: TabletDocument, bone_name: string, page_part: TabletDocument): BonePartPutReport {
  const left_out: string[] = [];
  const part = part_as_put(page_part, bone_name, left_out);
  const old = bone_part_ids(main_model, bone_name);

  const taken_by_other = (kind: string, old_ids: Set<number>, main_model_items: { id: number }[], part_items: { id: number }[]): void => {
    const outside_ids = new Set(main_model_items.map((item) => item.id).filter((id) => !old_ids.has(id)));
    const clash = part_items.find((item) => outside_ids.has(item.id));
    if (clash !== undefined) throw new BonePartRefused(`${kind} id ${clash.id} of ${bone_name} is already used outside it in the main model`);
  };
  taken_by_other("vertex", old.vertex_ids, main_model.vertices, part.vertices);
  taken_by_other("line", old.stroke_ids, main_model.strokes, part.strokes);
  taken_by_other("patch", old.patch_ids, main_model.patches, part.patches);

  const by_id = (item: { id: number }): string => `${item.id}`;
  const result: TabletDocument = {
    ...main_model,
    vertices: list_with_part_replaced<Vertex>(main_model.vertices, (vertex) => old.vertex_ids.has(vertex.id), part.vertices, by_id),
    vertex_pins: list_with_part_replaced<VertexPin>(main_model.vertex_pins, (pin) => vertex_pin_is_in_part(pin, old), part.vertex_pins, (pin) => `${pin.vertex}`),
    vertex_surface_pins: list_with_part_replaced<VertexSurfacePin>(main_model.vertex_surface_pins, (pin) => surface_pin_is_in_part(pin, old), part.vertex_surface_pins, (pin) => `${pin.vertex}`),
    smooth_knots: list_with_part_replaced<SmoothKnot>(main_model.smooth_knots, (knot) => knot_is_in_part(knot, old), part.smooth_knots, (knot) => `${knot.vertex} ${knot.stroke_a} ${knot.stroke_b}`),
    strokes: list_with_part_replaced<Stroke>(main_model.strokes, (stroke) => old.stroke_ids.has(stroke.id), part.strokes, by_id),
    patches: list_with_part_replaced<Patch>(main_model.patches, (patch) => old.patch_ids.has(patch.id), part.patches, by_id),
  };

  // A vertex of the old part that a line outside the bone also ends on is in `old`: when the
  // new part drops it, that line breaks, and the put is refused here.
  const broken_before = broken_references(main_model);
  const newly_broken = [...broken_references(result)].filter((line) => !broken_before.has(line));
  if (newly_broken.length > 0) throw new BonePartRefused(`saving ${bone_name} would break the main model outside it: ${newly_broken.join("; ")}`);

  const largest_id_after = (items: { id: number }[]): number => items.reduce((largest, item) => Math.max(largest, item.id + 1), 0);
  result.next_vertex_id = Math.max(main_model.next_vertex_id, part.next_vertex_id, largest_id_after(result.vertices));
  result.next_stroke_id = Math.max(main_model.next_stroke_id, part.next_stroke_id, largest_id_after(result.strokes));
  result.next_patch_id = Math.max(main_model.next_patch_id, part.next_patch_id, largest_id_after(result.patches));
  Object.assign(main_model, result);
  return { left_out };
}
