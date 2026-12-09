// Check of src/main_model_bone_part.ts on a copy of the main model (plan-put-a-bone-drawing-
// into-the-main-model.md step 1). Reads the file named on the command line, writes nothing.
// Run: npx tsx tmp/main_model_bone_part_check.ts documents/skull-zanatomy.json
import fs from "node:fs";
import type { TabletDocument } from "../src/document";
import { BonePartRefused, bone_part_of_main_model, replace_bone_part_of_main_model } from "../src/main_model_bone_part";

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

// A line outside the bone ending on a femur vertex: a put that drops that vertex is refused,
// a put that keeps it is not.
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
  const refusal = refusal_of(() => replace_bone_part_of_main_model(main_model, femur, dropping_part));
  expect("a part dropping that vertex is refused", refusal !== null && refusal.includes("ends on a point that is gone"), true);
  expect("... and changes nothing", JSON.stringify(main_model) === before, true);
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

console.log(failures === 0 ? "all ok" : `${failures} FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
