// Difference shading (plan-difference-shading.md): a shaded patch's fill coloured by its
// surface difference, the distance in mm from each point of the patch's grid to the nearest
// point of its reference, positive when the point is outside the reference. Grey on the
// reference, red outside, blue inside, full colour at FULL_COLOR_DIFFERENCE_MM and beyond;
// the shader's headlight brightness stays on top.
//
// A patch is measured against the reference meshes its page has for the patch's own layer
// (difference_shading_meshes_of_layer). A point whose nearest reference surface is on a mesh
// with inner walls (the head skin, the skull, the mandible: ReferenceMesh
// triangle_ranges_with_untrusted_inside_sign) is not coloured, it keeps the patch's plain
// colour (plan Q7 A). Everything here is pure: the sketchpad decides
// which patches are coloured and draws them.
// Since plan step 8 those three meshes come with a measuring copy (the outer wall only,
// ReferenceMesh measuring_mesh), and the patch is measured against the copy, which has no
// untrusted triangles; the plain colour is left for a copy that did not load.

import { V3 } from "./math";
import { MeshSearchGrid, build_mesh_search_grid, corners_of_mesh, nearest_point_on_mesh_search_grid_within, signed_nearest_point_on_mesh_search_grid_within } from "./mesh_search_grid";
import type { SearchGridWorkerAnswer, SearchGridWorkerRequest } from "./difference_shading_worker";
import { ReferenceMesh } from "./reference";
import { WORLD_PER_MM } from "./reference_skull_view";
import type { Layer } from "./document";
import type { SurfaceGrid } from "./patch";
import type { Rgb } from "./vertex_sink";

// The surface difference at which the colour is full red or full blue (plan Q4).
const FULL_COLOR_DIFFERENCE_MM = 5;

const ON_REFERENCE_COLOR: Rgb = { r: 0.62, g: 0.62, b: 0.62 };
const OUTSIDE_COLOR: Rgb = { r: 0.9, g: 0.22, b: 0.16 };
const INSIDE_COLOR: Rgb = { r: 0.18, g: 0.36, b: 0.95 };

// Grey at 0, toward red when positive (outside), toward blue when negative (inside), full at
// FULL_COLOR_DIFFERENCE_MM and beyond.
export function surface_difference_color(difference_mm: number): Rgb {
  let full_color = OUTSIDE_COLOR;
  if (difference_mm < 0) full_color = INSIDE_COLOR;
  const t = Math.min(1, Math.abs(difference_mm) / FULL_COLOR_DIFFERENCE_MM);
  return {
    r: ON_REFERENCE_COLOR.r + (full_color.r - ON_REFERENCE_COLOR.r) * t,
    g: ON_REFERENCE_COLOR.g + (full_color.g - ON_REFERENCE_COLOR.g) * t,
    b: ON_REFERENCE_COLOR.b + (full_color.b - ON_REFERENCE_COLOR.b) * t,
  };
}

// The reference meshes a page has, as the sketchpad holds them.
export type DifferenceShadingReferences = {
  // The layer the page's reference mesh and body mesh are the reference of
  // (SketchpadSetup.difference_shading_reference_layer); null = no layer.
  page_meshes_layer: Layer | null;
  // The layers measured against the page's reference mesh and body mesh and nothing else
  // (SketchpadSetup.layers_measured_against_page_meshes_only).
  layers_measured_against_page_meshes_only: readonly Layer[];
  reference_mesh: ReferenceMesh | null; // null = none on the page, or not loaded yet
  body_mesh: ReferenceMesh | null;
  layer_meshes_of_stored_side: ReadonlyMap<Layer, ReferenceMesh>;
  layer_meshes_of_mirrored_side: ReadonlyMap<Layer, ReferenceMesh>;
  // The document's imported meshes of each layer (SketchpadSetup.load_imported_meshes).
  layer_imported_meshes_of_stored_side: ReadonlyMap<Layer, ReferenceMesh>;
  layer_imported_meshes_of_mirrored_side: ReadonlyMap<Layer, ReferenceMesh>;
  // Meshes a layer is measured against but that the page never draws
  // (SketchpadSetup.load_layer_measuring_only_meshes): z-anatomy-man-skin-draw's skull layer is measured
  // against the skull + mandible + upper teeth, which z-anatomy-man-skull-draw has as its reference mesh, so
  // a cranium patch comes out the same on both pages. A layer missing = none (or not loaded yet).
  layer_measuring_only_meshes: ReadonlyMap<Layer, ReferenceMesh>;
};

