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
// replace_bone_part_of_main_model still refuses a line or patch id held by anything outside
// the bone, as a last check. A vertex can be shared: where two bones meet, one vertex is a
// point of both (bone_names_by_point), and each bone's part holds it.
//
// On the main model's own page (the sketchpad on `skull-zanatomy`), a new line that starts or
// ends on a point of a bone is named after that bone, and a new patch whose lines are all of
// one bone after that bone (name_lines_of_edit_after_bones), so what is drawn there onto a
// bone shows on that bone's page.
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

// Vertex id -> the names of the bones the vertex is a point of (bone_names_by_point).
export type BoneNamesByPoint = Map<number, string[]>;

// Records that `stroke`, carrying `bone_name`, makes its two end vertices points of that bone.
function add_bone_points_of_stroke(names_by_point: BoneNamesByPoint, stroke: Stroke, bone_name: string): void {
  for (const vertex_id of [stroke.p0_vertex, stroke.p3_vertex]) {
    const names = names_by_point.get(vertex_id);
    if (names === undefined) names_by_point.set(vertex_id, [bone_name]);
    else if (!names.includes(bone_name)) names.push(bone_name);
  }
}

// The points of the bones, the one definition (bone_part_ids and the naming of new lines both
// read it): a vertex is a point of a bone when a stroke carrying the bone's name ends on it.
// A vertex where two bones meet is a point of both. Each vertex's names are in the order the
// first stroke of each bone ending there stands in the document.
export function bone_names_by_point(tablet_document: TabletDocument): BoneNamesByPoint {
  const names_by_point: BoneNamesByPoint = new Map();
  for (const stroke of tablet_document.strokes) {
    if (stroke.converted_from_reference_bone === undefined) continue;
    add_bone_points_of_stroke(names_by_point, stroke, stroke.converted_from_reference_bone);
  }
  return names_by_point;
}

