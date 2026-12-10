// Removes every bone part from a document (plan-remove-bone-parts-from-main-model.md): every
// line (stroke) and patch carrying a bone name (converted_from_reference_bone, all bones at
// once), the points (vertices) that only those lines end on, the pins and smooth knots that
// name any of them, and the bone making record (bone_making_by_name) of each bone whose
// lines and patches all went: with nothing left carrying its name, the entry describes nothing
// and the bone list would show "edited by hand" for a bone with 0 lines. The key goes when
// no entry is left (an absent key is how a file says "no record").
// Not touched: the `bones` table (bone ids of the vertices' spaces, not these names), the
// imported meshes, the camera and every other key.
//
// Ids are not renumbered: the document is id-addressed (src/document.ts, "Stable ids"), every
// cross-reference holds ids, deleting is a plain filter, and the three counters only grow. So
// "old -> new" is the identity on ids and the counters stay as they are.
//
// Not src/main_model_bone_part.ts replace_bone_part_of_main_model: it works one bone at a
// time, keeps a pin or knot that is not wholly inside that one bone (it refuses when the
// put would break one), and leaves a named patch whose lines are not all of that bone. This
// script removes all bones at once and checks the cut is clean before it does.
//
// The script refuses to write (throws, nothing written) unless:
//   - the input reads and writes back byte-identical through the app's own read and write,
//     so the comparisons below can be made against the file as it is;
//   - the cut is clean on the input: no patch mixes lines of another name (or named and
//     unnamed lines), no point is on both a named and an unnamed line, no point only on named
//     lines has a name, no pin of a kept point rides a removed line, no surface pin lies on a
//     named patch, no smooth knot joins a removed and a kept line, no sphere is centred on a
//     removed point, no kept line closes onto a removed line;
//   - every list of the output is the input's list with the removed items filtered out, item
//     for item the same JSON (so every unnamed line, unnamed patch, kept point, pin and knot
//     is unchanged, at the same id), and every other key is unchanged;
//   - nothing in the output names something it does not hold, and no line or patch carries a
//     bone name;
//   - the output reads and writes back byte-identical.
// Run from tablet/:
//   npx tsx tmp/remove_bone_parts_from_document.ts <input document path> <output document path>
import { readFileSync, writeFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document } from "../src/document";
import { apply_document_state, serialize_document_state } from "../src/persistence";

const [input_path, output_path] = process.argv.slice(2);
if (input_path === undefined || output_path === undefined) throw new Error("usage: npx tsx tmp/remove_bone_parts_from_document.ts <input document path> <output document path>");

// Prints a check line; a failed check stops the script before anything is written.
function check(is_holding: boolean, text: string): void {
  console.log(`${is_holding ? "ok  " : "FAIL"} ${text}`);
  if (!is_holding) throw new Error(`check failed: ${text}; nothing written`);
}

function counts_text(tablet_document: TabletDocument): string {
  return `strokes ${tablet_document.strokes.length}, patches ${tablet_document.patches.length}, vertices ${tablet_document.vertices.length}, vertex pins ${tablet_document.vertex_pins.length}, surface pins ${tablet_document.vertex_surface_pins.length}, smooth knots ${tablet_document.smooth_knots.length}, spheres ${tablet_document.spheres.length}`;
}

const input_text = readFileSync(input_path, "utf8");
const tablet_document = empty_document();
const camera = default_camera();
if (!apply_document_state(input_text, tablet_document, camera)) throw new Error(`could not read ${input_path}`);

// The app's read can change a document (old formats, patch repair); the comparisons below are
// against the raw file, so the read must not have changed anything.
check(serialize_document_state(tablet_document, camera) === input_text, `the input reads and writes back byte-identical (${input_text.length} bytes)`);
const raw_input = JSON.parse(input_text);

console.log(`\nbefore: ${counts_text(tablet_document)}`);

