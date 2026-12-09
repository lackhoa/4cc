// Page `test-bone-shape-cuts` (plan-bone-patches-from-simple-shape-refined-by-cuts.md step 2):
// the draw editor (start_sketchpad, the same tools as /draw/) on one bone of the body
// skeleton alone. `?bone=<exact object name>` picks the bone; the list at the bottom left
// reloads the page on another one. The reference mesh is that bone alone, where it sits in
// the body (load_body_skeleton_obj_world, not turned upright).
//
// The drawing is `bone-by-hand-<slug>` (bone_drawing_name), one per bone, with its own
// localStorage keys and view settings. Opening a bone writes nothing: while its drawing has
// no file, the editor shows the bone alone, framed by the camera (a view pose, as a view link
// gives one), with the toolbar hidden and autosave OFF (SketchpadSetup.missing_document_is_expected),
// and a "make the drawing" button. That button creates the file, empty, with the camera
// framed on the bone, and reloads the page into the editor. Later openings keep the camera
// the user left (localStorage `<prefix>_camera_meters` wins over the file's camera).
//
// A left-side arm or leg bone (is_left_limb_bone_name, plan-put-a-bone-drawing-into-the-main-model.md
// Q7) has no file of its own: the page is a window onto the main model (`skull-zanatomy`).
// The editor opens on the bone's part of it, the lines and patches carrying the bone's name
// (GET /api/main-model-bone?bone=, vite.config.ts), and every save replaces exactly that part
// in the main model, on the server (POST, same address; SketchpadSetup.document_url). A bone
// the main model has nothing for opens as an empty drawing in the editor; nothing is written
// until it has lines. The camera is framed on the bone until the user moves it (localStorage
// `<prefix>_camera_meters`): the main model's own camera is of the whole body. The name
// `bone-by-hand-<slug>` stays as the editor's document name (the docs label, a fork's
// `-conflict-NN` file) and for the localStorage keys and view settings; its file, where an
// older one exists, is neither read nor written.
//
// Without `?bone=`, or with a name the skeleton does not have, the page shows the list and
// a line saying so, and starts no editor (it writes nothing).
//
// The bone panel sits above the editor's selection readout (bottom left), and moves up as
// the readout grows (keep_bone_panel_above_selection_readout).
//
// Step 9, the program's result over the user's model:
// - The program's shape at the "Cuts" slider: tube_patches_of_bone_mesh with the "rings" and
//   "points per ring" settings, then one cut per slider step (next_cut_of_bone_shape_patches,
//   bone_shape_patches_with_cut), made in a worker (test_bone_shape_cuts_worker.ts) one state
//   at a time and kept per setting, so the slider goes back without making anything again.
// - The switch "program" shows its lines over the drawing through
//   SketchpadSetup.comparison_overlay: drawn on top in their own color, seen through the
//   bone, never picked, never saved. Lines only: the overlay draws on top of everything, so a
//   filled patch would hide the drawing.
// - Two rows of numbers, the distances of Q6 (distances_between_bone_mesh_and_patches) and
//   the patch count: the user's model (bone_shape_patches_of_document on the bone's layer,
//   after each edit, a little later) and the program's at the slider's state; the same
//   whether the switch is on or off.
// - "start from tube" writes the program's first shape into the user's drawing through the
//   server, only while the drawing is empty; the editor takes it over as a change from
//   another tab (its 2 s poll). Only shown once the drawing has a file (always, for a bone
//   that is part of the main model: it writes into that part).