// What a patch on one layer is measured against, on each side; an empty list = nothing,
// the patch keeps today's colour.
export type DifferenceShadingMeshes = { stored_side: ReferenceMesh[]; mirrored_side: ReferenceMesh[] };

// Plan Q6: the meshes the page has for the layer. The page's reference and body meshes count
// on both sides; so do a layer's own meshes, both of them, on both sides: the nearest one
// wins, and a far one costs little (surface_difference_mm asks the nearest box first).
// A layer's "stored side" mesh is not always the stored side alone: on z-anatomy-man-skin-draw the skull
// layer's stored-side mesh holds the trunk's reference bones of both sides. On a document
// that is not mirrored the stored side has the patches of both sides anyway. A mesh with no
// triangles is left out (nothing to measure to).
// The document's imported meshes of the layer count too, but only beside the page's own
// reference for that layer: a page without one (a document link) measures nothing.
// A layer's measuring-only mesh counts on both sides too, like its drawn meshes; it is last
// in the list, so the order stays the same frame to frame (the colour cache compares lists
// in order).
export function difference_shading_meshes_of_layer(references: DifferenceShadingReferences, layer: Layer): DifferenceShadingMeshes {
  const both_sides: ReferenceMesh[] = [];
  const is_measured_against_page_meshes_only = references.layers_measured_against_page_meshes_only.includes(layer);
  if (references.page_meshes_layer === layer || is_measured_against_page_meshes_only) {
    if (references.reference_mesh !== null) both_sides.push(references.reference_mesh);
    if (references.body_mesh !== null) both_sides.push(references.body_mesh);
  }
  if (!is_measured_against_page_meshes_only) both_sides.push(...own_meshes_of_layer(references, layer, /* page_meshes_are_its_reference */ both_sides.length > 0));
  const has_triangles = (mesh: ReferenceMesh): boolean => mesh.triangle_positions.length > 0;
  // A mesh with a measuring copy (the outer wall only, ReferenceMesh measuring_mesh) is
  // measured against the copy; the copy is one object per load, so the order and identity
  // of the list stay the same frame to frame.
  const meshes = both_sides.map((mesh) => mesh.measuring_mesh ?? mesh).filter(has_triangles);
  return { stored_side: meshes, mirrored_side: [...meshes] };
}

// The meshes of the layer itself it is measured against: its reference bones, its imported
// meshes, its measuring-only mesh.
function own_meshes_of_layer(references: DifferenceShadingReferences, layer: Layer, page_meshes_are_its_reference: boolean): ReferenceMesh[] {
  const own_meshes: ReferenceMesh[] = [];
  const stored_side_mesh = references.layer_meshes_of_stored_side.get(layer);
  const mirrored_side_mesh = references.layer_meshes_of_mirrored_side.get(layer);
  const imported_mesh_of_stored_side = references.layer_imported_meshes_of_stored_side.get(layer);
  const imported_mesh_of_mirrored_side = references.layer_imported_meshes_of_mirrored_side.get(layer);
  const measuring_only_mesh = references.layer_measuring_only_meshes.get(layer);
  if (stored_side_mesh !== undefined) own_meshes.push(stored_side_mesh);
  if (mirrored_side_mesh !== undefined) own_meshes.push(mirrored_side_mesh);
  const page_has_reference_for_layer = page_meshes_are_its_reference || own_meshes.length > 0;
  if (page_has_reference_for_layer && imported_mesh_of_stored_side !== undefined) own_meshes.push(imported_mesh_of_stored_side);
  if (page_has_reference_for_layer && imported_mesh_of_mirrored_side !== undefined) own_meshes.push(imported_mesh_of_mirrored_side);
  if (measuring_only_mesh !== undefined) own_meshes.push(measuring_only_mesh);
  return own_meshes;
}

