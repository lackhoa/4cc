// Page `test-bone-merge-rules` (pages/test-bone-merge-rules/): one bone of the body skeleton,
// its mesh triangles merged into regions by merge_bone_mesh_triangles_into_patches under the
// rules set on the page, each region's patch_surface_grid fill drawn in its own dark colour.
// The merge runs in a Web Worker (test_bone_merge_rules_worker.ts) on "Run" and once on load,
// never while a setting is typed. A click selects regions or picks a border and shows why its
// two regions did not merge; "Send remarks" posts the selected regions with their remarks to
// POST /api/bone-merge-remarks (vite.config.ts), which writes one file per send.
import { OrbitCamera, camera_basis, camera_eye, camera_orbit, camera_pen_ray, camera_view_projection, default_camera } from "./camera";
import { ORBIT_RADIANS_PER_PIXEL, attach_gestures } from "./gestures";
import { Mat4, V2, V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_normalize, v3_scale, v3_sub } from "./math";
import {
  BoneMergeResult, BoneMergeRuleOptions, MergedRegion, MergedRegionNeighbourPair, MergedRegionRefusalReason, WeldedMesh, welded_bone_mesh,
} from "./merge_bone_mesh_triangles_into_patches";
import { FrankfurtFrame, RawObjMesh, fetch_reference_text, frankfurt_coordinates, frankfurt_to_mesh, parse_obj_mesh_raw } from "./reference";
import { WORLD_PER_MM, load_skull, ray_triangle_distance } from "./reference_skull_view";
import {
  FLOATS_PER_TRANSLUCENT_VERTEX, TranslucentMesh, create_translucent_mesh, draw_mesh_translucent, draw_mesh_translucent_on_top, draw_mesh_translucent_writing_depth,
  set_translucent_mesh,
} from "./render";
import type { BoneMergeWorkerAnswer, BoneMergeWorkerRequest } from "./test_bone_merge_rules_worker";

const PAGE_NAME = "test-bone-merge-rules";
const BODY_SKELETON_URL = "/reference/z-anatomy-body-skeleton.obj";
const DEFAULT_BONE_NAME = "Scapula.l";
// A press that travels less than this many CSS pixels before it is let go is a click, not
// an orbit.
const CLICK_TRAVEL_PIXELS = 5;
// How much the fills are pushed back so the border lines on them win the depth test.
const FILL_DEPTH_OFFSET = 4;
// Line widths as a fraction of the camera distance, so they look the same at every zoom.
const BORDER_LINE_WIDTH_PER_DISTANCE = 0.0025;
const HIGHLIGHT_LINE_WIDTH_PER_DISTANCE = 0.005;
// Headlight shading of the fills: ambient + (1 - ambient) * |dot(normal, camera forward)|.
const FILL_AMBIENT = 0.35;
// The actual bone overlay: one light grey, the same headlight; half see-through over the
// patches, opaque when the patches are hidden.
const BONE_COLOR = { r: 0.78, g: 0.78, b: 0.76 };
const BONE_ALPHA_OVER_PATCHES = 0.5;
const BACKGROUND = { r: 0.078, g: 0.086, b: 0.11 };
const BORDER_LINE_COLOR = { r: 0.02, g: 0.02, b: 0.03 };
const SELECTED_OUTLINE_COLOR = { r: 0.95, g: 0.95, b: 0.95 };
const PICKED_BORDER_COLOR = { r: 1, g: 0.82, b: 0.4 };
const OVER_LIMIT_COLOR = { r: 0.6, g: 0.07, b: 0.07 };
// Region colours: dark, hues spread by the golden angle, the reds left out so that red only
// ever means over the limit.
const REGION_SATURATION = 0.5;
const REGION_LIGHTNESS = 0.3;
const SELECTED_REGION_LIGHTNESS = 0.5;
const GOLDEN_ANGLE_DEGREES = 137.508;
const RED_HUE_LOW_DEGREES = 335;
const RED_HUE_HIGH_DEGREES = 25;

type Rgb = { r: number; g: number; b: number };

// The plain words for each refusal reason, as the page shows them.
const REFUSAL_REASON_WORDS: Record<MergedRegionRefusalReason, string> = {
  sharp_edge: "their common border has a sharp edge, and sharp lines stay borders",
  not_a_disc: "together they would not be a disc with one border loop",
  too_few_corners: "together they would have fewer than 2 corners",
  no_fill: "the patch fill gives no surface for their joined border",
  side_turn: "shape rule A: a side of the joined region would turn too much",
  inward_bend: "shape rule D: the joined region's border would bend inward too much",
  over_limit: "a vertex or triangle centre of the joined region would be farther than the limit from its fill",
  both_ways: "a point of the joined fill would be farther than the limit from the joined region's own mesh",
  neighbour_fails: "a third region whose corners the merge would change would then break a rule",
};

// The result on screen, with what it was run on.
type ShownMerge = {
  bone_name: string;
  mesh: WeldedMesh;
  result: BoneMergeResult;
  browser_milliseconds: number; // from the post to the worker to its answer
  region_colors: Rgb[]; // by index in result.regions
  region_index_by_id: Map<number, number>;
  // Every fill triangle in world units, for the draw and for picking.
  fill_triangles: FillTriangle[];
  // The bone's own welded mesh triangles in world units, for the "actual bone" overlay.
  bone_triangles: BoneTriangle[];
};

type FillTriangle = { a: V3; b: V3; c: V3; normal: V3; region_index: number };
type BoneTriangle = { a: V3; b: V3; c: V3; normal: V3 };