// What goes: the named lines and patches, and the points only named lines end on.
const removed_stroke_ids = new Set<number>();
const bone_name_by_stroke_id = new Map<number, string>();
for (const stroke of tablet_document.strokes) {
  if (stroke.converted_from_reference_bone === undefined) continue;
  removed_stroke_ids.add(stroke.id);
  bone_name_by_stroke_id.set(stroke.id, stroke.converted_from_reference_bone);
}
const removed_patch_ids = new Set<number>();
for (const patch of tablet_document.patches) {
  if (patch.converted_from_reference_bone !== undefined) removed_patch_ids.add(patch.id);
}
const vertex_ids_on_named_strokes = new Set<number>();
const vertex_ids_on_unnamed_strokes = new Set<number>();
for (const stroke of tablet_document.strokes) {
  const vertex_ids_of_kind = removed_stroke_ids.has(stroke.id) ? vertex_ids_on_named_strokes : vertex_ids_on_unnamed_strokes;
  vertex_ids_of_kind.add(stroke.p0_vertex);
  vertex_ids_of_kind.add(stroke.p3_vertex);
}
const removed_vertex_ids = new Set([...vertex_ids_on_named_strokes].filter((vertex_id) => !vertex_ids_on_unnamed_strokes.has(vertex_id)));
const vertex_ids_on_no_stroke = tablet_document.vertices.filter((vertex) => !vertex_ids_on_named_strokes.has(vertex.id) && !vertex_ids_on_unnamed_strokes.has(vertex.id)).map((vertex) => vertex.id);
const bone_names = new Set([...bone_name_by_stroke_id.values(), ...tablet_document.patches.flatMap((patch) => patch.converted_from_reference_bone === undefined ? [] : [patch.converted_from_reference_bone])]);

console.log(`\nto remove: ${removed_stroke_ids.size} named strokes, ${removed_patch_ids.size} named patches, ${removed_vertex_ids.size} vertices only on named strokes, ${bone_names.size} bone names`);
console.log(`to keep: ${tablet_document.strokes.length - removed_stroke_ids.size} unnamed strokes, ${tablet_document.patches.length - removed_patch_ids.size} unnamed patches, ${tablet_document.vertices.length - removed_vertex_ids.size} vertices (${vertex_ids_on_no_stroke.length} on no stroke at all, left alone)`);
console.log(`bone names: ${[...bone_names].sort().join(", ")}`);

// The clean cut, on the input.
console.log("\nclean cut, on the input:");
const patches_mixing_names = tablet_document.patches.filter((patch) => !patch.strokes.every((stroke_id) => bone_name_by_stroke_id.get(stroke_id) === patch.converted_from_reference_bone));
check(patches_mixing_names.length === 0, `no patch has a stroke of another name than its own (named or unnamed): ${patches_mixing_names.length} (${patches_mixing_names.slice(0, 5).map((patch) => patch.id).join(", ")})`);
const vertex_ids_on_both = [...vertex_ids_on_named_strokes].filter((vertex_id) => vertex_ids_on_unnamed_strokes.has(vertex_id));
check(vertex_ids_on_both.length === 0, `no vertex is on both a named and an unnamed stroke: ${vertex_ids_on_both.length}`);
const named_removed_vertices = tablet_document.vertices.filter((vertex) => removed_vertex_ids.has(vertex.id) && vertex.name !== undefined);
check(named_removed_vertices.length === 0, `no vertex only on named strokes has a name (landmark): ${named_removed_vertices.length} of ${removed_vertex_ids.size}`);
const pins_of_kept_vertex_on_removed_stroke = tablet_document.vertex_pins.filter((pin) => !removed_vertex_ids.has(pin.vertex) && removed_stroke_ids.has(pin.host_stroke));
check(pins_of_kept_vertex_on_removed_stroke.length === 0, `no vertex pin of a kept vertex rides a named stroke: ${pins_of_kept_vertex_on_removed_stroke.length}`);
const pins_of_removed_vertex_on_kept_stroke = tablet_document.vertex_pins.filter((pin) => removed_vertex_ids.has(pin.vertex) && !removed_stroke_ids.has(pin.host_stroke));
check(pins_of_removed_vertex_on_kept_stroke.length === 0, `no vertex pin of a removed vertex rides an unnamed stroke: ${pins_of_removed_vertex_on_kept_stroke.length}`);
const surface_pins_on_named_patch = tablet_document.vertex_surface_pins.filter((pin) => removed_patch_ids.has(pin.patch));
check(surface_pins_on_named_patch.length === 0, `no surface pin lies on a named patch: ${surface_pins_on_named_patch.length}`);
const surface_pins_of_removed_vertex = tablet_document.vertex_surface_pins.filter((pin) => removed_vertex_ids.has(pin.vertex));
check(surface_pins_of_removed_vertex.length === 0, `no surface pin holds a removed vertex: ${surface_pins_of_removed_vertex.length}`);
// A knot goes when any of its three ids goes; it must then name nothing that stays.
const knot_goes = (knot: { vertex: number; stroke_a: number; stroke_b: number }): boolean => removed_vertex_ids.has(knot.vertex) || removed_stroke_ids.has(knot.stroke_a) || removed_stroke_ids.has(knot.stroke_b);
const knot_is_wholly_removed = (knot: { vertex: number; stroke_a: number; stroke_b: number }): boolean => removed_vertex_ids.has(knot.vertex) && removed_stroke_ids.has(knot.stroke_a) && removed_stroke_ids.has(knot.stroke_b);
const mixed_knots = tablet_document.smooth_knots.filter((knot) => knot_goes(knot) && !knot_is_wholly_removed(knot));
check(mixed_knots.length === 0, `no smooth knot mixes removed and kept ids: ${mixed_knots.length}`);
const spheres_on_removed_vertex = tablet_document.spheres.filter((sphere) => removed_vertex_ids.has(sphere.center_vertex));
check(spheres_on_removed_vertex.length === 0, `no sphere is centred on a removed vertex: ${spheres_on_removed_vertex.length} of ${tablet_document.spheres.length}`);
const kept_strokes_closing_onto_removed = tablet_document.strokes.filter((stroke) => !removed_stroke_ids.has(stroke.id) && stroke.closes_onto_stroke !== undefined && removed_stroke_ids.has(stroke.closes_onto_stroke));
check(kept_strokes_closing_onto_removed.length === 0, `no kept stroke closes onto a removed stroke: ${kept_strokes_closing_onto_removed.length}`);
// Animations hold pose values only (src/animation.ts), no ids; checked unchanged below.

