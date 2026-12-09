// Page `convert-bone-to-patches` (plan-limb-bones-copied-from-reference-mesh.md, step 4;
// plan-converter-page-bone-list-and-progress.md): one arm or leg bone of the stored side of
// the body skeleton, or one block of bones (the wrist, the midfoot), turned into patches by
// convert_reference_bone_meshes_to_patches and shown over the bone; recomputed on every
// change of the bone, the ring count or the points per ring. The bone is picked in the bone
// list beside the picture: 51 rows, arm then leg, each from the body outward, the bones
// inside a block only as the block. A row is done when the drawing named in the name field
// (`skull-zanatomy` by default) holds that bone (reference_bone_in_document); the list marks
// the done rows and counts them, read from the drawing at the start, after every saved write
// and when the name field changes. Around the picked bone the picture shows, faint, the rest
// of the skeleton of the stored side with the midline bones, and the bones the drawing
// already holds as the surfaces of their patches (without the picked bone's own copy, and
// without their lines); both are only drawn,
// never written. "whole body" and "this bone" frame the camera on the skeleton or the bone.
// "write" adds the converted bone to the drawing, on layer arm or leg, and changes nothing
// else already in it; after a saved write the page picks the next row that is not done.
// When the drawing already holds that bone (strokes and patches carrying its name,
// converted_from_reference_bone), the write asks, and on yes replaces it; when something
// drawn by hand hangs on it, the write is refused and names the pieces. Only the trial
// drawing `converted-bone-trial` can be started empty first. Nothing here edits the
// patches: that is the draw page's job.
import "../../pages.css";
import { OrbitCamera, camera_basis, camera_eye, camera_orbit, camera_view_projection, default_camera } from "../../src/camera";
import {
  ConvertedBone, HangingPiece, PointsPerRing, add_converted_bone_to_document, convert_reference_bone_meshes_to_patches, converted_reference_bones_of_document, pieces_hanging_on_reference_bone,
  reference_bone_in_document, reference_bone_is_held, remove_reference_bone_from_document,
} from "../../src/convert_reference_bone_meshes_to_patches";
import { Layer, TabletDocument, empty_document } from "../../src/document";
import { bone_making_of, set_bone_making } from "../../src/bone_making_record";
import { bone_list_order_of_limb } from "../../src/limb_bone_names";
import { MIRRORED_SIDE_OBJECT_SUFFIX, STORED_SIDE_OBJECT_SUFFIX, is_arm_bone_name, is_leg_bone_name, load_body_skeleton_obj_world } from "../../src/drawing_page_meshes";
import { ORBIT_RADIANS_PER_PIXEL, attach_gestures } from "../../src/gestures";
import { HeadMeshes, SURFACE_COLOR, create_head_meshes, draw_head_meshes, update_head_meshes } from "../../src/head_meshes";
import { V2, V3, v3, v3_length, v3_sub } from "../../src/math";
import { patch_surface_grid, resolve_patch_fill } from "../../src/patch";
import { apply_document_state, serialize_document_state } from "../../src/persistence";
import { RawObjMesh, ReferenceMesh, append_reference_mesh, reference_mesh_from_positions, reference_vertices_from_meshes } from "../../src/reference";
import {
  FLOATS_PER_TRANSLUCENT_VERTEX, LineRenderer, TranslucentMesh, create_line_renderer, create_translucent_mesh, draw_mesh_translucent, draw_reference_model_translucent, set_reference_model_shading,
  set_reference_model_vertices, set_translucent_mesh,
} from "../../src/render";
import { FLOATS_PER_VERTEX, create_vertex_sink, reset_vertex_sink } from "../../src/vertex_sink";