// A run posted to the worker and not answered yet.
type PendingRun = { run_number: number; bone_name: string; mesh: WeldedMesh; started_ms: number };

const canvas = document.getElementById("merge_canvas") as HTMLCanvasElement;
const bone_select = document.getElementById("bone_select") as HTMLSelectElement;
const limit_input = document.getElementById("limit_mm") as HTMLInputElement;
const both_ways_checkbox = document.getElementById("both_ways") as HTMLInputElement;
const sharp_lines_select = document.getElementById("sharp_lines") as HTMLSelectElement;
const sharp_degrees_input = document.getElementById("sharp_degrees") as HTMLInputElement;
const straight_sides_checkbox = document.getElementById("straight_sides") as HTMLInputElement;
const side_turn_degrees_input = document.getElementById("side_turn_degrees") as HTMLInputElement;
const no_inward_bend_checkbox = document.getElementById("no_inward_bend") as HTMLInputElement;
const inward_bend_degrees_input = document.getElementById("inward_bend_degrees") as HTMLInputElement;
const run_button = document.getElementById("run_button") as HTMLButtonElement;
const run_status = document.getElementById("run_status") as HTMLSpanElement;
const click_mode_select_radio = document.getElementById("click_mode_select") as HTMLInputElement;
const frame_button = document.getElementById("frame_button") as HTMLButtonElement;
const show_patches_checkbox = document.getElementById("show_patches") as HTMLInputElement;
const show_bone_checkbox = document.getElementById("show_bone") as HTMLInputElement;
const region_count_line = document.getElementById("region_count_line") as HTMLParagraphElement;
const bone_to_patch_line = document.getElementById("bone_to_patch_line") as HTMLParagraphElement;
const patch_to_bone_line = document.getElementById("patch_to_bone_line") as HTMLParagraphElement;
const over_limit_line = document.getElementById("over_limit_line") as HTMLParagraphElement;
const reason_line = document.getElementById("reason_line") as HTMLParagraphElement;
const selected_list = document.getElementById("selected_list") as HTMLUListElement;
const general_remark_input = document.getElementById("general_remark") as HTMLTextAreaElement;
const send_button = document.getElementById("send_button") as HTMLButtonElement;
const send_message = document.getElementById("send_message") as HTMLParagraphElement;

const camera: OrbitCamera = default_camera();
const gl = canvas.getContext("webgl");
if (gl === null) console.error(`${PAGE_NAME}: no WebGL, the regions cannot be shown`);
const fill_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);
const border_line_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);
const highlight_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);
const bone_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);

const worker = new Worker(new URL("./test_bone_merge_rules_worker.ts", import.meta.url), { type: "module" });
let body_skeleton: RawObjMesh | null = null;
// The skull's Frankfurt frame (x side, y up, z front), as the app puts the skeleton in: the
// page DRAWS in it, so the bone stands upright. The worker and the merge get the file's own
// mm positions. Loaded in start(), before the first run.
let skull_frankfurt_frame: FrankfurtFrame | null = null;
let run_count = 0;
let pending_run: PendingRun | null = null;
let shown: ShownMerge | null = null;
// The selected regions by merged_region_id, in the order they were selected.
const selected_region_ids: number[] = [];
// Each selected region's remark, by merged_region_id.
const remark_by_region_id = new Map<number, string>();
// The border picked with "show border reason", null when none.
let picked_pair: MergedRegionNeighbourPair | null = null;

// ---- settings --------------------------------------------------------------------------------

type ReadSettings = { has_settings: true; limit_mm: number; options: BoneMergeRuleOptions } | { has_settings: false; error_message: string };

function read_settings(): ReadSettings {
  const limit_mm = Number(limit_input.value);
  const sharp_degrees = Number(sharp_degrees_input.value);
  const side_turn_degrees = Number(side_turn_degrees_input.value);
  const inward_bend_degrees = Number(inward_bend_degrees_input.value);
  if (!(Number.isFinite(limit_mm) && limit_mm > 0)) return { has_settings: false, error_message: `the limit "${limit_input.value}" is not a number above 0` };
  for (const [name, value] of [["sharp degrees", sharp_degrees], ["side turn degrees", side_turn_degrees], ["inward bend degrees", inward_bend_degrees]] as [string, number][]) {
    if (!(Number.isFinite(value) && value > 0)) return { has_settings: false, error_message: `the ${name} are not a number above 0` };
  }
  const sharp_lines = sharp_lines_select.value;
  const options: BoneMergeRuleOptions = {
    both_ways: both_ways_checkbox.checked,
    sharp_forbidden: sharp_lines !== "off",
    ignore_mid_surface_sharp: sharp_lines === "all_except_middle_of_surface",
    sharp_degrees,
    straight_sides: straight_sides_checkbox.checked,
    side_turn_degrees,
    no_inward_bend: no_inward_bend_checkbox.checked,
    inward_bend_degrees,
  };
  return { has_settings: true, limit_mm, options };
}

// ---- running ---------------------------------------------------------------------------------

function show_run_status(text: string, is_running: boolean, is_error: boolean): void {
  run_status.textContent = text;
  run_status.classList.toggle("is_running", is_running);
  run_status.classList.toggle("is_error", is_error);
}