function bone_part_ids(tablet_document: TabletDocument, bone_name: string): BonePartIds {
  const stroke_ids = new Set<number>();
  for (const stroke of tablet_document.strokes) {
    if (stroke.converted_from_reference_bone === bone_name) stroke_ids.add(stroke.id);
  }
  const vertex_ids = new Set<number>();
  for (const [vertex_id, names] of bone_names_by_point(tablet_document)) {
    if (names.includes(bone_name)) vertex_ids.add(vertex_id);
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

// The bone a line from `p0_vertex` to `p3_vertex` is named after, from the bone points
// `names_by_point`, or undefined when neither end is a point of a bone. The start decides: a
// line from a femur point to a tibia point is a femur line. When the start is a point of
// several bones (where two bones meet), the one the end is also a point of, if exactly one is;
// else the first of the start's bones in document order (bone_names_by_point), so the choice
// does not depend on anything but the document. Only the end on a bone: the end's first bone.
function bone_of_line(names_by_point: BoneNamesByPoint, p0_vertex: number, p3_vertex: number): string | undefined {
  const start_names = names_by_point.get(p0_vertex) ?? [];
  const end_names = names_by_point.get(p3_vertex) ?? [];
  if (start_names.length > 0) {
    const shared = start_names.filter((name) => end_names.includes(name));
    return shared.length === 1 ? shared[0] : start_names[0];
  }
  return end_names[0];
}

// What name_lines_of_edit_after_bones named, by id.
export type NamedAfterBones = { stroke_ids: number[]; patch_ids: number[] };

// Names the lines and patches one edit of the main model made or brought onto a bone after
// that bone, in place, so a line drawn on the main model's page from a femur point shows on the
// femur's page. `before_edit` is the document as it was before the edit (the history step's
// start), `after_edit` the document now; the sketchpad calls this as the edit's history step
// ends, so the names are in the step's snapshot and undo and redo carry them.
// An unnamed line is named (bone_of_line) when it is new in this edit, or when it was there,
// did not start or end on a bone point before the edit, and this edit moved one of its ends
// onto one (its end vertex was merged into a bone point, or a line merge gave it a new end). A line
// whose ends this edit did not change is left alone, even when a named line now ends on the
// same vertex (a femur line's end merged into a point of an unnamed line names nothing: the
// unnamed line did not move). An unnamed line that already touched a bone point before the
// edit is left alone too: this names what an edit does, it never renames what was there when
// the page opened. Chains: a new line from the far end of a new line named in this same edit is named
// too, since that end became a bone point; lines that were there are judged only against the
// bone points before this edit's naming, so naming never spreads through old lines.
// A patch, new or one whose lines were not all of one bone before the edit, is named after the
// bone when all its lines now carry that one name. A patch of mixed or unnamed lines stays
// unnamed. A name already on a line or patch is never changed, and a line or patch set to "no
// bone" (is_set_to_no_bone, the bone panel's "set bone") is never named.
// Lines on layer copies (copy_layer_strokes) start on fresh vertices, so they are never on a
// bone point and stay unnamed, as do duplicates (duplicate_strokes).
export function name_lines_of_edit_after_bones(after_edit: TabletDocument, before_edit: TabletDocument): NamedAfterBones {
  const named: NamedAfterBones = { stroke_ids: [], patch_ids: [] };
  const points_before = bone_names_by_point(before_edit);
  const stroke_before_by_id = new Map(before_edit.strokes.map((stroke) => [stroke.id, stroke]));
  const touched_bone_before = (stroke: Stroke): boolean => points_before.has(stroke.p0_vertex) || points_before.has(stroke.p3_vertex);

  // Bone points now, before this naming: a point merge or line merge may have moved named lines' ends.
  const points = bone_names_by_point(after_edit);
  const name_line = (stroke: Stroke, bone_name: string): void => {
    stroke.converted_from_reference_bone = bone_name;
    add_bone_points_of_stroke(points, stroke, bone_name);
    named.stroke_ids.push(stroke.id);
  };

  // Lines that were there: once, against the bone points before this naming.
  const old_lines_to_name: [Stroke, string][] = [];
  for (const stroke of after_edit.strokes) {
    if (stroke.converted_from_reference_bone !== undefined || stroke.is_set_to_no_bone === true) continue;
    const stroke_before = stroke_before_by_id.get(stroke.id);
    if (stroke_before === undefined || touched_bone_before(stroke_before)) continue;
    if (stroke_before.p0_vertex === stroke.p0_vertex && stroke_before.p3_vertex === stroke.p3_vertex) continue;
    const bone_name = bone_of_line(points, stroke.p0_vertex, stroke.p3_vertex);
    if (bone_name !== undefined) old_lines_to_name.push([stroke, bone_name]);
  }
  for (const [stroke, bone_name] of old_lines_to_name) name_line(stroke, bone_name);

  // New lines: until nothing changes, so a chain of new lines from a bone point is named
  // through. In document order each round, so the result does not depend on anything else.
  const new_unnamed = after_edit.strokes.filter((stroke) => !stroke_before_by_id.has(stroke.id) && stroke.converted_from_reference_bone === undefined && stroke.is_set_to_no_bone !== true);
  let named_one = true;
  while (named_one) {
    named_one = false;
    for (const stroke of new_unnamed) {
      if (stroke.converted_from_reference_bone !== undefined) continue;
      const bone_name = bone_of_line(points, stroke.p0_vertex, stroke.p3_vertex);
      if (bone_name === undefined) continue;
      name_line(stroke, bone_name);
      named_one = true;
    }
  }

  const stroke_by_id = new Map(after_edit.strokes.map((stroke) => [stroke.id, stroke]));
  const one_bone_of = (patch: Patch, stroke_name_of: (stroke_id: number) => string | undefined): string | undefined => {
    const names = new Set(patch.strokes.map(stroke_name_of));
    const [only_name] = names;
    return names.size === 1 ? only_name : undefined;
  };
  const patch_before_by_id = new Map(before_edit.patches.map((patch) => [patch.id, patch]));
  for (const patch of after_edit.patches) {
    if (patch.converted_from_reference_bone !== undefined || patch.is_set_to_no_bone === true) continue;
    const patch_before = patch_before_by_id.get(patch.id);
    if (patch_before !== undefined && one_bone_of(patch_before, (stroke_id) => stroke_before_by_id.get(stroke_id)?.converted_from_reference_bone) !== undefined) continue;
    const bone_name = one_bone_of(patch, (stroke_id) => stroke_by_id.get(stroke_id)?.converted_from_reference_bone);
    if (bone_name === undefined) continue;
    patch.converted_from_reference_bone = bone_name;
    named.patch_ids.push(patch.id);
  }
  return named;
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
export function broken_references(tablet_document: TabletDocument): Set<string> {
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

// The vertices that something outside the bone's part `ids` uses: a line not in the part ends on
// it (a line of another bone, or an unnamed one), or a pin, surface pin or smooth join not in
// the part names it, or a sphere is centred on it.
function vertex_ids_used_outside_part(tablet_document: TabletDocument, ids: BonePartIds): Set<number> {
  const used = new Set<number>();
  for (const stroke of tablet_document.strokes) {
    if (ids.stroke_ids.has(stroke.id)) continue;
    used.add(stroke.p0_vertex);
    used.add(stroke.p3_vertex);
  }
  for (const pin of tablet_document.vertex_pins) if (!vertex_pin_is_in_part(pin, ids)) used.add(pin.vertex);
  for (const pin of tablet_document.vertex_surface_pins) if (!surface_pin_is_in_part(pin, ids)) used.add(pin.vertex);
  for (const knot of tablet_document.smooth_knots) if (!knot_is_in_part(knot, ids)) used.add(knot.vertex);
  for (const sphere of tablet_document.spheres) used.add(sphere.center_vertex);
  return used;
}

// Replaces the bone's part of `main_model` (bone_part_of_main_model) by `page_part`, in place,
// keeping the ids `page_part` has. Every stroke and patch put in carries `bone_name`, so a line
// drawn on the one-bone page belongs to the bone. The counters become the larger of the main
// model's and the part's (and above every id put in).
// Vertices: a vertex of the old part that the part holds is replaced by the part's, where it
// stands, also when it is shared with something outside the bone (a point where the femur meets
// the tibia moved on the femur page moves in the main model). A vertex the part holds that the
// main model has but not in the old part keeps the main model's copy (the page's may be stale;
// noted in `left_out` when the two differ). A vertex of the old part that the part no longer holds
// goes, unless something outside the bone still uses it (vertex_ids_used_outside_part): then it
// stays as it is (the femur page deleted its line ending on a tibia point; the tibia keeps it).
// Throws BonePartRefused, with `main_model` unchanged, when a line or patch id of the part is
// held by something outside the bone, or when something outside the bone (a line, a patch, a
// pin, a smooth join, a sphere) would be left naming a piece the part no longer has.
export function replace_bone_part_of_main_model(main_model: TabletDocument, bone_name: string, page_part: TabletDocument): BonePartPutReport {
  const left_out: string[] = [];
  const part = part_as_put(page_part, bone_name, left_out);
  const old = bone_part_ids(main_model, bone_name);

  const taken_by_other = (kind: string, old_ids: Set<number>, main_model_items: { id: number }[], part_items: { id: number }[]): void => {
    const outside_ids = new Set(main_model_items.map((item) => item.id).filter((id) => !old_ids.has(id)));
    const clash = part_items.find((item) => outside_ids.has(item.id));
    if (clash !== undefined) throw new BonePartRefused(`${kind} id ${clash.id} of ${bone_name} is already used outside it in the main model`);
  };
  // No such check for vertices: a vertex id of the part that a vertex outside the bone has is
  // that same vertex (ids are never reused, and the revision check means the page's new ids are
  // above the main model's counter), which the bone now ends on again. It happens when the
  // femur page deletes its line to a tibia point (the point stays, as the tibia's only) and
  // then undoes that.
  taken_by_other("line", old.stroke_ids, main_model.strokes, part.strokes);
  taken_by_other("patch", old.patch_ids, main_model.patches, part.patches);

  // Such a vertex (in the main model, not in the old part) keeps the main model's copy: the
  // page's copy can be stale, because the revision checked is the bone part's only, and the
  // point may have moved on the main page or another bone's page since the bone let go of it.
  const main_model_vertex_by_id = new Map(main_model.vertices.map((vertex) => [vertex.id, vertex]));
  const part_vertices = part.vertices.filter((vertex) => {
    const main_model_copy = main_model_vertex_by_id.get(vertex.id);
    if (main_model_copy === undefined || old.vertex_ids.has(vertex.id)) return true;
    if (JSON.stringify(main_model_copy) !== JSON.stringify(vertex)) left_out.push(`vertex ${vertex.id}: not the bone's in the main model, kept the main model's copy`);
    return false;
  });
  const part_vertex_ids = new Set(part_vertices.map((vertex) => vertex.id));
  const used_outside = vertex_ids_used_outside_part(main_model, old);
  const vertex_is_replaced = (vertex: Vertex): boolean => part_vertex_ids.has(vertex.id) || (old.vertex_ids.has(vertex.id) && !used_outside.has(vertex.id));

  const by_id = (item: { id: number }): string => `${item.id}`;
  const result: TabletDocument = {
    ...main_model,
    vertices: list_with_part_replaced<Vertex>(main_model.vertices, vertex_is_replaced, part_vertices, by_id),
    vertex_pins: list_with_part_replaced<VertexPin>(main_model.vertex_pins, (pin) => vertex_pin_is_in_part(pin, old), part.vertex_pins, (pin) => `${pin.vertex}`),
    vertex_surface_pins: list_with_part_replaced<VertexSurfacePin>(main_model.vertex_surface_pins, (pin) => surface_pin_is_in_part(pin, old), part.vertex_surface_pins, (pin) => `${pin.vertex}`),
    smooth_knots: list_with_part_replaced<SmoothKnot>(main_model.smooth_knots, (knot) => knot_is_in_part(knot, old), part.smooth_knots, (knot) => `${knot.vertex} ${knot.stroke_a} ${knot.stroke_b}`),
    strokes: list_with_part_replaced<Stroke>(main_model.strokes, (stroke) => old.stroke_ids.has(stroke.id), part.strokes, by_id),
    patches: list_with_part_replaced<Patch>(main_model.patches, (patch) => old.patch_ids.has(patch.id), part.patches, by_id),
  };

  // A vertex of the old part that something outside the bone also uses stays (above), so what
  // breaks here is something outside the bone naming a line or patch of the old part that the
  // new part drops: a smooth join between a femur line and a tibia line, a tibia point pinned
  // on a femur line, a patch of mixed lines. The put is refused.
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
