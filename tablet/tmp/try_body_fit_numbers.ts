// Steps 5 and 7 of plan-body-landmarks.md in numbers: the figure drawing's frame, its body
// marks in the world frame next to the man's points, and the one fit of the man (Loomis
// head pairs + the drawing's body pairs, src/body_fit.ts) in the man's pose, with what
// the try-body-fit page shows: head vertices against the head-only fit, the long limb bones'
// lengths and bends, the midline checks.
// Reads fit-landmarks/figure-drawing-body.json when it exists, else the starting marks
// (src/figure_drawing_frame.ts). With --write-starting-marks writes the starting marks to
// fit-landmarks/figure-drawing-body.json (refuses when the file exists). Writes nothing else.
// Usage (from tablet/):
//   npx --no-install tsx tmp/try_body_fit_numbers.ts [--template <document name>] [--write-starting-marks]
// The template defaults to skull-zanatomy (the main model, which holds the 18 body points);
// in the body-landmarks worktree pass --template tmp-body-landmarks-with-points.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { BODY_LANDMARK_NAMES, template_named_vertex_world_position } from "../src/body_landmarks";
import { head_distance_from_head_only_fit, measure_limb_bones, midline_check, posed_body_landmarks, solve_body_fit } from "../src/body_fit";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document } from "../src/document";
import {
  FIGURE_DRAWING_MARKS_NAME, FigureDrawingMarksFile, body_landmarks_of_figure_drawing, figure_drawing_frame, figure_height_world, figure_to_man_height_ratio, loomis_chin_bottom_row_pixels,
  starting_figure_drawing_marks_file,
} from "../src/figure_drawing_frame";
import { thin_plate_warp_point } from "../src/landmark_fit";
import { FitLandmarksFile, template_point_world_position } from "../src/loomis_girl_plate";
import { V3, v3_length, v3_scale, v3_sub } from "../src/math";
import { apply_document_state } from "../src/persistence";
import { frankfurt_coordinates, frankfurt_frame_from_landmarks, parse_landmarks_file, parse_obj_mesh_raw } from "../src/reference";
import { WORLD_PER_MM } from "../src/reference_skull_view";

const TABLET_DIRECTORY = `${import.meta.dirname}/..`;
const LOOMIS_LANDMARKS_PATH = `${TABLET_DIRECTORY}/fit-landmarks/loomis-school-girl.json`;
const FIGURE_MARKS_PATH = `${TABLET_DIRECTORY}/fit-landmarks/${FIGURE_DRAWING_MARKS_NAME}.json`;
const REFERENCE_MODELS_DIRECTORY = `${TABLET_DIRECTORY}/../data/reference-models`;
const SKELETON_FILE_PATH = `${REFERENCE_MODELS_DIRECTORY}/z-anatomy-body-skeleton.obj`;
const SKULL_LANDMARKS_FILE_PATH = `${REFERENCE_MODELS_DIRECTORY}/z-anatomy-head-skull.landmarks.txt`;
const MM_PER_METER = 1000;

function format_mm_vector(p: V3): string {
  const mm = v3_scale(p, MM_PER_METER);
  return `(${mm.x.toFixed(0).padStart(5)}, ${mm.y.toFixed(0).padStart(6)}, ${mm.z.toFixed(0).padStart(5)})`;
}

function format_mm(length_meters: number): string {
  return (length_meters * MM_PER_METER).toFixed(1);
}

function read_template_document(name: string): TabletDocument {
  const document_path = `${TABLET_DIRECTORY}/documents/${name}.json`;
  const tablet_document = empty_document();
  if (!apply_document_state(readFileSync(document_path, "utf8"), tablet_document, default_camera())) throw new Error(`could not read ${document_path}`);
  console.log(`read ${document_path}: ${tablet_document.vertices.length} vertices, ${tablet_document.strokes.length} strokes`);
  return tablet_document;
}

