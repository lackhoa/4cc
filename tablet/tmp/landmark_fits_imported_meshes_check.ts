// Checks the stored landmark fits (plan-bones-as-imported-meshes.md step 4, Q9 option A):
//   1. a point of an imported mesh placed exactly on a template stroke control point lands
//      where the fit's warp put that point, after the fitted document is written, read back
//      and its warps solved again from the file (the draw page's own placement,
//      imported_mesh_vertex_placement_of_landmark_fits); also with two fits in a row. The
//      fitted document's own points can differ from the warped point: a stroke's inner control
//      points are refitted as a planar cubic, pinned vertices ride their host, midline vertices
//      are put back on x = 0; those differences are printed apart.
//   2. a fitted document writes, reads and writes back byte-identical, keeps its fits through
//      an undo, and a document without fits read into the same object has none after.
//   3. the placement is mirror-symmetric on the real bones: |place(mirror p) - mirror(place p)|.
//   4. how far the fit moves each large bone (Q4) of the body skeleton.
// Then writes the two documents of the browser test (in documents/ of this checkout):
// tmp-head-fit-trial (the corrected head with its fit and some bones near the head in its
// list) and tmp-head-fit-trial-without-fits (the same without its fits: the bones unmoved).
// The byte-identical round trip of the documents without fits is
// tmp/imported_meshes_document_round_trip_check.ts.
// Run from tablet/:
//   npx tsx tmp/landmark_fits_imported_meshes_check.ts <scan head document path>
// The scan head is a copy of the main model (skull-zanatomy); it is only read.
import { readFileSync, writeFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { ImportedMesh, LandmarkPair, TabletDocument, empty_document, stroke_control_points } from "../src/document";
import { begin_history_step, create_history_state, end_history_step, undo } from "../src/history";
import { ThinPlateWarp, fitted_document_from_landmark_pairs, imported_mesh_vertex_placement_of_landmark_fits, mirrored_landmark_pairs, thin_plate_warp_from_landmarks, thin_plate_warp_point } from "../src/landmark_fit";
import { V3, v3, v3_add, v3_length, v3_scale, v3_sub } from "../src/math";
import { NativeHeadLandmarksFile, native_head_fit, scan_head_prepared_for_native_fit } from "../src/native_head_fit";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { frankfurt_coordinates, frankfurt_frame_from_landmarks, parse_landmarks_file, parse_obj_mesh_raw } from "../src/reference";
import { WORLD_PER_MM } from "../src/reference_skull_view";

const MM_PER_WORLD = 1 / WORLD_PER_MM;
let failure_count = 0;

function check(is_ok: boolean, what: string): void {
  console.log(`${is_ok ? "ok  " : "FAIL"} ${what}`);
  if (!is_ok) failure_count++;
}

function read_document(text: string, what: string): TabletDocument {
  const tablet_document = empty_document();
  if (!apply_document_state(text, tablet_document, default_camera())) throw new Error(`could not read ${what}`);
  return tablet_document;
}

function document_text(tablet_document: TabletDocument): string {
  return serialize_document_state(tablet_document, default_camera());
}

function mm(distance_in_world: number): string {
  return `${(distance_in_world * MM_PER_WORLD).toExponential(3)} mm`;
}

const scan_head_path = process.argv[2];
if (scan_head_path === undefined) throw new Error("usage: npx tsx tmp/landmark_fits_imported_meshes_check.ts <scan head document path>");
const scan_head = read_document(readFileSync(scan_head_path, "utf8"), scan_head_path);
const native_head = read_document(readFileSync("documents/native-head.json", "utf8"), "documents/native-head.json");
const pairs_file: NativeHeadLandmarksFile = JSON.parse(readFileSync("fit-landmarks/native-head.json", "utf8"));
console.log(`scan head ${scan_head_path}: ${scan_head.strokes.length} strokes, ${scan_head.vertices.length} vertices; landmark file: ${pairs_file.landmarks.length} landmarks, stiffness ${pairs_file.stiffness}`);
check(scan_head.landmark_fits === undefined, "the scan head has no fits of its own");

// The first fit: the corrected head, the fit corrected_head_document_from_landmarks makes
// (the page's write button). That function refuses a result with a vertex at x < 0, and the
// main model has one before any fit (vertex 252, a skull-layer vertex at x = -45 mm, y = -668 mm),
// so the fit is called here without that refusal; the vertices with x < 0 are printed.
const template_of_first_fit = scan_head_prepared_for_native_fit(scan_head);
const corrected = native_head_fit(template_of_first_fit, native_head, pairs_file, pairs_file.stiffness);
if (corrected.unplaced_landmark_messages.length > 0) throw new Error(corrected.unplaced_landmark_messages[0]);
if (corrected.fitted_document === null) throw new Error("the fit of the corrected head has no warp");
const corrected_head = corrected.fitted_document;
console.log(`vertices at x < 0: in the scan head ${scan_head.vertices.filter((vertex) => vertex.position.x < -1e-7).map((vertex) => vertex.id).join(", ")}; in the corrected head ${corrected_head.vertices.filter((vertex) => vertex.position.x < -1e-7).map((vertex) => vertex.id).join(", ")}`);
// The warp of that fit, solved here from pairs built here, the way native_head_fit builds them.
const first_fit_pairs: LandmarkPair[] = [];
for (const placed of corrected.placed_landmarks) first_fit_pairs.push(...mirrored_landmark_pairs(placed.template_position, placed.target_position));
const first_warp = thin_plate_warp_from_landmarks(first_fit_pairs, pairs_file.stiffness);
if (first_warp === null) throw new Error("no warp for the first fit");
check(corrected_head.landmark_fits?.length === 1, `the corrected head carries one fit (${corrected_head.landmark_fits?.length})`);
check(JSON.stringify(corrected_head.landmark_fits![0]) === JSON.stringify({ landmark_pairs: first_fit_pairs, stiffness: pairs_file.stiffness }), `the stored fit is the pairs the warp was solved from (${first_fit_pairs.length} pairs from ${corrected.placed_landmarks.length} landmarks) and the stiffness`);

// Written and read back.
const corrected_head_text = document_text(corrected_head);
const corrected_head_read_back = read_document(corrected_head_text, "the written corrected head");
check(document_text(corrected_head_read_back) === corrected_head_text, `the fitted document writes, reads and writes back byte-identical (${corrected_head_text.length} bytes)`);

// Test 1: a mesh point on each template stroke control point, placed from the file's fits.
type StrokePointLanding = {
  largest_distance_to_warped_point: number;
  largest_distance_of_free_endpoint: number;
  largest_distance_of_pinned_endpoint: number;
  largest_distance_of_midline_endpoint: number;
  largest_distance_of_inner_control_point: number;
  free_endpoint_count: number;
  pinned_endpoint_count: number;
  midline_endpoint_count: number;
  inner_control_point_count: number;
};

// `template` is the template of the first fit; `warps` the warps as solved by hand, in order;
// `fitted` the document of the last fit, read back from its file.
function stroke_point_landing(template: TabletDocument, warps: ThinPlateWarp[], fitted: TabletDocument): StrokePointLanding {
  const place_vertex = imported_mesh_vertex_placement_of_landmark_fits(fitted.landmark_fits ?? []);
  const pinned_vertex_ids = new Set([...fitted.vertex_pins.map((pin) => pin.vertex), ...fitted.vertex_surface_pins.map((pin) => pin.vertex)]);
  const landing: StrokePointLanding = {
    largest_distance_to_warped_point: 0,
    largest_distance_of_free_endpoint: 0,
    largest_distance_of_pinned_endpoint: 0,
    largest_distance_of_midline_endpoint: 0,
    largest_distance_of_inner_control_point: 0,
    free_endpoint_count: 0,
    pinned_endpoint_count: 0,
    midline_endpoint_count: 0,
    inner_control_point_count: 0,
  };
  const fitted_stroke_by_id = new Map(fitted.strokes.map((stroke) => [stroke.id, stroke]));
  for (const template_stroke of template.strokes) {
    const template_points = stroke_control_points(template_stroke, template);
    const fitted_stroke = fitted_stroke_by_id.get(template_stroke.id)!;
    const fitted_points = stroke_control_points(fitted_stroke, fitted);
    for (const point_name of ["p0", "p1", "p2", "p3"] as const) {
      const placed = place_vertex(template_points[point_name]);
      let warped = template_points[point_name];
      for (const warp of warps) warped = thin_plate_warp_point(warp, warped);
      landing.largest_distance_to_warped_point = Math.max(landing.largest_distance_to_warped_point, v3_length(v3_sub(placed, warped)));
      const distance_to_fitted_point = v3_length(v3_sub(placed, fitted_points[point_name]));
      if (point_name === "p1" || point_name === "p2") {
        landing.inner_control_point_count++;
        landing.largest_distance_of_inner_control_point = Math.max(landing.largest_distance_of_inner_control_point, distance_to_fitted_point);
        continue;
      }
      let vertex_id = template_stroke.p0_vertex;
      if (point_name === "p3") vertex_id = template_stroke.p3_vertex;
      if (pinned_vertex_ids.has(vertex_id)) {
        landing.pinned_endpoint_count++;
        landing.largest_distance_of_pinned_endpoint = Math.max(landing.largest_distance_of_pinned_endpoint, distance_to_fitted_point);
      } else if (fitted_points[point_name].x === 0) {
        landing.midline_endpoint_count++;
        landing.largest_distance_of_midline_endpoint = Math.max(landing.largest_distance_of_midline_endpoint, distance_to_fitted_point);
      } else {
        landing.free_endpoint_count++;
        landing.largest_distance_of_free_endpoint = Math.max(landing.largest_distance_of_free_endpoint, distance_to_fitted_point);
      }
    }
  }
  return landing;
}

function print_stroke_point_landing(what: string, landing: StrokePointLanding): void {
  check(landing.largest_distance_to_warped_point === 0, `${what}: a mesh point on a template stroke control point lands on the warped point, largest distance ${mm(landing.largest_distance_to_warped_point)}`);
  console.log(`     against the fitted document's own points: free endpoints (${landing.free_endpoint_count}) ${mm(landing.largest_distance_of_free_endpoint)}, pinned endpoints (${landing.pinned_endpoint_count}) ${mm(landing.largest_distance_of_pinned_endpoint)}, midline endpoints (${landing.midline_endpoint_count}) ${mm(landing.largest_distance_of_midline_endpoint)}, inner control points, the planar-cubic refit (${landing.inner_control_point_count}) ${mm(landing.largest_distance_of_inner_control_point)}`);
}

print_stroke_point_landing("one fit", stroke_point_landing(template_of_first_fit, [first_warp], corrected_head_read_back));

// The second fit, on the read-back corrected head: a dozen of its free vertices pulled 3%
// away from a point in the middle of the head and 2 mm down, each with its mirror image.
const pinned_vertex_ids_of_corrected_head = new Set([...corrected_head_read_back.vertex_pins.map((pin) => pin.vertex), ...corrected_head_read_back.vertex_surface_pins.map((pin) => pin.vertex)]);
const free_vertices = corrected_head_read_back.vertices.filter((vertex) => vertex.position.x > 0.01 && !pinned_vertex_ids_of_corrected_head.has(vertex.id));
const second_fit_pairs: LandmarkPair[] = [];
const head_middle = v3(0, 0, 0.05);
for (let i = 0; i < 12; i++) {
  const template_position = free_vertices[Math.floor((i * free_vertices.length) / 12)].position;
  const target_position = v3_add(v3_add(head_middle, v3_scale(v3_sub(template_position, head_middle), 1.03)), v3(0, -2 * WORLD_PER_MM, 0));
  second_fit_pairs.push(...mirrored_landmark_pairs(template_position, target_position));
}
const second_warp = thin_plate_warp_from_landmarks(second_fit_pairs, pairs_file.stiffness);
if (second_warp === null) throw new Error("no warp for the second fit");
const twice_fitted = fitted_document_from_landmark_pairs(corrected_head_read_back, second_fit_pairs, pairs_file.stiffness);
if (twice_fitted === null) throw new Error("no second fit");
check(twice_fitted.landmark_fits?.length === 2, `a second fit appends a second entry (${twice_fitted.landmark_fits?.length} fits)`);
check(corrected_head_read_back.landmark_fits?.length === 1, "the template of the second fit still has one fit");
const twice_fitted_text = document_text(twice_fitted);
const twice_fitted_read_back = read_document(twice_fitted_text, "the twice fitted document");
check(document_text(twice_fitted_read_back) === twice_fitted_text, `the twice fitted document writes, reads and writes back byte-identical (${twice_fitted_text.length} bytes)`);
print_stroke_point_landing("two fits", stroke_point_landing(template_of_first_fit, [first_warp, second_warp], twice_fitted_read_back));

// Test 2, the fitted case: through an undo, and no fits left over by the next document read.
const history = create_history_state();
begin_history_step(history, twice_fitted_read_back);
twice_fitted_read_back.strokes.pop();
end_history_step(history, twice_fitted_read_back, "test edit");
undo(history, twice_fitted_read_back);
check(document_text(twice_fitted_read_back) === twice_fitted_text, "after an edit and its undo the twice fitted document writes the same bytes, fits included");
const native_head_text = readFileSync("documents/native-head.json", "utf8");
const camera_of_native_head = default_camera();
check(apply_document_state(native_head_text, twice_fitted_read_back, camera_of_native_head), "a document without fits reads into the one that had two");
check(twice_fitted_read_back.landmark_fits === undefined, "the previous document's fits do not stay");
check(serialize_document_state(twice_fitted_read_back, camera_of_native_head) === native_head_text, "and it writes back byte-identical, with the camera it was read with");

// 3 and 4: the large bones of the body skeleton, in world units as the draw page has them.
const LARGE_BONE_OBJECT_NAMES = [
  "Humerus.l", "Radius.l", "Ulna.l", "Femur.l", "Tibia.l", "Fibula.l", "Patella.l", "Hip bone.l", "Clavicle.l", "Scapula.l",
  "First rib.l", "Second rib.l", "Third rib.l", "Fourth rib.l", "Fifth rib.l", "Sixth rib.l", "Seventh rib.l", "Eighth rib.l", "Ninth rib.l", "Tenth rib.l", "Eleventh rib.l", "Twelfth rib.l",
  "Manubrium of sternum", "Body of sternum", "Xiphoid process",
];
const REFERENCE_MODELS_DIRECTORY = "../data/reference-models";
const skull_frame = frankfurt_frame_from_landmarks(parse_landmarks_file(readFileSync(`${REFERENCE_MODELS_DIRECTORY}/z-anatomy-head-skull.landmarks.txt`, "utf8")));
if (skull_frame === null) throw new Error("no Frankfurt frame from the skull landmarks");
const skeleton = parse_obj_mesh_raw(readFileSync(`${REFERENCE_MODELS_DIRECTORY}/z-anatomy-body-skeleton.obj`, "utf8"));
if (skeleton === null) throw new Error("body skeleton unreadable");
function object_vertices_in_world(object_name: string): V3[] {
  const file_indices = new Set<number>();
  skeleton!.triangle_object_names.forEach((name, triangle) => {
    if (name !== object_name) return;
    for (let corner = 0; corner < 3; corner++) file_indices.add(skeleton!.triangle_indices[3 * triangle + corner]);
  });
  return [...file_indices].map((index) => v3_scale(frankfurt_coordinates(skull_frame!, skeleton!.positions[index]), WORLD_PER_MM));
}

const mirror = (p: V3): V3 => v3(-p.x, p.y, p.z);
const place_by_one_fit = imported_mesh_vertex_placement_of_landmark_fits(corrected_head_read_back.landmark_fits!);
const place_by_two_fits = imported_mesh_vertex_placement_of_landmark_fits(twice_fitted.landmark_fits!);
let largest_asymmetry_of_one_fit = 0;
let largest_asymmetry_of_two_fits = 0;
console.log("\nhow far the fit of the corrected head moves each bone (mm): largest, mean; where the bone is (y range, mm)");
for (const object_name of LARGE_BONE_OBJECT_NAMES) {
  const vertices = object_vertices_in_world(object_name);
  let largest_move = 0;
  let move_sum = 0;
  let lowest_y = Infinity;
  let highest_y = -Infinity;
  for (const p of vertices) {
    const placed = place_by_one_fit(p);
    const move = v3_length(v3_sub(placed, p));
    largest_move = Math.max(largest_move, move);
    move_sum += move;
    lowest_y = Math.min(lowest_y, p.y);
    highest_y = Math.max(highest_y, p.y);
    largest_asymmetry_of_one_fit = Math.max(largest_asymmetry_of_one_fit, v3_length(v3_sub(place_by_one_fit(mirror(p)), mirror(placed))));
    largest_asymmetry_of_two_fits = Math.max(largest_asymmetry_of_two_fits, v3_length(v3_sub(place_by_two_fits(mirror(p)), mirror(place_by_two_fits(p)))));
  }
  console.log(`  ${object_name.padEnd(22)} ${(largest_move * MM_PER_WORLD).toFixed(1).padStart(7)} ${((move_sum / vertices.length) * MM_PER_WORLD).toFixed(1).padStart(7)}   y ${(lowest_y * MM_PER_WORLD).toFixed(0)} .. ${(highest_y * MM_PER_WORLD).toFixed(0)}   (${vertices.length} vertices)`);
}
check(largest_asymmetry_of_one_fit < 1e-9, `mirror symmetry over the large bones, one fit: largest |place(mirror p) - mirror(place p)| ${mm(largest_asymmetry_of_one_fit)}`);
check(largest_asymmetry_of_two_fits < 1e-9, `mirror symmetry over the large bones, two fits: ${mm(largest_asymmetry_of_two_fits)}`);
let largest_landmark_y = -Infinity;
let lowest_landmark_y = Infinity;
for (const pair of first_fit_pairs) {
  largest_landmark_y = Math.max(largest_landmark_y, pair.template_position.y);
  lowest_landmark_y = Math.min(lowest_landmark_y, pair.template_position.y);
}
console.log(`the landmarks of the first fit lie at y ${(lowest_landmark_y * MM_PER_WORLD).toFixed(0)} .. ${(largest_landmark_y * MM_PER_WORLD).toFixed(0)} mm`);
console.log(`the first fit's affine part: shift ${JSON.stringify(first_warp.affine[0])}, x ${JSON.stringify(first_warp.affine[1])}, y ${JSON.stringify(first_warp.affine[2])}, z ${JSON.stringify(first_warp.affine[3])}`);

// The documents of the browser test: the corrected head with bones near the head, written
// through a read-back so the key order is the one the app writes.
const BONES_NEAR_THE_HEAD = ["Clavicle.l", "First rib.l", "Second rib.l", "Third rib.l", "Manubrium of sternum", "Body of sternum"];
const imported_meshes_near_the_head: ImportedMesh[] = BONES_NEAR_THE_HEAD.map((object_name) => ({ reference_file: "z-anatomy-body-skeleton.obj", object_name }));
const trial = read_document(corrected_head_text, "the corrected head");
trial.imported_meshes = imported_meshes_near_the_head;
const trial_text = document_text(read_document(document_text(trial), "the trial"));
check(document_text(read_document(trial_text, "the trial")) === trial_text, "the trial document writes, reads and writes back byte-identical");
writeFileSync("documents/tmp-head-fit-trial.json", trial_text);
const trial_without_fits = read_document(trial_text, "the trial");
delete trial_without_fits.landmark_fits;
writeFileSync("documents/tmp-head-fit-trial-without-fits.json", document_text(trial_without_fits));
console.log(`wrote documents/tmp-head-fit-trial.json (${trial_text.length} bytes) and documents/tmp-head-fit-trial-without-fits.json: ${BONES_NEAR_THE_HEAD.join(", ")}`);

// The shape of one stored fit, its first pair.
console.log(`a stored fit: {"landmark_pairs": [${JSON.stringify(corrected_head.landmark_fits![0].landmark_pairs[0])}, ... ${first_fit_pairs.length} pairs], "stiffness": ${corrected_head.landmark_fits![0].stiffness}}`);

console.log(failure_count === 0 ? "all checks passed" : `${failure_count} check(s) FAILED`);
process.exit(failure_count === 0 ? 0 : 1);