const PAGE_NAME = "convert-bone-to-patches";
// The one drawing a write may start empty.
const TRIAL_DRAWING_NAME = "converted-bone-trial";
const BONE_OPACITY = 0.35;
// The rest of the skeleton: well under the picked bone's BONE_OPACITY, so the picked bone
// stands out, still enough to place it.
const SKELETON_OPACITY = 0.12;
const SURFACE_OPACITY = 0.6;
const DONE_BONES_SURFACE_OPACITY = 0.35;
// How long the camera must rest before the skeleton and the done bones are sorted again for
// where the eye is now (sorted_context_eye).
const CONTEXT_SORT_DELAY_MS = 200;

// A row of the bone list: one bone, or a block of bones converted as one.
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
const bone_list = document.getElementById("bone_list") as HTMLUListElement;
const done_count_line = document.getElementById("done_count") as HTMLParagraphElement;
const ring_count_slider = document.getElementById("ring_count") as HTMLInputElement;
const ring_count_value = document.getElementById("ring_count_value") as HTMLSpanElement;
const points_per_ring_slider = document.getElementById("points_per_ring") as HTMLInputElement;
const points_per_ring_value = document.getElementById("points_per_ring_value") as HTMLSpanElement;
const conversion_summary = document.getElementById("conversion_summary") as HTMLSpanElement;
const bone_checkbox = document.getElementById("bone_visible") as HTMLInputElement;
const surfaces_checkbox = document.getElementById("surfaces_visible") as HTMLInputElement;
const lines_checkbox = document.getElementById("lines_visible") as HTMLInputElement;
const skeleton_checkbox = document.getElementById("skeleton_visible") as HTMLInputElement;
const done_bones_checkbox = document.getElementById("done_bones_visible") as HTMLInputElement;
const whole_body_button = document.getElementById("whole_body_button") as HTMLButtonElement;
const this_bone_button = document.getElementById("this_bone_button") as HTMLButtonElement;
const drawing_name_input = document.getElementById("drawing_name") as HTMLInputElement;
const start_empty_label = document.getElementById("start_empty_label") as HTMLLabelElement;
const start_empty_checkbox = document.getElementById("start_empty") as HTMLInputElement;
const write_button = document.getElementById("write_button") as HTMLButtonElement;
const write_message = document.getElementById("write_message") as HTMLParagraphElement;
// Shown after "write" refused a bone recorded "edited by hand" or "not known"; its text says
// what it removes. Hidden again when the pick or the drawing changes (hide_write_over_offer).
const write_over_hand_edits_button = document.getElementById("write_over_hand_edits_button") as HTMLButtonElement;
// The bone and the drawing the shown write-over button is for; null while it is hidden.
let write_over_offer: { bone_name: string; drawing_name: string } | null = null;

const camera: OrbitCamera = default_camera();
const gl = canvas.getContext("webgl");
if (gl === null) console.error(`${PAGE_NAME}: no WebGL, the bone cannot be shown`);
const head_meshes: HeadMeshes | null = gl === null ? null : create_head_meshes(gl);
const bone_translucent_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);
const bone_shaded_vertices = create_vertex_sink(1024);
// Only its reference model is used, for surrounding_skeleton_mesh: uploaded once and shaded
// on the graphics card, so an orbit does not shade the whole skeleton again on the CPU.
const surrounding_skeleton_renderer: LineRenderer | null = gl === null ? null : create_line_renderer(gl);
// Only its reference model is used, for the surfaces of done_bones_document, uploaded on each
// rebuild. Not head meshes: those shade and sort every patch again on the CPU at each camera
// move (231 ms per redraw with 10 done bones), and their lines face the camera, so the done
// bones are drawn without their lines.
const done_bones_renderer: LineRenderer | null = gl === null ? null : create_line_renderer(gl);
// The eye the skeleton and the done bones were last sorted back to front for. While the camera
// moves they keep that order (at their opacity a stale order does not show) and are sorted
// again once it rests for CONTEXT_SORT_DELAY_MS: sorting the skeleton alone takes about 25 ms.
// null: sort at the next draw.
let sorted_context_eye: V3 | null = null;
let context_sort_timer: number | null = null;

