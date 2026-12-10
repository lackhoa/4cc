// Page `try-body-fit` (plan-body-landmarks.md step 7): every bone of the man warped by one
// fit of the Loomis girl head's pairs and the figure drawing's body pairs (src/body_fit.ts),
// with the numbers that say whether one fit holds: the head against the head-only fit, the
// long limb bones' lengths and bends, the midline.
// Writes nothing. "fit again" reads the template, the Loomis landmarks and the figure marks
// again and solves again.
// URL parameters: template=<document> (default skull-zanatomy, the main model, which holds the
// 18 body points; a worktree without them passes tmp-body-landmarks-with-points),
// view=front|side, unwarped=1.
// The fit runs in the man's pose: the arms' and the legs' marks are turned to his directions
// (posed_body_landmarks); fit-body-to-figure-drawing shows those turns on the drawing.
import "../../pages.css";
import { BODY_LANDMARK_NAMES, BodyLandmark } from "../../src/body_landmarks";
import { BodyFit, head_distance_from_head_only_fit, measure_limb_bones, midline_check, posed_body_landmarks, solve_body_fit } from "../../src/body_fit";
import { OrbitCamera, camera_drawn_view_projection, camera_eye, default_camera } from "../../src/camera";
import { TabletDocument, empty_document } from "../../src/document";
import { load_body_skeleton_obj_world, load_skull_mandible_teeth_mesh } from "../../src/drawing_page_meshes";
import { attach_orbit_controls } from "../../src/explainer/orbit_controls";
import {
  FigureDrawingFrame, FigureDrawingMarksFile, body_landmarks_of_figure_drawing, fetch_figure_drawing_marks_file, figure_drawing_frame, figure_height_world, figure_to_man_height_ratio,
  loomis_chin_bottom_row_pixels,
} from "../../src/figure_drawing_frame";
import { thin_plate_warp_point } from "../../src/landmark_fit";
import { FitLandmarksFile, LOOMIS_GIRL_FIT_LANDMARKS_NAME, fetch_fit_landmarks_file } from "../../src/loomis_girl_plate";
import { V2, V3, v3, v3_length, v3_sub } from "../../src/math";
import { apply_document_state } from "../../src/persistence";
import { create_translucent_mesh, draw_mesh_solid, draw_mesh_translucent, set_translucent_mesh } from "../../src/render";
import { mesh_vertices_of, screen_pixel_of_world } from "../../src/bone_mesh_vertices";
import { RawObjMesh } from "../../src/reference";

const PAGE_NAME = "try-body-fit";
const MM_PER_METER = 1000;
const url_parameters = new URLSearchParams(window.location.search);
const TEMPLATE_DOCUMENT_NAME = url_parameters.get("template") ?? "skull-zanatomy";

// ---- state --------------------------------------------------------------------------

// The man's bones as loaded (world units, unwarped), each a triangle list of corners.
type BoneTriangles = { corner_positions: V3[] };
let skull_triangles: BoneTriangles | null = null;
let skeleton_triangles: BoneTriangles | null = null;
let bone_vertices_by_object_name = new Map<string, V3[]>();

// What the last "fit again" read.
type FitInputs = { template_document: TabletDocument; loomis_file: FitLandmarksFile; marks_file: FigureDrawingMarksFile; frame: FigureDrawingFrame; drawn: BodyLandmark[] };
let fit_inputs: FitInputs | null = null;
let fit: BodyFit | null = null;
let posed: BodyLandmark[] = [];
let failure_message = "";

const unwarped_checkbox = document.getElementById("unwarped_visible") as HTMLInputElement;
const marks_checkbox = document.getElementById("marks_visible") as HTMLInputElement;
const fit_status = document.getElementById("fit_status")!;
const body_canvas = document.getElementById("body_canvas") as HTMLCanvasElement;
const overlay_canvas = document.getElementById("body_overlay_canvas") as HTMLCanvasElement;
document.getElementById("template_name")!.textContent = TEMPLATE_DOCUMENT_NAME;

if (url_parameters.get("unwarped") === "1") unwarped_checkbox.checked = true;

// ---- loading --------------------------------------------------------------------------