// Every bone of the body skeleton file by object name, world units, as drawing_page_meshes.ts
// places them.
function bone_vertices_by_object_name(): Map<string, V3[]> {
  const frame = frankfurt_frame_from_landmarks(parse_landmarks_file(readFileSync(SKULL_LANDMARKS_FILE_PATH, "utf8")));
  if (frame === null) throw new Error(`no Frankfurt frame from ${SKULL_LANDMARKS_FILE_PATH}`);
  const raw = parse_obj_mesh_raw(readFileSync(SKELETON_FILE_PATH, "utf8"));
  if (raw === null) throw new Error(`${SKELETON_FILE_PATH} unreadable`);
  const file_indices_by_object_name = new Map<string, Set<number>>();
  raw.triangle_object_names.forEach((object_name, triangle) => {
    let file_indices = file_indices_by_object_name.get(object_name);
    if (file_indices === undefined) {
      file_indices = new Set();
      file_indices_by_object_name.set(object_name, file_indices);
    }
    for (let corner = 0; corner < 3; corner++) file_indices.add(raw.triangle_indices[3 * triangle + corner]);
  });
  const bones = new Map<string, V3[]>();
  for (const [object_name, file_indices] of file_indices_by_object_name) {
    bones.set(object_name, [...file_indices].map((file_index) => v3_scale(frankfurt_coordinates(frame, raw.positions[file_index]), WORLD_PER_MM)));
  }
  console.log(`read ${SKELETON_FILE_PATH}: ${bones.size} objects`);
  return bones;
}

