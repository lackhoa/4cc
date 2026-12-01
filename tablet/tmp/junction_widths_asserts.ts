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
// Style-mode editing (plan step 5), per file and on a small document built here:
// (e) A junction change (set_stroke_control_value on an end) moves that end of every stroke
//     ending there to the new number and keeps each stroke's middle offsets.
// (f) A middle change sets that middle and leaves both junctions and the other middle alone.
// (g) make_stroke_untouched deletes both offset pairs (absent, not [0, 0]) and the profiles
//     become the straight run between the junctions.
// (h) An end on a vertex pinned to a stroke is not written: nothing in the document changes.
// (i) A middle width number of an inhibited stroke is not written: nothing changes.
// (j) stroke_width_control_value_influence_at is exact: adding 1 to a number through
//     set_stroke_control_value changes the width at t by the influence at t.
// (k) A [0, 0] middle offsets pair (set in style mode, still touched) survives a save and load.
// Usage (from tablet/): npx tsx tmp/junction_widths_asserts.ts [--head-corrected <path>]
// head-corrected is checked only when its path is given.
import { readFileSync, readdirSync } from "node:fs";
import { default_camera } from "../src/camera";
import {
  SKULL_BONE_ID, Stroke, StrokeWidths, TabletDocument, add_straight_stroke, add_vertex, empty_document, make_stroke_untouched,
  pin_vertex_to_stroke, set_stroke_control_value, set_stroke_inhibited, split_stroke, stroke_control_value_is_editable,
  stroke_end_vertex, stroke_is_inhibited, stroke_is_touched, stroke_lightness_profile, stroke_width_at,
  stroke_width_control_value_influence_at, stroke_width_profile, vertex_junction_value,
} from "../src/document";
import { v3 } from "../src/math";
import { update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { stroke_length_fraction_at } from "../src/ribbon";

const head_corrected_flag_index = process.argv.indexOf("--head-corrected");

const paths: string[] = [];
for (const file_name of readdirSync("documents").sort()) {
  if (!file_name.endsWith(".json")) continue;
  if (file_name.startsWith("head-corrected")) continue;
  paths.push(`documents/${file_name}`);
}
if (head_corrected_flag_index >= 0) paths.push(process.argv[head_corrected_flag_index + 1]);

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
let largest_influence_difference = 0;

const PROFILE_KINDS: ("width" | "lightness")[] = ["width", "lightness"];

function profile_of(tablet_document: TabletDocument, stroke: Stroke, kind: "width" | "lightness"): StrokeWidths {
  if (kind === "width") return stroke_width_profile(tablet_document, stroke);
  return stroke_lightness_profile(tablet_document, stroke);
}

// What a style-mode edit of the stroke can change: its ends' own numbers and its offsets.
// Returns the function that puts them back as they were (absent stays absent).
function stroke_edit_snapshot(tablet_document: TabletDocument, stroke: Stroke): () => void {
  const ends = [stroke.p0_vertex, stroke.p3_vertex].map((vertex_id) => tablet_document.vertices.find((vertex) => vertex.id === vertex_id)!);
  const saved_ends = ends.map((vertex) => ({ vertex, width: vertex.width, lightness_addition: vertex.lightness_addition }));
  const saved_width_offsets = stroke.width_middle_offsets;
  const saved_lightness_offsets = stroke.lightness_middle_offsets;
  return () => {
    for (const saved of saved_ends) {
      delete saved.vertex.width;
      delete saved.vertex.lightness_addition;
      if (saved.width !== undefined) saved.vertex.width = saved.width;
      if (saved.lightness_addition !== undefined) saved.vertex.lightness_addition = saved.lightness_addition;
    }
    delete stroke.width_middle_offsets;
    delete stroke.lightness_middle_offsets;
    if (saved_width_offsets !== undefined) stroke.width_middle_offsets = saved_width_offsets;
    if (saved_lightness_offsets !== undefined) stroke.lightness_middle_offsets = saved_lightness_offsets;
  };
}

type StyleModeCounts = {
  junction_changes: number; // (e) strokes whose end was checked
  middle_changes: number; // (f)
  untouched: number; // (g)
  pinned_ends: number; // (h)
  inhibited_middles: number; // (i)
  influences: number; // (j)
  influences_left_out: number; // (j) ends of strokes with an end riding a stroke
  zero_pair_round_trips: number; // (k)
};

// (e) to (k) on one document; every edit is undone before the next.
function check_style_mode_edits(tablet_document: TabletDocument, name: string): StyleModeCounts {
  const counts: StyleModeCounts = { junction_changes: 0, middle_changes: 0, untouched: 0, pinned_ends: 0, inhibited_middles: 0, influences: 0, influences_left_out: 0, zero_pair_round_trips: 0 };
  const pinned_vertices = new Set(tablet_document.vertex_pins.map((pin) => pin.vertex));

  // (e)
  for (const vertex of tablet_document.vertices) {
    if (pinned_vertices.has(vertex.id)) continue;
    const ending = tablet_document.strokes.filter((stroke) => stroke.p0_vertex === vertex.id || stroke.p3_vertex === vertex.id);
    if (ending.length === 0) continue;
    for (const kind of PROFILE_KINDS) {
      const offsets_before = ending.map((stroke) => JSON.stringify([stroke.width_middle_offsets, stroke.lightness_middle_offsets]));
      const old_value = vertex_junction_value(tablet_document, vertex.id, kind);
      const new_value = old_value + 0.37;
      const restore = stroke_edit_snapshot(tablet_document, ending[0]);
      const index_on_first = ending[0].p0_vertex === vertex.id ? 0 : 3;
      set_stroke_control_value(tablet_document, ending[0], kind, index_on_first, new_value);
      ending.forEach((stroke, stroke_index) => {
        const profile = profile_of(tablet_document, stroke, kind);
        if (stroke.p0_vertex === vertex.id) check(profile[0] === new_value, `${name}: (e) stroke ${stroke.id} start ${kind} ${profile[0]}, expected ${new_value}`);
        if (stroke.p3_vertex === vertex.id) check(profile[3] === new_value, `${name}: (e) stroke ${stroke.id} end ${kind} ${profile[3]}, expected ${new_value}`);
        const offsets_after = JSON.stringify([stroke.width_middle_offsets, stroke.lightness_middle_offsets]);
        check(offsets_after === offsets_before[stroke_index], `${name}: (e) stroke ${stroke.id} offsets changed`);
        counts.junction_changes++;
      });
      restore();
      check(vertex_junction_value(tablet_document, vertex.id, kind) === old_value, `${name}: (e) vertex ${vertex.id} not restored`);
    }
  }

  for (const stroke of tablet_document.strokes) {
    // (f)
    for (const kind of PROFILE_KINDS) {
      for (const middle_index of [1, 2]) {
        if (!stroke_control_value_is_editable(tablet_document, stroke, kind, middle_index)) continue;
        const vertices_before = JSON.stringify(tablet_document.vertices);
        const before = profile_of(tablet_document, stroke, kind);
        const restore = stroke_edit_snapshot(tablet_document, stroke);
        const new_value = before[middle_index] + 0.21;
        set_stroke_control_value(tablet_document, stroke, kind, middle_index, new_value);
        const after = profile_of(tablet_document, stroke, kind);
        const other_middle = 3 - middle_index;
        check(Math.abs(after[middle_index] - new_value) <= 1e-12, `${name}: (f) stroke ${stroke.id} ${kind} middle ${middle_index}: ${after[middle_index]}, expected ${new_value}`);
        check(after[0] === before[0] && after[3] === before[3], `${name}: (f) stroke ${stroke.id} ${kind} ends moved`);
        check(after[other_middle] === before[other_middle], `${name}: (f) stroke ${stroke.id} ${kind} other middle moved`);
        check(JSON.stringify(tablet_document.vertices) === vertices_before, `${name}: (f) stroke ${stroke.id} changed a vertex`);
        check(stroke_is_touched(stroke), `${name}: (f) stroke ${stroke.id} not touched after a middle change`);
        restore();
        counts.middle_changes++;
      }
    }

    // (g)
    {
      const restore = stroke_edit_snapshot(tablet_document, stroke);
      make_stroke_untouched(stroke);
      check(!("width_middle_offsets" in stroke) && !("lightness_middle_offsets" in stroke), `${name}: (g) stroke ${stroke.id} still has an offsets field`);
      check(!stroke_is_touched(stroke), `${name}: (g) stroke ${stroke.id} still touched`);
      for (const kind of PROFILE_KINDS) {
        const profile = profile_of(tablet_document, stroke, kind);
        const start = profile[0];
        const end = profile[3];
        let expected: StrokeWidths = [start, start + (end - start) / 3, start + (2 * (end - start)) / 3, end];
        if (kind === "width" && stroke_is_inhibited(stroke)) expected = [start, 0, 0, end];
        for (let index = 0; index < 4; index++) {
          check(Math.abs(profile[index] - expected[index]) <= 1e-12, `${name}: (g) stroke ${stroke.id} ${kind} number ${index}: ${profile[index]}, expected ${expected[index]}`);
        }
      }
      restore();
      counts.untouched++;
    }

    // (h)
    for (const end_index of [0, 3]) {
      if (!pinned_vertices.has(stroke_end_vertex(stroke, end_index))) continue;
      for (const kind of PROFILE_KINDS) {
        check(!stroke_control_value_is_editable(tablet_document, stroke, kind, end_index), `${name}: (h) stroke ${stroke.id} pinned end ${end_index} editable`);
        const document_before = JSON.stringify(tablet_document);
        set_stroke_control_value(tablet_document, stroke, kind, end_index, 1.23);
        check(JSON.stringify(tablet_document) === document_before, `${name}: (h) stroke ${stroke.id} pinned end ${end_index} ${kind} was written`);
        counts.pinned_ends++;
      }
    }

    // (i)
    if (stroke_is_inhibited(stroke)) {
      for (const middle_index of [1, 2]) {
        check(!stroke_control_value_is_editable(tablet_document, stroke, "width", middle_index), `${name}: (i) stroke ${stroke.id} middle ${middle_index} editable`);
        const document_before = JSON.stringify(tablet_document);
        set_stroke_control_value(tablet_document, stroke, "width", middle_index, 1.23);
        check(JSON.stringify(tablet_document) === document_before, `${name}: (i) stroke ${stroke.id} inhibited middle ${middle_index} was written`);
        counts.inhibited_middles++;
      }
    }

    // (j): t in each number's zone (strongest_stroke_width_index_at), as a drag grabs it.
    // NOTE: an end of a stroke whose other end rides a stroke (VertexPin) is left out: that
    // host may end at the junction being changed (skull-zanatomy stroke 169: p3 rides stroke
    // 97, which starts at 169's p0), so the other end moves too and the closed-form influence
    // is not exact there; the drag then moves the edge a little more or less than the pen.
    const zone_t = [0.1, 0.4, 0.6, 0.9];
    const has_end_riding_a_stroke = pinned_vertices.has(stroke.p0_vertex) || pinned_vertices.has(stroke.p3_vertex);
    for (let width_index = 0; width_index < 4; width_index++) {
      if (!stroke_control_value_is_editable(tablet_document, stroke, "width", width_index)) continue;
      const is_end = width_index === 0 || width_index === 3;
      if (is_end && has_end_riding_a_stroke) counts.influences_left_out++;
      if (is_end && has_end_riding_a_stroke) continue;
      const t = zone_t[width_index];
      const restore = stroke_edit_snapshot(tablet_document, stroke);
      const before = stroke_width_profile(tablet_document, stroke);
      set_stroke_control_value(tablet_document, stroke, "width", width_index, before[width_index] + 1);
      const after = stroke_width_profile(tablet_document, stroke);
      const change = stroke_width_at(after, t) - stroke_width_at(before, t);
      const influence = stroke_width_control_value_influence_at(stroke, width_index, t);
      const difference = Math.abs(change - influence);
      largest_influence_difference = Math.max(largest_influence_difference, difference);
      check(difference <= 1e-9, `${name}: (j) stroke ${stroke.id} number ${width_index}: width changed ${change}, influence ${influence}`);
      restore();
      counts.influences++;
    }
  }

  // (k): the first untouched, not inhibited stroke gets a width middle set to the straight run
  // itself, so its pair is [0, 0].
  const untouched = tablet_document.strokes.find((stroke) => !stroke_is_touched(stroke) && !stroke_is_inhibited(stroke));
  if (untouched !== undefined) {
    const restore = stroke_edit_snapshot(tablet_document, untouched);
    set_stroke_control_value(tablet_document, untouched, "width", 1, stroke_width_profile(tablet_document, untouched)[1]);
    check(JSON.stringify(untouched.width_middle_offsets) === "[0,0]", `${name}: (k) stroke ${untouched.id} offsets ${JSON.stringify(untouched.width_middle_offsets)}`);
    const reloaded = loaded_document(serialize_document_state(tablet_document, default_camera()));
    const reloaded_stroke = reloaded.strokes.find((stroke) => stroke.id === untouched.id)!;
    check(JSON.stringify(reloaded_stroke.width_middle_offsets) === "[0,0]" && stroke_is_touched(reloaded_stroke), `${name}: (k) stroke ${untouched.id} lost its [0, 0] pair`);
    restore();
    counts.zero_pair_round_trips++;
  }
  return counts;
}

function counts_text(counts: StyleModeCounts): string {
  return `(e) ${counts.junction_changes} stroke ends, (f) ${counts.middle_changes} middles, (g) ${counts.untouched} untouched, `
    + `(h) ${counts.pinned_ends} pinned ends, (i) ${counts.inhibited_middles} inhibited middles, (j) ${counts.influences} influences (${counts.influences_left_out} ends left out), `
    + `(k) ${counts.zero_pair_round_trips} [0, 0] round trips ok`;
}

// A small document with every case: junction b shared by three strokes (one touched, one
// inhibited), and a vertex pinned to a stroke at the end of a fourth.
function style_mode_test_document(): TabletDocument {
  const tablet_document = empty_document();
  const a = add_vertex(tablet_document, v3(0, 0, 0), SKULL_BONE_ID);
  const b = add_vertex(tablet_document, v3(1, 0, 0), SKULL_BONE_ID);
  const c = add_vertex(tablet_document, v3(2, 0, 0), SKULL_BONE_ID);
  const d = add_vertex(tablet_document, v3(1, 1, 0), SKULL_BONE_ID);
  const e = add_vertex(tablet_document, v3(1.5, 0.5, 0), SKULL_BONE_ID);
  const f = add_vertex(tablet_document, v3(2, 1, 0), SKULL_BONE_ID);
  const touched = add_straight_stroke(tablet_document, a, b, "skull");
  const host = add_straight_stroke(tablet_document, b, c, "skull");
  const inhibited = add_straight_stroke(tablet_document, b, d, "skull");
  add_straight_stroke(tablet_document, e, f, "skull");
  tablet_document.vertices.find((vertex) => vertex.id === a)!.width = 0.6;
  tablet_document.vertices.find((vertex) => vertex.id === b)!.width = 0.9;
  tablet_document.vertices.find((vertex) => vertex.id === b)!.lightness_addition = 0.2;
  const touched_stroke = tablet_document.strokes.find((stroke) => stroke.id === touched)!;
  touched_stroke.width_middle_offsets = [0.3, -0.1];
  touched_stroke.lightness_middle_offsets = [0.05, 0];
  tablet_document.strokes.find((stroke) => stroke.id === host)!.width_middle_offsets = [0.2, 0.2];
  set_stroke_inhibited(tablet_document.strokes.find((stroke) => stroke.id === inhibited)!, true);
  pin_vertex_to_stroke(tablet_document, e, host);
  update_pinned_vertex_positions(tablet_document);
  return tablet_document;
}

{
  const counts = check_style_mode_edits(style_mode_test_document(), "built document");
  check(counts.pinned_ends > 0 && counts.inhibited_middles > 0 && counts.zero_pair_round_trips > 0, "built document: a case was not reached");
  console.log(`built document: ${counts_text(counts)}`);
}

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

  // (e) to (k)
  console.log(`${path}: ${counts_text(check_style_mode_edits(loaded_document(json), path))}`);
}
console.log(`largest difference: (b) ${largest_agreeing_difference}, (c) ${largest_split_difference}, (j) ${largest_influence_difference}`);
if (head_corrected_flag_index < 0) console.log("head-corrected not checked (pass --head-corrected <path> to check it)");