// One search grid per mesh, built the first time a patch is measured against it (a mesh
// that is never needed costs nothing). A loaded mesh is never changed in place: a reload
// makes a new object.
// The build runs in a Web Worker (difference_shading_worker.ts), 30 to 450 ms a mesh: until
// it answers, the mesh has no grid and its patches wait in their plain colour. The worker's
// answer calls the listeners (on_search_grid_ready), which draw again. If the worker cannot
// be made or its build fails, the grid is built here, on the main thread, as before.
const search_grid_by_mesh = new WeakMap<ReferenceMesh, MeshSearchGrid>();
// The meshes whose grid the worker is building, and those it failed on (built here instead).
const search_grid_build_started = new WeakSet<ReferenceMesh>();
const search_grid_build_failed = new WeakSet<ReferenceMesh>();
// The meshes in the worker's hands, by the number it echoes back.
const mesh_of_search_grid_build = new Map<number, ReferenceMesh>();
let next_search_grid_build_number = 1;
let search_grid_worker: Worker | null | undefined = undefined; // undefined = not made yet, null = could not be made
const search_grid_ready_listeners = new Set<() => void>();

// `listener` is called each time a grid the worker built arrives. Returns the unsubscribe.
export function on_search_grid_ready(listener: () => void): () => void {
  search_grid_ready_listeners.add(listener);
  return () => search_grid_ready_listeners.delete(listener);
}

function search_grid_worker_of_page(): Worker | null {
  if (search_grid_worker !== undefined) return search_grid_worker;
  // Node (the tmp/ check scripts) has no Worker: there the grids are built in place, quietly.
  if (typeof Worker === "undefined") {
    search_grid_worker = null;
    return null;
  }
  try {
    // NOTE: `new URL(...)` stays inside `new Worker(...)`: only in that form does the build
    // bundle the worker (as in test_bone_shape_cuts_page.ts).
    search_grid_worker = new Worker(new URL("./difference_shading_worker.ts", import.meta.url), { type: "module" });
  } catch (error) {
    console.error("difference shading: no worker, search grids are built on the main thread", error);
    search_grid_worker = null;
    return null;
  }
  search_grid_worker.addEventListener("message", (event: MessageEvent<SearchGridWorkerAnswer>) => {
    const answer = event.data;
    const mesh = mesh_of_search_grid_build.get(answer.mesh_number);
    mesh_of_search_grid_build.delete(answer.mesh_number);
    if (mesh === undefined) return;
    if (answer.has_grid) {
      const grid = answer.grid;
      console.log(`difference shading: search grid over ${grid.triangle_count} triangles (${grid.turned_triangle_count} turned to face out) built in ${answer.build_ms.toFixed(0)} ms (worker)`);
      search_grid_by_mesh.set(mesh, grid);
    } else {
      console.error(`difference shading: the worker failed on a search grid (${answer.error_message}), building it on the main thread`);
      search_grid_build_failed.add(mesh);
    }
    for (const listener of search_grid_ready_listeners) listener();
  });
  return search_grid_worker;
}

// The mesh's search grid, or null while the worker builds it (the first ask starts the build).
export function mesh_search_grid_of(mesh: ReferenceMesh): MeshSearchGrid | null {
  const cached = search_grid_by_mesh.get(mesh);
  if (cached !== undefined) return cached;
  const worker = search_grid_build_failed.has(mesh) ? null : search_grid_worker_of_page();
  if (worker === null) {
    const grid = build_mesh_search_grid_here(mesh);
    search_grid_by_mesh.set(mesh, grid);
    return grid;
  }
  if (search_grid_build_started.has(mesh)) return null;
  search_grid_build_started.add(mesh);
  const mesh_number = next_search_grid_build_number++;
  mesh_of_search_grid_build.set(mesh_number, mesh);
  const request: SearchGridWorkerRequest = { mesh_number, corners: corners_of_mesh(mesh), triangle_ranges_facing_out: mesh.triangle_ranges_facing_out ?? [] };
  worker.postMessage(request, [request.corners.buffer]);
  return null;
}

function build_mesh_search_grid_here(mesh: ReferenceMesh): MeshSearchGrid {
  const started_ms = performance.now();
  const grid = build_mesh_search_grid(mesh);
  const build_ms = performance.now() - started_ms;
  console.log(`difference shading: search grid over ${grid.triangle_count} triangles (${grid.turned_triangle_count} turned to face out) built in ${build_ms.toFixed(0)} ms`);
  return grid;
}