async function fetch_template_document(): Promise<TabletDocument | null> {
  const response = await fetch(`/api/documents/${encodeURIComponent(TEMPLATE_DOCUMENT_NAME)}`, { cache: "no-store" });
  if (!response.ok) {
    console.error(`${PAGE_NAME}: document ${TEMPLATE_DOCUMENT_NAME}: status ${response.status}`);
    return null;
  }
  const template_document = empty_document();
  if (!apply_document_state(await response.text(), template_document, default_camera())) {
    console.error(`${PAGE_NAME}: document ${TEMPLATE_DOCUMENT_NAME} unreadable`);
    return null;
  }
  console.log(`${PAGE_NAME}: template ${TEMPLATE_DOCUMENT_NAME}, ${template_document.vertices.length} vertices`);
  return template_document;
}

function bone_triangles_of_skeleton(skeleton: RawObjMesh): BoneTriangles {
  return { corner_positions: skeleton.triangle_indices.map((index) => skeleton.positions[index]) };
}

function group_skeleton_vertices_by_object_name(skeleton: RawObjMesh): Map<string, V3[]> {
  const indices_by_object_name = new Map<string, Set<number>>();
  skeleton.triangle_object_names.forEach((object_name, triangle) => {
    let indices = indices_by_object_name.get(object_name);
    if (indices === undefined) {
      indices = new Set();
      indices_by_object_name.set(object_name, indices);
    }
    for (let corner = 0; corner < 3; corner++) indices.add(skeleton.triangle_indices[3 * triangle + corner]);
  });
  const grouped = new Map<string, V3[]>();
  for (const [object_name, indices] of indices_by_object_name) grouped.set(object_name, [...indices].map((index) => skeleton.positions[index]));
  return grouped;
}

async function load_bones(): Promise<void> {
  const [skull, skeleton] = await Promise.all([load_skull_mandible_teeth_mesh(PAGE_NAME), load_body_skeleton_obj_world(PAGE_NAME)]);
  if (skull === null || skeleton === null) {
    failure_message = "could not load the man's bones (data/reference-models)";
    console.error(`${PAGE_NAME}: ${failure_message}`);
    return;
  }
  skull_triangles = { corner_positions: skull.triangle_positions };
  skeleton_triangles = bone_triangles_of_skeleton(skeleton);
  bone_vertices_by_object_name = group_skeleton_vertices_by_object_name(skeleton);
  console.log(`${PAGE_NAME}: bones loaded, ${skull.triangle_positions.length / 3} skull triangles, ${skeleton.triangle_indices.length / 3} skeleton triangles`);
}

// Reads the three files again and solves the fit again.
async function fit_again(): Promise<void> {
  fit_status.textContent = "fitting…";
  const [template_document, loomis_file, marks_file] = await Promise.all([fetch_template_document(), fetch_fit_landmarks_file(LOOMIS_GIRL_FIT_LANDMARKS_NAME), fetch_figure_drawing_marks_file()]);
  if (template_document === null || loomis_file === null || marks_file === null) {
    failure_message = "could not read the template, the Loomis landmarks or the figure marks (is the server running?)";
    update_everything();
    return;
  }
  try {
    const frame = figure_drawing_frame(marks_file.frame_marks, loomis_chin_bottom_row_pixels(loomis_file));
    const drawn = body_landmarks_of_figure_drawing(frame, marks_file, template_document);
    fit_inputs = { template_document, loomis_file, marks_file, frame, drawn };
    failure_message = "";
  } catch (error) {
    // A missing body point in the template or a missing mark: say which, keep nothing.
    failure_message = String(error);
    console.error(`${PAGE_NAME}: `, error);
    fit_inputs = null;
  }
  solve();
}

function solve(): void {
  fit = null;
  posed = [];
  if (fit_inputs !== null) {
    try {
      const height_ratio = figure_to_man_height_ratio(fit_inputs.template_document, fit_inputs.frame, fit_inputs.marks_file);
      posed = posed_body_landmarks(fit_inputs.template_document, fit_inputs.drawn, height_ratio);
      fit = solve_body_fit(fit_inputs.template_document, fit_inputs.loomis_file, posed);
      if (fit === null) failure_message = "the landmarks cannot be fitted (two on the same template point?)";
    } catch (error) {
      failure_message = String(error);
      console.error(`${PAGE_NAME}: `, error);
    }
  }
  rebuild_meshes();
  update_everything();
}

// ---- meshes -----------------------------------------------------------------------------