let body_skeleton: RawObjMesh | null = null;
// The triangles of every object of the body skeleton, by object name.
const triangle_indices_by_object_name = new Map<string, number[]>();
// The rows of the bone list, in list order, and their buttons by row name.
const bone_picks: BonePick[] = [];
const bone_list_buttons = new Map<string, HTMLButtonElement>();
let picked_bone_name = "Femur" + STORED_SIDE_OBJECT_SUFFIX;
let bone_mesh: ReferenceMesh | null = null;
let shown: ShownConversion | null = null;
let conversion_count = 0;
// Every object of the body skeleton but the mirrored side's: the stored side and the
// midline bones. Drawn faint around the picked bone; "whole body" frames it.
let surrounding_skeleton_mesh: ReferenceMesh | null = null;
// The names of the rows the named drawing holds, as last read.
const done_bone_names = new Set<string>();
// The named drawing reduced to its converted bones (converted_reference_bones_of_document),
// as last read; null when no drawing was read.
let converted_bones_of_drawing: TabletDocument | null = null;
// converted_bones_of_drawing without the picked bone's own pieces: drawn, never written.
let done_bones_document: TabletDocument = empty_document();
// By done row name: the surfaces of that bone in converted_bones_of_drawing
// (fill_done_bone_surface_vertices).
const done_bone_surface_vertices_by_name = new Map<string, Float32Array>();
// Each read of the drawing gets the next number; an answer to an older read is dropped.
let drawing_read_count = 0;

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

// The rows of one limb in list order: its block and every bone of the stored side that is
// not inside a block; a bone bone_list_order_of_limb does not name goes to the end.
function bone_picks_of_limb(limb: "arm" | "leg", stored_side_object_names: string[]): BonePick[] {
  const is_limb_bone_name = limb === "arm" ? is_arm_bone_name : is_leg_bone_name;
  const object_names_in_blocks = new Set(BLOCKS.flatMap((block) => block.object_names));
  const block = BLOCKS.find((candidate) => candidate.layer === limb)!;
  const missing_object_names = block.object_names.filter((object_name) => !triangle_indices_by_object_name.has(object_name));
  if (missing_object_names.length > 0) console.error(`${PAGE_NAME}: ${block.name}: no such object in the body skeleton: ${missing_object_names.join(", ")}`);
  const picks: BonePick[] = [{ name: block.name, object_names: block.object_names, layer: limb }];
  for (const object_name of stored_side_object_names.filter(is_limb_bone_name)) {
    if (object_names_in_blocks.has(object_name)) continue;
    picks.push({ name: object_name, object_names: [object_name], layer: limb });
  }
  const order = bone_list_order_of_limb(limb);
  const ordered_picks: BonePick[] = [];
  for (const name of order) {
    const pick = picks.find((candidate) => candidate.name === name);
    if (pick !== undefined) ordered_picks.push(pick);
  }
  for (const pick of picks) {
    if (order.includes(pick.name)) continue;
    console.warn(`${PAGE_NAME}: the ${limb} row order does not know ${pick.name}; it goes to the end of the ${limb} rows`);
    ordered_picks.push(pick);
  }
  return ordered_picks;
}

// The bone list: per limb a heading and its rows (bone_picks_of_limb), each a button that
// picks it.
function fill_bone_list(skeleton: RawObjMesh): void {
  skeleton.triangle_object_names.forEach((object_name, triangle) => {
    let indices = triangle_indices_by_object_name.get(object_name);
    if (indices === undefined) {
      indices = [];
      triangle_indices_by_object_name.set(object_name, indices);
    }
    indices.push(skeleton.triangle_indices[3 * triangle], skeleton.triangle_indices[3 * triangle + 1], skeleton.triangle_indices[3 * triangle + 2]);
  });
  const stored_side_object_names = [...triangle_indices_by_object_name.keys()].filter((object_name) => object_name.endsWith(STORED_SIDE_OBJECT_SUFFIX));
  for (const limb of ["arm", "leg"] as const) {
    const heading = document.createElement("li");
    heading.className = "bone_list_heading";
    heading.textContent = limb;
    bone_list.appendChild(heading);
    for (const pick of bone_picks_of_limb(limb, stored_side_object_names)) {
      bone_picks.push(pick);
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.className = "bone_list_row";
      button.textContent = pick.name;
      button.addEventListener("click", () => pick_bone(pick.name));
      row.appendChild(button);
      bone_list.appendChild(row);
      bone_list_buttons.set(pick.name, button);
    }
  }
  console.log(`${PAGE_NAME}: bone list of ${bone_picks.length} rows: ${bone_picks.filter((pick) => pick.layer === "arm").length} arm, ${bone_picks.filter((pick) => pick.layer === "leg").length} leg`);
}