// Welds the picked bone's mesh here and posts it with the settings to the worker. Run stays
// off until the worker answers.
function run_merge(): void {
  if (body_skeleton === null) return;
  const settings = read_settings();
  if (!settings.has_settings) {
    show_run_status(`not run: ${settings.error_message}`, false, true);
    return;
  }
  const bone_name = bone_select.value;
  let mesh: WeldedMesh;
  try {
    mesh = welded_bone_mesh(body_skeleton, bone_name);
  } catch (error) {
    console.error(`${PAGE_NAME}: welding ${bone_name} failed`, error);
    show_run_status(`not run: ${error instanceof Error ? error.message : String(error)}`, false, true);
    return;
  }
  run_count++;
  const request: BoneMergeWorkerRequest = { run_number: run_count, mesh, limit_mm: settings.limit_mm, options: settings.options };
  pending_run = { run_number: run_count, bone_name, mesh, started_ms: performance.now() };
  run_button.disabled = true;
  show_run_status(`running: ${bone_name}, ${mesh.triangles.length} triangles, limit ${settings.limit_mm} mm ...`, true, false);
  console.log(`${PAGE_NAME}: run ${run_count}: ${bone_name} (${mesh.triangles.length} triangles, ${mesh.vertices.length} vertices), limit ${settings.limit_mm} mm`, settings.options);
  worker.postMessage(request);
}

function receive_worker_answer(answer: BoneMergeWorkerAnswer): void {
  if (pending_run === null || answer.run_number !== pending_run.run_number) {
    console.log(`${PAGE_NAME}: dropped the answer of run ${answer.run_number}, which is not the pending run`);
    return;
  }
  const run = pending_run;
  pending_run = null;
  run_button.disabled = false;
  const browser_milliseconds = performance.now() - run.started_ms;
  if (!answer.has_result) {
    console.error(`${PAGE_NAME}: run ${run.run_number} of ${run.bone_name} failed: ${answer.error_message}`);
    show_run_status(`FAILED: ${run.bone_name}: ${answer.error_message}`, false, true);
    return;
  }
  const is_new_bone = shown === null || shown.bone_name !== run.bone_name;
  show_merge(run.bone_name, run.mesh, answer.result, browser_milliseconds);
  if (is_new_bone) frame_camera_on_bone();
  const result = answer.result;
  console.log(`${PAGE_NAME}: run ${run.run_number} of ${run.bone_name}: ${result.regions.length} regions, ${result.over_limit_region_count} over the limit, merge ${result.merge_milliseconds.toFixed(0)} ms, whole call ${result.total_milliseconds.toFixed(0)} ms, ${browser_milliseconds.toFixed(0)} ms in the browser`);
  show_run_status(`done in ${(browser_milliseconds / 1000).toFixed(1)} s (merge ${(result.merge_milliseconds / 1000).toFixed(1)} s, with fills and distances ${(result.total_milliseconds / 1000).toFixed(1)} s)`, false, false);
  draw();
}

// A worker that cannot run at all (its script did not load) answers nothing: the run ends here.
function receive_worker_error(event: ErrorEvent): void {
  console.error(`${PAGE_NAME}: the merge worker failed`, event);
  pending_run = null;
  run_button.disabled = false;
  show_run_status(`FAILED: the merge worker failed: ${event.message || "see the console"}`, false, true);
}

// ---- the shown result ------------------------------------------------------------------------

function hsl_to_rgb(hue_degrees: number, saturation: number, lightness: number): Rgb {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const hue_sixth = hue_degrees / 60;
  const second = chroma * (1 - Math.abs((hue_sixth % 2) - 1));
  const lightness_offset = lightness - chroma / 2;
  let rgb: [number, number, number] = [0, 0, 0];
  if (hue_sixth < 1) rgb = [chroma, second, 0];
  else if (hue_sixth < 2) rgb = [second, chroma, 0];
  else if (hue_sixth < 3) rgb = [0, chroma, second];
  else if (hue_sixth < 4) rgb = [0, second, chroma];
  else if (hue_sixth < 5) rgb = [second, 0, chroma];
  else rgb = [chroma, 0, second];
  return { r: rgb[0] + lightness_offset, g: rgb[1] + lightness_offset, b: rgb[2] + lightness_offset };
}

function is_red_hue(hue_degrees: number): boolean {
  return hue_degrees >= RED_HUE_LOW_DEGREES || hue_degrees <= RED_HUE_HIGH_DEGREES;
}

// The hue of the region at `index`: the golden angle walk, red hues skipped.
function region_hue(index: number): number {
  let hue = 200;
  let step = 0;
  while (step < index) {
    hue = (hue + GOLDEN_ANGLE_DEGREES) % 360;
    if (is_red_hue(hue)) continue;
    step++;
  }
  return hue;
}

function region_color(region: MergedRegion, index: number, is_selected: boolean): Rgb {
  if (region.is_over_limit) return OVER_LIMIT_COLOR;
  let lightness = REGION_LIGHTNESS;
  if (is_selected) lightness = SELECTED_REGION_LIGHTNESS;
  return hsl_to_rgb(region_hue(index), REGION_SATURATION, lightness);
}

// A point of the .obj file (mm) -> world units in the skull's Frankfurt frame, the one
// display transform of the page: every mm position drawn or picked goes through it (or
// through mm_of_world, its inverse).
function world_of_mm(point_mm: V3): V3 {
  if (skull_frankfurt_frame === null) throw new Error(`${PAGE_NAME}: a point was drawn before the skull frame loaded`);
  return v3_scale(frankfurt_coordinates(skull_frankfurt_frame, point_mm), WORLD_PER_MM);
}

// Inverse of world_of_mm: a world point -> the .obj file's mm, where the merge result lives.
// The frame is rigid (unit, perpendicular axes), so distances in mm are kept.
function mm_of_world(point_world: V3): V3 {
  if (skull_frankfurt_frame === null) throw new Error(`${PAGE_NAME}: a point was picked before the skull frame loaded`);
  return frankfurt_to_mesh(skull_frankfurt_frame, v3_scale(point_world, 1 / WORLD_PER_MM));
}