import { default_camera, OrbitCamera } from "./camera";
import { ConvertedBone, PointsPerRing, add_converted_bone_to_document } from "./convert_reference_bone_meshes_to_patches";
import { BoneShapePatches, bone_shape_patches_of_document, distances_between_bone_mesh_and_patches, tube_patches_of_bone_mesh } from "./cut_simple_shape_to_bone_mesh";
import { Layer, TabletDocument, bezier_point, empty_document, stroke_control_points } from "./document";
import { is_arm_bone_name, is_leg_bone_name, load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { is_left_limb_bone_name } from "./limb_bone_names";
import { MAIN_MODEL_DOCUMENT_NAME } from "./main_model_bone_part";
import { V3, v3, v3_length, v3_scale, v3_sub } from "./math";
import { default_page_view_settings, load_page_view_settings, page_view_settings_name } from "./page_view_settings";
import { append_patch_geometry_mesh_with_normals, cached_patch_geometry, create_patch_geometry_cache } from "./patch";
import { apply_document_state, serialize_document_state } from "./persistence";
import { reference_mesh_from_positions } from "./reference";
import { WORLD_PER_MM } from "./reference_skull_view";
import { start_sketchpad } from "./sketchpad";
import { create_vertex_sink, vertex_sink_view } from "./vertex_sink";
import { ViewPose, empty_view_pose } from "./view_link";

const PAGE_NAME = "test-bone-shape-cuts";
const BONE_URL_PARAM = "bone";
const BONE_DRAWING_NAME_START = "bone-by-hand-";

const bone_panel_message = document.getElementById("bone_panel_message") as HTMLParagraphElement;
const bone_list = document.getElementById("bone_list") as HTMLUListElement;
const bone_panel = document.getElementById("bone_panel") as HTMLDivElement;
const make_drawing_button = document.getElementById("make_drawing_button") as HTMLButtonElement;
// The gap between the selection readout's top and the bone panel's bottom, in CSS pixels.
const BONE_PANEL_GAP_ABOVE_READOUT_PIXELS = 8;

const program_controls = document.getElementById("program_controls") as HTMLDivElement;
const program_switch = document.getElementById("program_switch") as HTMLInputElement;
const ring_count_select = document.getElementById("ring_count_select") as HTMLSelectElement;
const points_per_ring_select = document.getElementById("points_per_ring_select") as HTMLSelectElement;
const cuts_slider = document.getElementById("cuts_slider") as HTMLInputElement;
const cuts_value = document.getElementById("cuts_value") as HTMLSpanElement;
const program_status = document.getElementById("program_status") as HTMLParagraphElement;
const user_patch_count = document.getElementById("user_patch_count") as HTMLTableCellElement;
const user_bone_to_patch = document.getElementById("user_bone_to_patch") as HTMLTableCellElement;
const user_patch_to_bone = document.getElementById("user_patch_to_bone") as HTMLTableCellElement;
const program_row_name = document.getElementById("program_row_name") as HTMLTableCellElement;
const program_patch_count = document.getElementById("program_patch_count") as HTMLTableCellElement;
const program_bone_to_patch = document.getElementById("program_bone_to_patch") as HTMLTableCellElement;
const program_patch_to_bone = document.getElementById("program_patch_to_bone") as HTMLTableCellElement;
const start_from_tube_button = document.getElementById("start_from_tube_button") as HTMLButtonElement;

// The program's lines: a magenta no line of the editor has (#program_row_name in
// index.html names the row of numbers in it), each line drawn as this many straight pieces.
const PROGRAM_LINE_COLOR = { r: 1.0, g: 0.3, b: 0.85 };
const PROGRAM_LINE_PIECES = 16;
// The program's fills: lit as the editor lights its patches, in a magenta tint, so they read
// apart from the fills of the user's own patches (the editor's blue-grey).
const PROGRAM_FILL_COLOR = { r: 0.8, g: 0.5, b: 0.75 };
// The user's numbers are measured this long after the last edit.
const USER_NUMBERS_DELAY_MS = 400;

// The bone name lower-cased, each run of characters other than a-z and 0-9 turned into one
// "-", no "-" at the ends: "Femur.l" -> "bone-by-hand-femur-l".
function bone_drawing_name(bone_name: string): string {
  const lower_case = bone_name.toLowerCase();
  const dashed = lower_case.replace(/[^a-z0-9]+/g, "-");
  const slug = dashed.replace(/^-+|-+$/g, "");
  return `${BONE_DRAWING_NAME_START}${slug}`;
}

function show_message(text: string, is_error: boolean): void {
  bone_panel_message.textContent = text;
  bone_panel_message.classList.toggle("is_error", is_error);
}

// One link per bone, sorted; the bone shown is highlighted.
function fill_bone_list(bone_names: string[], picked_bone_name: string | null): void {
  bone_list.replaceChildren();
  for (const bone_name of bone_names) {
    const link = document.createElement("a");
    link.href = `?${BONE_URL_PARAM}=${encodeURIComponent(bone_name)}`;
    link.textContent = bone_name;
    if (bone_name === picked_bone_name) link.classList.add("is_picked");
    const item = document.createElement("li");
    item.append(link);
    bone_list.append(item);
  }
  const picked_link = bone_list.querySelector("a.is_picked");
  if (picked_link !== null) picked_link.scrollIntoView({ block: "center" });
}

// A text field right above the list: the list then shows only the bones whose name holds every
// word typed (split at white space, upper and lower case alike, any order); empty = all bones.
// The sketchpad's shortcut keys listen on window and not all of them skip a focused field
// ("i", "o", "a", Ctrl+Z do not), so the field keeps its key presses to itself.
function add_bone_search_field(): void {
  const field = document.createElement("input");
  field.type = "search";
  field.placeholder = "search bones";
  field.autocomplete = "off";
  field.spellcheck = false;
  field.addEventListener("keydown", (event) => event.stopPropagation());
  field.addEventListener("input", () => {
    const words = field.value.toLowerCase().split(/\s+/).filter((word) => word !== "");
    for (const item of Array.from(bone_list.children) as HTMLLIElement[]) {
      const bone_name = (item.textContent ?? "").toLowerCase();
      item.hidden =!words.every((word) => bone_name.includes(word));
    }
  });
  bone_list.before(field);
}

// The toolbar and the layer panel are only for a bone; without one the page is the list.
function hide_editor_controls(): void {
  (document.getElementById("toolbar") as HTMLDivElement).style.display = "none";
  (document.getElementById("layer_panel") as HTMLDivElement).style.display = "none";
}

// The camera looks at the middle of the positions from far enough to see all of them
// (as frame_camera_on of the convert-bone-to-patches page).
function camera_framed_on(positions: V3[]): OrbitCamera {
  let minimum = v3(Infinity, Infinity, Infinity);
  let maximum = v3(-Infinity, -Infinity, -Infinity);
  for (const position of positions) {
    minimum = v3(Math.min(minimum.x, position.x), Math.min(minimum.y, position.y), Math.min(minimum.z, position.z));
    maximum = v3(Math.max(maximum.x, position.x), Math.max(maximum.y, position.y), Math.max(maximum.z, position.z));
  }
  const camera = default_camera();
  camera.pivot = v3((minimum.x + maximum.x) / 2, (minimum.y + maximum.y) / 2, (minimum.z + maximum.z) / 2);
  camera.distance = Math.max(0.02, 1.5 * v3_length(v3_sub(maximum, minimum)));
  return camera;
}

// The camera as a view pose (src/view_link.ts), which the sketchpad applies once the
// document load has ended, also when the document has no file.
function view_pose_of_camera(camera: OrbitCamera): ViewPose {
  const view_pose = empty_view_pose();
  view_pose.camera_pivot = { x: camera.pivot.x, y: camera.pivot.y, z: camera.pivot.z };
  view_pose.camera_yaw = camera.yaw;
  view_pose.camera_pitch = camera.pitch;
  view_pose.camera_distance = camera.distance;
  return view_pose;
}

function document_url_of(drawing_name: string): string {
  return `/api/documents/${encodeURIComponent(drawing_name)}`;
}

// The address of the bone's part of the main model (vite.config.ts, /api/main-model-bone).
function main_model_bone_url_of(bone_name: string): string {
  return `/api/main-model-bone?bone=${encodeURIComponent(bone_name)}`;
}

// True when the server has the drawing's file, false on a 404; any other answer throws.
async function drawing_file_exists(drawing_name: string): Promise<boolean> {
  const load_response = await fetch(document_url_of(drawing_name), { cache: "no-store" });
  if (load_response.ok) return true;
  if (load_response.status === 404) return false;
  throw new Error(`loading "${drawing_name}" answered HTTP ${load_response.status}`);
}

// The "make the drawing" button: the drawing's file, empty, with `camera` in it. No base
// revision = a new file; a 409 means another tab created it meanwhile, which is fine.
async function make_bone_drawing(drawing_name: string, camera: OrbitCamera): Promise<void> {
  console.log(`${PAGE_NAME}: making "${drawing_name}", empty, the camera on the bone`);
  const headers = { "Content-Type": "application/json" };
  const save_response = await fetch(document_url_of(drawing_name), { method: "POST", headers, body: serialize_document_state(empty_document(), camera) });
  if (save_response.status === 409) {
    console.log(`${PAGE_NAME}: "${drawing_name}" was created meanwhile by someone else, opening that`);
    return;
  }
  if (!save_response.ok) throw new Error(`creating "${drawing_name}" answered HTTP ${save_response.status}`);
  console.log(`${PAGE_NAME}: made "${drawing_name}"`);
}

// Pressing "make the drawing": the file is made, then the page reloads into the editor on it.
async function on_make_drawing_pressed(drawing_name: string, camera: OrbitCamera): Promise<void> {
  make_drawing_button.disabled = true;
  try {
    await make_bone_drawing(drawing_name, camera);
  } catch (error) {
    console.error(`${PAGE_NAME}: could not make "${drawing_name}"`, error);
    const error_text = error instanceof Error ? error.message : String(error);
    show_message(`could not make "${drawing_name}": ${error_text}`, true);
    make_drawing_button.disabled = false;
    return;
  }
  window.location.reload();
}

// The editor's selection readout (bottom left, made by start_sketchpad) grows with the
// selection; the bone panel's bottom stays above its top.
function keep_bone_panel_above_selection_readout(): void {
  const selection_readout = document.getElementById("selection_readout");
  if (selection_readout === null) {
    console.error(`${PAGE_NAME}: the editor made no selection readout; the bone panel stays where it is`);
    return;
  }
  const place_bone_panel = (): void => {
    const readout_top_from_bottom = window.innerHeight - selection_readout.getBoundingClientRect().top;
    bone_panel.style.bottom = `${readout_top_from_bottom + BONE_PANEL_GAP_ABOVE_READOUT_PIXELS}px`;
  };
  new ResizeObserver(place_bone_panel).observe(selection_readout);
  window.addEventListener("resize", place_bone_panel);
  place_bone_panel();
}

// New strokes go to the bone's limb layer, as on the draw pages (arm, leg); every other bone
// to "skull", the layer the trunk is drawn on (src/drawing_pages.ts).
function layer_of_bone(bone_name: string): Layer {
  if (is_arm_bone_name(bone_name)) return "arm";
  if (is_leg_bone_name(bone_name)) return "leg";
  return "skull";
}

// ---- step 9: the program's result over the user's model ------------------------------------

type Distances = ReturnType<typeof distances_between_bone_mesh_and_patches>;
// One state of the program: its shape (mm), its distances, and its lines and fills for the overlay.
type ProgramState = { shape: BoneShapePatches; distances: Distances; overlay_line_vertices: number[]; overlay_triangle_vertices: number[] };
// One setting's states so far: states[n] has n cuts. `no_shape_after` is set once no further
// state comes (the slider's end, or no cut found); `error_message` once the worker failed.
type ProgramStates = { states: ProgramState[]; no_shape_after: number | null; error_message: string | null };

// Adds `shape` (mm) to `tablet_document` (world units) as add_converted_bone_to_document
// does. The new lines and patches do not keep that function's converted_from_reference_bone:
// they are the user's to change, not a reference bone the converter page writes again.
function add_shape_to_document(tablet_document: TabletDocument, shape: BoneShapePatches, bone_name: string): void {
  const shape_in_world_units: ConvertedBone = {
    vertices: shape.vertices.map((vertex) => ({ ...vertex, position: v3_scale(vertex.position, WORLD_PER_MM) })),
    strokes: shape.strokes.map((stroke) => ({ ...stroke, d0: v3_scale(stroke.d0, WORLD_PER_MM), d3: v3_scale(stroke.d3, WORLD_PER_MM) })),
    smooth_knots: shape.smooth_knots,
    patches: shape.patches,
  };
  add_converted_bone_to_document(tablet_document, shape_in_world_units, bone_name);
  for (const stroke of tablet_document.strokes) {
    if (stroke.converted_from_reference_bone === bone_name) delete stroke.converted_from_reference_bone;
  }
  for (const patch of tablet_document.patches) {
    if (patch.converted_from_reference_bone === bone_name) delete patch.converted_from_reference_bone;
  }
}

// The shape's lines as the overlay takes them (6 numbers per point: world position, color),
// each line as the editor computes it (stroke_control_points) in PROGRAM_LINE_PIECES pieces.
function overlay_line_vertices_of_shape(shape: BoneShapePatches, bone_name: string): number[] {
  const shape_document = empty_document();
  add_shape_to_document(shape_document, shape, bone_name);
  const line_vertices: number[] = [];
  const color = PROGRAM_LINE_COLOR;
  for (const stroke of shape_document.strokes) {
    const control_points = stroke_control_points(stroke, shape_document);
    let previous = bezier_point(control_points, 0);
    for (let piece = 1; piece <= PROGRAM_LINE_PIECES; piece++) {
      const next = bezier_point(control_points, piece / PROGRAM_LINE_PIECES);
      line_vertices.push(previous.x, previous.y, previous.z, color.r, color.g, color.b, next.x, next.y, next.z, color.r, color.g, color.b);
      previous = next;
    }
  }
  return line_vertices;
}

// The shape's patches filled as the editor fills a drawing's patches (cached_patch_geometry,
// append_patch_geometry_mesh_with_normals), in PROGRAM_FILL_COLOR, as the overlay takes its
// triangles (9 numbers per corner). A patch the editor cannot fill is left open.
function overlay_triangle_vertices_of_shape(shape: BoneShapePatches, bone_name: string): number[] {
  const shape_document = empty_document();
  add_shape_to_document(shape_document, shape, bone_name);
  const geometry_cache = create_patch_geometry_cache();
  const fill_vertices = create_vertex_sink(1024);
  for (const patch of shape_document.patches) {
    const geometry = cached_patch_geometry(geometry_cache, patch, shape_document);
    if (geometry === null) continue;
    append_patch_geometry_mesh_with_normals(geometry, PROGRAM_FILL_COLOR, fill_vertices);
  }
  return Array.from(vertex_sink_view(fill_vertices));
}

// "mean / largest" in mm; "-" when there is nothing to measure (no filled patch).
function distance_pair_text(mean_mm: number, largest_mm: number): string {
  if (!Number.isFinite(mean_mm) || !Number.isFinite(largest_mm)) return "-";
  return `${mean_mm.toFixed(2)} / ${largest_mm.toFixed(2)}`;
}

function patch_count_text(patch_count: number, patches_without_fill: number): string {
  if (patches_without_fill === 0) return `${patch_count}`;
  return `${patch_count} (${patches_without_fill} without fill)`;
}

function show_numbers(patch_count_cell: HTMLTableCellElement, bone_to_patch_cell: HTMLTableCellElement, patch_to_bone_cell: HTMLTableCellElement, texts: [string, string, string]): void {
  patch_count_cell.textContent = texts[0];
  bone_to_patch_cell.textContent = texts[1];
  patch_to_bone_cell.textContent = texts[2];
}

function show_program_status(text: string, look: "working" | "done" | "error"): void {
  program_status.textContent = text;
  program_status.classList.toggle("is_done", look === "done");
  program_status.classList.toggle("is_error", look === "error");
}

// The program's part of the page for one bone (`bone_positions`: 3 per triangle, world
// units). Gives the editor's comparison_overlay and on_document_edited; `start` gets the
// function start_sketchpad returned and starts the program after the first paint.
// `drawing_url`: where the drawing is loaded from and saved to (its file, or the bone's part
// of the main model).
function start_program_comparison(bone_name: string, bone_positions: V3[], layer: Layer, drawing_name: string, drawing_url: string, drawing_exists: boolean): {
  comparison_overlay: () => { line_vertices: number[]; triangle_vertices: number[] };
  on_document_edited: (tablet_document: TabletDocument) => void;
  start: (request_frame: () => void) => void;
} {
  const bone_positions_mm = bone_positions.map((position) => v3_scale(position, 1 / WORLD_PER_MM));
  const most_cuts = Number(cuts_slider.max);
  // Two workers: the program's shapes take seconds each, the user's numbers must not wait on them.
  // NOTE: `new URL(...)` stays inside each `new Worker(...)`: only in that form does the build
  // compile the worker's file; from a variable it copies the .ts as it is, which no browser runs.
  const program_worker = new Worker(new URL("./test_bone_shape_cuts_worker.ts", import.meta.url), { type: "module" });
  const user_worker = new Worker(new URL("./test_bone_shape_cuts_worker.ts", import.meta.url), { type: "module" });
  let request_frame = (): void => {};
  let shown_overlay_line_vertices: number[] = [];
  let shown_overlay_triangle_vertices: number[] = [];
  program_controls.hidden = false;
  start_from_tube_button.hidden = !drawing_exists;

  // ---- the program --------------------------------------------------------------------------
  const program_states_by_setting = new Map<string, ProgramStates>();
  const setting_now = (): { ring_count: number; points_per_ring: PointsPerRing } => ({
    ring_count: Number(ring_count_select.value),
    points_per_ring: Number(points_per_ring_select.value) as PointsPerRing,
  });
  const setting_key = (ring_count: number, points_per_ring: number): string => `${ring_count}x${points_per_ring}`;
  const program_states_of = (key: string): ProgramStates => {
    let program_states = program_states_by_setting.get(key);
    if (program_states === undefined) {
      program_states = { states: [], no_shape_after: null, error_message: null };
      program_states_by_setting.set(key, program_states);
    }
    return program_states;
  };

  // The worker makes the setting's states it does not have yet; a setting already done is
  // not asked for again.
  function ask_for_setting_now(): void {
    const setting = setting_now();
    const program_states = program_states_of(setting_key(setting.ring_count, setting.points_per_ring));
    if (program_states.no_shape_after !== null || program_states.error_message !== null) return;
    console.log(`${PAGE_NAME}: the program on ${setting.ring_count} rings of ${setting.points_per_ring} points, ${program_states.states.length} states already made`);
    program_worker.postMessage({ kind: "program", ring_count: setting.ring_count, points_per_ring: setting.points_per_ring, layer });
  }

  // The status line, the program's row of numbers and its lines, for the settings and the
  // slider now. A state not made yet shows the last one made below it.
  function refresh_program(): void {
    const setting = setting_now();
    const wanted_cuts = Number(cuts_slider.value);
    cuts_value.textContent = String(wanted_cuts);
    const program_states = program_states_of(setting_key(setting.ring_count, setting.points_per_ring));
    const made = program_states.states.length;
    let shown_cuts: number | null = null;
    if (made > 0) shown_cuts = Math.min(wanted_cuts, made - 1);
    if (program_states.error_message !== null) {
      show_program_status(`the program failed after ${made === 0 ? "no" : made - 1} cuts: ${program_states.error_message}`, "error");
    } else if (made > wanted_cuts) {
      const made_text = program_states.no_shape_after === null ? `working on cut ${made} of ${most_cuts}` : "all made";
      show_program_status(`Cuts ${wanted_cuts}: ready (${made_text})`, program_states.no_shape_after === null ? "working" : "done");
    } else if (program_states.no_shape_after !== null) {
      show_program_status(`no cut after ${program_states.no_shape_after}: shown at ${program_states.no_shape_after} cuts`, "done");
    } else if (made === 0) {
      show_program_status("working: the first shape ...", "working");
    } else {
      show_program_status(`working: cut ${made} of ${wanted_cuts} ... (shown at ${made - 1} cuts)`, "working");
    }
    if (shown_cuts === null) {
      program_row_name.textContent = "program";
      show_numbers(program_patch_count, program_bone_to_patch, program_patch_to_bone, ["...", "...", "..."]);
      shown_overlay_line_vertices = [];
      shown_overlay_triangle_vertices = [];
    } else {
      const state = program_states.states[shown_cuts];
      const distances = state.distances;
      program_row_name.textContent = `program, ${shown_cuts} cuts`;
      show_numbers(program_patch_count, program_bone_to_patch, program_patch_to_bone, [
        patch_count_text(state.shape.patches.length, distances.patches_without_fill),
        distance_pair_text(distances.bone_to_patch_mean_mm, distances.bone_to_patch_largest_mm),
        distance_pair_text(distances.patch_to_bone_mean_mm, distances.patch_to_bone_largest_mm),
      ]);
      shown_overlay_line_vertices = state.overlay_line_vertices;
      shown_overlay_triangle_vertices = state.overlay_triangle_vertices;
    }
    if (!program_switch.checked) {
      shown_overlay_line_vertices = [];
      shown_overlay_triangle_vertices = [];
    }
    request_frame();
  }

  program_worker.addEventListener("message", (event: MessageEvent) => {
    const answer = event.data;
    const program_states = program_states_of(setting_key(answer.ring_count, answer.points_per_ring));
    const setting_text = `${answer.ring_count} rings of ${answer.points_per_ring} points`;
    if (answer.kind === "program") {
      const shape: BoneShapePatches = answer.shape;
      const distances: Distances = answer.distances;
      program_states.states[answer.cuts] = {
        shape,
        distances,
        overlay_line_vertices: overlay_line_vertices_of_shape(shape, bone_name),
        overlay_triangle_vertices: overlay_triangle_vertices_of_shape(shape, bone_name),
      };
      const cut_text = answer.cut === null ? "the first shape" : `cut ${answer.cuts} through a point ${answer.cut.distance_mm.toFixed(2)} mm off`;
      console.log(`${PAGE_NAME}: ${setting_text}: ${cut_text}, ${shape.patches.length} patches, bone to patches ${distances.bone_to_patch_mean_mm.toFixed(2)} / ${distances.bone_to_patch_largest_mm.toFixed(2)} mm`);
    } else if (answer.kind === "program_finished") {
      program_states.no_shape_after = answer.cuts;
      console.log(`${PAGE_NAME}: ${setting_text}: no shape after ${answer.cuts} cuts`);
    } else if (answer.kind === "program_failed") {
      program_states.error_message = answer.error_message;
    }
    refresh_program();
  });
  program_worker.addEventListener("error", (event) => {
    console.error(`${PAGE_NAME}: the program's worker failed`, event);
    show_program_status(`the program's worker failed: ${event.message}`, "error");
  });
  program_switch.addEventListener("change", refresh_program);
  cuts_slider.addEventListener("input", refresh_program);
  for (const select of [ring_count_select, points_per_ring_select]) {
    select.addEventListener("change", () => {
      ask_for_setting_now();
      refresh_program();
    });
  }

  // ---- the user's model ---------------------------------------------------------------------
  // Each measurement has a number; only the latest one's answer is shown. One request at a
  // time: a shape that comes while one is out waits, and a newer one replaces it.
  let latest_user_run_number = 0;
  let latest_user_patch_count = 0;
  let user_request_is_out = false;
  let user_request_waiting: { run_number: number; shape: BoneShapePatches } | null = null;
  let user_numbers_timer: number | null = null;
  let live_drawing_is_empty = true;

  function send_user_request(request: { run_number: number; shape: BoneShapePatches }): void {
    if (user_request_is_out) {
      user_request_waiting = request;
      return;
    }
    user_request_is_out = true;
    user_worker.postMessage({ kind: "user", run_number: request.run_number, shape: request.shape });
  }

  function measure_user_shape(shape: BoneShapePatches): void {
    latest_user_run_number += 1;
    latest_user_patch_count = shape.patches.length;
    if (shape.patches.length === 0) {
      show_numbers(user_patch_count, user_bone_to_patch, user_patch_to_bone, ["0", "no patches", "-"]);
      return;
    }
    show_numbers(user_patch_count, user_bone_to_patch, user_patch_to_bone, [`${shape.patches.length}`, "...", "..."]);
    send_user_request({ run_number: latest_user_run_number, shape });
  }

  user_worker.addEventListener("message", (event: MessageEvent) => {
    const answer = event.data;
    user_request_is_out = false;
    const waiting = user_request_waiting;
    user_request_waiting = null;
    if (waiting !== null) send_user_request(waiting);
    if (answer.run_number !== latest_user_run_number) return;
    if (answer.kind === "user") {
      const distances: Distances = answer.distances;
      show_numbers(user_patch_count, user_bone_to_patch, user_patch_to_bone, [
        patch_count_text(latest_user_patch_count, distances.patches_without_fill),
        distance_pair_text(distances.bone_to_patch_mean_mm, distances.bone_to_patch_largest_mm),
        distance_pair_text(distances.patch_to_bone_mean_mm, distances.patch_to_bone_largest_mm),
      ]);
    } else {
      show_numbers(user_patch_count, user_bone_to_patch, user_patch_to_bone, [`${latest_user_patch_count}`, "failed", answer.error_message]);
    }
  });
  user_worker.addEventListener("error", (event) => {
    console.error(`${PAGE_NAME}: the worker of your numbers failed`, event);
    show_numbers(user_patch_count, user_bone_to_patch, user_patch_to_bone, ["", "failed", event.message]);
  });

  // The document is the editor's: read now (bone_shape_patches_of_document copies), measured
  // USER_NUMBERS_DELAY_MS after the last edit.
  function on_document_edited(tablet_document: TabletDocument): void {
    live_drawing_is_empty = tablet_document.vertices.length === 0 && tablet_document.strokes.length === 0 && tablet_document.patches.length === 0;
    if (!drawing_exists) {
      show_numbers(user_patch_count, user_bone_to_patch, user_patch_to_bone, ["", "no drawing yet", ""]);
      return;
    }
    const shape = bone_shape_patches_of_document(tablet_document, layer);
    if (user_numbers_timer !== null) window.clearTimeout(user_numbers_timer);
    user_numbers_timer = window.setTimeout(() => {
      user_numbers_timer = null;
      measure_user_shape(shape);
    }, USER_NUMBERS_DELAY_MS);
  }

  // ---- "start from tube" --------------------------------------------------------------------
  // Writes the program's first shape for the settings now into the drawing's file (or the
  // bone's part of the main model), with the file's (part's) revision as the base, so a file changed meanwhile is not overwritten (409). The
  // editor's poll then takes it over as a change from another tab.
  async function start_from_tube(): Promise<void> {
    const has_unsaved_edits = (window as unknown as { tablet_has_unsaved_edits?: () => boolean }).tablet_has_unsaved_edits?.() === true;
    if (!live_drawing_is_empty || has_unsaved_edits) {
      show_message(`${bone_name}: your drawing is not empty, "start from tube" does nothing`, true);
      return;
    }
    start_from_tube_button.disabled = true;
    try {
      const load_response = await fetch(drawing_url, { cache: "no-store" });
      if (!load_response.ok) throw new Error(`loading "${drawing_name}" answered HTTP ${load_response.status}`);
      const base_revision = load_response.headers.get("X-Revision");
      if (base_revision === null) throw new Error(`loading "${drawing_name}" gave no revision`);
      const drawing = empty_document();
      const camera = default_camera();
      if (!apply_document_state(await load_response.text(), drawing, camera)) throw new Error(`"${drawing_name}" on the server could not be read`);
      if (drawing.vertices.length > 0 || drawing.strokes.length > 0 || drawing.patches.length > 0) {
        show_message(`${bone_name}: your drawing on the server is not empty, "start from tube" does nothing`, true);
        return;
      }
      const setting = setting_now();
      const made_tube = program_states_by_setting.get(setting_key(setting.ring_count, setting.points_per_ring))?.states[0]?.shape;
      const tube = made_tube ?? tube_patches_of_bone_mesh(bone_positions_mm, setting.ring_count, setting.points_per_ring, layer);
      add_shape_to_document(drawing, tube, bone_name);
      console.log(`${PAGE_NAME}: writing the tube (${setting.ring_count} rings of ${setting.points_per_ring} points, ${tube.patches.length} patches) into "${drawing_name}" over revision ${base_revision}`);
      const headers = { "Content-Type": "application/json", "X-Base-Revision": base_revision };
      const save_response = await fetch(drawing_url, { method: "POST", headers, body: serialize_document_state(drawing, camera) });
      if (save_response.status === 409) {
        show_message(`${bone_name}: your drawing changed meanwhile, nothing written`, true);
        return;
      }
      if (!save_response.ok) throw new Error(`writing "${drawing_name}" answered HTTP ${save_response.status}`);
      show_message(`${bone_name}: the tube is written, the editor takes it over in a moment`, false);
    } catch (error) {
      console.error(`${PAGE_NAME}: "start from tube" failed`, error);
      const error_text = error instanceof Error ? error.message : String(error);
      show_message(`${bone_name}: "start from tube" failed: ${error_text}`, true);
    } finally {
      start_from_tube_button.disabled = false;
    }
  }
  start_from_tube_button.addEventListener("click", () => void start_from_tube());

  function start(request_frame_of_editor: () => void): void {
    request_frame = request_frame_of_editor;
    refresh_program();
    // The bone goes to the workers now (a copy of every position): the first measurement of
    // the user's model is asked for USER_NUMBERS_DELAY_MS after the drawing loads, and the
    // worker must have the bone by then. The program starts on the settings now. Neither
    // waits for a paint: a tab in the background gets no animation frame.
    program_worker.postMessage({ kind: "bone", triangle_positions_mm: bone_positions_mm });
    user_worker.postMessage({ kind: "bone", triangle_positions_mm: bone_positions_mm });
    ask_for_setting_now();
  }

  return {
    comparison_overlay: () => ({ line_vertices: shown_overlay_line_vertices, triangle_vertices: shown_overlay_triangle_vertices }),
    on_document_edited,
    start,
  };
}

async function start_page(): Promise<void> {
  const picked_bone_name = new URLSearchParams(window.location.search).get(BONE_URL_PARAM);
  const bone_from_link_text = picked_bone_name === null ? "none" : `"${picked_bone_name}"`;
  console.log(`${PAGE_NAME}: bone from the link: ${bone_from_link_text}`);
  const obj_world = await load_body_skeleton_obj_world(PAGE_NAME);
  if (obj_world === null) {
    hide_editor_controls();
    show_message("the body skeleton did not load (see the console)", true);
    return;
  }
  const unique_object_names = [...new Set(obj_world.triangle_object_names)];
  const bone_names = unique_object_names.filter((name) => name !== "");
  bone_names.sort((a, b) => a.localeCompare(b));
  console.log(`${PAGE_NAME}: the body skeleton has ${bone_names.length} bones`);
  fill_bone_list(bone_names, picked_bone_name);
  add_bone_search_field();
  if (picked_bone_name === null) {
    hide_editor_controls();
    show_message("pick a bone", false);
    return;
  }
  if (!bone_names.includes(picked_bone_name)) {
    hide_editor_controls();
    show_message(`no bone named "${picked_bone_name}": pick one`, true);
    return;
  }

  const bone_triangle_indices: number[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    if (object_name !== picked_bone_name) return;
    bone_triangle_indices.push(obj_world.triangle_indices[3 * triangle], obj_world.triangle_indices[3 * triangle + 1], obj_world.triangle_indices[3 * triangle + 2]);
  });
  const bone_positions = bone_triangle_indices.map((index) => obj_world.positions[index]);
  const drawing_name = bone_drawing_name(picked_bone_name);
  // A left arm or leg bone is its part of the main model (header): always there, maybe empty.
  const is_part_of_main_model = is_left_limb_bone_name(picked_bone_name);
  const drawing_url = is_part_of_main_model ? main_model_bone_url_of(picked_bone_name) : document_url_of(drawing_name);
  const storage_key_prefix = `autodraw_${drawing_name.replace(/-/g, "_")}`;

  let drawing_exists = false;
  if (is_part_of_main_model) {
    console.log(`${PAGE_NAME}: ${picked_bone_name}: ${bone_triangle_indices.length / 3} triangles, its part of the main model "${MAIN_MODEL_DOCUMENT_NAME}" (${drawing_url})`);
    show_message(`${picked_bone_name} (in the main model ${MAIN_MODEL_DOCUMENT_NAME})`, false);
    drawing_exists = true;
  } else {
    console.log(`${PAGE_NAME}: ${picked_bone_name}: ${bone_triangle_indices.length / 3} triangles, drawing "${drawing_name}"`);
    show_message(`${picked_bone_name} (drawing ${drawing_name})`, false);
    try {
      drawing_exists = await drawing_file_exists(drawing_name);
    } catch (error) {
      console.error(`${PAGE_NAME}: could not open "${drawing_name}"`, error);
      const error_text = error instanceof Error ? error.message : String(error);
      hide_editor_controls();
      show_message(`could not open "${drawing_name}": ${error_text}`, true);
      return;
    }
  }
  const camera_on_bone = camera_framed_on(bone_positions);

  const active_layer = layer_of_bone(picked_bone_name);
  const hidden_layers: Layer[] = [];
  // Shaded patches, so a patch does not hide the bone behind it as background fill.
  const patches_shaded_at_start = true;
  const loaded_page_view_settings = await load_page_view_settings(
    page_view_settings_name(storage_key_prefix),
    default_page_view_settings({ active_layer, hidden_layers, patches_shaded_at_start }),
  );
  // Without a drawing the page writes nothing, its view settings neither.
  const saved_page_view_settings = { ...loaded_page_view_settings, saves_are_on: loaded_page_view_settings.saves_are_on && drawing_exists };
  // Without a drawing the camera has no file to come from: it is framed on the bone.
  let view_pose_from_link: ViewPose | undefined = undefined;
  if (is_part_of_main_model) {
    console.log(`${PAGE_NAME}: starting the editor on ${picked_bone_name}'s part of the main model, layer ${active_layer}`);
    // The main model's camera is of the whole body: framed on the bone until the user has
    // moved the camera on this page (localStorage, restore_remembered_camera).
    let has_remembered_camera = false;
    try {
      has_remembered_camera = localStorage.getItem(`${storage_key_prefix}_camera_meters`) !== null;
    } catch { /* storage unavailable (private mode): framed on the bone */ }
    if (!has_remembered_camera) view_pose_from_link = view_pose_of_camera(camera_on_bone);
  } else if (drawing_exists) {
    console.log(`${PAGE_NAME}: "${drawing_name}" exists, starting the editor on it, layer ${active_layer}`);
  } else {
    console.log(`${PAGE_NAME}: "${drawing_name}" has no file yet: showing the bone alone, writing nothing, until "make the drawing"`);
    view_pose_from_link = view_pose_of_camera(camera_on_bone);
    hide_editor_controls();
    show_message(`${picked_bone_name}: no drawing yet`, false);
    make_drawing_button.hidden = false;
    make_drawing_button.addEventListener("click", () => void on_make_drawing_pressed(drawing_name, camera_on_bone));
  }
  const program_comparison = start_program_comparison(picked_bone_name, bone_positions, active_layer, drawing_name, drawing_url, drawing_exists);
  const request_frame = start_sketchpad({
    load_reference_mesh: async () => reference_mesh_from_positions(obj_world.positions, bone_triangle_indices),
    reference_mesh_layer: null,
    default_document_name: drawing_name,
    document_url: is_part_of_main_model ? drawing_url : undefined,
    storage_key_prefix,
    can_switch_documents: false,
    missing_document_is_expected: !drawing_exists,
    patches_shaded_at_start,
    active_layer,
    hidden_layers,
    view_pose_from_link,
    saved_page_view_settings,
    on_document_edited: program_comparison.on_document_edited,
    comparison_overlay: program_comparison.comparison_overlay,
  });
  program_comparison.start(request_frame);
  keep_bone_panel_above_selection_readout();
}

void start_page();
