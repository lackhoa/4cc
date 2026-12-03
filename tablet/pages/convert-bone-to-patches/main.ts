// Page `convert-bone-to-patches` (plan-limb-bones-copied-from-reference-mesh.md, step 4):
// one arm or leg bone of the stored side of the body skeleton, or one block of bones (the
// wrist, the midfoot), turned into patches by convert_reference_bone_meshes_to_patches and
// shown over the bone; recomputed on every change of the bone, the ring count or the points
// per ring. "write" adds the converted bone to a drawing on the server, on layer arm or leg,
// and changes nothing else already in it. When the drawing already holds that bone (strokes
// and patches carrying its name, converted_from_reference_bone), the write asks, and on yes
// replaces it; when something drawn by hand hangs on it, the write is refused and names the
// pieces. Only the trial drawing `converted-bone-trial` can be started empty first. Nothing
// here edits the patches: that is the draw page's job.
import "../../pages.css";
import { OrbitCamera, camera_eye, camera_orbit, camera_view_projection, default_camera } from "../../src/camera";
import {
  ConvertedBone, HangingPiece, PointsPerRing, add_converted_bone_to_document, convert_reference_bone_meshes_to_patches, pieces_hanging_on_reference_bone,
  reference_bone_in_document, remove_reference_bone_from_document,
} from "../../src/convert_reference_bone_meshes_to_patches";
import { Layer, TabletDocument, empty_document } from "../../src/document";
import { STORED_SIDE_OBJECT_SUFFIX, is_arm_bone_name, is_leg_bone_name, load_body_skeleton_obj_world } from "../../src/drawing_page_meshes";
import { ORBIT_RADIANS_PER_PIXEL, attach_gestures } from "../../src/gestures";
import { HeadMeshes, create_head_meshes, draw_head_meshes, update_head_meshes } from "../../src/head_meshes";
import { V2, V3, v3, v3_length, v3_sub } from "../../src/math";
import { resolve_patch_fill } from "../../src/patch";
import { apply_document_state, serialize_document_state } from "../../src/persistence";
import { RawObjMesh, ReferenceMesh, append_reference_mesh, reference_mesh_from_positions } from "../../src/reference";
import { FLOATS_PER_TRANSLUCENT_VERTEX, TranslucentMesh, create_translucent_mesh, draw_mesh_translucent, set_translucent_mesh } from "../../src/render";
import { FLOATS_PER_VERTEX, create_vertex_sink, reset_vertex_sink } from "../../src/vertex_sink";

const PAGE_NAME = "convert-bone-to-patches";
// The one drawing a write may start empty.
const TRIAL_DRAWING_NAME = "converted-bone-trial";
const BONE_OPACITY = 0.35;
const SURFACE_OPACITY = 0.6;

// A choice of the bone picker: one bone, or a block of bones converted as one.
type BonePick = { name: string; object_names: string[]; layer: Layer };

const BLOCKS: { name: string; object_names: string[]; layer: Layer }[] = [
  {
    name: "wrist_block",
    object_names: ["Scaphoid bone", "Lunate bone", "Triquetrum bone", "Pisiform bone", "Trapezium bone", "Trapezoid bone", "Capitate bone", "Hamate bone"].map((name) => name + STORED_SIDE_OBJECT_SUFFIX),
    layer: "arm",
  },
  {
    name: "midfoot_block",
    object_names: ["Navicular bone", "Cuboid bone", "Medial cuneiform bone", "Intermediate cuneiform bone", "Lateral cuneiform bone"].map((name) => name + STORED_SIDE_OBJECT_SUFFIX),
    layer: "leg",
  },
];

// What the page shows: the picked bone's mesh, its conversion, and the conversion as a
// document of its own for the head meshes to draw.
type ShownConversion = {
  pick: BonePick;
  ring_count: number;
  points_per_ring: PointsPerRing;
  converted: ConvertedBone;
  preview_document: TabletDocument;
  revision: string;
  filled_patch_count: number;
};

