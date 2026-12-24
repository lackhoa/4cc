// Gets the versions of a drawing ready for a slider page: build_slider_page.py runs this.
//   node <bundle> <job.json>
// Reads the document files named in the job and prints them as one JSON object, by name, with
// - everything below `show_above_meters` left out (a smaller page, more shapes per second),
// - no bones' meshes and no animations: she stands still at rest,
// - the numbers that may be absent written out, so that every version has the same numbers.
import { readFileSync, writeFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { DEFAULT_JUNCTION_WIDTH, TabletDocument, delete_stroke, empty_document, vertex_by_id } from "../src/document";
import { apply_document_state } from "../src/persistence";

type PrepareJob = { documents: Record<string, string>; show_above_meters: number | null; output: string };

function document_from_file(path: string): TabletDocument {
  const loaded = empty_document();
  if (!apply_document_state(readFileSync(path, "utf8"), loaded, default_camera())) throw new Error(`cannot read the document ${path}`);
  return loaded;
}

function delete_lines_below(tablet_document: TabletDocument, lowest_y: number): void {
  const is_below = (vertex: number) => vertex_by_id(tablet_document, vertex).position.y < lowest_y;
  const strokes_below = tablet_document.strokes.filter((stroke) => is_below(stroke.p0_vertex) && is_below(stroke.p3_vertex));
  for (const id of strokes_below.map((stroke) => stroke.id)) delete_stroke(tablet_document, id);
}

// Each of these values means the same as leaving the number out.
function write_out_absent_numbers(tablet_document: TabletDocument): void {
  for (const vertex of tablet_document.vertices) {
    vertex.width ??= DEFAULT_JUNCTION_WIDTH;
    vertex.fade ??= 0;
  }
  for (const stroke of tablet_document.strokes) {
    if (stroke.is_inhibited !== true) stroke.width_middle_offsets ??= [0, 0];
    stroke.fade_middle_offsets ??= [0, 0];
  }
}

const job: PrepareJob = JSON.parse(readFileSync(process.argv[2], "utf8"));
const prepared: Record<string, unknown> = {};
for (const [name, path] of Object.entries(job.documents)) {
  const tablet_document = document_from_file(path);
  if (job.show_above_meters !== null) delete_lines_below(tablet_document, job.show_above_meters);
  tablet_document.imported_meshes = [];
  tablet_document.animations = [];
  write_out_absent_numbers(tablet_document);
  const file = JSON.parse(readFileSync(path, "utf8"));
  prepared[name] = { version: file.version, camera: default_camera(), document: tablet_document };
  console.log(`${name}: ${tablet_document.strokes.length} lines`);
}
writeFileSync(job.output, JSON.stringify(prepared));
