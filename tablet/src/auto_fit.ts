// The fit (plan-auto-fit.md, in ~/notes/tasks/autodraw_auto_fit/): F, or "fit" in the command
// palette, moves the selected vertex, or the selected lines, onto the layer's reference
// surface: the meshes its patches are measured against by the heatmap (difference shading,
// reference_surface_meshes_of_layer in sketchpad.ts), so a fitted point shows grey there.
// Nothing here knows the page: the sketchpad picks the meshes and opens the history step.
import { Stroke, StrokeId, VertexId, TabletDocument, bezier_point, enforce_smooth_knots_of_stroke, mirrored_across_midline, move_vertex, set_stroke_world_handle_offsets, set_strokes_have_one_handle, stroke_by_id, stroke_control_points, vertex_is_on_midline, vertex_is_pinned, vertex_position } from "./document";
import { mesh_search_grid_of, nearest_surface_point_of_grids } from "./difference_shading";
import { MeshSearchGrid } from "./mesh_search_grid";
import { V3, v3, v3_dot, v3_lerp, v3_sub } from "./math";
import { ON_SURFACE_STROKE_SAMPLES, one_way_handles_through_projected_samples, update_pinned_vertex_positions } from "./patch";
import { ReferenceMesh } from "./reference";

// How many steps a point on the midline takes towards where the surface crosses the midline
// (midline_point_near_surface). Measured on skull-zanatomy (317 skull and 649 skin midline
// points, 2026-12-15), the worst point's distance to the surface after 10 and 20 steps:
// skin 0.23, 0.19 mm (low on the trunk, y = -817 mm); skull 0.59, 0.42 (on the face, where
// the steps swing about a spot 0.25 mm off the surface). Each press of F runs the steps
// again from where the point is.
export const MIDLINE_FIT_ROUNDS = 20;
// The most a midline step is stretched (midline_point_near_surface): 4 lets one step reach a
// surface that crosses the midline at 30 degrees or more (sin² = 1 / 4). Larger caps (10)
// swing more on the skull's face and leave a few points further off.
const MIDLINE_STEP_MOST_STRETCH = 4;

// The search grids of the meshes, or null while any of them is still being built: every mesh
// is asked, so all the builds start on the first ask (mesh_search_grid_of).
export function search_grids_of_reference_meshes(meshes: readonly ReferenceMesh[]): MeshSearchGrid[] | null {
  const grids = meshes.map(mesh_search_grid_of);
  const built_grids = grids.filter((grid): grid is MeshSearchGrid => grid !== null);
  if (built_grids.length < grids.length) return null;
  return built_grids;
}

// Where a stored point goes when fitted: the nearest point of the surface (Q12: however far).
// - `is_on_midline`: the point stays on the midline (midline_point_near_surface, Q8 B).
// - `is_shown_mirrored`: the point is fitted where its mirrored picture is drawn, to the
//   surface under that picture: reflected across the midline, fitted, reflected back (Q9).
// `grids` is never empty (the sketchpad has said "no reference surface here" before).
function fitted_point(grids: MeshSearchGrid[], stored_point: V3, is_on_midline: boolean, is_shown_mirrored: boolean): V3 {
  let point = stored_point;
  if (is_shown_mirrored) point = mirrored_across_midline(point);
  point = nearest_point_of_surface(grids, point);
  if (is_on_midline) point = midline_point_near_surface(grids, point);
  if (is_shown_mirrored) point = mirrored_across_midline(point);
  return point;
}

function nearest_point_of_surface(grids: MeshSearchGrid[], point: V3): V3 {
  const nearest = nearest_surface_point_of_grids(grids, point);
  if (nearest === null) throw new Error("fit: no reference surface to fit onto");
  return nearest;
}

// Q8 B: the point near a point on the surface where the surface crosses the midline, instead
// of a point on the surface beside the midline that the midline pass then pulls off it.
// From the point put on the midline, up to MIDLINE_FIT_ROUNDS steps inside the midline plane,
// each to where the surface's tangent plane at the nearest point crosses the midline plane
// (the nearest such point: a Newton step on the distance to the surface). On a flat piece of
// surface one step lands on it.
// - The tangent plane is the one facing the point: `away`, from the nearest point to the
//   point, is its normal times the distance.
// - The step is `away`'s part in the midline plane, stretched by |away|² / |that part|²
//   (the 1 / sin² of the angle between the normal and the midline's normal, x).
// - Where the surface nearly faces along x the stretch grows without bound: it is capped
//   (MIDLINE_STEP_MOST_STRETCH).
// - Where the surface comes near the midline without crossing it there (a crease or gap
//   along the midline: one on the skull's face stays 0.25 mm off, with a crossing 4 mm
//   away), the steps swing about that spot. So the point of all the rounds that was nearest
//   the surface is the one returned, not the last.
// - A bone far from x = 0 has no crossing to reach; its point stays off.
// NOTE: the midline here is world x = 0, the midline of a bone at rest; enforce_midline
// holds bone x = 0, which is the same on a document whose bones are at rest (skull-zanatomy
// has one bone, at rest).
export function midline_point_near_surface(grids: MeshSearchGrid[], point_on_surface: V3): V3 {
  let point = point_on_midline(point_on_surface);
  let nearest_point_to_surface = point;
  let nearest_distance_squared = Infinity;
  for (let round = 0; round < MIDLINE_FIT_ROUNDS; round++) {
    const away = v3_sub(point, nearest_point_of_surface(grids, point));
    const distance_squared = v3_dot(away, away);
    if (distance_squared < nearest_distance_squared) {
      nearest_point_to_surface = point;
      nearest_distance_squared = distance_squared;
    }
    const away_in_midline_squared = away.y * away.y + away.z * away.z;
    if (away_in_midline_squared === 0) break; // on the surface, or straight across x from it
    const stretch = Math.min(distance_squared / away_in_midline_squared, MIDLINE_STEP_MOST_STRETCH);
    point = v3(0, point.y - away.y * stretch, point.z - away.z * stretch);
  }
  return nearest_point_to_surface;
}