const canvas = document.getElementById("convert_canvas") as HTMLCanvasElement;
const bone_picker = document.getElementById("bone_picker") as HTMLSelectElement;
const ring_count_slider = document.getElementById("ring_count") as HTMLInputElement;
const ring_count_value = document.getElementById("ring_count_value") as HTMLSpanElement;
const points_per_ring_slider = document.getElementById("points_per_ring") as HTMLInputElement;
const points_per_ring_value = document.getElementById("points_per_ring_value") as HTMLSpanElement;
const conversion_summary = document.getElementById("conversion_summary") as HTMLSpanElement;
const bone_checkbox = document.getElementById("bone_visible") as HTMLInputElement;
const surfaces_checkbox = document.getElementById("surfaces_visible") as HTMLInputElement;
const lines_checkbox = document.getElementById("lines_visible") as HTMLInputElement;
const drawing_name_input = document.getElementById("drawing_name") as HTMLInputElement;
const start_empty_label = document.getElementById("start_empty_label") as HTMLLabelElement;
const start_empty_checkbox = document.getElementById("start_empty") as HTMLInputElement;
const write_button = document.getElementById("write_button") as HTMLButtonElement;
const write_message = document.getElementById("write_message") as HTMLParagraphElement;

const camera: OrbitCamera = default_camera();
const gl = canvas.getContext("webgl");
if (gl === null) console.error(`${PAGE_NAME}: no WebGL, the bone cannot be shown`);
const head_meshes: HeadMeshes | null = gl === null ? null : create_head_meshes(gl);
const bone_translucent_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);
const bone_shaded_vertices = create_vertex_sink(1024);

let body_skeleton: RawObjMesh | null = null;
// The triangles of every object of the body skeleton, by object name.
const triangle_indices_by_object_name = new Map<string, number[]>();
const bone_picks: BonePick[] = [];
let bone_mesh: ReferenceMesh | null = null;
let shown: ShownConversion | null = null;
let conversion_count = 0;

function bone_pick_by_name(name: string): BonePick {
  return bone_picks.find((pick) => pick.name === name)!;
}

function triangle_positions_of_pick(skeleton: RawObjMesh, pick: BonePick): V3[] {
  const positions: V3[] = [];
  for (const object_name of pick.object_names) {
    for (const index of triangle_indices_by_object_name.get(object_name) ?? []) positions.push(skeleton.positions[index]);
  }
  return positions;
}

// The picker: per limb, its block first, then every bone of the stored side in file order.
function fill_bone_picker(skeleton: RawObjMesh): void {
  skeleton.triangle_object_names.forEach((object_name, triangle) => {
    let indices = triangle_indices_by_object_name.get(object_name);
    if (indices === undefined) {
      indices = [];
      triangle_indices_by_object_name.set(object_name, indices);
    }
    indices.push(skeleton.triangle_indices[3 * triangle], skeleton.triangle_indices[3 * triangle + 1], skeleton.triangle_indices[3 * triangle + 2]);
  });
  const stored_side_object_names = [...triangle_indices_by_object_name.keys()].filter((object_name) => object_name.endsWith(STORED_SIDE_OBJECT_SUFFIX));
  for (const [layer, is_limb_bone_name] of [["arm", is_arm_bone_name], ["leg", is_leg_bone_name]] as const) {
    const group = document.createElement("optgroup");
    group.label = layer;
    const block = BLOCKS.find((candidate) => candidate.layer === layer)!;
    const missing_object_names = block.object_names.filter((object_name) => !triangle_indices_by_object_name.has(object_name));
    if (missing_object_names.length > 0) console.error(`${PAGE_NAME}: ${block.name}: no such object in the body skeleton: ${missing_object_names.join(", ")}`);
    const picks: BonePick[] = [{ name: block.name, object_names: block.object_names, layer }];
    for (const object_name of stored_side_object_names.filter(is_limb_bone_name)) picks.push({ name: object_name, object_names: [object_name], layer });
    for (const pick of picks) {
      bone_picks.push(pick);
      const option = document.createElement("option");
      option.value = pick.name;
      option.textContent = pick.name;
      group.appendChild(option);
    }
    bone_picker.appendChild(group);
  }
  bone_picker.value = "Femur" + STORED_SIDE_OBJECT_SUFFIX;
}

// The camera looks at the middle of the bone from far enough to see all of it.
function frame_camera_on(positions: V3[]): void {
  let minimum = v3(Infinity, Infinity, Infinity);
  let maximum = v3(-Infinity, -Infinity, -Infinity);
  for (const position of positions) {
    minimum = v3(Math.min(minimum.x, position.x), Math.min(minimum.y, position.y), Math.min(minimum.z, position.z));
    maximum = v3(Math.max(maximum.x, position.x), Math.max(maximum.y, position.y), Math.max(maximum.z, position.z));
  }
  camera.pivot = v3((minimum.x + maximum.x) / 2, (minimum.y + maximum.y) / 2, (minimum.z + maximum.z) / 2);
  camera.distance = Math.max(0.02, 1.5 * v3_length(v3_sub(maximum, minimum)));
}