const gl = body_canvas.getContext("webgl", { premultipliedAlpha: false });
if (gl === null) console.error(`${PAGE_NAME}: no WebGL, the bones cannot be shown`);
const fitted_mesh = gl === null ? null : create_translucent_mesh(gl);
const unwarped_mesh = gl === null ? null : create_translucent_mesh(gl);

const BONE_COLOR = v3(0.86, 0.82, 0.74);
const UNWARPED_COLOR = v3(0.45, 0.62, 0.95);

// NOTE: the lit triangles (lit_triangle_vertices, mesh_vertices_of) and the marks'
// projection (screen_pixel_of_world) are in src/bone_mesh_vertices.ts, shared with the model
// pane of fit-body-to-figure-drawing.

// Each corner warped once per distinct position object (a mesh shares them between its triangles).
function warped_corner_positions(corner_positions: readonly V3[], warp: (p: V3) => V3): V3[] {
  const warped_by_position = new Map<V3, V3>();
  return corner_positions.map((p) => {
    let warped = warped_by_position.get(p);
    if (warped === undefined) {
      warped = warp(p);
      warped_by_position.set(p, warped);
    }
    return warped;
  });
}

function rebuild_meshes(): void {
  if (fitted_mesh === null || unwarped_mesh === null || skull_triangles === null || skeleton_triangles === null) return;
  const unwarped_sets = [skull_triangles.corner_positions, skeleton_triangles.corner_positions];
  set_translucent_mesh(unwarped_mesh, mesh_vertices_of(unwarped_sets, UNWARPED_COLOR, 0.12));
  if (fit === null) {
    set_translucent_mesh(fitted_mesh, new Float32Array(0));
    return;
  }
  const started = performance.now();
  const warp = fit.warp;
  const warp_point = (p: V3): V3 => thin_plate_warp_point(warp, p);
  const warped_sets = unwarped_sets.map((corners) => warped_corner_positions(corners, warp_point));
  set_translucent_mesh(fitted_mesh, mesh_vertices_of(warped_sets, BONE_COLOR, 1));
  console.log(`${PAGE_NAME}: warped the bones in ${(performance.now() - started).toFixed(0)} ms`);
}

// ---- drawing ------------------------------------------------------------------------------

// Orthographic, so the front and side views compare with the drawing.
// The fitted figure spans y +0.13 (head top) to -1.13 (feet): the view holds it with a margin.
const camera: OrbitCamera = { pivot: v3(0, -0.5, 0), yaw: 0, pitch: 0, distance: 1.7, is_orthographic: true };
if (url_parameters.get("view") === "side") camera.yaw = Math.PI / 2; // from the figure's left: the face looks to the left of the picture, as in the drawing

function draw_marks(width: number, height: number): void {
  const context = overlay_canvas.getContext("2d")!;
  const device_pixel_ratio = window.devicePixelRatio || 1;
  overlay_canvas.width = Math.round(width * device_pixel_ratio);
  overlay_canvas.height = Math.round(height * device_pixel_ratio);
  context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  if (!marks_checkbox.checked || fit_inputs === null) return;
  // NOTE: camera_screen_projector is perspective only, so the marks are projected through
  // the same matrix the bones are drawn with.
  const m = camera_drawn_view_projection(camera, width / height);
  const project = (p: V3): V2 => screen_pixel_of_world(m, width, height, p);
  for (const target of posed) {
    const drawn_target = fit_inputs.drawn.find((landmark) => landmark.vertex_name === target.vertex_name)!.target_position;
    const target_pixel = project(target.target_position);
    if (v3_length(v3_sub(drawn_target, target.target_position)) > 1e-6) {
      const drawn_pixel = project(drawn_target);
      context.strokeStyle = "rgba(200, 200, 200, 0.8)";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(drawn_pixel.x, drawn_pixel.y);
      context.lineTo(target_pixel.x, target_pixel.y);
      context.stroke();
      context.beginPath();
      context.arc(drawn_pixel.x, drawn_pixel.y, 4, 0, 2 * Math.PI);
      context.stroke();
    }
    context.fillStyle = "#f2c94c";
    context.beginPath();
    context.arc(target_pixel.x, target_pixel.y, 3.5, 0, 2 * Math.PI);
    context.fill();
  }
}

