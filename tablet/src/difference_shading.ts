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
import { MeshSearchGrid, build_mesh_search_grid, signed_nearest_point_on_mesh_search_grid_within } from "./mesh_search_grid";
import { ReferenceMesh } from "./reference";
import { WORLD_PER_MM } from "./reference_skull_view";
import type { Layer } from "./document";
import type { SurfaceGrid } from "./patch";
import type { Rgb } from "./vertex_sink";

// The surface difference at which the colour is full red or full blue (plan Q4); the
// legend shows it.
export const FULL_COLOR_DIFFERENCE_MM = 5;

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

// The CSS gradient of the legend's colour bar, inside (left) to outside (right).
export function surface_difference_legend_gradient(): string {
  const css_of = (color: Rgb): string => `rgb(${Math.round(color.r * 255)}, ${Math.round(color.g * 255)}, ${Math.round(color.b * 255)})`;
  return `linear-gradient(to right, ${css_of(INSIDE_COLOR)}, ${css_of(ON_REFERENCE_COLOR)}, ${css_of(OUTSIDE_COLOR)})`;
}

// The reference meshes a page has, as the sketchpad holds them.
export type DifferenceShadingReferences = {
  // The layer the page's reference mesh and body mesh are the reference of
  // (SketchpadSetup.difference_shading_reference_layer); null = no layer.
  page_meshes_layer: Layer | null;
  reference_mesh: ReferenceMesh | null; // null = none on the page, or not loaded yet
  body_mesh: ReferenceMesh | null;
  layer_meshes_of_stored_side: ReadonlyMap<Layer, ReferenceMesh>;
  layer_meshes_of_mirrored_side: ReadonlyMap<Layer, ReferenceMesh>;
  // Meshes a layer is measured against but that the page never draws
  // (SketchpadSetup.load_layer_measuring_only_meshes): skin-draw's skull layer is measured
  // against the skull + mandible + upper teeth, which skull-draw has as its reference mesh, so
  // a cranium patch comes out the same on both pages. A layer missing = none (or not loaded yet).
  layer_measuring_only_meshes: ReadonlyMap<Layer, ReferenceMesh>;
};

// What a patch on one layer is measured against, on each side; an empty list = nothing,
// the patch keeps today's colour.
export type DifferenceShadingMeshes = { stored_side: ReferenceMesh[]; mirrored_side: ReferenceMesh[] };

// Plan Q6: the meshes the page has for the layer. The page's reference and body meshes count
// on both sides; so do a layer's own meshes, both of them, on both sides: the nearest one
// wins, and a far one costs little (surface_difference_mm asks the nearest box first).
// A layer's "stored side" mesh is not always the stored side alone: on skin-draw the skull
// layer's stored-side mesh holds the trunk's reference bones of both sides (and the midline
// imported bones, which have no mirrored-side copy), its mirrored-side mesh only the
// imported bones of that side. On a document that is not mirrored the stored side has the
// patches of both sides anyway. A mesh with no triangles is left out (nothing to measure to).
// A layer's measuring-only mesh counts on both sides too, like its drawn meshes; it is last
// in the list, so the order stays the same frame to frame (the colour cache compares lists
// in order).
export function difference_shading_meshes_of_layer(references: DifferenceShadingReferences, layer: Layer): DifferenceShadingMeshes {
  const both_sides: ReferenceMesh[] = [];
  if (references.page_meshes_layer === layer) {
    if (references.reference_mesh !== null) both_sides.push(references.reference_mesh);
    if (references.body_mesh !== null) both_sides.push(references.body_mesh);
  }
  const stored_side_mesh = references.layer_meshes_of_stored_side.get(layer);
  const mirrored_side_mesh = references.layer_meshes_of_mirrored_side.get(layer);
  const measuring_only_mesh = references.layer_measuring_only_meshes.get(layer);
  if (stored_side_mesh !== undefined) both_sides.push(stored_side_mesh);
  if (mirrored_side_mesh !== undefined) both_sides.push(mirrored_side_mesh);
  if (measuring_only_mesh !== undefined) both_sides.push(measuring_only_mesh);
  const has_triangles = (mesh: ReferenceMesh): boolean => mesh.triangle_positions.length > 0;
  // A mesh with a measuring copy (the outer wall only, ReferenceMesh measuring_mesh) is
  // measured against the copy; the copy is one object per load, so the order and identity
  // of the list stay the same frame to frame.
  const meshes = both_sides.map((mesh) => mesh.measuring_mesh ?? mesh).filter(has_triangles);
  return { stored_side: meshes, mirrored_side: [...meshes] };
}

// One search grid per mesh, built the first time a patch is measured against it (a mesh
// that is never needed costs nothing). A loaded mesh is never changed in place: a reload
// makes a new object.
const search_grid_by_mesh = new WeakMap<ReferenceMesh, MeshSearchGrid>();

export function mesh_search_grid_of(mesh: ReferenceMesh): MeshSearchGrid {
  const cached = search_grid_by_mesh.get(mesh);
  if (cached !== undefined) return cached;
  const started_ms = performance.now();
  const grid = build_mesh_search_grid(mesh);
  const build_ms = performance.now() - started_ms;
  console.log(`difference shading: search grid over ${grid.triangle_count} triangles (${grid.turned_triangle_count} turned to face out) built in ${build_ms.toFixed(0)} ms`);
  search_grid_by_mesh.set(mesh, grid);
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

// The nearest point of several meshes to `point`, signed by its own mesh: which grid, which
// triangle of it. null = no grids. The grids are asked nearest box first, each only as far
// as the best distance so far, so a mesh far from the point costs little.
type NearestPointOfGrids = { signed_distance: number; grid_index: number; triangle: number };
function nearest_point_of_grids(grids: MeshSearchGrid[], point: V3): NearestPointOfGrids | null {
  const grids_by_box_distance = grids
    .map((grid, grid_index) => ({ grid, grid_index, box_distance: distance_to_search_grid_box(grid, point) }))
    .sort((a, b) => a.box_distance - b.box_distance);
  let best_distance = Infinity;
  let best: NearestPointOfGrids | null = null;
  for (const { grid, grid_index, box_distance } of grids_by_box_distance) {
    if (box_distance >= best_distance) break;
    const signed_nearest = signed_nearest_point_on_mesh_search_grid_within(grid, point, best_distance);
    if (signed_nearest === null) continue;
    best_distance = Math.abs(signed_nearest.signed_distance);
    best = { signed_distance: signed_nearest.signed_distance, grid_index, triangle: signed_nearest.triangle };
  }
  return best;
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
export function surface_grid_difference_colors(grid: SurfaceGrid, meshes: ReferenceMesh[]): GridPointDifferenceColors | null {
  const search_grids = meshes.map(mesh_search_grid_of);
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

export function cached_surface_grid_difference_colors(grid: SurfaceGrid, meshes: ReferenceMesh[]): GridPointDifferenceColors | null {
  const cached = difference_colors_by_grid.get(grid);
  const is_cached_for_same_meshes = cached !== undefined
    && cached.meshes.length === meshes.length
    && cached.meshes.every((mesh, index) => mesh === meshes[index]);
  if (is_cached_for_same_meshes) return cached.point_colors;
  const point_colors = surface_grid_difference_colors(grid, meshes);
  difference_colors_by_grid.set(grid, { meshes: [...meshes], point_colors });
  return point_colors;
}