function fill_triangles_of(result: BoneMergeResult): FillTriangle[] {
  const triangles: FillTriangle[] = [];
  result.regions.forEach((region, region_index) => {
    const grid = region.grid_mm;
    for (let column = 0; column < grid.columns; column++) {
      for (let row = 0; row < grid.rows; row++) {
        const p00 = world_of_mm(grid.positions[column][row]);
        const p01 = world_of_mm(grid.positions[column][row + 1]);
        const p10 = world_of_mm(grid.positions[column + 1][row]);
        const p11 = world_of_mm(grid.positions[column + 1][row + 1]);
        for (const [a, b, c] of [[p00, p01, p11], [p00, p11, p10]]) {
          const cross = v3_cross(v3_sub(b, a), v3_sub(c, a));
          // A 3-sided fill has zero-area triangles at its collapsed side: nothing to draw.
          if (v3_length(cross) < 1e-18) continue;
          triangles.push({ a, b, c, normal: v3_normalize(cross), region_index });
        }
      }
    }
  });
  return triangles;
}

function bone_triangles_of(mesh: WeldedMesh): BoneTriangle[] {
  const vertices_world = mesh.vertices.map(world_of_mm);
  const triangles: BoneTriangle[] = [];
  for (const [first, second, third] of mesh.triangles) {
    const a = vertices_world[first];
    const b = vertices_world[second];
    const c = vertices_world[third];
    const cross = v3_cross(v3_sub(b, a), v3_sub(c, a));
    if (v3_length(cross) < 1e-18) continue;
    triangles.push({ a, b, c, normal: v3_normalize(cross) });
  }
  return triangles;
}

function show_merge(bone_name: string, mesh: WeldedMesh, result: BoneMergeResult, browser_milliseconds: number): void {
  const region_index_by_id = new Map<number, number>();
  result.regions.forEach((region, index) => region_index_by_id.set(region.merged_region_id, index));
  const region_colors = result.regions.map((region, index) => region_color(region, index, false));
  shown = {
    bone_name, mesh, result, browser_milliseconds, region_colors, region_index_by_id,
    fill_triangles: fill_triangles_of(result),
    bone_triangles: bone_triangles_of(mesh),
  };
  // A new result has new regions: the old selection and remarks no longer name them.
  selected_region_ids.length = 0;
  remark_by_region_id.clear();
  picked_pair = null;
  update_border_line_mesh();
  update_readouts();
  update_selected_list();
  update_reason_line();
}

function update_readouts(): void {
  if (shown === null) return;
  const result = shown.result;
  region_count_line.textContent = `${result.regions.length} regions on ${shown.bone_name} (${result.triangle_count} triangles, ${result.vertex_count} vertices, ${result.forbidden_edge_count} sharp edges kept as borders)`;
  bone_to_patch_line.textContent = `bone to patch: mean ${result.bone_to_patch_mean_mm.toFixed(2)} mm, largest ${result.bone_to_patch_largest_mm.toFixed(2)} mm`;
  let both_ways_text = "not checked by the rules: both ways is off";
  if (result.options.both_ways) both_ways_text = "checked by the rules";
  patch_to_bone_line.textContent = `patch to bone: mean ${result.patch_to_bone_mean_mm.toFixed(2)} mm, largest ${result.patch_to_bone_largest_mm.toFixed(2)} mm (${both_ways_text})`;
  const over_limit_count = result.over_limit_region_count;
  over_limit_line.classList.toggle("is_over", over_limit_count > 0);
  if (over_limit_count === 0) {
    over_limit_line.textContent = `no region over the ${result.limit_mm} mm limit`;
  } else {
    over_limit_line.textContent = `${over_limit_count} regions over the ${result.limit_mm} mm limit, drawn red`;
  }
}

// ---- selection and reasons -------------------------------------------------------------------

function pair_of(first_id: number, second_id: number): MergedRegionNeighbourPair | null {
  if (shown === null) return null;
  const low = Math.min(first_id, second_id);
  const high = Math.max(first_id, second_id);
  return shown.result.neighbour_pairs.find((pair) => pair.merged_region_id_low === low && pair.merged_region_id_high === high) ?? null;
}

function reason_text(pair: MergedRegionNeighbourPair): string {
  return `regions ${pair.merged_region_id_low} and ${pair.merged_region_id_high} (border of ${pair.border_edges.length} mesh edges) did not merge: ${REFUSAL_REASON_WORDS[pair.merged_region_refusal_reason]} [${pair.merged_region_refusal_reason}]`;
}

// The picked border's reason, else, for every two selected regions, why they did not merge
// or that they do not touch.
function update_reason_line(): void {
  reason_line.textContent = "";
  if (picked_pair !== null) {
    const strong = document.createElement("strong");
    strong.textContent = "border: ";
    reason_line.append(strong, reason_text(picked_pair));
    return;
  }
  const texts: string[] = [];
  for (let first = 0; first < selected_region_ids.length; first++) {
    for (let second = first + 1; second < selected_region_ids.length; second++) {
      const pair = pair_of(selected_region_ids[first], selected_region_ids[second]);
      if (pair === null) {
        texts.push(`regions ${selected_region_ids[first]} and ${selected_region_ids[second]} do not touch (no common mesh edge)`);
      } else {
        texts.push(reason_text(pair));
      }
    }
  }
  reason_line.textContent = texts.join("; ");
}