function draw_body_view(): void {
  if (gl === null || fitted_mesh === null || unwarped_mesh === null) return;
  const device_pixel_ratio = window.devicePixelRatio || 1;
  const width = body_canvas.clientWidth;
  const height = body_canvas.clientHeight;
  body_canvas.width = Math.round(width * device_pixel_ratio);
  body_canvas.height = Math.round(height * device_pixel_ratio);
  gl.viewport(0, 0, body_canvas.width, body_canvas.height);
  gl.clearColor(0.078, 0.086, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (height === 0) return;
  const view_projection = camera_drawn_view_projection(camera, width / height);
  draw_mesh_solid(fitted_mesh, view_projection);
  if (unwarped_checkbox.checked) draw_mesh_translucent(unwarped_mesh, view_projection, camera_eye(camera));
  draw_marks(width, height);
}

// ---- numbers --------------------------------------------------------------------------------

function format_mm(length_meters: number): string {
  return (length_meters * MM_PER_METER).toFixed(1);
}

function update_numbers(): void {
  const text = document.getElementById("numbers_text")!;
  const tbody = document.querySelector("#limb_bone_table tbody")!;
  tbody.textContent = "";
  if (fit_inputs === null || fit === null) {
    text.textContent = "no fit";
    return;
  }
  const frame = fit_inputs.frame;
  const height = figure_height_world(frame, fit_inputs.marks_file);
  const head = head_distance_from_head_only_fit(fit_inputs.template_document, fit, fit_inputs.loomis_file);
  const midline = midline_check(fit.fitted_document);
  const pose_rule = "in the man's pose: elbow, wrist and fingertip from the drawing's shoulder, knee and ankle from the drawing's hip, along the man's directions at the drawing's lengths; heel and big toe at the man's offsets from his ankle, scaled by the drawing's foot length over his; a segment touching a removed limb point takes the man's length scaled by the height ratio";
  const drawn_names = new Set<string>(fit_inputs.drawn.map((landmark) => landmark.vertex_name));
  const removed_names = BODY_LANDMARK_NAMES.filter((name) => !drawn_names.has(name));
  let removed_text = "none removed";
  if (removed_names.length > 0) removed_text = `removed: ${removed_names.join(", ")}`;
  const lines = [
    `frame: ${frame.pixels_per_world_unit.toFixed(1)} drawing pixels per meter (figure head ${frame.figure_head_height_pixels} px = Loomis head ${format_mm(frame.loomis_head_height_world)} mm); figure height ${format_mm(height)} mm = ${(height / frame.loomis_head_height_world).toFixed(2)} heads`,
    `${fit.placed_landmarks.length} landmarks (${fit.placed_landmarks.length - posed.length} head, ${posed.length} body, ${removed_text}); ${pose_rule}`,
    `head vertices (at or above the lowest head landmark, ${head.vertex_count}) against the head-only fit: median ${format_mm(head.median)} mm, largest ${format_mm(head.largest)} mm, ${head.count_over_one_mm} over 1 mm`,
    `midline: ${midline.vertices_at_negative_x} document vertices at x < 0, ${midline.midline_vertices_off_zero} midline vertices off x = 0`,
  ];
  text.innerHTML = "";
  for (const line of lines) text.appendChild(document.createElement("div")).textContent = line;
  for (const bone of measure_limb_bones(bone_vertices_by_object_name, fit.warp)) {
    const cells = [bone.bone_name, format_mm(bone.length_before), format_mm(bone.length_after), (bone.length_after / bone.length_before).toFixed(3), format_mm(bone.bend)];
    const row = document.createElement("tr");
    for (const cell of cells) row.appendChild(document.createElement("td")).textContent = cell;
    tbody.appendChild(row);
  }
}

function update_everything(): void {
  fit_status.textContent = failure_message;
  if (bone_vertices_by_object_name.size > 0) update_numbers();
  draw_body_view();
}

// ---- wiring -------------------------------------------------------------------------------

attach_orbit_controls([body_canvas], camera, draw_body_view);
document.getElementById("fit_again_button")!.addEventListener("click", () => void fit_again());
unwarped_checkbox.addEventListener("change", draw_body_view);
marks_checkbox.addEventListener("change", draw_body_view);
document.getElementById("front_view_button")!.addEventListener("click", () => {
  camera.yaw = 0;
  camera.pitch = 0;
  draw_body_view();
});
document.getElementById("side_view_button")!.addEventListener("click", () => {
  camera.yaw = Math.PI / 2;
  camera.pitch = 0;
  draw_body_view();
});

void load_bones().then(() => fit_again());
