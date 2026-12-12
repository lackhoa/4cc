// Line tool (Q27): an armed tool — while armed, a pen drag places one cubic
// stroke (down = p0, up = p3), always the straight segment between the two; it
// is shown live while the pen is down. Each end the pen places is a new vertex
// that snaps to no other vertex (merge it into another afterwards with the
// merge button). A tap (no drag) exits the tool.
//
// Where an end lands: a start lies on the camera-facing plane through the pivot,
// and the end on the camera-facing plane through the start point. A fill under
// the pen does not catch either. A start on an existing vertex (the line button
// pressed with one vertex selected) stays that vertex. The line itself is a plain straight one;
// the "on surface" button on the selection (sketchpad.ts) lays it on the
// surface afterwards.

import { OrbitCamera, camera_basis, camera_pen_ray } from "./camera";
import { BoneId, Layer, StrokeId, TabletDocument, VertexId, add_straight_stroke, add_vertex, bezier_point, pin_vertex_to_stroke, smooth_strokes, stroke_by_id, stroke_control_points, vertex_position } from "./document";
import { LineJoint } from "./line_across_patches";
import { V2, V3, v3_add, v3_dot, v3_scale, v3_sub } from "./math";

// Both endpoints while the pen is down. `start_vertex`: the existing vertex the
// start is (null = a new vertex will be created on pen-up).
// Lines divide patches (plan-shape-over-patches.md Q8): each end may land on
// what is under the pen: `end_vertex` is the existing vertex the end is, and
// `start_host` / `end_host` the line a new end is pinned on at pen up.
export type LineToolState = {
  start_world: V3;
  start_vertex: VertexId | null;
  start_host: StrokeId | null;
  end_world: V3;
  end_vertex: VertexId | null;
  end_host: StrokeId | null;
};

// What an end of the line lands on (Q8): an existing point, or a spot on a line, or
// nothing (null, the end is free, on the camera-facing plane as before).
export type LineEndSnap =
  | { kind: "vertex"; vertex: VertexId }
  | { kind: "stroke"; stroke: StrokeId; t: number };

function snap_world(tablet_document: TabletDocument, snap: LineEndSnap): V3 {
  if (snap.kind === "vertex") return vertex_position(tablet_document, snap.vertex);
  return bezier_point(stroke_control_points(stroke_by_id(tablet_document, snap.stroke), tablet_document), snap.t);
}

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
  start_vertex: VertexId | null, start_snap: LineEndSnap | null = null,
): LineToolState | null {
  let start_world: V3;
  let start_host: StrokeId | null = null;
  if (start_vertex !== null) {
    start_world = vertex_position(tablet_document, start_vertex);
  } else if (start_snap !== null) {
    start_world = snap_world(tablet_document, start_snap);
    if (start_snap.kind === "vertex") start_vertex = start_snap.vertex;
    else start_host = start_snap.stroke;
  } else {
    const start = pen_point_on_camera_plane(camera, screen, canvas, camera.pivot);
    if (start === null) return null;
    start_world = start;
  }
  const end_world = pen_point_on_camera_plane(camera, screen, canvas, start_world);
  if (end_world === null) return null;
  return { start_world, start_vertex, start_host, end_world, end_vertex: null, end_host: null };
}

// TOUR pen-stroke-to-ribbon/rubber-band-preview
// While the pen moves, only the end follows it, on the camera-facing plane
// through the start, so it stays at the start's depth. The document is not
// touched until pen up: the line on screen is a preview drawn from `line_state` into its own buffer. A move where
// the pen ray misses keeps the last end.
// With `end_snap` (Q8), the end sits on that point or line instead.
export function line_pen_move(
  state: LineToolState, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement,
  tablet_document: TabletDocument | null = null, end_snap: LineEndSnap | null = null,
): void {
  // A snap onto the start itself would make a closed line of no length: the end stays free.
  const is_onto_start = end_snap !== null && end_snap.kind === "vertex" && end_snap.vertex === state.start_vertex;
  if (tablet_document !== null && end_snap !== null && !is_onto_start) {
    state.end_world = snap_world(tablet_document, end_snap);
    state.end_vertex = end_snap.kind === "vertex" ? end_snap.vertex : null;
    state.end_host = end_snap.kind === "stroke" ? end_snap.stroke : null;
    return;
  }
  state.end_vertex = null;
  state.end_host = null;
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
// A new end on a line (start_host / end_host) is pinned there, so it rides the line.
// With `joints` (a drag across several patches, Q12) the line is one piece per stretch
// between them, in order from the start, each joint a point on the border line it
// crosses; the pieces are joined smoothly, each leading the next. Returns the pieces.
export function line_pen_up(
  state: LineToolState, tablet_document: TabletDocument, layer: Layer, bone_id: BoneId, joints: readonly LineJoint[] = [],
): StrokeId[] {
  const p0_vertex = state.start_vertex !== null ? state.start_vertex : add_vertex(tablet_document, state.start_world, bone_id);
  const p3_vertex = state.end_vertex !== null ? state.end_vertex : add_vertex(tablet_document, state.end_world, bone_id);
  if (state.start_vertex === null && state.start_host !== null) pin_vertex_to_stroke(tablet_document, p0_vertex, state.start_host);
  if (state.end_vertex === null && state.end_host !== null) pin_vertex_to_stroke(tablet_document, p3_vertex, state.end_host);
  const chain: VertexId[] = [p0_vertex];
  for (const joint of joints) {
    let vertex: VertexId;
    if (joint.kind === "vertex") {
      vertex = joint.vertex;
    } else {
      const host = stroke_by_id(tablet_document, joint.stroke);
      vertex = add_vertex(tablet_document, bezier_point(stroke_control_points(host, tablet_document), joint.t), bone_id);
      pin_vertex_to_stroke(tablet_document, vertex, joint.stroke);
    }
    if (vertex === p3_vertex) break;
    if (!chain.includes(vertex)) chain.push(vertex); // a point twice would close a loop in the line
  }
  chain.push(p3_vertex);
  const pieces: StrokeId[] = [];
  for (let index = 0; index + 1 < chain.length; index++) pieces.push(add_straight_stroke(tablet_document, chain[index], chain[index + 1], layer));
  for (let index = 0; index + 1 < pieces.length; index++) smooth_strokes(tablet_document, pieces[index], pieces[index + 1]);
  return pieces;
}