function main(): void {
  const args = process.argv.slice(2);
  const template_argument_index = args.indexOf("--template");
  let template_name = "skull-zanatomy";
  if (template_argument_index >= 0) template_name = args[template_argument_index + 1];
  const writes_starting_marks = args.includes("--write-starting-marks");

  if (writes_starting_marks) {
    if (existsSync(FIGURE_MARKS_PATH)) throw new Error(`${FIGURE_MARKS_PATH} exists; not overwriting it`);
    writeFileSync(FIGURE_MARKS_PATH, JSON.stringify(starting_figure_drawing_marks_file(), null, 1));
    console.log(`wrote the starting marks to ${FIGURE_MARKS_PATH}`);
  }
  let marks_file: FigureDrawingMarksFile = starting_figure_drawing_marks_file();
  if (existsSync(FIGURE_MARKS_PATH)) {
    marks_file = JSON.parse(readFileSync(FIGURE_MARKS_PATH, "utf8")) as FigureDrawingMarksFile;
    console.log(`read ${FIGURE_MARKS_PATH}: ${marks_file.body_marks.length} body marks`);
  } else {
    console.log(`no ${FIGURE_MARKS_PATH}: using the starting marks`);
  }
  const loomis_file = JSON.parse(readFileSync(LOOMIS_LANDMARKS_PATH, "utf8")) as FitLandmarksFile;
  const template_document = read_template_document(template_name);

  // ---- the frame
  const frame = figure_drawing_frame(marks_file.frame_marks, loomis_chin_bottom_row_pixels(loomis_file));
  const height = figure_height_world(frame, marks_file);
  console.log("\n=== frame");
  console.log(`Loomis head height ${format_mm(frame.loomis_head_height_world)} mm (chin bottom row ${loomis_chin_bottom_row_pixels(loomis_file).toFixed(2)}), chin world y ${format_mm(frame.chin_world_y)} mm`);
  console.log(`figure head height ${frame.figure_head_height_pixels} px (front ${marks_file.frame_marks.front_chin_row_pixels - marks_file.frame_marks.front_head_top_row_pixels}, side ${marks_file.frame_marks.side_chin_row_pixels - marks_file.frame_marks.side_head_top_row_pixels})`);
  console.log(`scale ${frame.pixels_per_world_unit.toFixed(1)} px per meter; front midline column ${frame.front_midline_column_pixels}, side ear canal column ${frame.side_ear_canal_column_pixels}, front chin row ${frame.front_chin_row_pixels}, side rows = front rows + ${frame.side_row_offset_pixels}`);
  console.log(`figure height ${format_mm(height)} mm = ${(height / frame.loomis_head_height_world).toFixed(2)} heads`);

  // ---- the marks against the man
  const man_head_top_y = Math.max(...template_document.vertices.map((vertex) => vertex.position.y));
  const man_heel_y = template_named_vertex_world_position(template_document, "heel").y;
  const man_height = man_head_top_y - man_heel_y;
  const height_ratio = height / man_height;
  console.log(`\n=== body marks (world mm) against the man's points scaled by the height ratio ${height_ratio.toFixed(3)} (man ${format_mm(man_height)} mm, template top to heel)`);
  const drawn = body_landmarks_of_figure_drawing(frame, marks_file, template_document);
  const chin_bottom_landmark = loomis_file.landmarks.find((landmark) => landmark.name === "chin bottom")!;
  const man_chin = template_point_world_position(template_document, chin_bottom_landmark.template_point);
  if (man_chin === null) throw new Error("the template has no point for the Loomis \"chin bottom\" landmark");
  const man_chin_y = man_chin.y;
  for (const landmark of drawn) {
    const man = template_named_vertex_world_position(template_document, landmark.vertex_name);
    // The man scaled about his chin's height, so the two sit at the same chin.
    const man_scaled = { x: man.x * height_ratio, y: frame.chin_world_y + (man.y - man_chin_y) * height_ratio, z: man.z * height_ratio };
    console.log(`  ${landmark.vertex_name.padEnd(22)} drawing ${format_mm_vector(landmark.target_position)}  man scaled ${format_mm_vector(man_scaled)}  apart ${format_mm(v3_length(v3_sub(landmark.target_position, man_scaled))).padStart(6)}`);
  }

  // ---- the fit, in the man's pose
  const bones = bone_vertices_by_object_name();
  console.log("\n=== fit, in the man's pose");
  // The pose's ratio (for segments a removed landmark leaves undrawn) is the one the pages use:
  // highest vertex to the lower foot mark, not the top-to-heel one printed above.
  const pose_height_ratio = figure_to_man_height_ratio(template_document, frame, marks_file);
  console.log(`  the pose's height ratio (figure_to_man_height_ratio) ${pose_height_ratio.toFixed(4)}`);
  const posed = posed_body_landmarks(template_document, drawn, pose_height_ratio);
  for (const landmark of posed) {
    const drawn_target = drawn.find((d) => d.vertex_name === landmark.vertex_name)!.target_position;
    const moved = v3_length(v3_sub(landmark.target_position, drawn_target));
    if (moved > 1e-9) console.log(`  posed ${landmark.vertex_name.padEnd(20)} ${format_mm_vector(landmark.target_position)} (${format_mm(moved)} mm from the drawn mark)`);
  }
  const fit = solve_body_fit(template_document, loomis_file, posed);
  if (fit === null) throw new Error("the fit cannot be solved");
  const head = head_distance_from_head_only_fit(template_document, fit, loomis_file);
  console.log(`  head vertices vs the head-only fit (${head.vertex_count} vertices): median ${format_mm(head.median)} mm, largest ${format_mm(head.largest)} mm, ${head.count_over_one_mm} over 1 mm`);
  for (const bone of measure_limb_bones(bones, fit.warp)) {
    console.log(`  ${bone.bone_name.padEnd(10)} axis ${format_mm(bone.length_before)} -> ${format_mm(bone.length_after)} mm, bend ${format_mm(bone.bend)} mm`);
  }
  // The stored side's bones too (`.l`, x > 0 before the fit): none may cross x = 0.
  let bone_vertices_crossing = 0;
  for (const [object_name, positions] of bones) {
    if (!object_name.endsWith(".l")) continue;
    for (const p of positions) {
      if (thin_plate_warp_point(fit.warp, p).x < 0) bone_vertices_crossing++;
    }
  }
  const midline = midline_check(fit.fitted_document);
  console.log(`  midline: ${midline.vertices_at_negative_x} document vertices at x < 0, ${midline.midline_vertices_off_zero} midline vertices off x = 0; ${bone_vertices_crossing} stored-side bone vertices warped to x < 0`);
  for (const name of BODY_LANDMARK_NAMES) {
    const fitted_vertex = fit.fitted_document.vertices.find((vertex) => vertex.name === name)!;
    const target = posed.find((landmark) => landmark.vertex_name === name)!.target_position;
    const miss = v3_length(v3_sub(fitted_vertex.position, target));
    if (miss > 0.0005) console.log(`  ${name} misses its target by ${format_mm(miss)} mm`);
  }
}

main();