// The picked row highlighted, the done rows marked.
function update_bone_list_marks(): void {
  for (const [name, button] of bone_list_buttons) {
    button.classList.toggle("is_picked", name === picked_bone_name);
    button.classList.toggle("is_done", done_bone_names.has(name));
  }
}

function show_done_count(text: string, is_error: boolean): void {
  done_count_line.textContent = text;
  done_count_line.classList.toggle("is_error", is_error);
}

function done_count_text(): string {
  const done_count = bone_picks.filter((pick) => done_bone_names.has(pick.name)).length;
  return `${done_count} of ${bone_picks.length} done`;
}

// Scrolls the list (never the page) so the row of `name` is in sight, to the middle of the
// list when it was out of sight. The rows' offsetTop is from the list (#bone_list is
// position: relative).
function scroll_bone_list_to_row(name: string): void {
  const row = bone_list_buttons.get(name)!;
  const row_top = row.offsetTop;
  const row_bottom = row_top + row.offsetHeight;
  const row_is_in_sight = row_top >= bone_list.scrollTop && row_bottom <= bone_list.scrollTop + bone_list.clientHeight;
  if (row_is_in_sight) return;
  bone_list.scrollTop = row_top - bone_list.clientHeight / 2;
}

function hide_write_over_offer(): void {
  write_over_offer = null;
  write_over_hand_edits_button.hidden = true;
}

function pick_bone(name: string): void {
  if (name !== picked_bone_name) hide_write_over_offer();
  picked_bone_name = name;
  update_bone_list_marks();
  scroll_bone_list_to_row(name);
  update_conversion();
}

// The first row below `name` that is not done, going round to the top; null when every
// other row is done.
function next_not_done_bone_name(name: string): string | null {
  const index = bone_picks.findIndex((pick) => pick.name === name);
  for (let step = 1; step < bone_picks.length; step++) {
    const candidate = bone_picks[(index + step) % bone_picks.length];
    if (!done_bone_names.has(candidate.name)) return candidate.name;
  }
  return null;
}

// Every object of the body skeleton not on the mirrored side, uploaded once to
// surrounding_skeleton_renderer.
function build_surrounding_skeleton_mesh(skeleton: RawObjMesh): void {
  const indices: number[] = [];
  for (const [object_name, object_indices] of triangle_indices_by_object_name) {
    if (object_name.endsWith(MIRRORED_SIDE_OBJECT_SUFFIX)) continue;
    indices.push(...object_indices);
  }
  surrounding_skeleton_mesh = reference_mesh_from_positions(skeleton.positions, indices);
  if (surrounding_skeleton_renderer !== null) set_reference_model_vertices(surrounding_skeleton_renderer, reference_vertices_from_meshes([surrounding_skeleton_mesh]));
  console.log(`${PAGE_NAME}: surrounding skeleton: ${indices.length / 3} triangles`);
}