// How far the point is from the grid's box (0 inside it), in world units: no point of the
// mesh is nearer.
function distance_to_search_grid_box(grid: MeshSearchGrid, point: V3): number {
  const span = (count: number): number => count * grid.cell_size;
  const outside_x = Math.max(0, grid.origin_x - point.x, point.x - (grid.origin_x + span(grid.cells_x)));
  const outside_y = Math.max(0, grid.origin_y - point.y, point.y - (grid.origin_y + span(grid.cells_y)));
  const outside_z = Math.max(0, grid.origin_z - point.z, point.z - (grid.origin_z + span(grid.cells_z)));
  return Math.sqrt(outside_x * outside_x + outside_y * outside_y + outside_z * outside_z);
}

// The grids with their place in `grids`, nearest box to `point` first.
type GridByBoxDistance = { grid: MeshSearchGrid; grid_index: number; box_distance: number };
function grids_nearest_box_first(grids: MeshSearchGrid[], point: V3): GridByBoxDistance[] {
  return grids
    .map((grid, grid_index) => ({ grid, grid_index, box_distance: distance_to_search_grid_box(grid, point) }))
    .sort((a, b) => a.box_distance - b.box_distance);
}

// The nearest point of several meshes to `point`, signed by its own mesh: which grid, which
// triangle of it. null = no grids. The grids are asked nearest box first, each only as far
// as the best distance so far, so a mesh far from the point costs little.
type NearestPointOfGrids = { signed_distance: number; grid_index: number; triangle: number };
function nearest_point_of_grids(grids: MeshSearchGrid[], point: V3): NearestPointOfGrids | null {
  let best_distance = Infinity;
  let best: NearestPointOfGrids | null = null;
  for (const { grid, grid_index, box_distance } of grids_nearest_box_first(grids, point)) {
    if (box_distance >= best_distance) break;
    const signed_nearest = signed_nearest_point_on_mesh_search_grid_within(grid, point, best_distance);
    if (signed_nearest === null) continue;
    best_distance = Math.abs(signed_nearest.signed_distance);
    best = { signed_distance: signed_nearest.signed_distance, grid_index, triangle: signed_nearest.triangle };
  }
  return best;
}

// The point of several meshes nearest to `point`, unsigned: where the fit (auto_fit.ts) moves
// a point to. null = no grids. Asked as nearest_point_of_grids asks, nearest box first.
export function nearest_surface_point_of_grids(grids: MeshSearchGrid[], point: V3): V3 | null {
  let best_distance = Infinity;
  let best_point: V3 | null = null;
  for (const { grid, box_distance } of grids_nearest_box_first(grids, point)) {
    if (box_distance >= best_distance) break;
    const nearest = nearest_point_on_mesh_search_grid_within(grid, point, best_distance);
    if (nearest === null) continue;
    best_distance = nearest.distance;
    best_point = nearest.point;
  }
  return best_point;
}

// The surface difference of a point in world units against several meshes together (the
// head skin and the body skin, the skull and the trunk bones): the distance to the nearest
// of them, signed by that one. Converted to mm. At least one grid.
export function surface_difference_mm(grids: MeshSearchGrid[], point: V3): number {
  const nearest = nearest_point_of_grids(grids, point);
  if (nearest === null) return 0;
  return nearest.signed_distance / WORLD_PER_MM;
}

// One flag per triangle of a mesh: 1 = in one of its triangle_ranges_with_untrusted_inside_sign
// (ReferenceMesh). null = the mesh has none. Made once per mesh, like its search grid.
const triangle_has_untrusted_inside_sign_by_mesh = new WeakMap<ReferenceMesh, Uint8Array | null>();

export function triangle_has_untrusted_inside_sign_of(mesh: ReferenceMesh): Uint8Array | null {
  const cached = triangle_has_untrusted_inside_sign_by_mesh.get(mesh);
  if (cached !== undefined) return cached;
  const ranges = mesh.triangle_ranges_with_untrusted_inside_sign ?? [];
  let flags: Uint8Array | null = null;
  if (ranges.length > 0) {
    flags = new Uint8Array(mesh.triangle_colors.length);
    for (const range of ranges) flags.fill(1, range.first_triangle, range.first_triangle + range.triangle_count);
  }
  triangle_has_untrusted_inside_sign_by_mesh.set(mesh, flags);
  return flags;
}