// Converts the picked bone with the sliders' ring count and points per ring; a new bone
// also gets its mesh and the camera.
function update_conversion(): void {
  if (body_skeleton === null) return;
  const pick = bone_pick_by_name(bone_picker.value);
  const ring_count = Number(ring_count_slider.value);
  ring_count_value.textContent = String(ring_count);
  // The slider steps by 2 from 4 to 8.
  const points_per_ring = Number(points_per_ring_slider.value) as PointsPerRing;
  points_per_ring_value.textContent = String(points_per_ring);
  const positions = triangle_positions_of_pick(body_skeleton, pick);
  if (shown === null || shown.pick !== pick) {
    const indices = pick.object_names.flatMap((object_name) => triangle_indices_by_object_name.get(object_name) ?? []);
    bone_mesh = reference_mesh_from_positions(body_skeleton.positions, indices);
    frame_camera_on(positions);
  }
  const started_ms = performance.now();
  const converted = convert_reference_bone_meshes_to_patches(positions, ring_count, points_per_ring, pick.layer);
  const preview_document = empty_document();
  add_converted_bone_to_document(preview_document, converted, pick.name);
  // Every patch must fill; a write of one that does not is refused.
  const filled_patch_count = preview_document.patches.filter((patch) => resolve_patch_fill(patch, preview_document) !== null).length;
  conversion_count++;
  shown = { pick, ring_count, points_per_ring, converted, preview_document, revision: `conversion ${conversion_count}`, filled_patch_count };
  const elapsed_ms = performance.now() - started_ms;
  const unfilled_text = filled_patch_count === converted.patches.length ? "" : `, ${converted.patches.length - filled_patch_count} DO NOT FILL`;
  if (unfilled_text !== "") console.error(`${PAGE_NAME}: ${pick.name} with ${ring_count} rings of ${points_per_ring} points: ${converted.patches.length - filled_patch_count} of ${converted.patches.length} patches do not fill`);
  conversion_summary.textContent = `${pick.name}: ${converted.patches.length} patches${unfilled_text}, ${converted.strokes.length} lines, ${converted.vertices.length} points (layer ${pick.layer}, ${elapsed_ms.toFixed(0)} ms)`;
  console.log(`${PAGE_NAME}: converted ${pick.name} (${positions.length / 3} triangles) with ${ring_count} rings of ${points_per_ring} points: ${converted.patches.length} patches, ${converted.strokes.length} lines, ${converted.vertices.length} points, ${converted.smooth_knots.length} smooth knots, ${elapsed_ms.toFixed(1)} ms`);
  draw();
}

// The bone, shaded for the camera, as translucent triangles.
function update_bone_translucent_mesh(): void {
  if (bone_translucent_mesh === null || bone_mesh === null) return;
  reset_vertex_sink(bone_shaded_vertices);
  append_reference_mesh(bone_mesh, camera, bone_shaded_vertices);
  const vertex_count = bone_shaded_vertices.length / FLOATS_PER_VERTEX;
  const vertices = new Float32Array(vertex_count * FLOATS_PER_TRANSLUCENT_VERTEX);
  for (let vertex = 0; vertex < vertex_count; vertex++) {
    for (let i = 0; i < FLOATS_PER_VERTEX; i++) vertices[vertex * FLOATS_PER_TRANSLUCENT_VERTEX + i] = bone_shaded_vertices.data[vertex * FLOATS_PER_VERTEX + i];
    vertices[vertex * FLOATS_PER_TRANSLUCENT_VERTEX + FLOATS_PER_VERTEX] = BONE_OPACITY;
  }
  set_translucent_mesh(bone_translucent_mesh, vertices);
}

// The patches and their lines first, writing depth; then the bone, translucent, behind
// the patches where they are in front of it.
function draw(): void {
  if (gl === null || head_meshes === null || bone_translucent_mesh === null) return;
  const device_pixel_ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * device_pixel_ratio);
  canvas.height = Math.round(canvas.clientHeight * device_pixel_ratio);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0.078, 0.086, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (canvas.height === 0 || shown === null) return;
  const view_projection = camera_view_projection(camera, canvas.width / canvas.height);
  update_head_meshes(head_meshes, shown.preview_document, shown.revision, camera, {
    is_picture_view: false, // every line of the conversion, no contours
    skull_visible: true, // the arm and leg layers are drawn with the skull's
    surfaces_visible: surfaces_checkbox.checked,
    strokes_visible: lines_checkbox.checked,
    mirrored: false,
    surface_opacity: SURFACE_OPACITY,
    skin_stroke_color: { r: 1, g: 0.42, b: 0.43 },
    skull_stroke_color: { r: 0.55, g: 0.85, b: 1 },
  });
  draw_head_meshes(head_meshes, view_projection, camera);
  if (bone_checkbox.checked) {
    update_bone_translucent_mesh();
    draw_mesh_translucent(bone_translucent_mesh, view_projection, camera_eye(camera));
  }
}

