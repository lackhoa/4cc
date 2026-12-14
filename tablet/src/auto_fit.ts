// The fit (plan-auto-fit.md, in ~/notes/tasks/autodraw_auto_fit/): F, or "fit" in the command
// palette, moves the selected vertex, or the selected lines, onto the layer's reference
// surface: the meshes its patches are measured against by the heatmap (difference shading,
// reference_surface_meshes_of_layer in sketchpad.ts), so a fitted point shows grey there.
// Nothing here knows the page: the sketchpad picks the meshes and opens the history step.
import { VertexId, TabletDocument, move_vertex, vertex_position } from "./document";
import { mesh_search_grid_of, nearest_surface_point_of_grids } from "./difference_shading";
import { MeshSearchGrid } from "./mesh_search_grid";
import { V3 } from "./math";
import { ReferenceMesh } from "./reference";

// The search grids of the meshes, or null while any of them is still being built: every mesh
// is asked, so all the builds start on the first ask (mesh_search_grid_of).
export function search_grids_of_reference_meshes(meshes: readonly ReferenceMesh[]): MeshSearchGrid[] | null {
  const grids = meshes.map(mesh_search_grid_of);
  const built_grids = grids.filter((grid): grid is MeshSearchGrid => grid !== null);
  if (built_grids.length < grids.length) return null;
  return built_grids;
}

// Where a point goes when fitted: the nearest point of the surface (Q12: however far).
// `grids` is never empty (the sketchpad has said "no reference surface here" before).
function fitted_point(grids: MeshSearchGrid[], point: V3): V3 {
  const nearest = nearest_surface_point_of_grids(grids, point);
  if (nearest === null) throw new Error("fit: no reference surface to fit onto");
  return nearest;
}

// Move the vertex onto the surface (move_vertex: the lines ending on it turn along).
export function fit_vertex(tablet_document: TabletDocument, vertex_id: VertexId, grids: MeshSearchGrid[]): void {
  move_vertex(tablet_document, vertex_id, fitted_point(grids, vertex_position(tablet_document, vertex_id)));
}