// The surface difference in mm of a point against several meshes together, as
// surface_difference_mm; but null when the nearest point of the meshes is on a triangle with
// an untrusted inside sign (the head skin, the skull, the mandible; plan-difference-shading.md
// Q7 A), outside the mesh as well as inside: that point keeps the patch's plain colour.
// `meshes`: the meshes the grids were built from, in the same order.
export function trusted_surface_difference_mm(grids: MeshSearchGrid[], meshes: ReferenceMesh[], point: V3): number | null {
  const nearest = nearest_point_of_grids(grids, point);
  if (nearest === null) return 0;
  const triangle_has_untrusted_inside_sign = triangle_has_untrusted_inside_sign_of(meshes[nearest.grid_index]);
  if (triangle_has_untrusted_inside_sign !== null && triangle_has_untrusted_inside_sign[nearest.triangle] === 1) return null;
  return nearest.signed_distance / WORLD_PER_MM;
}

// The difference colour of each point of a grid, [i][j] as its positions; null at a point
// whose nearest reference surface has an untrusted inside sign (trusted_surface_difference_mm):
// the patch's plain colour there. The whole answer is null when no point of the grid is
// measured: the patch keeps its plain look.
export type GridPointDifferenceColors = (Rgb | null)[][];
// undefined = not yet: a mesh's search grid is still being built (mesh_search_grid_of).
export function surface_grid_difference_colors(grid: SurfaceGrid, meshes: ReferenceMesh[]): GridPointDifferenceColors | null | undefined {
  // Ask for every grid before giving up, so the worker builds them all at once.
  const maybe_search_grids = meshes.map(mesh_search_grid_of);
  if (maybe_search_grids.some((search_grid) => search_grid === null)) return undefined;
  const search_grids = maybe_search_grids as MeshSearchGrid[];
  let has_measured_point = false;
  const point_colors = grid.positions.map((column) => column.map((position) => {
    const difference_mm = trusted_surface_difference_mm(search_grids, meshes, position);
    if (difference_mm === null) return null;
    has_measured_point = true;
    return surface_difference_color(difference_mm);
  }));
  if (!has_measured_point) return null;
  return point_colors;
}

// The colours of a patch grid, kept with the grid: worked out again only for a new grid (the
// patch's lines changed, patch.ts cached_patch_geometry) or when the meshes it is measured
// against change (one loads, or reloads). A cached grid is never changed in place.
type GridDifferenceColors = { meshes: ReferenceMesh[]; point_colors: GridPointDifferenceColors | null };
const difference_colors_by_grid = new WeakMap<SurfaceGrid, GridDifferenceColors>();

// How much measuring one frame may do: a page that opens with many shaded patches measures a
// few of them a frame instead of all of them in its first frame (about 150 ms on z-anatomy-man-skull-draw).
// The clock starts at the first patch measured, and that first patch is always measured, so
// the patch being edited is coloured in the same frame and the rest always move forward.
// `work_was_left`: a patch was put off for lack of time; the caller draws another frame.
export const DIFFERENCE_SHADING_MS_PER_FRAME = 8;
export type DifferenceShadingBudget = { started_ms: number | null; work_was_left: boolean };
export function new_difference_shading_budget(): DifferenceShadingBudget {
  return { started_ms: null, work_was_left: false };
}

// The grid's colours against the meshes, from the cache when they were measured before.
// Not measured yet (the search grids are being built, or the frame's budget is spent): the
// colours the grid had against the meshes before (a mesh reloaded: the old colours stay up
// until the new ones are measured), else undefined, the plain colour for now.
export function cached_surface_grid_difference_colors(grid: SurfaceGrid, meshes: ReferenceMesh[], budget: DifferenceShadingBudget): GridPointDifferenceColors | null | undefined {
  const cached = difference_colors_by_grid.get(grid);
  const is_cached_for_same_meshes = cached !== undefined
    && cached.meshes.length === meshes.length
    && cached.meshes.every((mesh, index) => mesh === meshes[index]);
  if (is_cached_for_same_meshes) return cached.point_colors;
  const previous_colors = cached === undefined ? undefined : cached.point_colors;
  if (budget.started_ms !== null && performance.now() - budget.started_ms > DIFFERENCE_SHADING_MS_PER_FRAME) {
    budget.work_was_left = true;
    return previous_colors;
  }
  const started_ms = performance.now();
  const point_colors = surface_grid_difference_colors(grid, meshes);
  // A grid still being built does not spend the budget (nothing was measured), and is not
  // cached: the worker's answer draws again.
  if (point_colors === undefined) return previous_colors;
  if (budget.started_ms === null) budget.started_ms = started_ms;
  difference_colors_by_grid.set(grid, { meshes: [...meshes], point_colors });
  return point_colors;
}