function toggle_region_selection(merged_region_id: number): void {
  const index = selected_region_ids.indexOf(merged_region_id);
  if (index >= 0) {
    selected_region_ids.splice(index, 1);
    console.log(`${PAGE_NAME}: deselected region ${merged_region_id}`);
  } else {
    selected_region_ids.push(merged_region_id);
    console.log(`${PAGE_NAME}: selected region ${merged_region_id}`);
  }
  update_selected_list();
  update_reason_line();
  draw();
}

function css_color(color: Rgb): string {
  return `rgb(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)})`;
}

function update_selected_list(): void {
  selected_list.replaceChildren();
  if (shown === null) return;
  if (selected_region_ids.length === 0) {
    const item = document.createElement("li");
    item.textContent = "none: click a region with \"select region\" on";
    selected_list.append(item);
    return;
  }
  for (const merged_region_id of selected_region_ids) {
    const region_index = shown.region_index_by_id.get(merged_region_id)!;
    const region = shown.result.regions[region_index];
    const item = document.createElement("li");
    const name_line = document.createElement("div");
    name_line.className = "region_name";
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = css_color(region_color(region, region_index, true));
    const name = document.createElement("span");
    name.textContent = `region ${merged_region_id}: ${region.triangles.length} triangles, ${region.side_count} sides, bone to patch largest ${region.bone_to_patch_largest_mm.toFixed(2)} mm, patch to bone largest ${region.patch_to_bone_largest_mm.toFixed(2)} mm`;
    name_line.append(swatch, name);
    const remark = document.createElement("textarea");
    remark.rows = 2;
    remark.placeholder = `remark on region ${merged_region_id}`;
    remark.value = remark_by_region_id.get(merged_region_id) ?? "";
    remark.addEventListener("input", () => remark_by_region_id.set(merged_region_id, remark.value));
    item.append(name_line, remark);
    selected_list.append(item);
  }
}

// ---- picking ---------------------------------------------------------------------------------

type FillHit = { region_index: number; point: V3 };

// The nearest fill triangle under the screen point, null when the ray misses every fill.
function fill_hit_at(screen: V2): FillHit | null {
  if (shown === null) return null;
  const ray = camera_pen_ray(camera, screen, canvas.clientWidth, canvas.clientHeight);
  let nearest_distance = Infinity;
  let nearest_region_index = -1;
  for (const triangle of shown.fill_triangles) {
    const distance = ray_triangle_distance(ray.origin, ray.direction, triangle.a, triangle.b, triangle.c);
    if (distance === null || distance >= nearest_distance) continue;
    nearest_distance = distance;
    nearest_region_index = triangle.region_index;
  }
  if (nearest_region_index < 0) return null;
  return { region_index: nearest_region_index, point: v3_add(ray.origin, v3_scale(ray.direction, nearest_distance)) };
}

function distance_to_segment(point: V3, start: V3, end: V3): number {
  const along = v3_sub(end, start);
  const length_squared = v3_dot(along, along);
  let fraction = 0;
  if (length_squared > 0) fraction = Math.min(1, Math.max(0, v3_dot(v3_sub(point, start), along) / length_squared));
  return v3_length(v3_sub(point, v3_add(start, v3_scale(along, fraction))));
}

// Of the borders of the region under the click, the one with a mesh edge nearest the point.
function pick_border_at(screen: V2): void {
  if (shown === null) return;
  const hit = fill_hit_at(screen);
  if (hit === null) {
    picked_pair = null;
    console.log(`${PAGE_NAME}: border click on no region`);
    update_reason_line();
    reason_line.textContent = "no region under the click";
    draw();
    return;
  }
  const merged_region_id = shown.result.regions[hit.region_index].merged_region_id;
  const point_mm = mm_of_world(hit.point);
  let nearest_distance_mm = Infinity;
  let nearest_pair: MergedRegionNeighbourPair | null = null;
  for (const pair of shown.result.neighbour_pairs) {
    if (pair.merged_region_id_low !== merged_region_id && pair.merged_region_id_high !== merged_region_id) continue;
    for (const [start, end] of pair.border_edges) {
      const distance_mm = distance_to_segment(point_mm, shown.mesh.vertices[start], shown.mesh.vertices[end]);
      if (distance_mm >= nearest_distance_mm) continue;
      nearest_distance_mm = distance_mm;
      nearest_pair = pair;
    }
  }
  picked_pair = nearest_pair;
  if (nearest_pair === null) {
    console.log(`${PAGE_NAME}: region ${merged_region_id} has no neighbour`);
    update_reason_line();
    reason_line.textContent = `region ${merged_region_id} has no neighbour: it is the whole bone`;
  } else {
    console.log(`${PAGE_NAME}: picked the border of regions ${nearest_pair.merged_region_id_low} and ${nearest_pair.merged_region_id_high}, ${nearest_distance_mm.toFixed(2)} mm from the click: ${nearest_pair.merged_region_refusal_reason}`);
    update_reason_line();
  }
  draw();
}

function select_region_at(screen: V2): void {
  if (shown === null) return;
  const hit = fill_hit_at(screen);
  if (hit === null) {
    console.log(`${PAGE_NAME}: select click on no region`);
    return;
  }
  // The reason line goes back to the selected regions' reasons.
  picked_pair = null;
  toggle_region_selection(shown.result.regions[hit.region_index].merged_region_id);
}

