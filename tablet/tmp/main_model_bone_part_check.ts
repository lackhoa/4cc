// Check of src/main_model_bone_part.ts on a copy of the main model (plan-put-a-bone-drawing-
// into-the-main-model.md step 1). Reads the file named on the command line, writes nothing.
// Run: npx tsx tmp/main_model_bone_part_check.ts documents/skull-zanatomy.json
import fs from "node:fs";
import { add_patch, add_straight_stroke, add_vertex, copy_layer_strokes, duplicate_strokes, extrude_loop, split_stroke } from "../src/document";
import type { TabletDocument } from "../src/document";
import { vertex_can_merge_into, merge_vertex_into } from "../src/edit_mode";
import { BonePartRefused, bone_names_by_point, bone_part_of_main_model, name_lines_of_edit_after_bones, replace_bone_part_of_main_model } from "../src/main_model_bone_part";
import type { NamedAfterBones } from "../src/main_model_bone_part";

const file_path = process.argv[2];
if (file_path === undefined) throw new Error("name the main model's file");
const file_text = fs.readFileSync(file_path, "utf8");

let failures = 0;
function expect(label: string, actual: unknown, wanted: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : `: got ${JSON.stringify(actual).slice(0, 300)}, wanted ${JSON.stringify(wanted).slice(0, 300)}`}`);
}
function fresh_main_model(): TabletDocument {
  return JSON.parse(file_text).document as TabletDocument;
}
function file_of(main_model: TabletDocument): string {
  const file = JSON.parse(file_text);
  file.document = main_model;
  return JSON.stringify(file, null, 1);
}
// A part without its counters: what another bone's part must keep through a put.
function part_without_counters(main_model: TabletDocument, bone_name: string): unknown {
  const { next_vertex_id: _v, next_stroke_id: _s, next_patch_id: _p, ...rest } = bone_part_of_main_model(main_model, bone_name);
  return rest;
}
function refusal_of(action: () => void): string | null {
  try {
    action();
    return null;
  } catch (error) {
    if (error instanceof BonePartRefused) return error.message;
    throw error;
  }
}

const original = fresh_main_model();
const bone_names = [...new Set(original.strokes.map((stroke) => stroke.converted_from_reference_bone).filter((name) => name !== undefined))] as string[];
console.log(`${bone_names.length} bones in ${file_path}`);

expect("the file is JSON.stringify(parse(file), null, 1): a put rewrites no other byte", JSON.stringify(JSON.parse(file_text), null, 1) === file_text, true);

// Take out + put back, every bone: the same file, byte for byte.
const bones_not_round_tripping: string[] = [];
for (const bone_name of bone_names) {
  const main_model = fresh_main_model();
  const part = bone_part_of_main_model(main_model, bone_name);
  const report = replace_bone_part_of_main_model(main_model, bone_name, part);
  if (file_of(main_model) !== file_text || report.left_out.length > 0) bones_not_round_tripping.push(bone_name);
}
expect("every bone: take out + put back gives the same file", bones_not_round_tripping, []);

// The femur, changed as the page would change it.
const femur = "Femur.l";
{
  const main_model = fresh_main_model();
  const part = bone_part_of_main_model(main_model, femur);
  expect("femur part: lines, patches", [part.strokes.length, part.patches.length], [66, 32]);
  expect("femur part: not mirrored, no spheres", [part.is_mirrored_across_midline, part.spheres.length], [undefined, 0]);
  expect("femur part: the main model's counters", [part.next_vertex_id, part.next_stroke_id, part.next_patch_id], [original.next_vertex_id, original.next_stroke_id, original.next_patch_id]);
  // Move one vertex; delete the last patch's first line (and every patch on it); draw a new
  // line from a femur vertex to a new vertex, and a patch on it, untagged, with the next ids.
  const moved_vertex_id = part.vertices[0].id;
  part.vertices[0].position = { x: part.vertices[0].position.x + 0.01, y: part.vertices[0].position.y, z: part.vertices[0].position.z };
  const removed_patch = part.patches.pop()!;
  const removed_stroke_id = removed_patch.strokes[0];
  part.strokes = part.strokes.filter((stroke) => stroke.id !== removed_stroke_id);
  part.patches = part.patches.filter((patch) => !patch.strokes.includes(removed_stroke_id));
  part.smooth_knots = part.smooth_knots.filter((knot) => knot.stroke_a !== removed_stroke_id && knot.stroke_b !== removed_stroke_id);
  part.vertex_pins = part.vertex_pins.filter((pin) => pin.host_stroke !== removed_stroke_id);
  const new_vertex = { id: part.next_vertex_id, bone_id: "skull", position: { x: 0.3, y: -1, z: 0.1 } };
  part.vertices.push(new_vertex);
  part.next_vertex_id += 1;
  const new_stroke = { id: part.next_stroke_id, layer: "leg" as const, p0_vertex: part.vertices[1].id, p3_vertex: new_vertex.id, d0: { x: 0, y: 0, z: 0 }, d3: { x: 0, y: 0, z: 0 } };
  part.strokes.push(new_stroke);
  part.next_stroke_id += 1;
  const new_patch = { id: part.next_patch_id, strokes: [new_stroke.id, part.strokes[0].id] };
  part.patches.push(new_patch);
  part.next_patch_id += 1;
  const report = replace_bone_part_of_main_model(main_model, femur, part);
  console.log(`  left out: ${JSON.stringify(report.left_out)}`);

  const bones_changed = bone_names.filter((bone_name) => bone_name !== femur && JSON.stringify(part_without_counters(main_model, bone_name)) !== JSON.stringify(part_without_counters(original, bone_name)));
  expect("after a femur put: every other bone unchanged", bones_changed, []);
  const outside = (tablet_document: TabletDocument): unknown => ({
    strokes: tablet_document.strokes.filter((stroke) => stroke.converted_from_reference_bone !== femur),
    patches: tablet_document.patches.filter((patch) => patch.converted_from_reference_bone !== femur),
    spheres: tablet_document.spheres, bones: tablet_document.bones, animations: tablet_document.animations,
    mirrored: tablet_document.is_mirrored_across_midline,
  });
  expect("after a femur put: the lines, patches, spheres outside the femur unchanged", JSON.stringify(outside(main_model)) === JSON.stringify(outside(original)), true);
  const stored_stroke = main_model.strokes.find((stroke) => stroke.id === new_stroke.id);
  const stored_patch = main_model.patches.find((patch) => patch.id === new_patch.id);
  expect("the new line carries the bone's name", stored_stroke?.converted_from_reference_bone, femur);
  expect("the new patch carries the bone's name", stored_patch?.converted_from_reference_bone, femur);
  expect("the removed line is gone", main_model.strokes.some((stroke) => stroke.id === removed_stroke_id), false);
  expect("the moved vertex moved", main_model.vertices.find((vertex) => vertex.id === moved_vertex_id)?.position.x, part.vertices[0].position.x);
  const ids_unique = (items: { id: number }[]): boolean => new Set(items.map((item) => item.id)).size === items.length;
  expect("ids unique: vertices, lines, patches", [ids_unique(main_model.vertices), ids_unique(main_model.strokes), ids_unique(main_model.patches)], [true, true, true]);
  const largest = (items: { id: number }[]): number => Math.max(...items.map((item) => item.id));
  expect("counters above every id", [main_model.next_vertex_id > largest(main_model.vertices), main_model.next_stroke_id > largest(main_model.strokes), main_model.next_patch_id > largest(main_model.patches)], [true, true, true]);
  expect("counters as the part's", [main_model.next_vertex_id, main_model.next_stroke_id, main_model.next_patch_id], [part.next_vertex_id, part.next_stroke_id, part.next_patch_id]);
  // Femur's lines stay one run (the file diff stays inside the bone).
  const femur_positions = main_model.strokes.map((stroke, index) => (stroke.converted_from_reference_bone === femur ? index : -1)).filter((index) => index >= 0);
  expect("femur lines are one run in the file", femur_positions[femur_positions.length - 1] - femur_positions[0] + 1, femur_positions.length);
  // A second put of the same part changes nothing more.
  const after_first = file_of(main_model);
  replace_bone_part_of_main_model(main_model, femur, bone_part_of_main_model(main_model, femur));
  expect("taking out the femur again and putting it back changes nothing", file_of(main_model) === after_first, true);
}

// An id of the part held by another bone: refused, nothing changed.
{
  const main_model = fresh_main_model();
  const part = bone_part_of_main_model(main_model, femur);
  const other_stroke_id = main_model.strokes.find((stroke) => stroke.converted_from_reference_bone === "Tibia.l")!.id;
  const clashing = JSON.parse(JSON.stringify(part.strokes[0]));
  clashing.id = other_stroke_id;
  part.strokes.push(clashing);
  const refusal = refusal_of(() => replace_bone_part_of_main_model(main_model, femur, part));
  expect("a line id held by the tibia is refused", refusal !== null && refusal.includes(`line id ${other_stroke_id}`), true);
  expect("a refused put changes nothing", file_of(main_model) === file_text, true);
}

// A line outside the bone ending on a femur vertex: a put that keeps the vertex changes
// nothing; a put that drops it (the femur's own lines there deleted) leaves the vertex in the
// main model as it is, for the line outside.
{
  const main_model = fresh_main_model();
  const part = bone_part_of_main_model(main_model, femur);
  const shared_vertex_id = part.strokes[0].p0_vertex;
  main_model.strokes.push({ id: main_model.next_stroke_id, layer: "skin", p0_vertex: shared_vertex_id, p3_vertex: main_model.vertices[0].id, d0: { x: 0, y: 0, z: 0 }, d3: { x: 0, y: 0, z: 0 } });
  main_model.next_stroke_id += 1;
  const before = JSON.stringify(main_model);
  const kept_part = bone_part_of_main_model(main_model, femur);
  expect("a line outside on a femur vertex: the unchanged part is taken", refusal_of(() => replace_bone_part_of_main_model(main_model, femur, kept_part)), null);
  expect("... and changes nothing", JSON.stringify(main_model) === before, true);
  const dropping_part = bone_part_of_main_model(main_model, femur);
  dropping_part.strokes = dropping_part.strokes.filter((stroke) => stroke.p0_vertex !== shared_vertex_id && stroke.p3_vertex !== shared_vertex_id);
  dropping_part.patches = [];
  dropping_part.smooth_knots = [];
  dropping_part.vertex_pins = [];
  dropping_part.vertex_surface_pins = [];
  const vertex_before = JSON.stringify(main_model.vertices.find((vertex) => vertex.id === shared_vertex_id));
  expect("a part dropping that vertex is taken", refusal_of(() => replace_bone_part_of_main_model(main_model, femur, dropping_part)), null);
  expect("... the vertex stays, unchanged", JSON.stringify(main_model.vertices.find((vertex) => vertex.id === shared_vertex_id)), vertex_before);
}

// Item 3 of the naming change: a femur line ending on a tibia point, deleted on the femur page:
// the save is taken and the tibia is unchanged. The point is the tibia's and the femur's (both
// parts hold it); after the delete it is the tibia's only.
{
  const main_model = fresh_main_model();
  const tibia_point = bone_part_of_main_model(main_model, "Tibia.l").strokes[0].p0_vertex;
  const femur_point = bone_part_of_main_model(main_model, femur).strokes[0].p0_vertex;
  // The line the femur page sees: as the main model's page would have named it (from the femur).
  const cross_line_id = main_model.next_stroke_id;
  main_model.strokes.push({ id: cross_line_id, layer: "leg", p0_vertex: femur_point, p3_vertex: tibia_point, d0: { x: 0, y: 0, z: 0 }, d3: { x: 0, y: 0, z: 0 }, converted_from_reference_bone: femur });
  main_model.next_stroke_id += 1;
  const tibia_before = JSON.stringify(part_without_counters(main_model, "Tibia.l"));
  const femur_part = bone_part_of_main_model(main_model, femur);
  expect("the femur part holds the tibia point it ends on", femur_part.vertices.some((vertex) => vertex.id === tibia_point), true);
  const taken_out = JSON.stringify(main_model);
  // Roundtrip with the shared point.
  replace_bone_part_of_main_model(main_model, femur, bone_part_of_main_model(main_model, femur));
  expect("with a femur line on a tibia point: take out + put back changes nothing", JSON.stringify(main_model) === taken_out, true);
  // A shared point moved on the femur page moves in the main model (and so in the tibia).
  {
    const moved_model = JSON.parse(taken_out) as TabletDocument;
    const moved_part = bone_part_of_main_model(moved_model, femur);
    const moved = moved_part.vertices.find((vertex) => vertex.id === tibia_point)!;
    moved.position = { x: moved.position.x + 0.02, y: moved.position.y, z: moved.position.z };
    replace_bone_part_of_main_model(moved_model, femur, moved_part);
    expect("a shared point moved on the femur page moves in the main model", moved_model.vertices.find((vertex) => vertex.id === tibia_point)?.position.x, moved.position.x);
  }
  // Delete the line on the femur page.
  femur_part.strokes = femur_part.strokes.filter((stroke) => stroke.id !== cross_line_id);
  femur_part.vertices = femur_part.vertices.filter((vertex) => vertex.id !== tibia_point);
  const refusal = refusal_of(() => replace_bone_part_of_main_model(main_model, femur, femur_part));
  expect("femur line to a tibia point deleted on the femur page: the save is taken", refusal, null);
  expect("... the line is gone", main_model.strokes.some((stroke) => stroke.id === cross_line_id), false);
  expect("... the tibia is unchanged", JSON.stringify(part_without_counters(main_model, "Tibia.l")) === tibia_before, true);
  expect("... the femur part no longer holds the tibia point", bone_part_of_main_model(main_model, femur).vertices.some((vertex) => vertex.id === tibia_point), false);
  // Undo on the femur page: the page puts the line back, on the tibia point again.
  const undone_part = bone_part_of_main_model(JSON.parse(taken_out) as TabletDocument, femur);
  expect("... undo on the femur page (the line back) is taken", refusal_of(() => replace_bone_part_of_main_model(main_model, femur, undone_part)), null);
  // As it was, but for the line's place in the list: it comes back after the femur's other
  // lines (list_with_part_replaced), while the test put it at the end.
  const by_id_order = (tablet_document: TabletDocument): string => JSON.stringify({ ...tablet_document, strokes: [...tablet_document.strokes].sort((a, b) => a.id - b.id) });
  expect("... and gives the main model as it was (lines in id order)", by_id_order(main_model) === by_id_order(JSON.parse(taken_out) as TabletDocument), true);

  // The same delete, then the tibia point is moved elsewhere (the main page or the tibia page;
  // the femur part's revision does not change), then undo on the femur page: its copy of the
  // point is stale, and the main model's moved one stays.
  {
    const stale_model = JSON.parse(taken_out) as TabletDocument;
    const deleted_part = bone_part_of_main_model(stale_model, femur);
    deleted_part.strokes = deleted_part.strokes.filter((stroke) => stroke.id !== cross_line_id);
    deleted_part.vertices = deleted_part.vertices.filter((vertex) => vertex.id !== tibia_point);
    replace_bone_part_of_main_model(stale_model, femur, deleted_part);
    const point = stale_model.vertices.find((vertex) => vertex.id === tibia_point)!;
    point.position = { x: point.position.x + 0.03, y: point.position.y, z: point.position.z };
    const moved_point = JSON.stringify(point);
    const stale_undo_part = bone_part_of_main_model(JSON.parse(taken_out) as TabletDocument, femur);
    let stale_left_out: string[] = [];
    expect("point moved after the femur let go of it, then undo on the femur page: taken", refusal_of(() => { stale_left_out = replace_bone_part_of_main_model(stale_model, femur, stale_undo_part).left_out; }), null);
    expect("... the moved point keeps its moved copy", JSON.stringify(stale_model.vertices.find((vertex) => vertex.id === tibia_point)), moved_point);
    const line_back = stale_model.strokes.find((stroke) => stroke.id === cross_line_id);
    expect("... the line is back, ending on that point", line_back === undefined ? null : [line_back.p0_vertex, line_back.p3_vertex], [femur_point, tibia_point]);
    expect("... and the report says the page's copy was not used", stale_left_out.some((line) => line.startsWith(`vertex ${tibia_point}:`)), true);
  }
}

// Pins inside the bone travel with it.
{
  const main_model = fresh_main_model();
  const part = bone_part_of_main_model(main_model, femur);
  const host = part.strokes[0];
  const pinned_vertex_id = part.strokes[5].p0_vertex;
  main_model.vertex_pins.push({ vertex: pinned_vertex_id, host_stroke: host.id, t: 0.5 });
  main_model.vertex_surface_pins.push({ vertex: part.strokes[6].p3_vertex, patch: part.patches[0].id, u: 0.5, v: 0.5 });
  const with_pins = JSON.stringify(main_model);
  const part_with_pins = bone_part_of_main_model(main_model, femur);
  expect("the part holds the bone's vertex pin and surface pin", [part_with_pins.vertex_pins.length, part_with_pins.vertex_surface_pins.length], [1, 1]);
  replace_bone_part_of_main_model(main_model, femur, part_with_pins);
  expect("take out + put back with pins: the same document", JSON.stringify(main_model) === with_pins, true);
  part_with_pins.vertex_pins = [];
  replace_bone_part_of_main_model(main_model, femur, part_with_pins);
  expect("a part without the pin removes it", main_model.vertex_pins.some((pin) => pin.vertex === pinned_vertex_id), false);
}

// Deleting every line of the femur deletes it from the main model; others unchanged.
{
  const main_model = fresh_main_model();
  const part = bone_part_of_main_model(main_model, femur);
  for (const key of ["vertices", "vertex_pins", "vertex_surface_pins", "smooth_knots", "strokes", "patches"] as const) part[key] = [];
  replace_bone_part_of_main_model(main_model, femur, part);
  expect("an empty part removes the femur", [bone_part_of_main_model(main_model, femur).strokes.length, bone_part_of_main_model(main_model, femur).vertices.length], [0, 0]);
  expect("... and nothing else", bone_names.filter((bone_name) => bone_name !== femur && JSON.stringify(part_without_counters(main_model, bone_name)) !== JSON.stringify(part_without_counters(original, bone_name))), []);
  expect("... vertex count down by the femur's", original.vertices.length - main_model.vertices.length, bone_part_of_main_model(original, femur).vertices.length);
}

// A bone the main model has nothing for: an empty part; a line drawn on it is added, named.
{
  const main_model = fresh_main_model();
  const absent = ["Pisiform bone.l", "Hamate bone.l", "Sesamoid bones of foot.l", "Talus.l"].find((bone_name) => !bone_names.includes(bone_name))!;
  const part = bone_part_of_main_model(main_model, absent);
  expect(`${absent}: an empty part`, [part.strokes.length, part.vertices.length, part.patches.length], [0, 0, 0]);
  const a = { id: part.next_vertex_id, bone_id: "skull", position: { x: 0.1, y: -1, z: 0.1 } };
  const b = { id: part.next_vertex_id + 1, bone_id: "skull", position: { x: 0.12, y: -1, z: 0.1 } };
  part.vertices.push(a, b);
  part.next_vertex_id += 2;
  part.strokes.push({ id: part.next_stroke_id, layer: "leg", p0_vertex: a.id, p3_vertex: b.id, d0: { x: 0, y: 0, z: 0 }, d3: { x: 0, y: 0, z: 0 } });
  part.next_stroke_id += 1;
  replace_bone_part_of_main_model(main_model, absent, part);
  const stored = bone_part_of_main_model(main_model, absent);
  expect(`${absent}: the drawn line is in the main model, named`, [stored.strokes.length, stored.vertices.length, main_model.strokes[main_model.strokes.length - 1].converted_from_reference_bone], [1, 2, absent]);
  expect(`${absent}: every other bone unchanged`, bone_names.filter((bone_name) => JSON.stringify(part_without_counters(main_model, bone_name)) !== JSON.stringify(part_without_counters(original, bone_name))), []);
}

// Naming on the main model's page (name_lines_of_edit_after_bones): each edit as the sketchpad
// makes it (the document.ts / edit_mode.ts / stroke_merge.ts function its button calls), then
// named against the document as the edit began, as end_edit_step does.
function edit_step(main_model: TabletDocument, edit: () => void): NamedAfterBones {
  const before_edit = JSON.parse(JSON.stringify(main_model)) as TabletDocument;
  edit();
  return name_lines_of_edit_after_bones(main_model, before_edit);
}
const name_of = (main_model: TabletDocument, stroke_id: number): string | undefined => main_model.strokes.find((stroke) => stroke.id === stroke_id)?.converted_from_reference_bone;
const patch_name_of = (main_model: TabletDocument, patch_id: number): string | undefined => main_model.patches.find((patch) => patch.id === patch_id)?.converted_from_reference_bone;
const new_point = (main_model: TabletDocument, x: number): number => add_vertex(main_model, { x, y: -1, z: 0.1 }, "skull");
const unnamed_strokes_of = (main_model: TabletDocument): number => main_model.strokes.filter((stroke) => stroke.converted_from_reference_bone === undefined).length;
const unnamed_patches_of = (main_model: TabletDocument): number => main_model.patches.filter((patch) => patch.converted_from_reference_bone === undefined).length;
{
  const femur_point = bone_part_of_main_model(original, femur).strokes[0].p0_vertex;
  const tibia_point = bone_part_of_main_model(original, "Tibia.l").strokes[0].p0_vertex;

  {
    const main_model = fresh_main_model();
    const named = edit_step(main_model, () => {});
    expect("naming: an edit that changes nothing names nothing", named, { stroke_ids: [], patch_ids: [] });
    expect("naming: the main model as loaded has no unnamed line on a bone point (nothing to rename)", main_model.strokes.filter((stroke) => stroke.converted_from_reference_bone === undefined && (bone_names_by_point(main_model).has(stroke.p0_vertex) || bone_names_by_point(main_model).has(stroke.p3_vertex))).length, 0);
  }
  {
    const main_model = fresh_main_model();
    let line = -1;
    edit_step(main_model, () => { line = add_straight_stroke(main_model, femur_point, new_point(main_model, 0.3), "leg"); });
    expect("naming: a line from a femur point to a new point is a femur line", name_of(main_model, line), femur);
    let chained = -1;
    const far_end = main_model.strokes.find((stroke) => stroke.id === line)!.p3_vertex;
    edit_step(main_model, () => { chained = add_straight_stroke(main_model, far_end, new_point(main_model, 0.32), "leg"); });
    expect("naming: a second line from the new end of the first (next edit) is a femur line", name_of(main_model, chained), femur);
    // The one-bone page sees both lines; the roundtrip still holds with them.
    const with_lines = file_of(main_model);
    replace_bone_part_of_main_model(main_model, femur, bone_part_of_main_model(main_model, femur));
    expect("naming: after naming, take out + put back of the femur changes nothing", file_of(main_model) === with_lines, true);
    expect("naming: the femur part holds both new lines", bone_part_of_main_model(main_model, femur).strokes.filter((stroke) => stroke.id === line || stroke.id === chained).length, 2);
  }
  {
    const main_model = fresh_main_model();
    const lines: number[] = [];
    edit_step(main_model, () => {
      // A chain in one edit, drawn far end first: the fixpoint names both.
      const middle = new_point(main_model, 0.3);
      lines.push(add_straight_stroke(main_model, middle, new_point(main_model, 0.31), "leg"));
      lines.push(add_straight_stroke(main_model, femur_point, middle, "leg"));
    });
    expect("naming: a chain of two new lines in one edit, the bone one second: both femur", lines.map((id) => name_of(main_model, id)), [femur, femur]);
  }
  {
    const main_model = fresh_main_model();
    let line = -1;
    edit_step(main_model, () => { line = add_straight_stroke(main_model, femur_point, tibia_point, "leg"); });
    expect("naming: femur point to tibia point is named after the start (femur)", name_of(main_model, line), femur);
    let reverse = -1;
    edit_step(main_model, () => { reverse = add_straight_stroke(main_model, tibia_point, new_point(main_model, 0.3), "leg"); });
    expect("naming: from the tibia point, now also a femur point, to a new point: the tibia (first in document order)", name_of(main_model, reverse), bone_names_by_point(main_model).get(tibia_point)![0]);
    let shared = -1;
    edit_step(main_model, () => { shared = add_straight_stroke(main_model, tibia_point, femur_point, "leg"); });
    expect("naming: from a femur+tibia point to a femur-only point: femur (the one both ends share)", name_of(main_model, shared), femur);
  }
  {
    const main_model = fresh_main_model();
    let line = -1;
    edit_step(main_model, () => { line = add_straight_stroke(main_model, new_point(main_model, 0.3), tibia_point, "leg"); });
    expect("naming: only the end on a bone (tibia): a tibia line", name_of(main_model, line), "Tibia.l");
  }
  {
    const main_model = fresh_main_model();
    let line = -1;
    edit_step(main_model, () => { line = add_straight_stroke(main_model, new_point(main_model, 0.3), new_point(main_model, 0.31), "leg"); });
    expect("naming: a line between two new points stays unnamed", name_of(main_model, line), undefined);
  }
  {
    // A patch of femur lines (two new femur lines and one old) is named; a patch of femur and
    // tibia lines is not.
    const main_model = fresh_main_model();
    const femur_lines = bone_part_of_main_model(main_model, femur).strokes;
    const old_line = femur_lines[0];
    let patch = -1;
    edit_step(main_model, () => {
      const corner = new_point(main_model, 0.3);
      const a = add_straight_stroke(main_model, old_line.p0_vertex, corner, "leg");
      const b = add_straight_stroke(main_model, corner, old_line.p3_vertex, "leg");
      patch = add_patch(main_model, [old_line.id, b, a]);
    });
    expect("naming: a new patch of femur lines is a femur patch", patch_name_of(main_model, patch), femur);
    const tibia_line = bone_part_of_main_model(main_model, "Tibia.l").strokes[0];
    let mixed = -1;
    edit_step(main_model, () => { mixed = add_patch(main_model, [old_line.id, tibia_line.id]); });
    expect("naming: a new patch of femur and tibia lines stays unnamed", patch_name_of(main_model, mixed), undefined);
    let unnamed_patch = -1;
    edit_step(main_model, () => {
      const a = add_straight_stroke(main_model, new_point(main_model, 0.4), new_point(main_model, 0.41), "leg");
      unnamed_patch = add_patch(main_model, [a, old_line.id]);
    });
    expect("naming: a new patch of a femur line and an unnamed line stays unnamed", patch_name_of(main_model, unnamed_patch), undefined);
  }
  {
    // A line from a femur point to a point of unnamed lines: the new line is a femur line, the
    // unnamed lines there stay unnamed (they did not move).
    const main_model = fresh_main_model();
    const unnamed_line = main_model.strokes.find((stroke) => stroke.converted_from_reference_bone === undefined)!;
    let line = -1;
    const named = edit_step(main_model, () => { line = add_straight_stroke(main_model, femur_point, unnamed_line.p0_vertex, "leg"); });
    expect("naming: femur point to a point of an unnamed line: only the new line is named", [name_of(main_model, line), name_of(main_model, unnamed_line.id), named.stroke_ids.length], [femur, undefined, 1]);
  }
  {
    // Weld, both ways. A new unnamed line's end welded into a femur point: named. A femur line's
    // end welded into the free end of an unnamed line: the unnamed line did not move, so stays.
    const main_model = fresh_main_model();
    let line = -1;
    let loose_end = -1;
    edit_step(main_model, () => {
      loose_end = new_point(main_model, 0.3);
      line = add_straight_stroke(main_model, new_point(main_model, 0.31), loose_end, "leg");
    });
    expect("naming (weld): a line between new points is unnamed", name_of(main_model, line), undefined);
    expect("naming (weld): the weld is allowed", vertex_can_merge_into(main_model, loose_end, femur_point), true);
    edit_step(main_model, () => merge_vertex_into(main_model, loose_end, femur_point));
    expect("naming (weld): its end welded into a femur point names it femur", name_of(main_model, line), femur);

    let free_line = -1;
    let free_end = -1;
    edit_step(main_model, () => {
      free_end = new_point(main_model, 0.5);
      free_line = add_straight_stroke(main_model, new_point(main_model, 0.51), free_end, "leg");
    });
    const femur_end = main_model.strokes.find((stroke) => stroke.id === line)!.p0_vertex;
    edit_step(main_model, () => merge_vertex_into(main_model, femur_end, free_end));
    expect("naming (weld): a femur line's end welded into an unnamed line's end leaves that line unnamed", name_of(main_model, free_line), undefined);
    expect("naming (weld): ... and the femur line keeps its name", name_of(main_model, line), femur);
  }
  {
    // Extrude a loop of femur lines (a femur patch's border): every new line and side patch is femur.
    const main_model = fresh_main_model();
    const loop_patch = bone_part_of_main_model(main_model, femur).patches.find((patch) => patch.strokes.length === 4)!;
    const strokes_before = main_model.strokes.length;
    const patches_before = main_model.patches.length;
    let extruded: ReturnType<typeof extrude_loop> | null = null;
    edit_step(main_model, () => { extruded = extrude_loop(main_model, loop_patch.strokes); });
    const new_strokes = main_model.strokes.slice(strokes_before);
    const new_patches = main_model.patches.slice(patches_before);
    expect("naming (extrude): the new lines (copies + joining lines) are all femur", [new_strokes.length > 0, new_strokes.every((stroke) => stroke.converted_from_reference_bone === femur)], [true, true]);
    expect("naming (extrude): the side patches are all femur", [new_patches.length, new_patches.every((patch) => patch.converted_from_reference_bone === femur)], [extruded!.side_patches.length, true]);
  }
  {
    // Duplicate and layer copy (wrap) start on fresh points: nothing named.
    const main_model = fresh_main_model();
    const femur_ids = bone_part_of_main_model(main_model, femur).strokes.map((stroke) => stroke.id);
    let copies: Map<number, number> = new Map();
    const named = edit_step(main_model, () => { copies = duplicate_strokes(main_model, femur_ids.slice(0, 5), { x: 0.05, y: 0, z: 0 }); });
    expect("naming (duplicate): copies of femur lines stay unnamed", [named.stroke_ids.length, [...copies.values()].every((id) => name_of(main_model, id) === undefined)], [0, true]);
    const unnamed_before = unnamed_strokes_of(main_model);
    const unnamed_patches_before = unnamed_patches_of(main_model);
    const strokes_before = main_model.strokes.length;
    const layer_named = edit_step(main_model, () => copy_layer_strokes(main_model, "leg", "skin"));
    expect("naming (layer copy leg -> skin): copies stay unnamed", [layer_named, main_model.strokes.length > strokes_before, unnamed_strokes_of(main_model) - unnamed_before === main_model.strokes.length - strokes_before, unnamed_patches_of(main_model) >= unnamed_patches_before], [{ stroke_ids: [], patch_ids: [] }, true, true, true]);
  }
  {
    // Split a femur line: both halves femur (split_stroke copies the name), naming adds nothing.
    const main_model = fresh_main_model();
    const femur_line = bone_part_of_main_model(main_model, femur).strokes[3];
    const named = edit_step(main_model, () => { split_stroke(main_model, femur_line.id, 0.5, null, 0.5); });
    expect("naming (split): a femur line's halves both femur, nothing newly named", [main_model.strokes.slice(-1)[0].converted_from_reference_bone, named.stroke_ids.length], [femur, 0]);
  }
}

console.log(failures === 0 ? "all ok" : `${failures} FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
