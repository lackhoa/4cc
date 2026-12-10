// Difference shading (plan-difference-shading.md): a shaded patch's fill coloured by its
// surface difference, the distance in mm from each point of the patch's grid to the nearest
// point of its reference, positive when the point is outside the reference. Grey on the
// reference, red outside, blue inside, full colour at FULL_COLOR_DIFFERENCE_MM and beyond;
// the shader's headlight brightness stays on top.
//
// A patch is measured against the reference meshes its page has for the patch's own layer
// (difference_shading_meshes_of_layer). Everything here is pure: the sketchpad decides
// which patches are coloured and draws them.

import { V3 } from "./math";
import { MeshSearchGrid, build_mesh_search_grid, signed_distance_to_mesh_within } from "./mesh_search_grid";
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
  // A document mirrored across the midline draws its mirrored side itself; one that is not
  // has both sides as drawn lines, all on the stored side.
  is_mirrored_document: boolean;
};

// What a patch on one layer is measured against, on each side; an empty list = nothing,
// the patch keeps today's colour.
export type DifferenceShadingMeshes = { stored_side: ReferenceMesh[]; mirrored_side: ReferenceMesh[] };

// Plan Q6: the meshes the page has for the layer. The page's reference and body meshes count
// on both sides; a layer's own meshes, one per side, each on its own side. On a document that
// is not mirrored the stored side has the patches of both sides, so it is measured against
// both sides' meshes. A mesh with no triangles is left out (nothing to measure to).
export function difference_shading_meshes_of_layer(references: DifferenceShadingReferences, layer: Layer): DifferenceShadingMeshes {
  const both_sides: ReferenceMesh[] = [];
  if (references.page_meshes_layer === layer) {
    if (references.reference_mesh !== null) both_sides.push(references.reference_mesh);
    if (references.body_mesh !== null) both_sides.push(references.body_mesh);
  }
  const stored_side = [...both_sides];
  const mirrored_side = [...both_sides];
  const stored_side_mesh = references.layer_meshes_of_stored_side.get(layer);
  const mirrored_side_mesh = references.layer_meshes_of_mirrored_side.get(layer);
  if (stored_side_mesh !== undefined) stored_side.push(stored_side_mesh);
  if (mirrored_side_mesh !== undefined) mirrored_side.push(mirrored_side_mesh);
  if (!references.is_mirrored_document && mirrored_side_mesh !== undefined) stored_side.push(mirrored_side_mesh);
  const has_triangles = (mesh: ReferenceMesh): boolean => mesh.triangle_positions.length > 0;
  return { stored_side: stored_side.filter(has_triangles), mirrored_side: mirrored_side.filter(has_triangles) };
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

// The surface difference of a point in world units against several meshes together (the
// head skin and the body skin, the skull and the trunk bones): the distance to the nearest
// of them, signed by that one. Converted to mm. At least one grid.
// The grids are asked nearest box first, each only as far as the best distance so far, so a
// mesh far from the point costs little.
export function surface_difference_mm(grids: MeshSearchGrid[], point: V3): number {
  const grids_by_box_distance = grids
    .map((grid) => ({ grid, box_distance: distance_to_search_grid_box(grid, point) }))
    .sort((a, b) => a.box_distance - b.box_distance);
  let best_distance = Infinity;
  let best_signed_distance = 0;
  for (const { grid, box_distance } of grids_by_box_distance) {
    if (box_distance >= best_distance) break;
    const signed_distance = signed_distance_to_mesh_within(grid, point, best_distance);
    if (signed_distance === null) continue;
    best_distance = Math.abs(signed_distance);
    best_signed_distance = signed_distance;
  }
  return best_signed_distance / WORLD_PER_MM;
}

// The difference colour of each point of a grid, [i][j] as its positions.
export function surface_grid_difference_colors(grid: SurfaceGrid, meshes: ReferenceMesh[]): Rgb[][] {
  const search_grids = meshes.map(mesh_search_grid_of);
  return grid.positions.map((column) => column.map((position) => surface_difference_color(surface_difference_mm(search_grids, position))));
}

// The colours of a patch grid, kept with the grid: worked out again only for a new grid (the
// patch's lines changed, patch.ts cached_patch_geometry) or when the meshes it is measured
// against change (one loads, or reloads). A cached grid is never changed in place.
type GridDifferenceColors = { meshes: ReferenceMesh[]; point_colors: Rgb[][] };
const difference_colors_by_grid = new WeakMap<SurfaceGrid, GridDifferenceColors>();

export function cached_surface_grid_difference_colors(grid: SurfaceGrid, meshes: ReferenceMesh[]): Rgb[][] {
  const cached = difference_colors_by_grid.get(grid);
  const is_cached_for_same_meshes = cached !== undefined
    && cached.meshes.length === meshes.length
    && cached.meshes.every((mesh, index) => mesh === meshes[index]);
  if (is_cached_for_same_meshes) return cached.point_colors;
  const point_colors = surface_grid_difference_colors(grid, meshes);
  difference_colors_by_grid.set(grid, { meshes: [...meshes], point_colors });
  return point_colors;
}