// Clicks pick patch regions through their fills, with or without the bone drawn over them;
// with the patches hidden nothing is picked, so no invisible region gets selected.
function handle_click(screen: V2): void {
  if (!show_patches_checkbox.checked) {
    console.log(`${PAGE_NAME}: click ignored, the patches are hidden`);
    reason_line.textContent = "the patches are hidden: a click selects nothing (turn \"Patches\" on)";
    return;
  }
  if (click_mode_select_radio.checked) {
    select_region_at(screen);
  } else {
    pick_border_at(screen);
  }
}

// ---- drawing ---------------------------------------------------------------------------------

// Two triangles facing the camera along the segment, `width` wide, in one colour.
function append_segment_ribbon(vertices: number[], start: V3, end: V3, width: number, camera_forward: V3, color: Rgb): void {
  const across_direction = v3_cross(v3_sub(end, start), camera_forward);
  if (v3_length(across_direction) < 1e-18) return;
  const across = v3_scale(v3_normalize(across_direction), width / 2);
  const corners = [v3_sub(start, across), v3_add(start, across), v3_add(end, across), v3_sub(end, across)];
  for (const corner_index of [0, 1, 2, 0, 2, 3]) {
    const corner = corners[corner_index];
    vertices.push(corner.x, corner.y, corner.z, color.r, color.g, color.b, 1);
  }
}

function append_loop_ribbons(vertices: number[], loop_mm: V3[], width: number, camera_forward: V3, color: Rgb): void {
  for (let index = 0; index < loop_mm.length; index++) {
    append_segment_ribbon(vertices, world_of_mm(loop_mm[index]), world_of_mm(loop_mm[(index + 1) % loop_mm.length]), width, camera_forward, color);
  }
}

// The dark lines along every region's fill border. They face the camera, so they are built
// again for each draw.
function update_border_line_mesh(): void {
  if (border_line_mesh === null || shown === null) return;
  const camera_forward = camera_basis(camera).forward;
  const width = camera.distance * BORDER_LINE_WIDTH_PER_DISTANCE;
  const vertices: number[] = [];
  for (const region of shown.result.regions) append_loop_ribbons(vertices, region.smoothed_border_mm, width, camera_forward, BORDER_LINE_COLOR);
  set_translucent_mesh(border_line_mesh, new Float32Array(vertices));
}

// The selected regions' outlines in white and the picked border's mesh edges in yellow, drawn
// over everything.
function update_highlight_mesh(): void {
  if (highlight_mesh === null || shown === null) return;
  const camera_forward = camera_basis(camera).forward;
  const width = camera.distance * HIGHLIGHT_LINE_WIDTH_PER_DISTANCE;
  const vertices: number[] = [];
  for (const merged_region_id of selected_region_ids) {
    const region = shown.result.regions[shown.region_index_by_id.get(merged_region_id)!];
    append_loop_ribbons(vertices, region.smoothed_border_mm, width, camera_forward, SELECTED_OUTLINE_COLOR);
  }
  if (picked_pair !== null) {
    for (const [start, end] of picked_pair.border_edges) {
      append_segment_ribbon(vertices, world_of_mm(shown.mesh.vertices[start]), world_of_mm(shown.mesh.vertices[end]), width, camera_forward, PICKED_BORDER_COLOR);
    }
  }
  set_translucent_mesh(highlight_mesh, new Float32Array(vertices));
}

// Every fill triangle, opaque, shaded by the headlight; selected regions lighter.
function update_fill_mesh(): void {
  if (fill_mesh === null || shown === null) return;
  const camera_forward = camera_basis(camera).forward;
  const selected_colors = new Map<number, Rgb>();
  for (const merged_region_id of selected_region_ids) {
    const region_index = shown.region_index_by_id.get(merged_region_id)!;
    selected_colors.set(region_index, region_color(shown.result.regions[region_index], region_index, true));
  }
  const vertices = new Float32Array(shown.fill_triangles.length * 3 * FLOATS_PER_TRANSLUCENT_VERTEX);
  let offset = 0;
  for (const triangle of shown.fill_triangles) {
    const color = selected_colors.get(triangle.region_index) ?? shown.region_colors[triangle.region_index];
    const brightness = FILL_AMBIENT + (1 - FILL_AMBIENT) * Math.abs(v3_dot(triangle.normal, camera_forward));
    for (const corner of [triangle.a, triangle.b, triangle.c]) {
      vertices.set([corner.x, corner.y, corner.z, color.r * brightness, color.g * brightness, color.b * brightness, 1], offset);
      offset += FLOATS_PER_TRANSLUCENT_VERTEX;
    }
  }
  set_translucent_mesh(fill_mesh, vertices);
}

// The bone's own mesh in BONE_COLOR, shaded by the same headlight as the fills, with `alpha`.
function update_bone_mesh(alpha: number): void {
  if (bone_mesh === null || shown === null) return;
  const camera_forward = camera_basis(camera).forward;
  const vertices = new Float32Array(shown.bone_triangles.length * 3 * FLOATS_PER_TRANSLUCENT_VERTEX);
  let offset = 0;
  for (const triangle of shown.bone_triangles) {
    const brightness = FILL_AMBIENT + (1 - FILL_AMBIENT) * Math.abs(v3_dot(triangle.normal, camera_forward));
    for (const corner of [triangle.a, triangle.b, triangle.c]) {
      vertices.set([corner.x, corner.y, corner.z, BONE_COLOR.r * brightness, BONE_COLOR.g * brightness, BONE_COLOR.b * brightness, alpha], offset);
      offset += FLOATS_PER_TRANSLUCENT_VERTEX;
    }
  }
  set_translucent_mesh(bone_mesh, vertices);
}