// The surfaces of the patches of `tablet_document` that carry `reference_bone_name`, as
// triangles, two per grid cell.
function surface_triangles_of_reference_bone(tablet_document: TabletDocument, reference_bone_name: string): ReferenceMesh {
  const positions: V3[] = [];
  for (const patch of tablet_document.patches) {
    if (patch.converted_from_reference_bone !== reference_bone_name) continue;
    const grid = patch_surface_grid(patch, tablet_document);
    if (grid === null) continue;
    for (let j = 0; j < grid.rows; j++) {
      for (let i = 0; i < grid.columns; i++) {
        const point_00 = grid.positions[i][j];
        const point_10 = grid.positions[i + 1][j];
        const point_11 = grid.positions[i + 1][j + 1];
        const point_01 = grid.positions[i][j + 1];
        positions.push(point_00, point_10, point_11, point_00, point_11, point_01);
      }
    }
  }
  const triangle_colors = Array.from({ length: positions.length / 3 }, () => SURFACE_COLOR);
  return reference_mesh_from_positions(positions, positions.map((_, index) => index), triangle_colors);
}

// The surfaces of each done row in converted_bones_of_drawing, in the reference model's
// vertex layout: built once per read, so a new pick only joins them.
function fill_done_bone_surface_vertices(): void {
  done_bone_surface_vertices_by_name.clear();
  if (converted_bones_of_drawing === null) return;
  const started_ms = performance.now();
  for (const name of done_bone_names) {
    const surface_triangles = surface_triangles_of_reference_bone(converted_bones_of_drawing, name);
    done_bone_surface_vertices_by_name.set(name, reference_vertices_from_meshes([surface_triangles]));
  }
  console.log(`${PAGE_NAME}: surfaces of the ${done_bone_names.size} done bones built in ${(performance.now() - started_ms).toFixed(1)} ms`);
}

// done_bones_document from the last read drawing, without the picked row's own pieces, and
// its surfaces (done_bone_surface_vertices_by_name) uploaded to done_bones_renderer.
function rebuild_done_bones_document(): void {
  const started_ms = performance.now();
  if (converted_bones_of_drawing === null) {
    done_bones_document = empty_document();
  } else {
    done_bones_document = structuredClone(converted_bones_of_drawing);
    remove_reference_bone_from_document(done_bones_document, reference_bone_in_document(done_bones_document, picked_bone_name));
  }
  const document_built_ms = performance.now();
  const shown_vertices = [...done_bone_surface_vertices_by_name].filter(([name]) => name !== picked_bone_name).map(([, vertices]) => vertices);
  const joined_vertices = new Float32Array(shown_vertices.reduce((length, vertices) => length + vertices.length, 0));
  let offset = 0;
  for (const vertices of shown_vertices) {
    joined_vertices.set(vertices, offset);
    offset += vertices.length;
  }
  if (done_bones_renderer !== null) set_reference_model_vertices(done_bones_renderer, joined_vertices);
  sorted_context_eye = null;
  const finished_ms = performance.now();
  console.log(`${PAGE_NAME}: done bones without ${picked_bone_name}: ${done_bones_document.patches.length} patches, ${shown_vertices.length} bones; document ${(document_built_ms - started_ms).toFixed(1)} ms, surfaces joined and uploaded ${(finished_ms - document_built_ms).toFixed(1)} ms`);
}

