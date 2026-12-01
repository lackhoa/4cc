// One-off checks for junction widths (plan-contour-width-where-it-lives steps 2-3), on every
// file in documents/ plus the main clone's head-corrected. Read-only: files are read and
// changed in memory only. Throws on the first failed check, prints what each one covered.
// (a) Converted (loading a version 5 file), serialized and loaded again: the same document,
//     and no stroke carries `radii` or `lightness_additions`.
// (b) A document whose junctions all agree (every stroke ending at a vertex has the same end
//     numbers there; made so in memory, as tmp/junction_widths_mesh_dump_before.ts does)
//     reads the old four numbers of every stroke back; strokes with an end on a pinned
//     vertex are left out (that end reads its host, and the middles follow it).
// (c) Splitting a stroke keeps its sampled width and lightness within 1e-9: the halves'
//     profiles sampled along each half equal the old profile sampled along the stroke.
//     Inhibited strokes are left out (their halves are inhibited, middles 0).
// (d) An inhibited stroke's width profile is [start junction, 0, 0, end junction], also
//     for one inhibited after loading (set_stroke_inhibited).
// Usage (from tablet/): npx tsx tmp/junction_widths_asserts.ts [--head-corrected <path>]
import { readFileSync, readdirSync } from "node:fs";
import { default_camera } from "../src/camera";
import {
  StrokeWidths, TabletDocument, empty_document, set_stroke_inhibited, split_stroke, stroke_is_inhibited, stroke_lightness_profile,
  stroke_width_at, stroke_width_profile, vertex_junction_value,
} from "../src/document";
import { update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { stroke_length_fraction_at } from "../src/ribbon";

const head_corrected_flag_index = process.argv.indexOf("--head-corrected");
let head_corrected_path = "../../../code/tablet/documents/head-corrected.json";
if (head_corrected_flag_index >= 0) head_corrected_path = process.argv[head_corrected_flag_index + 1];

const paths: string[] = [];
for (const file_name of readdirSync("documents").sort()) {
  if (!file_name.endsWith(".json")) continue;
  if (file_name.startsWith("head-corrected")) continue;
  paths.push(`documents/${file_name}`);
}
paths.push(head_corrected_path);

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function loaded_document(json: string): TabletDocument {
  const tablet_document = empty_document();
  check(apply_document_state(json, tablet_document, default_camera()), "could not load");
  update_pinned_vertex_positions(tablet_document);
  return tablet_document;
}

type OldStroke = { p0_vertex: number; p3_vertex: number; radii?: number[]; lightness_additions?: number[] };

// The stored file with every junction's end numbers made equal: the max of the stored ones,
// 0 where an inhibited stroke ends (as in tmp/junction_widths_mesh_dump_before.ts).
function all_agreeing_file(json: string): string {
  const parsed = JSON.parse(json);
  const strokes: OldStroke[] = parsed.document.strokes;
  const junction_width = new Map<number, number>();
  const junction_lightness = new Map<number, number>();
  const inhibited_junctions = new Set<number>();
  for (const stroke of strokes) {
    const widths = stroke.radii ?? [0.25, 0.25, 0.25, 0.25];
    const lightness = stroke.lightness_additions ?? [0, 0, 0, 0];
    const is_inhibited = widths.every((width) => width === 0);
    const ends: [number, number][] = [[stroke.p0_vertex, 0], [stroke.p3_vertex, 3]];
    for (const [vertex, index] of ends) {
      if (is_inhibited) inhibited_junctions.add(vertex);
      junction_width.set(vertex, Math.max(junction_width.get(vertex) ?? -Infinity, widths[index]));
      junction_lightness.set(vertex, Math.max(junction_lightness.get(vertex) ?? -Infinity, lightness[index]));
    }
  }
  for (const stroke of strokes) {
    const widths = (stroke.radii ?? [0.25, 0.25, 0.25, 0.25]).slice();
    const lightness = (stroke.lightness_additions ?? [0, 0, 0, 0]).slice();
    const ends: [number, number][] = [[stroke.p0_vertex, 0], [stroke.p3_vertex, 3]];
    for (const [vertex, index] of ends) {
      widths[index] = inhibited_junctions.has(vertex) ? 0 : junction_width.get(vertex)!;
      lightness[index] = junction_lightness.get(vertex)!;
    }
    stroke.radii = widths;
    stroke.lightness_additions = lightness;
  }
  return JSON.stringify(parsed);
}

const SAMPLE_COUNT = 40;
const SPLIT_T = 0.37;
let largest_agreeing_difference = 0;
let largest_split_difference = 0;

for (const path of paths) {
  const json = readFileSync(path, "utf8");

  // (a)
  const converted = loaded_document(json);
  const serialized = serialize_document_state(converted, default_camera());
  const reloaded = loaded_document(serialized);
  check(JSON.stringify(reloaded) === JSON.stringify(converted), `${path}: (a) reloaded document differs`);
  for (const stroke of JSON.parse(serialized).document.strokes) {
    check(!("radii" in stroke) && !("lightness_additions" in stroke), `${path}: (a) stroke ${stroke.id} still carries old numbers`);
  }

  // (b)
  const agreeing_json = all_agreeing_file(json);
  const agreeing_old_strokes: OldStroke[] = JSON.parse(agreeing_json).document.strokes;
  const agreeing = loaded_document(agreeing_json);
  const pinned_vertices = new Set(agreeing.vertex_pins.map((pin) => pin.vertex));
  let compared_numbers = 0;
  let strokes_with_pinned_end = 0;
  agreeing.strokes.forEach((stroke, stroke_index) => {
    const old_stroke = agreeing_old_strokes[stroke_index];
    // A pinned end reads its host, so it is not the agreed number, and the stroke's middles
    // move with the straight run to it: the whole stroke is left out.
    const has_pinned_end = pinned_vertices.has(stroke.p0_vertex) || pinned_vertices.has(stroke.p3_vertex);
    if (has_pinned_end) strokes_with_pinned_end++;
    if (has_pinned_end) return;
    const pairs: [StrokeWidths, number[]][] = [
      [stroke_width_profile(agreeing, stroke), old_stroke.radii!],
      [stroke_lightness_profile(agreeing, stroke), old_stroke.lightness_additions!],
    ];
    for (const [new_profile, old_profile] of pairs) {
      for (let index = 0; index < 4; index++) {
        // An inhibited stroke's middles are 0 by its flag; the old ones were 0 too.
        const difference = Math.abs(new_profile[index] - old_profile[index]);
        largest_agreeing_difference = Math.max(largest_agreeing_difference, difference);
        check(difference <= 1e-12, `${path}: (b) stroke ${stroke.id} number ${index}: ${old_profile[index]} -> ${new_profile[index]}`);
        compared_numbers++;
      }
    }
  });

  // (c)
  let split_count = 0;
  for (const stroke_id of converted.strokes.map((stroke) => stroke.id)) {
    const tablet_document = loaded_document(json);
    const stroke = tablet_document.strokes.find((candidate) => candidate.id === stroke_id)!;
    if (stroke_is_inhibited(stroke)) continue;
    const old_widths = stroke_width_profile(tablet_document, stroke);
    const old_lightness = stroke_lightness_profile(tablet_document, stroke);
    const cut = stroke_length_fraction_at(stroke, tablet_document, SPLIT_T);
    const knot = split_stroke(tablet_document, stroke_id, SPLIT_T, null, cut);
    check(knot !== null, `${path}: (c) stroke ${stroke_id} did not split`);
    const second = tablet_document.strokes[tablet_document.strokes.length - 1];
    const halves: [StrokeWidths, StrokeWidths, number, number][] = [
      [stroke_width_profile(tablet_document, stroke), stroke_width_profile(tablet_document, second), 0, 0],
      [stroke_lightness_profile(tablet_document, stroke), stroke_lightness_profile(tablet_document, second), 0, 0],
    ];
    const olds = [old_widths, old_lightness];
    halves.forEach(([first_half, second_half], kind_index) => {
      for (let sample = 0; sample <= SAMPLE_COUNT; sample++) {
        const length_fraction = sample / SAMPLE_COUNT;
        const old_value = stroke_width_at(olds[kind_index], length_fraction);
        let new_value = stroke_width_at(second_half, (length_fraction - cut) / (1 - cut));
        if (length_fraction <= cut) new_value = stroke_width_at(first_half, length_fraction / cut);
        const difference = Math.abs(new_value - old_value);
        largest_split_difference = Math.max(largest_split_difference, difference);
        check(difference <= 1e-9, `${path}: (c) stroke ${stroke_id} at ${length_fraction}: ${old_value} -> ${new_value}`);
      }
    });
    split_count++;
  }

  // (d)
  let inhibited_count = 0;
  const inhibited_document = loaded_document(json);
  const first_drawn = inhibited_document.strokes.find((stroke) => !stroke_is_inhibited(stroke));
  if (first_drawn !== undefined) set_stroke_inhibited(first_drawn, true);
  for (const stroke of inhibited_document.strokes) {
    if (!stroke_is_inhibited(stroke)) continue;
    const profile = stroke_width_profile(inhibited_document, stroke);
    const start = vertex_junction_value(inhibited_document, stroke.p0_vertex, "width");
    const end = vertex_junction_value(inhibited_document, stroke.p3_vertex, "width");
    check(profile[0] === start && profile[1] === 0 && profile[2] === 0 && profile[3] === end, `${path}: (d) stroke ${stroke.id}: ${profile}`);
    inhibited_count++;
  }

  console.log(`${path}: (a) ok; (b) ${compared_numbers} numbers ok, ${strokes_with_pinned_end} strokes with a pinned end left out; (c) ${split_count} splits ok; (d) ${inhibited_count} inhibited ok`);
}
console.log(`largest difference: (b) ${largest_agreeing_difference}, (c) ${largest_split_difference}`);
