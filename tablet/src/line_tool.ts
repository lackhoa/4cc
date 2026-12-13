// Line tool (Q27): an armed tool — while armed, a pen drag places one cubic
// stroke (down = p0, up = p3), always the straight segment between the two; it
// is shown live while the pen is down. Each end the pen places is a new vertex
// that snaps to no other vertex (merge it into another afterwards with the
// merge button). A tap (no drag) exits the tool, except with a start vertex (below):
// there a tap ends the line where it lands (sketchpad.ts line_mode_pen_up).
//
// Where an end lands: a start lies on the camera-facing plane through the pivot,
// and the end on the camera-facing plane through the start point. A fill under
// the pen does not catch either. A start on an existing vertex (the line button
// pressed with one vertex selected) stays that vertex. The line itself is a plain straight one;
// the "on surface" button on the selection (sketchpad.ts) lays it on the
// surface afterwards.

import { OrbitCamera, camera_basis, camera_pen_ray } from "./camera";
import { BoneId, Layer, StrokeId, TabletDocument, VertexId, add_straight_stroke, add_vertex, vertex_position } from "./document";
import { V2, V3, v3_add, v3_dot, v3_scale, v3_sub } from "./math";

// Both endpoints while the pen is down. `start_vertex`: the existing vertex the
// start is (null = a new vertex will be created on pen-up). The end is always a new
// vertex: the snapping of the ends onto points and lines (plan-shape-over-patches.md Q8)
// was removed (plan-five-sided-patch-surface.md Q8 A; it is in git before step 9).
export type LineToolState = {
  start_world: V3;
  start_vertex: VertexId | null;
  end_world: V3;
};

// Ray-cast a screen point onto the camera-facing plane through `plane_point`.
export function pen_point_on_camera_plane(
  camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement, plane_point: V3,
): V3 | null {
  const ray = camera_pen_ray(camera, screen, canvas.clientWidth, canvas.clientHeight);
  const normal = camera_basis(camera).forward;
  const denominator = v3_dot(ray.direction, normal);
  if (Math.abs(denominator) < 1e-9) return null;
  const t = v3_dot(v3_sub(plane_point, ray.origin), normal) / denominator;
  if (t <= 0) return null;
  return v3_add(ray.origin, v3_scale(ray.direction, t));
}

// With `start_vertex`, the stroke starts at that vertex wherever the pen lands
// (the line button pressed with one vertex selected).
// TOUR pen-stroke-to-ribbon/line-start-point
// A pen position on screen has no depth, so the start needs a plane to land
// on: the camera-facing plane through the pivot. The start is fixed here for the
// whole drag, and the end is placed under the pen at once, so the preview has both points from the first
// frame. Only `line_state` holds them: the document gets nothing until pen up.
// If the pen ray misses, there is no line state and the drag makes no line.
export function line_pen_down(
  tablet_document: TabletDocument, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement,
  start_vertex: VertexId | null,
): LineToolState | null {
  let start_world: V3;
  if (start_vertex !== null) {
    start_world = vertex_position(tablet_document, start_vertex);
  } else {
    const start = pen_point_on_camera_plane(camera, screen, canvas, camera.pivot);
    if (start === null) return null;
    start_world = start;
  }
  const end_world = pen_point_on_camera_plane(camera, screen, canvas, start_world);
  if (end_world === null) return null;
  return { start_world, start_vertex, end_world };
}

// TOUR pen-stroke-to-ribbon/rubber-band-preview
// While the pen moves, only the end follows it, on the camera-facing plane
// through the start, so it stays at the start's depth. The document is not
// touched until pen up: the line on screen is a preview drawn from `line_state` into its own buffer. A move where
// the pen ray misses keeps the last end.
export function line_pen_move(
  state: LineToolState, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement,
): void {
  const end_world = pen_point_on_camera_plane(camera, screen, canvas, state.start_world);
  if (end_world === null) return;
  state.end_world = end_world;
}

// Commit the drag as a straight stroke, creating a vertex for each end the pen placed.
// TOUR pen-stroke-to-ribbon/stroke-enters-document
// Here the new line enters the document. A stroke holds no positions: it names
// two vertices by id plus two handle offsets, so each new end must become a
// vertex first. A start on an existing vertex reuses it. Zero offsets make the
// cubic a straight segment until someone bends it. In a document mirrored
// across the midline, the caller may still move the new ends afterwards. The
// caller also gives the new ends their width (sketchpad.ts line_mode_pen_up).
// Returns the new line. (Until plan-five-sided-patch-surface.md step 9 a drag across
// patches was cut into one piece per patch; that is in git before step 9.)
export function line_pen_up(
  state: LineToolState, tablet_document: TabletDocument, layer: Layer, bone_id: BoneId,
): StrokeId {
  const p0_vertex = state.start_vertex !== null ? state.start_vertex : add_vertex(tablet_document, state.start_world, bone_id);
  const p3_vertex = add_vertex(tablet_document, state.end_world, bone_id);
  return add_straight_stroke(tablet_document, p0_vertex, p3_vertex, layer);
}