// Reads the drawing named in the name field: which rows it holds (done_bone_names) and its
// converted bones for the picture. No drawing of that name: every row is not done.
async function read_done_bone_names(): Promise<void> {
  drawing_read_count++;
  const read_number = drawing_read_count;
  const drawing_name = drawing_name_input.value.trim();
  done_bone_names.clear();
  converted_bones_of_drawing = null;
  if (drawing_name === "") {
    show_done_count(`${done_count_text()}: the drawing has no name`, true);
    update_bone_list_marks();
    fill_done_bone_surface_vertices();
    rebuild_done_bones_document();
    draw();
    return;
  }
  show_done_count(`reading "${drawing_name}"...`, false);
  try {
    const response = await fetch(`/api/documents/${encodeURIComponent(drawing_name)}`, { cache: "no-store" });
    if (read_number !== drawing_read_count) return;
    if (response.status === 404) {
      console.log(`${PAGE_NAME}: there is no drawing "${drawing_name}": no row is done`);
      show_done_count(`${done_count_text()}: there is no drawing "${drawing_name}"`, false);
    } else {
      if (!response.ok) {
        const response_body = (await response.json()) as { error?: string };
        throw new Error(`loading "${drawing_name}" answered HTTP ${response.status}: ${response_body.error ?? "the server gave no reason"}`);
      }
      const document_text = await response.text();
      if (read_number !== drawing_read_count) return;
      const loaded_document = empty_document();
      if (!apply_document_state(document_text, loaded_document, default_camera())) throw new Error(`"${drawing_name}" is not a drawing this app can read`);
      for (const pick of bone_picks) {
        if (reference_bone_is_held(reference_bone_in_document(loaded_document, pick.name))) done_bone_names.add(pick.name);
      }
      converted_bones_of_drawing = converted_reference_bones_of_document(loaded_document);
      const done_text = done_count_text();
      console.log(`${PAGE_NAME}: read "${drawing_name}": ${done_text} (${[...done_bone_names].join(", ")}); its converted bones: ${converted_bones_of_drawing.patches.length} patches, ${converted_bones_of_drawing.strokes.length} lines`);
      show_done_count(done_text, false);
    }
  } catch (error) {
    if (read_number !== drawing_read_count) return;
    console.error(`${PAGE_NAME}: reading "${drawing_name}" for the done bones failed`, error);
    const error_text = error instanceof Error ? error.message : String(error);
    show_done_count(`could not read "${drawing_name}": ${error_text}`, true);
  }
  update_bone_list_marks();
  fill_done_bone_surface_vertices();
  rebuild_done_bones_document();
  draw();
}

// The camera looks at the middle of the positions from far enough to see all of them.
function frame_camera_on(positions: V3[]): void {
  let minimum = v3(Infinity, Infinity, Infinity);
  let maximum = v3(-Infinity, -Infinity, -Infinity);
  for (const position of positions) {
    minimum = v3(Math.min(minimum.x, position.x), Math.min(minimum.y, position.y), Math.min(minimum.z, position.z));
    maximum = v3(Math.max(maximum.x, position.x), Math.max(maximum.y, position.y), Math.max(maximum.z, position.z));
  }
  camera.pivot = v3((minimum.x + maximum.x) / 2, (minimum.y + maximum.y) / 2, (minimum.z + maximum.z) / 2);
  camera.distance = Math.max(0.02, 1.5 * v3_length(v3_sub(maximum, minimum)));
  sorted_context_eye = null;
}

function frame_camera_on_whole_body(): void {
  if (surrounding_skeleton_mesh === null) return;
  frame_camera_on(surrounding_skeleton_mesh.triangle_positions);
  draw();
}

function frame_camera_on_picked_bone(): void {
  if (body_skeleton === null) return;
  frame_camera_on(triangle_positions_of_pick(body_skeleton, bone_pick_by_name(picked_bone_name)));
  draw();
}

