// One-off check for junction widths (plan-contour-width-where-it-lives Q11, Q12, step 2):
// what the version 5 -> 6 conversion (document_junction_values_from_stroke_widths) changes,
// per document. Read-only: it reads the files and converts in memory, nothing is written.
// Per document: how many stroke ends get a different width or lightness than the stroke's
// own old end number, counted over all strokes and over the strokes drawn whole in the
// picture (Stroke.drawn_whole_facing_within_turns), each with and without the inhibited
// strokes and the ends on a vertex pinned to a stroke. For `head-corrected` it also lists
// every changed width end of a stroke drawn whole, to compare with the table of Q11
// (16 ends on 14 of the 27 strokes drawn whole) and the 10 inhibited strokes of Q12.
// Usage (from tablet/): npx tsx tmp/junction_widths_conversion_stats.ts [--head-corrected <path>]
// The default head-corrected path is the main clone's, seen from a worktree's tablet/:
// ../../../code/tablet/documents/head-corrected.json.
import { readFileSync, readdirSync } from "node:fs";
import { default_camera } from "../src/camera";
import { Stroke, StrokeProfileKind, StrokeWidths, TabletDocument, empty_document, stroke_is_inhibited, stroke_lightness_profile, stroke_width_profile } from "../src/document";
import { apply_document_state } from "../src/persistence";

const head_corrected_flag_index = process.argv.indexOf("--head-corrected");
let head_corrected_path = "../../../code/tablet/documents/head-corrected.json";
if (head_corrected_flag_index >= 0) head_corrected_path = process.argv[head_corrected_flag_index + 1];

type OldStroke = { id: number; name?: string; radii?: StrokeWidths; lightness_additions?: StrokeWidths };
type ChangedEnd = { stroke: Stroke; end_index: 0 | 3; old_value: number; new_value: number; is_pinned_end: boolean };

// The paths to read: every file in documents/ except head-corrected*, then the main clone's
// head-corrected (the one with the plan's numbers).
const paths: string[] = [];
for (const file_name of readdirSync("documents").sort()) {
  if (!file_name.endsWith(".json")) continue;
  if (file_name.startsWith("head-corrected")) continue;
  paths.push(`documents/${file_name}`);
}
paths.push(head_corrected_path);

function changed_ends_of(
  tablet_document: TabletDocument, old_by_id: Map<number, OldStroke>, kind: StrokeProfileKind, pinned_vertices: Set<number>,
): ChangedEnd[] {
  const changed: ChangedEnd[] = [];
  for (const stroke of tablet_document.strokes) {
    const old_stroke = old_by_id.get(stroke.id)!;
    let old_profile: StrokeWidths = old_stroke.lightness_additions ?? [0, 0, 0, 0];
    if (kind === "width") old_profile = old_stroke.radii ?? [0.25, 0.25, 0.25, 0.25];
    let new_profile = stroke_lightness_profile(tablet_document, stroke);
    if (kind === "width") new_profile = stroke_width_profile(tablet_document, stroke);
    const ends: [0 | 3, number][] = [[0, stroke.p0_vertex], [3, stroke.p3_vertex]];
    for (const [end_index, vertex] of ends) {
      if (Math.abs(new_profile[end_index] - old_profile[end_index]) <= 1e-12) continue;
      changed.push({ stroke, end_index, old_value: old_profile[end_index], new_value: new_profile[end_index], is_pinned_end: pinned_vertices.has(vertex) });
    }
  }
  return changed;
}

function counts_line(label: string, changed: ChangedEnd[]): string {
  const without_inhibited = changed.filter((end) => !stroke_is_inhibited(end.stroke));
  const without_pinned = changed.filter((end) => !end.is_pinned_end);
  const without_both = without_inhibited.filter((end) => !end.is_pinned_end);
  const strokes_of = (ends: ChangedEnd[]): number => new Set(ends.map((end) => end.stroke.id)).size;
  return `  ${label}: all ${changed.length} ends on ${strokes_of(changed)} strokes;`
    + ` without inhibited ${without_inhibited.length} on ${strokes_of(without_inhibited)};`
    + ` without pinned ends ${without_pinned.length} on ${strokes_of(without_pinned)};`
    + ` without both ${without_both.length} on ${strokes_of(without_both)}`;
}

const label_of = (stroke: Stroke): string => stroke.name !== undefined ? `${stroke.id} ${stroke.name}` : `${stroke.id}`;

for (const path of paths) {
  const json = readFileSync(path, "utf8");
  const parsed = JSON.parse(json);
  const old_strokes: OldStroke[] = parsed.document.strokes;
  const old_by_id = new Map(old_strokes.map((stroke) => [stroke.id, stroke]));
  const tablet_document = empty_document();
  if (!apply_document_state(json, tablet_document, default_camera())) throw new Error(`could not load ${path}`);
  const pinned_vertices = new Set(tablet_document.vertex_pins.map((pin) => pin.vertex));
  const drawn_whole = tablet_document.strokes.filter((stroke) => (stroke.drawn_whole_facing_within_turns ?? 0) > 0);
  const drawn_whole_ids = new Set(drawn_whole.map((stroke) => stroke.id));
  const inhibited_count = tablet_document.strokes.filter((stroke) => stroke_is_inhibited(stroke)).length;
  const pinned_end_count = tablet_document.strokes.filter((stroke) => pinned_vertices.has(stroke.p0_vertex)).length
    + tablet_document.strokes.filter((stroke) => pinned_vertices.has(stroke.p3_vertex)).length;
  const width_changed = changed_ends_of(tablet_document, old_by_id, "width", pinned_vertices);
  const lightness_changed = changed_ends_of(tablet_document, old_by_id, "lightness", pinned_vertices);
  console.log(`${path}: version ${parsed.version}, ${tablet_document.strokes.length} strokes, ${drawn_whole.length} drawn whole, ${inhibited_count} inhibited, ${pinned_end_count} stroke ends on a pinned vertex`);
  console.log(counts_line("width, every stroke", width_changed));
  console.log(counts_line("width, drawn whole", width_changed.filter((end) => drawn_whole_ids.has(end.stroke.id))));
  console.log(counts_line("lightness, every stroke", lightness_changed));
  console.log(counts_line("lightness, drawn whole", lightness_changed.filter((end) => drawn_whole_ids.has(end.stroke.id))));
  if (path !== head_corrected_path) continue;
  console.log("  changed width ends of strokes drawn whole (stroke, end, old -> new):");
  for (const end of width_changed.filter((changed) => drawn_whole_ids.has(changed.stroke.id))) {
    const notes: string[] = [];
    if (stroke_is_inhibited(end.stroke)) notes.push("inhibited");
    if (end.is_pinned_end) notes.push("pinned end");
    console.log(`    ${label_of(end.stroke)}, p${end.end_index}, ${end.old_value.toPrecision(3)} -> ${end.new_value.toPrecision(3)} ${notes.join(", ")}`);
  }
  console.log("  inhibited strokes:");
  for (const stroke of tablet_document.strokes.filter((candidate) => stroke_is_inhibited(candidate))) {
    const profile = stroke_width_profile(tablet_document, stroke);
    console.log(`    ${label_of(stroke)}: ends now ${profile[0].toPrecision(3)}, ${profile[3].toPrecision(3)}`);
  }
}
