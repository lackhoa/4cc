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
// Without `?bone=`, or with a name the skeleton does not have, the page shows the list and
// a line saying so, and starts no editor (it writes nothing).
//
// The bone panel sits above the editor's selection readout (bottom left), and moves up as
// the readout grows (keep_bone_panel_above_selection_readout).

import { default_camera, OrbitCamera } from "./camera";
import { empty_document, Layer } from "./document";
import { is_arm_bone_name, is_leg_bone_name, load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { V3, v3, v3_length, v3_sub } from "./math";
import { default_page_view_settings, load_page_view_settings, page_view_settings_name } from "./page_view_settings";
import { serialize_document_state } from "./persistence";
import { reference_mesh_from_positions } from "./reference";
import { start_sketchpad } from "./sketchpad";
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
  console.log(`${PAGE_NAME}: ${picked_bone_name}: ${bone_triangle_indices.length / 3} triangles, drawing "${drawing_name}"`);
  show_message(`${picked_bone_name} (drawing ${drawing_name})`, false);

  let drawing_exists = false;
  try {
    drawing_exists = await drawing_file_exists(drawing_name);
  } catch (error) {
    console.error(`${PAGE_NAME}: could not open "${drawing_name}"`, error);
    const error_text = error instanceof Error ? error.message : String(error);
    hide_editor_controls();
    show_message(`could not open "${drawing_name}": ${error_text}`, true);
    return;
  }
  const camera_on_bone = camera_framed_on(bone_positions);

  const storage_key_prefix = `autodraw_${drawing_name.replace(/-/g, "_")}`;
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
  if (drawing_exists) {
    console.log(`${PAGE_NAME}: "${drawing_name}" exists, starting the editor on it, layer ${active_layer}`);
  } else {
    console.log(`${PAGE_NAME}: "${drawing_name}" has no file yet: showing the bone alone, writing nothing, until "make the drawing"`);
    view_pose_from_link = view_pose_of_camera(camera_on_bone);
    hide_editor_controls();
    show_message(`${picked_bone_name}: no drawing yet`, false);
    make_drawing_button.hidden = false;
    make_drawing_button.addEventListener("click", () => void on_make_drawing_pressed(drawing_name, camera_on_bone));
  }
  start_sketchpad({
    load_reference_mesh: async () => reference_mesh_from_positions(obj_world.positions, bone_triangle_indices),
    reference_mesh_layer: null,
    default_document_name: drawing_name,
    storage_key_prefix,
    can_switch_documents: false,
    missing_document_is_expected: !drawing_exists,
    patches_shaded_at_start,
    active_layer,
    hidden_layers,
    view_pose_from_link,
    saved_page_view_settings,
  });
  keep_bone_panel_above_selection_readout();
}

void start_page();
