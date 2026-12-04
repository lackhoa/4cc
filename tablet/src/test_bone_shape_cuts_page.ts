// Page `test-bone-shape-cuts` (plan-bone-patches-from-simple-shape-refined-by-cuts.md step 2):
// the draw editor (start_sketchpad, the same tools as /draw/) on one bone of the body
// skeleton alone. `?bone=<exact object name>` picks the bone; the list at the bottom left
// reloads the page on another one. The reference mesh is that bone alone, where it sits in
// the body (load_body_skeleton_obj_world, not turned upright).
//
// The drawing is `bone-by-hand-<slug>` (bone_drawing_name), one per bone, with its own
// localStorage keys and view settings. The first opening of a bone creates the file on the
// server, empty, with the camera framed on the bone; later openings keep the camera the user
// left (localStorage `<prefix>_camera_meters` wins over the file's camera).
//
// Without `?bone=`, or with a name the skeleton does not have, the page shows the list and
// a line saying so, and starts no editor (it writes nothing).

import { default_camera, OrbitCamera } from "./camera";
import { empty_document, Layer } from "./document";
import { is_arm_bone_name, is_leg_bone_name, load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { V3, v3, v3_length, v3_sub } from "./math";
import { default_page_view_settings, load_page_view_settings, page_view_settings_name } from "./page_view_settings";
import { serialize_document_state } from "./persistence";
import { reference_mesh_from_positions } from "./reference";
import { start_sketchpad } from "./sketchpad";

const PAGE_NAME = "test-bone-shape-cuts";
const BONE_URL_PARAM = "bone";
const BONE_DRAWING_NAME_START = "bone-by-hand-";

const bone_panel_message = document.getElementById("bone_panel_message") as HTMLParagraphElement;
const bone_list = document.getElementById("bone_list") as HTMLUListElement;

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

// The sketchpad treats a missing document at startup as an error (persistence.ts, autosave
// stays off), so the bone's drawing is created here first: empty, with `camera` in it. No
// base revision = a new file; a 409 means another tab created it meanwhile, which is fine.
async function create_bone_drawing_if_missing(drawing_name: string, camera: OrbitCamera): Promise<void> {
  const document_url = `/api/documents/${encodeURIComponent(drawing_name)}`;
  const load_response = await fetch(document_url, { cache: "no-store" });
  if (load_response.ok) {
    console.log(`${PAGE_NAME}: "${drawing_name}" exists, opening it`);
    return;
  }
  if (load_response.status !== 404) throw new Error(`loading "${drawing_name}" answered HTTP ${load_response.status}`);
  console.log(`${PAGE_NAME}: "${drawing_name}" does not exist yet, creating it empty, the camera on the bone`);
  const headers = { "Content-Type": "application/json" };
  const save_response = await fetch(document_url, { method: "POST", headers, body: serialize_document_state(empty_document(), camera) });
  if (save_response.status === 409) {
    console.log(`${PAGE_NAME}: "${drawing_name}" was created meanwhile by someone else, opening that`);
    return;
  }
  if (!save_response.ok) throw new Error(`creating "${drawing_name}" answered HTTP ${save_response.status}`);
  console.log(`${PAGE_NAME}: created "${drawing_name}"`);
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

  try {
    await create_bone_drawing_if_missing(drawing_name, camera_framed_on(bone_positions));
  } catch (error) {
    console.error(`${PAGE_NAME}: could not open "${drawing_name}"`, error);
    const error_text = error instanceof Error ? error.message : String(error);
    hide_editor_controls();
    show_message(`could not open "${drawing_name}": ${error_text}`, true);
    return;
  }

  const storage_key_prefix = `autodraw_${drawing_name.replace(/-/g, "_")}`;
  const active_layer = layer_of_bone(picked_bone_name);
  const hidden_layers: Layer[] = [];
  // Shaded patches, so a patch does not hide the bone behind it as background fill.
  const patches_shaded_at_start = true;
  const saved_page_view_settings = await load_page_view_settings(
    page_view_settings_name(storage_key_prefix),
    default_page_view_settings({ active_layer, hidden_layers, patches_shaded_at_start }),
  );
  console.log(`${PAGE_NAME}: starting the editor on "${drawing_name}", layer ${active_layer}`);
  start_sketchpad({
    load_reference_mesh: async () => reference_mesh_from_positions(obj_world.positions, bone_triangle_indices),
    reference_mesh_layer: null,
    default_document_name: drawing_name,
    storage_key_prefix,
    can_switch_documents: false,
    patches_shaded_at_start,
    active_layer,
    hidden_layers,
    saved_page_view_settings,
  });
}

void start_page();