// The removal: plain filters, ids kept.
const vertex_pins_removed = tablet_document.vertex_pins.filter((pin) => removed_vertex_ids.has(pin.vertex) || removed_stroke_ids.has(pin.host_stroke)).length;
const surface_pins_removed = tablet_document.vertex_surface_pins.filter((pin) => removed_vertex_ids.has(pin.vertex) || removed_patch_ids.has(pin.patch)).length;
const smooth_knots_removed = tablet_document.smooth_knots.filter(knot_goes).length;
const vertex_is_kept = (vertex: { id: number }): boolean => !removed_vertex_ids.has(vertex.id);
const stroke_is_kept = (stroke: { id: number }): boolean => !removed_stroke_ids.has(stroke.id);
const patch_is_kept = (patch: { id: number }): boolean => !removed_patch_ids.has(patch.id);
const vertex_pin_is_kept = (pin: { vertex: number; host_stroke: number }): boolean => !removed_vertex_ids.has(pin.vertex) && !removed_stroke_ids.has(pin.host_stroke);
const surface_pin_is_kept = (pin: { vertex: number; patch: number }): boolean => !removed_vertex_ids.has(pin.vertex) && !removed_patch_ids.has(pin.patch);
const smooth_knot_is_kept = (knot: { vertex: number; stroke_a: number; stroke_b: number }): boolean => !knot_goes(knot);
const before_counts_text = counts_text(tablet_document);
tablet_document.vertices = tablet_document.vertices.filter(vertex_is_kept);
tablet_document.strokes = tablet_document.strokes.filter(stroke_is_kept);
tablet_document.patches = tablet_document.patches.filter(patch_is_kept);
tablet_document.vertex_pins = tablet_document.vertex_pins.filter(vertex_pin_is_kept);
tablet_document.vertex_surface_pins = tablet_document.vertex_surface_pins.filter(surface_pin_is_kept);
tablet_document.smooth_knots = tablet_document.smooth_knots.filter(smooth_knot_is_kept);

// The bone making record: an entry of a removed bone name describes lines that are gone.
const bone_making_entries_before = Object.keys(tablet_document.bone_making_by_name ?? {});
const removed_bone_making_names: string[] = [];
const kept_bone_making_names: string[] = [];
if (tablet_document.bone_making_by_name !== undefined) {
  for (const bone_name of bone_making_entries_before) {
    if (bone_names.has(bone_name)) {
      delete tablet_document.bone_making_by_name[bone_name];
      removed_bone_making_names.push(bone_name);
    } else {
      kept_bone_making_names.push(bone_name);
    }
  }
  if (Object.keys(tablet_document.bone_making_by_name).length === 0) delete tablet_document.bone_making_by_name;
}
console.log(`\nbone_making_by_name: ${bone_making_entries_before.length} entries before (${bone_making_entries_before.join(", ")}); removed ${removed_bone_making_names.length} (${removed_bone_making_names.join(", ")}); kept ${kept_bone_making_names.length} (${kept_bone_making_names.join(", ")}); key ${tablet_document.bone_making_by_name === undefined ? "removed (no entry left)" : "kept"}`);
console.log(`bones table: ${tablet_document.bones.length} (${tablet_document.bones.map((bone) => bone.id).join(", ")}), not touched`);

const output_text = serialize_document_state(tablet_document, camera);
const raw_output = JSON.parse(output_text);