// The bone half see-through over the patches already drawn.
// NOTE: the bone and the fills lie within about a millimetre of each other, so a depth test
// of one against the other would cut the veil into a patchwork. Instead the fills' depth is
// dropped once they and their border lines are in the colour buffer; a depth-only pass of the
// bone keeps its nearest surface, and the colour pass (LEQUAL, same vertices, so the same
// depths) draws only that surface: one even veil over the patches, the bone's far side hidden.
function draw_bone_over_patches(gl: WebGLRenderingContext, bone: TranslucentMesh, view_projection: Mat4, eye: V3): void {
  update_bone_mesh(BONE_ALPHA_OVER_PATCHES);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.colorMask(false, false, false, false);
  draw_mesh_translucent_writing_depth(bone, view_projection, eye, 0);
  gl.colorMask(true, true, true, true);
  gl.depthFunc(gl.LEQUAL);
  draw_mesh_translucent(bone, view_projection, eye);
  gl.depthFunc(gl.LESS);
}

function draw(): void {
  if (gl === null || fill_mesh === null || border_line_mesh === null || highlight_mesh === null || bone_mesh === null) return;
  const device_pixel_ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * device_pixel_ratio);
  canvas.height = Math.round(canvas.clientHeight * device_pixel_ratio);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(BACKGROUND.r, BACKGROUND.g, BACKGROUND.b, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (canvas.height === 0 || shown === null) return;
  gl.enable(gl.DEPTH_TEST);
  const view_projection = camera_view_projection(camera, canvas.width / canvas.height);
  const eye = camera_eye(camera);
  const is_patches_shown = show_patches_checkbox.checked;
  const is_bone_shown = show_bone_checkbox.checked;
  if (is_patches_shown) {
    update_fill_mesh();
    update_border_line_mesh();
    draw_mesh_translucent_writing_depth(fill_mesh, view_projection, eye, FILL_DEPTH_OFFSET);
    draw_mesh_translucent(border_line_mesh, view_projection, eye);
  }
  if (is_bone_shown && is_patches_shown) {
    draw_bone_over_patches(gl, bone_mesh, view_projection, eye);
  } else if (is_bone_shown) {
    // Alone, the bone is opaque: drawn back to front with depth writes, it hides its far side.
    update_bone_mesh(1);
    draw_mesh_translucent_writing_depth(bone_mesh, view_projection, eye, 0);
  }
  // The selected outlines and the picked border belong to the patches: hidden with them.
  if (is_patches_shown) {
    update_highlight_mesh();
    draw_mesh_translucent_on_top(highlight_mesh, view_projection, eye);
  }
}

// The camera looks at the middle of the bone from far enough to see all of it.
function frame_camera_on_bone(): void {
  if (shown === null) return;
  let minimum = v3(Infinity, Infinity, Infinity);
  let maximum = v3(-Infinity, -Infinity, -Infinity);
  for (const vertex_mm of shown.mesh.vertices) {
    const position = world_of_mm(vertex_mm);
    minimum = v3(Math.min(minimum.x, position.x), Math.min(minimum.y, position.y), Math.min(minimum.z, position.z));
    maximum = v3(Math.max(maximum.x, position.x), Math.max(maximum.y, position.y), Math.max(maximum.z, position.z));
  }
  camera.pivot = v3((minimum.x + maximum.x) / 2, (minimum.y + maximum.y) / 2, (minimum.z + maximum.z) / 2);
  camera.distance = Math.max(0.02, 1.5 * v3_length(v3_sub(maximum, minimum)));
  draw();
}

// ---- remarks ---------------------------------------------------------------------------------

function show_send_message(text: string, is_saved: boolean): void {
  send_message.textContent = text;
  send_message.classList.toggle("is_saved", is_saved);
  send_message.classList.toggle("is_error", !is_saved);
  // The message is the last thing in the side panel, which scrolls: bring it into view, so a
  // send is never answered out of sight.
  send_message.scrollIntoView({ block: "nearest" });
}

// Posts the bone, the settings the shown result was run with (not the controls, which may
// have changed since), the region count, the selected regions with their remarks, the
// general remark and the camera. The server names and writes the file.
async function send_remarks(): Promise<void> {
  if (shown === null) {
    show_send_message("FAILED: nothing to send, no result is shown yet", false);
    return;
  }
  const result = shown.result;
  const body = {
    page: PAGE_NAME,
    sent_at: new Date().toISOString(),
    bone: shown.bone_name,
    limit_mm: result.limit_mm,
    options: result.options,
    region_count: result.regions.length,
    over_limit_region_count: result.over_limit_region_count,
    selected_regions: selected_region_ids.map((merged_region_id) => ({
      merged_region_id,
      triangle_count: result.regions[shown!.region_index_by_id.get(merged_region_id)!].triangles.length,
      remark: remark_by_region_id.get(merged_region_id) ?? "",
    })),
    general_remark: general_remark_input.value,
    camera: { pivot: camera.pivot, yaw: camera.yaw, pitch: camera.pitch, distance: camera.distance },
    // The camera is in the page's display frame: the skull's Frankfurt frame, world units.
    camera_frame: "skull_frankfurt",
  };
  send_button.disabled = true;
  console.log(`${PAGE_NAME}: sending remarks on ${body.bone}: ${body.selected_regions.length} selected regions`);
  try {
    const response = await fetch("/api/bone-merge-remarks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) {
      const response_text = await response.text();
      throw new Error(`the server answered HTTP ${response.status}: ${response_text}`);
    }
    const answer = (await response.json()) as { file_name: string };
    console.log(`${PAGE_NAME}: remarks saved as ${answer.file_name}`);
    show_send_message(`${new Date().toLocaleTimeString()}: saved as ${answer.file_name}`, true);
  } catch (error) {
    console.error(`${PAGE_NAME}: sending remarks failed`, error);
    show_send_message(`${new Date().toLocaleTimeString()}: FAILED, nothing was saved: ${error instanceof Error ? error.message : String(error)}`, false);
  } finally {
    send_button.disabled = false;
  }
}