function update_start_empty_visibility(): void {
  // NOTE: the label has a display rule in the page's style, which beats the `hidden` attribute.
  if (drawing_name_input.value.trim() === TRIAL_DRAWING_NAME) {
    start_empty_label.style.display = "";
  } else {
    start_empty_label.style.display = "none";
  }
}

function show_write_message(text: string, is_error: boolean, link: { text: string; href: string } | null): void {
  write_message.textContent = text;
  write_message.classList.toggle("is_error", is_error);
  if (link === null) return;
  write_message.append(" ");
  const anchor = document.createElement("a");
  anchor.href = link.href;
  anchor.textContent = link.text;
  write_message.append(anchor);
}

// How the status line names a piece that hangs on a bone being replaced.
function hanging_piece_text(piece: HangingPiece): string {
  switch (piece.kind) {
    case "line": return `line ${piece.id} (layer ${piece.layer})`;
    case "patch": return `patch ${piece.id}`;
    case "vertex pin": return `vertex pin of vertex ${piece.id}`;
    case "surface pin": return `surface pin of vertex ${piece.id}`;
    case "sphere": return `sphere ${piece.id}`;
  }
}

// Loads the drawing (or starts a new one when there is none), adds the shown conversion on
// its layer, and saves it on the revision it was loaded at: the server refuses the save
// (409) when the drawing changed in between, for example in an open draw tab. A drawing that
// already holds the bone has it replaced, after a yes, unless something hangs on it.
async function write_converted_bone(): Promise<void> {
  if (shown === null) return;
  const drawing_name = drawing_name_input.value.trim();
  if (drawing_name === "") {
    show_write_message("not written: the drawing has no name", true, null);
    return;
  }
  const written = shown;
  if (written.filled_patch_count !== written.converted.patches.length) {
    show_write_message(`not written: ${written.converted.patches.length - written.filled_patch_count} of ${written.converted.patches.length} patches of ${written.pick.name} do not fill; try another ring count`, true, null);
    return;
  }
  // Checked again here, not only when the box is shown: only the trial drawing starts empty.
  const starts_empty = drawing_name === TRIAL_DRAWING_NAME && start_empty_checkbox.checked;
  write_button.disabled = true;
  try {
    const document_url = `/api/documents/${encodeURIComponent(drawing_name)}`;
    const load_response = await fetch(document_url, { cache: "no-store" });
    const is_new_drawing = load_response.status === 404;
    if (!is_new_drawing && !load_response.ok) {
      const response_body = (await load_response.json()) as { error?: string };
      throw new Error(`loading "${drawing_name}" answered HTTP ${load_response.status}: ${response_body.error ?? "the server gave no reason"}`);
    }
    let target_document = empty_document();
    // The drawing keeps the camera it was saved with; a new or emptied one opens on the bone.
    let target_camera: OrbitCamera = { ...camera, pivot: { ...camera.pivot } };
    let base_revision: string | null = null;
    if (!is_new_drawing) {
      base_revision = load_response.headers.get("X-Revision");
      target_camera = default_camera();
      if (!apply_document_state(await load_response.text(), target_document, target_camera)) throw new Error(`"${drawing_name}" is not a drawing this app can read`);
    }
    if (is_new_drawing || starts_empty) {
      target_document = empty_document();
      target_document.is_mirrored_across_midline = true;
      target_camera = { ...camera, pivot: { ...camera.pivot } };
    }
    const patch_count_before = target_document.patches.length;
    // An emptied or new drawing holds nothing of the bone, so it is never asked about.
    const existing_bone = reference_bone_in_document(target_document, written.pick.name);
    const holds_bone = existing_bone.patch_ids.length > 0 || existing_bone.stroke_ids.length > 0;
    if (holds_bone) {
      const hanging = pieces_hanging_on_reference_bone(target_document, existing_bone);
      if (hanging.length > 0) {
        show_write_message(`${new Date().toLocaleTimeString()}: not written: ${written.pick.name} is already in "${drawing_name}", and something drawn there by hand hangs on it (${hanging.length}): ${hanging.map(hanging_piece_text).join(", ")}. Delete that on the draw page first, then write again.`, true, null);
        return;
      }
      const question = `${written.pick.name} is already in the drawing: ${existing_bone.patch_ids.length} patches, ${existing_bone.stroke_ids.length} lines. Replace it? Changes you made to it by hand are lost.`;
      if (!window.confirm(question)) {
        show_write_message(`${new Date().toLocaleTimeString()}: not written: ${written.pick.name} is already in "${drawing_name}" and was kept as it is.`, false, null);
        return;
      }
      remove_reference_bone_from_document(target_document, existing_bone);
    }
    const new_patch_ids = add_converted_bone_to_document(target_document, written.converted, written.pick.name);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    // No base revision = a new file: the server refuses to replace a file without one.
    if (base_revision !== null) headers["X-Base-Revision"] = base_revision;
    const save_response = await fetch(document_url, { method: "POST", headers, body: serialize_document_state(target_document, target_camera) });
    if (save_response.status === 409) {
      throw new Error(`"${drawing_name}" changed on the server after it was loaded for this write (is it open in a draw tab that saved meanwhile?). Nothing was written; press write again`);
    }
    if (!save_response.ok) {
      const response_body = (await save_response.json()) as { error?: string };
      throw new Error(`saving "${drawing_name}" answered HTTP ${save_response.status}: ${response_body.error ?? "the server gave no reason"}`);
    }
    const replaced_text = `, replacing the ${written.pick.name} it held (${existing_bone.patch_ids.length} patches, ${existing_bone.stroke_ids.length} lines),`;
    const how = is_new_drawing ? "into the new drawing" : starts_empty ? "into the drawing, emptied first," : holds_bone ? `into the drawing${replaced_text}` : "into the drawing";
    const text = `${new Date().toLocaleTimeString()}: wrote ${written.pick.name} (${written.ring_count} rings of ${written.points_per_ring} points: ${new_patch_ids.length} patches, ${written.converted.strokes.length} lines, ${written.converted.vertices.length} points) on layer ${written.pick.layer} ${how} "${drawing_name}", which now has ${target_document.patches.length} patches (${patch_count_before} before).`;
    console.log(`${PAGE_NAME}: ${text}`);
    show_write_message(text, false, { text: "open it on the draw page", href: `/draw/?document=${encodeURIComponent(drawing_name)}&layer=${written.pick.layer}` });
  } catch (error) {
    console.error(`${PAGE_NAME}: writing ${written.pick.name} into "${drawing_name}" failed`, error);
    const error_text = error instanceof Error ? error.message : String(error);
    show_write_message(`${new Date().toLocaleTimeString()}: not written: ${error_text}`, true, null);
  } finally {
    write_button.disabled = false;
  }
}