// The output against the raw input: each list filtered, every other key the same.
console.log("\nthe output against the input:");
const same_json = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
check(same_json(Object.keys(raw_output), Object.keys(raw_input)), `same top-level keys: ${Object.keys(raw_input).join(", ")}`);
for (const key of Object.keys(raw_input)) {
  if (key === "document") continue;
  check(same_json(raw_output[key], raw_input[key]), `top-level "${key}" unchanged`);
}
const kept_item_test_by_list_key: Record<string, (item: never) => boolean> = {
  vertices: vertex_is_kept,
  strokes: stroke_is_kept,
  patches: patch_is_kept,
  vertex_pins: vertex_pin_is_kept,
  vertex_surface_pins: surface_pin_is_kept,
  smooth_knots: smooth_knot_is_kept,
};
const expected_document_keys = Object.keys(raw_input.document).filter((key) => !(key === "bone_making_by_name" && tablet_document.bone_making_by_name === undefined));
check(same_json(Object.keys(raw_output.document), expected_document_keys), `document keys: the input's${expected_document_keys.length < Object.keys(raw_input.document).length ? `, less "bone_making_by_name"` : ""} (${expected_document_keys.join(", ")})`);
for (const key of Object.keys(raw_input.document)) {
  const kept_item_test = kept_item_test_by_list_key[key];
  if (kept_item_test !== undefined) {
    const input_list: never[] = raw_input.document[key];
    const expected_list = input_list.filter(kept_item_test);
    check(same_json(raw_output.document[key], expected_list), `"${key}": the input's ${input_list.length} less the ${input_list.length - expected_list.length} removed, the ${expected_list.length} kept unchanged item for item, same ids, same order`);
  } else if (key === "bone_making_by_name") {
    const expected_record = Object.fromEntries(Object.entries(raw_input.document[key]).filter(([bone_name]) => !bone_names.has(bone_name)));
    const output_record = raw_output.document[key] ?? {};
    check(same_json(output_record, expected_record), `"${key}": the input's less the removed bones' entries`);
  } else {
    check(same_json(raw_output.document[key], raw_input.document[key]), `"${key}" unchanged`);
  }
}

// The same, said per kind by id (old id = new id), as the task asks it.
const by_id_json = (items: { id: number }[]): Map<number, string> => new Map(items.map((item) => [item.id, JSON.stringify(item)]));
const output_stroke_by_id = by_id_json(raw_output.document.strokes);
const output_patch_by_id = by_id_json(raw_output.document.patches);
const output_vertex_by_id = by_id_json(raw_output.document.vertices);
const unnamed_input_strokes = raw_input.document.strokes.filter((stroke: { converted_from_reference_bone?: string }) => stroke.converted_from_reference_bone === undefined);
const unnamed_input_patches = raw_input.document.patches.filter((patch: { converted_from_reference_bone?: string }) => patch.converted_from_reference_bone === undefined);
const kept_input_vertices = raw_input.document.vertices.filter(vertex_is_kept);
check(unnamed_input_strokes.every((stroke: { id: number }) => output_stroke_by_id.get(stroke.id) === JSON.stringify(stroke)), `every unnamed stroke of the input is in the output under its id, the same: ${unnamed_input_strokes.length} of ${output_stroke_by_id.size} output strokes`);
check(unnamed_input_patches.every((patch: { id: number }) => output_patch_by_id.get(patch.id) === JSON.stringify(patch)), `every unnamed patch of the input is in the output under its id, the same: ${unnamed_input_patches.length} of ${output_patch_by_id.size} output patches`);
check(kept_input_vertices.every((vertex: { id: number }) => output_vertex_by_id.get(vertex.id) === JSON.stringify(vertex)), `every kept vertex (position, name, width, fade, bone) is in the output under its id, the same: ${kept_input_vertices.length} of ${output_vertex_by_id.size} output vertices`);
const pin_key = (pin: { vertex: number }): string => `${pin.vertex}`;
const knot_key = (knot: { vertex: number; stroke_a: number; stroke_b: number }): string => `${knot.vertex} ${knot.stroke_a} ${knot.stroke_b}`;
const output_pin_keys = new Map(raw_output.document.vertex_pins.map((pin: { vertex: number }) => [pin_key(pin), JSON.stringify(pin)]));
const output_knot_keys = new Map(raw_output.document.smooth_knots.map((knot: { vertex: number; stroke_a: number; stroke_b: number }) => [knot_key(knot), JSON.stringify(knot)]));
const input_pins_of_kept_vertices = raw_input.document.vertex_pins.filter((pin: { vertex: number }) => !removed_vertex_ids.has(pin.vertex));
const input_knots_of_kept_vertices = raw_input.document.smooth_knots.filter((knot: { vertex: number }) => !removed_vertex_ids.has(knot.vertex));
check(input_pins_of_kept_vertices.every((pin: { vertex: number }) => output_pin_keys.get(pin_key(pin)) === JSON.stringify(pin)), `every vertex pin of a kept vertex is in the output, the same: ${input_pins_of_kept_vertices.length}`);
check(input_knots_of_kept_vertices.every((knot: { vertex: number; stroke_a: number; stroke_b: number }) => output_knot_keys.get(knot_key(knot)) === JSON.stringify(knot)), `every smooth knot at a kept vertex is in the output, the same: ${input_knots_of_kept_vertices.length}`);