// Converts the picked bone with the sliders' ring count and points per ring; a new bone
// also gets its mesh, the camera and the done bones without it.
function update_conversion(): void {
  if (body_skeleton === null) return;
  const pick = bone_pick_by_name(picked_bone_name);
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
    rebuild_done_bones_document();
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

// The redraw times (CPU time of draw: the graphics card's own work is not waited for) since
// the last summary, logged a second after the first of them.
const redraw_times_ms: number[] = [];
function record_redraw_time(elapsed_ms: number): void {
  redraw_times_ms.push(elapsed_ms);
  if (redraw_times_ms.length > 1) return;
  setTimeout(() => {
    const longest_ms = Math.max(...redraw_times_ms);
    const mean_ms = redraw_times_ms.reduce((sum, time_ms) => sum + time_ms, 0) / redraw_times_ms.length;
    console.log(`${PAGE_NAME}: ${redraw_times_ms.length} redraws in the last second: mean ${mean_ms.toFixed(1)} ms, longest ${longest_ms.toFixed(1)} ms (skeleton ${skeleton_checkbox.checked ? "on" : "off"}, done bones ${done_bones_checkbox.checked ? "on" : "off"}: ${done_bones_document.patches.length} patches)`);
    redraw_times_ms.length = 0;
  }, 1000);
}

// Once the camera has rested for CONTEXT_SORT_DELAY_MS, the skeleton and the done bones are
// sorted for where the eye is then.
function schedule_context_sort(): void {
  if (context_sort_timer !== null) window.clearTimeout(context_sort_timer);
  context_sort_timer = window.setTimeout(() => {
    context_sort_timer = null;
    sorted_context_eye = null;
    draw();
  }, CONTEXT_SORT_DELAY_MS);
}

// The picked bone's conversion first, its patches and lines writing depth; then, translucent
// and behind those patches where they are in front of them, the done bones' surfaces, the
// skeleton and the picked bone.
function draw(): void {
  if (gl === null || head_meshes === null || bone_translucent_mesh === null || surrounding_skeleton_renderer === null || done_bones_renderer === null) return;
  const started_ms = performance.now();
  const device_pixel_ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * device_pixel_ratio);
  canvas.height = Math.round(canvas.clientHeight * device_pixel_ratio);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0.078, 0.086, 0.11, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (canvas.height === 0 || shown === null) return;
  const view_projection = camera_view_projection(camera, canvas.width / canvas.height);
  const eye = camera_eye(camera);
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
  // The eye only orders the triangles here; the shading follows the camera as it is.
  if (sorted_context_eye === null) sorted_context_eye = eye;
  const is_context_order_stale = sorted_context_eye.x !== eye.x || sorted_context_eye.y !== eye.y || sorted_context_eye.z !== eye.z;
  if (is_context_order_stale) schedule_context_sort();
  const camera_forward = camera_basis(camera).forward;
  if (done_bones_checkbox.checked) {
    // Dimmer than the picked bone's conversion, so the two do not mix up.
    set_reference_model_shading(done_bones_renderer, camera_forward, DONE_BONES_SURFACE_OPACITY);
    draw_reference_model_translucent(done_bones_renderer, view_projection, sorted_context_eye, null);
  }
  if (skeleton_checkbox.checked) {
    set_reference_model_shading(surrounding_skeleton_renderer, camera_forward, SKELETON_OPACITY);
    draw_reference_model_translucent(surrounding_skeleton_renderer, view_projection, sorted_context_eye, null);
  }
  if (bone_checkbox.checked) {
    update_bone_translucent_mesh();
    draw_mesh_translucent(bone_translucent_mesh, view_projection, eye);
  }
  record_redraw_time(performance.now() - started_ms);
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
// already holds the bone has it replaced, after a yes, unless something hangs on it. After
// a saved write the drawing is read again for the done rows, and the next row that is not
// done is picked; a write that is not saved stays on the bone.
// A held bone the drawing records as "edited by hand", or has no record of ("not known"), is
// not replaced: the write stops and shows the write-over button, which calls this with
// `is_writing_over_hand_edits` (and then asks nothing more: its text said what it removes).
async function write_converted_bone(is_writing_over_hand_edits: boolean): Promise<void> {
  hide_write_over_offer();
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
    const holds_bone = reference_bone_is_held(existing_bone);
    if (holds_bone) {
      const hanging = pieces_hanging_on_reference_bone(target_document, existing_bone);
      if (hanging.length > 0) {
        show_write_message(`${new Date().toLocaleTimeString()}: not written: ${written.pick.name} is already in "${drawing_name}", and something drawn there by hand hangs on it (${hanging.length}): ${hanging.map(hanging_piece_text).join(", ")}. Delete that on the draw page first, then write again.`, true, null);
        return;
      }
      const making = bone_making_of(target_document, written.pick.name);
      const is_made_by_program = making !== null && making.made === "by program";
      if (!is_made_by_program && !is_writing_over_hand_edits) {
        const making_text = making === null ? "not known" : `${making.made}, ${making.changed_on}`;
        show_write_message(`${new Date().toLocaleTimeString()}: not written: ${written.pick.name} in "${drawing_name}" is recorded as ${making_text}, not as made by program, so "write" keeps it. The second button writes over it.`, true, null);
        write_over_offer = { bone_name: written.pick.name, drawing_name };
        write_over_hand_edits_button.textContent = `write over the hand edits: removes ${existing_bone.stroke_ids.length} lines, ${existing_bone.patch_ids.length} patches of ${written.pick.name}`;
        write_over_hand_edits_button.hidden = false;
        return;
      }
      if (!is_writing_over_hand_edits) {
        const question = `${written.pick.name} is already in the drawing: ${existing_bone.patch_ids.length} patches, ${existing_bone.stroke_ids.length} lines. Replace it? Changes you made to it by hand are lost.`;
        if (!window.confirm(question)) {
          show_write_message(`${new Date().toLocaleTimeString()}: not written: ${written.pick.name} is already in "${drawing_name}" and was kept as it is.`, false, null);
          return;
        }
      }
      remove_reference_bone_from_document(target_document, existing_bone);
    }
    const new_patch_ids = add_converted_bone_to_document(target_document, written.converted, written.pick.name);
    set_bone_making(target_document, written.pick.name, "by program", new Date());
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
    await read_done_bone_names();
    // From the row written, even when another row was picked while the write ran.
    const next_name = next_not_done_bone_name(written.pick.name);
    if (next_name === null) {
      console.log(`${PAGE_NAME}: every row is done; staying on ${picked_bone_name}`);
    } else {
      console.log(`${PAGE_NAME}: next row that is not done: ${next_name}`);
      pick_bone(next_name);
    }
  } catch (error) {
    console.error(`${PAGE_NAME}: writing ${written.pick.name} into "${drawing_name}" failed`, error);
    const error_text = error instanceof Error ? error.message : String(error);
    show_write_message(`${new Date().toLocaleTimeString()}: not written: ${error_text}`, true, null);
  } finally {
    write_button.disabled = false;
  }
}