function point_on_midline(point: V3): V3 {
  return v3(0, point.y, point.z);
}

// Move the vertex onto the surface (move_vertex: the lines ending on it turn along).
export function fit_vertex(tablet_document: TabletDocument, vertex_id: VertexId, grids: MeshSearchGrid[], is_shown_mirrored: boolean): void {
  const is_on_midline = vertex_is_on_midline(tablet_document, vertex_id);
  move_vertex(tablet_document, vertex_id, fitted_point(grids, vertex_position(tablet_document, vertex_id), is_on_midline, is_shown_mirrored));
}

// A line to fit, with the grids of its own layer's surface (Q10), and whether it is fitted
// where its mirrored picture is drawn (Q9).
export type StrokeToFit = { stroke_id: StrokeId; grids: MeshSearchGrid[]; is_shown_mirrored: boolean };

// Fit the lines (plan Q4 B): their ends first, each vertex once (a vertex two of the lines
// share moves once), a pinned end staying where it is (Q7). Then the shape of each line
// (fit_stroke_shape), the pinned ends following their hosts in between. A line with one handle becomes a two-handle line first (Q5 D): taking
// the mark off changes no shape, and two free handles follow the surface better than one.
// The caller leaves out the lines that ride a patch (on_surface).
export function fit_strokes(tablet_document: TabletDocument, strokes_to_fit: readonly StrokeToFit[]): void {
  set_strokes_have_one_handle(tablet_document, strokes_to_fit.map((stroke_to_fit) => stroke_to_fit.stroke_id), false);
  const vertices_fitted = new Set<VertexId>();
  for (const { stroke_id, grids, is_shown_mirrored } of strokes_to_fit) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    for (const vertex_id of [stroke.p0_vertex, stroke.p3_vertex]) {
      if (vertices_fitted.has(vertex_id)) continue;
      vertices_fitted.add(vertex_id);
      if (vertex_is_pinned(tablet_document, vertex_id)) continue;
      fit_vertex(tablet_document, vertex_id, grids, is_shown_mirrored);
    }
  }
  update_pinned_vertex_positions(tablet_document);
  for (const { stroke_id, grids, is_shown_mirrored } of hosts_before_lines_pinned_to_them(tablet_document, strokes_to_fit)) {
    fit_stroke_shape(tablet_document, stroke_by_id(tablet_document, stroke_id), grids, is_shown_mirrored);
    update_pinned_vertex_positions(tablet_document);
  }
}

// The lines in their order, but a line after the lines its ends are pinned to: fitting a host
// moves the pinned ends on it, which would bend a line fitted before it into an S-curve.
// Pins that go round in a circle are cut where the walk meets a line again.
function hosts_before_lines_pinned_to_them(tablet_document: TabletDocument, strokes_to_fit: readonly StrokeToFit[]): StrokeToFit[] {
  const ordered: StrokeToFit[] = [];
  const visited = new Set<StrokeId>();
  const visit = (stroke_to_fit: StrokeToFit): void => {
    if (visited.has(stroke_to_fit.stroke_id)) return;
    visited.add(stroke_to_fit.stroke_id);
    const stroke = stroke_by_id(tablet_document, stroke_to_fit.stroke_id);
    for (const pin of tablet_document.vertex_pins) {
      if (pin.vertex !== stroke.p0_vertex && pin.vertex !== stroke.p3_vertex) continue;
      const host = strokes_to_fit.find((candidate) => candidate.stroke_id === pin.host_stroke);
      if (host !== undefined) visit(host);
    }
    ordered.push(stroke_to_fit);
  };
  for (const stroke_to_fit of strokes_to_fit) visit(stroke_to_fit);
  return ordered;
}

// ON_SURFACE_STROKE_SAMPLES + 1 points evenly along the line by t (ends as they are), each
// inner one moved onto the surface, and the two handles fitted through them, ends fixed, as
// the app's refit of a line drawn on a patch, but bending one way only: no S-curve, also
// where the surface has one (Khoa, 2026-12-15; one_way_handles_through_projected_samples).
// Then the smooth knots the line takes part in are re-aimed with it leading, as after a
// handle edit (so a neighbour may turn a little).
function fit_stroke_shape(tablet_document: TabletDocument, stroke: Stroke, grids: MeshSearchGrid[], is_shown_mirrored: boolean): void {
  const points = stroke_control_points(stroke, tablet_document);
  const is_on_midline = stroke.midline === true;
  const projected: V3[] = [points.p0];
  for (let i = 1; i < ON_SURFACE_STROKE_SAMPLES; i++) {
    const sample = bezier_point(points, i / ON_SURFACE_STROKE_SAMPLES);
    projected.push(fitted_point(grids, sample, is_on_midline, is_shown_mirrored));
  }
  projected.push(points.p3);
  const handles = one_way_handles_through_projected_samples(points.p0, points.p3, projected);
  // Back to world offsets: p1 = (2 p0 + p3) / 3 + d0, p2 = (p0 + 2 p3) / 3 + d3
  // (stroke_control_points_of_side).
  const d0 = v3_sub(handles.p1, v3_lerp(points.p0, points.p3, 1 / 3));
  const d3 = v3_sub(handles.p2, v3_lerp(points.p0, points.p3, 2 / 3));
  set_stroke_world_handle_offsets(stroke, tablet_document, { d0, d3 });
  enforce_smooth_knots_of_stroke(tablet_document, stroke.id);
}
