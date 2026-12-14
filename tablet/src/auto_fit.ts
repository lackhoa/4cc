// The fit (plan-auto-fit.md, in ~/notes/tasks/autodraw_auto_fit/): F, or "fit" in the command
// palette, moves the selected vertex, or the selected lines, onto the layer's reference
// surface: the meshes its patches are measured against by the heatmap (difference shading,
// reference_surface_meshes_of_layer in sketchpad.ts), so a fitted point shows grey there.
// Nothing here knows the page: the sketchpad picks the meshes and opens the history step.
import { Stroke, StrokeId, VertexId, TabletDocument, bezier_point, enforce_smooth_knots_of_stroke, move_vertex, set_stroke_world_handle_offsets, stroke_by_id, stroke_control_points, vertex_is_pinned, vertex_position } from "./document";
import { mesh_search_grid_of, nearest_surface_point_of_grids } from "./difference_shading";
import { MeshSearchGrid } from "./mesh_search_grid";
import { V3, v3_lerp, v3_sub } from "./math";
import { ON_SURFACE_STROKE_SAMPLES, planar_fitted_handles_through_projected_samples } from "./patch";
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

// A line to fit, with the grids of its own layer's surface (Q10).
export type StrokeToFit = { stroke_id: StrokeId; grids: MeshSearchGrid[] };

// Fit the lines (plan Q4 B): their ends first, each vertex once (a vertex two of the lines
// share moves once), a pinned end staying where it is (Q7). Then the shape of each line with
// two handles (fit_stroke_shape). A line with one handle only turns with its chord (Q5).
// The caller leaves out the lines that ride a patch (on_surface).
export function fit_strokes(tablet_document: TabletDocument, strokes_to_fit: readonly StrokeToFit[]): void {
  const vertices_fitted = new Set<VertexId>();
  for (const { stroke_id, grids } of strokes_to_fit) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    for (const vertex_id of [stroke.p0_vertex, stroke.p3_vertex]) {
      if (vertices_fitted.has(vertex_id)) continue;
      vertices_fitted.add(vertex_id);
      if (vertex_is_pinned(tablet_document, vertex_id)) continue;
      fit_vertex(tablet_document, vertex_id, grids);
    }
  }
  for (const { stroke_id, grids } of strokes_to_fit) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    if (stroke.has_one_handle === true) continue;
    fit_stroke_shape(tablet_document, stroke, grids);
  }
}

// ON_SURFACE_STROKE_SAMPLES + 1 points evenly along the line by t (ends as they are), each
// inner one moved onto the surface, and the two handles fitted through them, ends fixed: the
// app's refit of a line drawn on a patch (planar_fitted_handles_through_projected_samples,
// as first_block_on_mesh.ts uses it on a mesh). Then the smooth knots the line takes part in
// are re-aimed with it leading, as after a handle edit (so a neighbour may turn a little).
function fit_stroke_shape(tablet_document: TabletDocument, stroke: Stroke, grids: MeshSearchGrid[]): void {
  const points = stroke_control_points(stroke, tablet_document);
  const projected: V3[] = [points.p0];
  for (let i = 1; i < ON_SURFACE_STROKE_SAMPLES; i++) {
    projected.push(fitted_point(grids, bezier_point(points, i / ON_SURFACE_STROKE_SAMPLES)));
  }
  projected.push(points.p3);
  const handles = planar_fitted_handles_through_projected_samples(points.p0, points.p3, projected);
  // Back to world offsets: p1 = (2 p0 + p3) / 3 + d0, p2 = (p0 + 2 p3) / 3 + d3
  // (stroke_control_points_of_side).
  const d0 = v3_sub(handles.p1, v3_lerp(points.p0, points.p3, 1 / 3));
  const d3 = v3_sub(handles.p2, v3_lerp(points.p0, points.p3, 2 / 3));
  set_stroke_world_handle_offsets(stroke, tablet_document, { d0, d3 });
  enforce_smooth_knots_of_stroke(tablet_document, stroke.id);
}