// The mouse orbits, as on the draw page when it drags on empty space; a pen or fingers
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
  }, draw);
}

ring_count_slider.addEventListener("input", update_conversion);
points_per_ring_slider.addEventListener("input", update_conversion);
for (const checkbox of [bone_checkbox, surfaces_checkbox, lines_checkbox, skeleton_checkbox, done_bones_checkbox]) checkbox.addEventListener("change", draw);
whole_body_button.addEventListener("click", frame_camera_on_whole_body);
this_bone_button.addEventListener("click", frame_camera_on_picked_bone);
drawing_name_input.addEventListener("input", () => {
  hide_write_over_offer();
  update_start_empty_visibility();
});
// On leaving the field (or enter), not on every key: each read fetches the whole drawing.
drawing_name_input.addEventListener("change", () => void read_done_bone_names());
write_button.addEventListener("click", () => void write_converted_bone(false));
write_over_hand_edits_button.addEventListener("click", () => {
  // NOTE: the offer is for one bone of one drawing; anything else picked since does not get it.
  const offer = write_over_offer;
  if (offer === null || offer.bone_name !== shown?.pick.name || offer.drawing_name !== drawing_name_input.value.trim()) {
    hide_write_over_offer();
    return;
  }
  void write_converted_bone(true);
});
window.addEventListener("resize", draw);
attach_camera_controls();
update_start_empty_visibility();

async function start(): Promise<void> {
  body_skeleton = await load_body_skeleton_obj_world(PAGE_NAME);
  if (body_skeleton === null) {
    conversion_summary.textContent = "the body skeleton did not load, see the console";
    return;
  }
  fill_bone_list(body_skeleton);
  build_surrounding_skeleton_mesh(body_skeleton);
  update_bone_list_marks();
  scroll_bone_list_to_row(picked_bone_name);
  update_conversion();
  await read_done_bone_names();
}
void start();