// ---- start -----------------------------------------------------------------------------------

// The pen or the mouse orbits when it drags; a press let go without travelling is a click.
let pen_orbit_last_screen: V2 | null = null;
let pen_down_screen: V2 | null = null;
let pen_travel_pixels = 0;
function attach_camera_controls(): void {
  attach_gestures(canvas, camera, {
    on_pen_down: (position) => {
      pen_orbit_last_screen = position;
      pen_down_screen = position;
      pen_travel_pixels = 0;
    },
    on_pen_move: (position) => {
      if (pen_orbit_last_screen === null) return;
      pen_travel_pixels += Math.hypot(position.x - pen_orbit_last_screen.x, position.y - pen_orbit_last_screen.y);
      camera_orbit(camera, -(position.x - pen_orbit_last_screen.x) * ORBIT_RADIANS_PER_PIXEL, (position.y - pen_orbit_last_screen.y) * ORBIT_RADIANS_PER_PIXEL);
      pen_orbit_last_screen = position;
      draw();
    },
    on_pen_up: () => {
      const is_click = pen_down_screen !== null && pen_travel_pixels < CLICK_TRAVEL_PIXELS;
      if (is_click) handle_click(pen_down_screen!);
      pen_orbit_last_screen = null;
      pen_down_screen = null;
    },
    on_pen_hover: () => {},
    on_undo_tap: () => {},
    on_redo_tap: () => {},
  }, draw);
}

// The "Patches" / "Actual bone" checkboxes changed: log it and draw again.
function show_view_choice(): void {
  console.log(`${PAGE_NAME}: view: patches ${show_patches_checkbox.checked}, actual bone ${show_bone_checkbox.checked}`);
  // Drops a "the patches are hidden" message left by a click.
  update_reason_line();
  draw();
}

// Key B toggles "Actual bone", unless the key is typed into a text field. A focused
// checkbox or radio (it keeps focus after a click) takes no typing, so B still works there.
function toggle_bone_on_key_b(event: KeyboardEvent): void {
  if (event.key !== "b" && event.key !== "B") return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  const is_checkbox_or_radio = target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio");
  const is_text_input = target instanceof HTMLInputElement && !is_checkbox_or_radio;
  const is_other_text_field = target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
  const is_editable_element = target instanceof HTMLElement && target.isContentEditable;
  const is_typing = is_text_input || is_other_text_field || is_editable_element;
  if (is_typing) return;
  show_bone_checkbox.checked = !show_bone_checkbox.checked;
  show_view_choice();
}

function fill_bone_select(raw: RawObjMesh): void {
  const bone_names = [...new Set(raw.triangle_object_names)].sort((a, b) => a.localeCompare(b));
  for (const bone_name of bone_names) {
    const option = document.createElement("option");
    option.value = bone_name;
    option.textContent = bone_name;
    bone_select.append(option);
  }
  if (!bone_names.includes(DEFAULT_BONE_NAME)) throw new Error(`${PAGE_NAME}: the body skeleton has no ${DEFAULT_BONE_NAME}`);
  bone_select.value = DEFAULT_BONE_NAME;
  console.log(`${PAGE_NAME}: ${bone_names.length} bones in the body skeleton`);
}

async function start(): Promise<void> {
  show_run_status("loading the body skeleton and the skull frame ...", true, false);
  const [obj_text, skull] = await Promise.all([fetch_reference_text(BODY_SKELETON_URL), load_skull(PAGE_NAME)]);
  if (obj_text === null) {
    show_run_status(`FAILED: ${BODY_SKELETON_URL} did not load, see the console`, false, true);
    return;
  }
  if (skull === null) {
    show_run_status("FAILED: the skull or its Frankfurt landmarks did not load, so the bone cannot be shown upright, see the console", false, true);
    return;
  }
  skull_frankfurt_frame = skull.frame;
  console.log(`${PAGE_NAME}: skull Frankfurt frame loaded, the bone is drawn in it`, skull.frame);
  body_skeleton = parse_obj_mesh_raw(obj_text);
  if (body_skeleton === null) {
    show_run_status(`FAILED: ${BODY_SKELETON_URL} has no triangles`, false, true);
    return;
  }
  console.log(`${PAGE_NAME}: body skeleton loaded: ${body_skeleton.positions.length} vertices, ${body_skeleton.triangle_object_names.length} triangles`);
  fill_bone_select(body_skeleton);
  run_button.disabled = false;
  run_merge();
}

worker.addEventListener("message", (event: MessageEvent<BoneMergeWorkerAnswer>) => receive_worker_answer(event.data));
worker.addEventListener("error", receive_worker_error);
run_button.disabled = true;
run_button.addEventListener("click", run_merge);
frame_button.addEventListener("click", frame_camera_on_bone);
show_patches_checkbox.addEventListener("change", show_view_choice);
show_bone_checkbox.addEventListener("change", show_view_choice);
window.addEventListener("keydown", toggle_bone_on_key_b);
send_button.addEventListener("click", () => void send_remarks());
window.addEventListener("resize", draw);
attach_camera_controls();
update_selected_list();
void start();