// Nothing left that names something gone, and no bone name left.
console.log("\nthe output on its own:");
const output_vertex_ids = new Set(tablet_document.vertices.map((vertex) => vertex.id));
const output_stroke_ids = new Set(tablet_document.strokes.map((stroke) => stroke.id));
const output_patch_ids = new Set(tablet_document.patches.map((patch) => patch.id));
const dangling: string[] = [];
for (const stroke of tablet_document.strokes) {
  if (!output_vertex_ids.has(stroke.p0_vertex) || !output_vertex_ids.has(stroke.p3_vertex)) dangling.push(`stroke ${stroke.id} ends on a vertex that is gone`);
  if (stroke.closes_onto_stroke !== undefined && !output_stroke_ids.has(stroke.closes_onto_stroke)) dangling.push(`stroke ${stroke.id} closes onto a stroke that is gone`);
}
for (const patch of tablet_document.patches) if (!patch.strokes.every((stroke_id) => output_stroke_ids.has(stroke_id))) dangling.push(`patch ${patch.id} has a stroke that is gone`);
for (const pin of tablet_document.vertex_pins) if (!output_vertex_ids.has(pin.vertex) || !output_stroke_ids.has(pin.host_stroke)) dangling.push(`vertex pin of ${pin.vertex}`);
for (const pin of tablet_document.vertex_surface_pins) if (!output_vertex_ids.has(pin.vertex) || !output_patch_ids.has(pin.patch)) dangling.push(`surface pin of ${pin.vertex}`);
for (const knot of tablet_document.smooth_knots) if (!output_vertex_ids.has(knot.vertex) || !output_stroke_ids.has(knot.stroke_a) || !output_stroke_ids.has(knot.stroke_b)) dangling.push(`smooth knot at ${knot.vertex}`);
for (const sphere of tablet_document.spheres) if (!output_vertex_ids.has(sphere.center_vertex)) dangling.push(`sphere ${sphere.id}`);
check(dangling.length === 0, `nothing names a vertex, stroke or patch that is gone: ${dangling.length} (${dangling.slice(0, 5).join("; ")})`);
const output_named_count = tablet_document.strokes.filter((stroke) => stroke.converted_from_reference_bone !== undefined).length + tablet_document.patches.filter((patch) => patch.converted_from_reference_bone !== undefined).length;
check(output_named_count === 0, `no stroke or patch carries a bone name: ${output_named_count}`);
const largest_id_after = (items: { id: number }[]): number => items.reduce((largest, item) => Math.max(largest, item.id + 1), 0);
check(tablet_document.next_vertex_id >= largest_id_after(tablet_document.vertices) && tablet_document.next_stroke_id >= largest_id_after(tablet_document.strokes) && tablet_document.next_patch_id >= largest_id_after(tablet_document.patches), `the counters (${tablet_document.next_vertex_id}, ${tablet_document.next_stroke_id}, ${tablet_document.next_patch_id}) are unchanged and above every id`);

// The output as the app reads it and writes it again.
const reread_document = empty_document();
const reread_camera = default_camera();
check(apply_document_state(output_text, reread_document, reread_camera), "the app reads the output");
check(serialize_document_state(reread_document, reread_camera) === output_text, `the output reads and writes back byte-identical (${output_text.length} bytes)`);

console.log(`\nbefore: ${before_counts_text}`);
console.log(`after:  ${counts_text(tablet_document)}`);
console.log(`removed: ${removed_stroke_ids.size} strokes, ${removed_patch_ids.size} patches, ${removed_vertex_ids.size} vertices, ${vertex_pins_removed} vertex pins, ${surface_pins_removed} surface pins, ${smooth_knots_removed} smooth knots`);

writeFileSync(output_path, output_text);
console.log(`wrote ${output_path}: ${output_text.length} bytes (input ${input_text.length})`);