// The pen or the mouse orbits, as on the draw page when it drags on empty space; fingers
// orbit, pan and zoom (attach_gestures).
let pen_orbit_last_screen: V2 | null = null;
function attach_camera_controls(): void {
  attach_gestures(canvas, camera, {
    on_pen_down: (position) => {
      pen_orbit_last_screen = position;
    },
    on_pen_move: (position) => {
      if (pen_orbit_last_screen === null) return;
      camera_orbit(camera, -(position.x - pen_orbit_last_screen.x) * ORBIT_RADIANS_PER_PIXEL, (position.y - pen_orbit_last_screen.y) * ORBIT_RADIANS_PER_PIXEL);
      pen_orbit_last_screen = position;
      draw();
    },
    on_pen_up: () => {
      pen_orbit_last_screen = null;
    },
    on_pen_hover: () => {},
    on_undo_tap: () => {},
    on_redo_tap: () => {},
  }, draw);
}

bone_picker.addEventListener("change", update_conversion);
ring_count_slider.addEventListener("input", update_conversion);
points_per_ring_slider.addEventListener("input", update_conversion);
for (const checkbox of [bone_checkbox, surfaces_checkbox, lines_checkbox]) checkbox.addEventListener("change", draw);
drawing_name_input.addEventListener("input", update_start_empty_visibility);
write_button.addEventListener("click", () => void write_converted_bone());
window.addEventListener("resize", draw);
attach_camera_controls();
update_start_empty_visibility();

async function start(): Promise<void> {
  body_skeleton = await load_body_skeleton_obj_world(PAGE_NAME);
  if (body_skeleton === null) {
    conversion_summary.textContent = "the body skeleton did not load, see the console";
    return;
  }
  fill_bone_picker(body_skeleton);
  update_conversion();
}
void start();
