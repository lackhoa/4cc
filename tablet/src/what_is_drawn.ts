// What a frame draws near a screen point, for the debug hook window.debug_what_is_drawn_at
// (sketchpad.ts). The frame is built once more with a tag per drawn thing: the run of
// vertices it put in a vertex sink. So the answer is what the frame really draws (the layer
// toggles, hidden strokes, the picture view's rules), read back from the triangles, and
// normal frames only test that no tags are being kept.
// The depth test is worked out the way render.ts does it (line_depth.ts): a fill is tested
// pushed away from the camera, a line as its ribbon lies in the sink (pulled toward the
// camera where it is); a line on the eyeball bone is also tested at its own depth against
// the skin's own depth (render.ts draw_eyeball_lines).
// NOTE: only fills hide things here; a line in front of another line does not count as
// hiding it, nor does the reference mesh or the edit overlay.

import { V2, V3, Mat4 } from "./math";
import { DEFAULT_LINE_HALF_WIDTH, LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES, SURFACE_DEPTH_PUSH_FIXED } from "./line_depth";
import { VertexSink } from "./vertex_sink";

export type DrawnThingKind =
  | "stroke" // a stroke drawn whole (rebuild_stroke_mesh)
  | "border_piece" // the part of a stroke drawn as the contour along a patch's border (boundary_contour.ts)
  | "patch_contour" // a patch's silhouette contour (contour.ts)
  | "sphere_outline"
  | "patch_fill"
  | "sphere_fill"
  | "socket_bowl_fill"; // the back of a larger sphere behind an eyeball (sphere.ts socket_bowl_drawn_grids)

// Which side of the head a run of triangles is on, for a run holding both: a triangle is on
// the side whose centre is nearer its first corner (a sphere outline drawn on both sides).
export type DrawnSideCenter = { center: V3; is_mirrored_side: boolean };

// One drawn thing's run of vertices in `sink` this frame, `start` to `end` in floats.
// A line on the eyeball bone also has its unpulled ribbon, the same triangles in the same
// order, in `unpulled_sink` from `unpulled_start`. `is_skin`: a fill the eyeball lines lose
// their head start to (render.ts set_skin_surface_ranges).
export type DrawnThingTag = {
  kind: DrawnThingKind;
  id: number;
  is_mirror_copy: boolean;
  side_centers: DrawnSideCenter[] | null;
  is_skin: boolean;
  sink: VertexSink;
  floats_per_vertex: number;
  start: number;
  end: number;
  unpulled_sink: VertexSink | null;
  unpulled_start: number;
};

export type DrawnThingNames = { bone: string; layer: string };

// The figure's own side: its left eye is "left". The face looks along +z with +y up
// (loomis_head.ts; camera.ts camera_eye puts yaw 0 in front, at +z, and math.ts mat4_look_at
// puts +x on the screen's right there), so the figure's left is +x. Told from the world x of
// the thing's point nearest the screen point; "middle" within MIDLINE_HALF_WIDTH of x = 0.
// NOTE: world x, so a root bone turned away from the front would make this the world's left.
export type DrawnSide = "left" | "right" | "middle";

const MIDLINE_HALF_WIDTH = 0.0001;

// `depth`: meters along the camera's forward to the thing's point nearest the screen point:
// a fill's own depth (not pushed), an eyeball line's own depth (not pulled), any other line
// as drawn (pulled toward the camera where it is). `distance_pixels`: 0 where it covers the
// point. `is_occluded`: an opaque fill wins the depth test there. `side`: see DrawnSide.
export type DrawnThing = {
  kind: DrawnThingKind;
  id: number;
  bone: string;
  layer: string;
  is_mirror_copy: boolean;
  side: DrawnSide;
  depth: number;
  distance_pixels: number;
  is_occluded: boolean;
};

// The screen and depth this frame is drawn with: the view-projection render_frame gets,
// and the canvas size in CSS pixels (screen points are in those).
export type DrawnThingView = { view_projection: Mat4; camera_forward: V3; viewport_width: number; viewport_height: number };

// One thing's nearest triangle to the screen point, per side.
type DrawnThingHit = {
  tag: DrawnThingTag;
  is_mirror_copy: boolean;
  side: DrawnSide;
  distance_pixels: number;
  depth: number;
  tested_depth: number;
  own_depth: number | null;
};

type ScreenCorner = { x: number; y: number; w: number };

// Where the screen point is on a screen triangle: its distance in pixels (0 inside) and the
// weights of the three corners at the triangle's point nearest it.
type NearestOnTriangle = { distance_pixels: number; weight_0: number; weight_1: number; weight_2: number };

// Everything the tagged runs draw within `radius_pixels` of `screen`, nearest the camera
// first. `has_eyeball_line_pass`: render.ts draws the eyeball lines in their own pass.
export function drawn_things_at(
  tags: DrawnThingTag[], screen: V2, radius_pixels: number, view: DrawnThingView, has_eyeball_line_pass: boolean,
  names_of: (tag: DrawnThingTag) => DrawnThingNames,
): DrawnThing[] {
  const hits: DrawnThingHit[] = [];
  for (const tag of tags) hits.push(...hits_of_tag(tag, screen, radius_pixels, view));
  let nearest_fill_tested_depth = Infinity;
  let nearest_skin_depth = Infinity;
  for (const hit of hits) {
    if (!is_fill(hit.tag.kind)) continue;
    nearest_fill_tested_depth = Math.min(nearest_fill_tested_depth, hit.tested_depth);
    if (hit.tag.is_skin) nearest_skin_depth = Math.min(nearest_skin_depth, hit.depth);
  }
  const things: DrawnThing[] = [];
  for (const hit of hits) {
    let is_occluded = hit.tested_depth > nearest_fill_tested_depth;
    const is_eyeball_line = hit.own_depth !== null && has_eyeball_line_pass;
    if (is_eyeball_line && hit.own_depth !== null && hit.own_depth > nearest_skin_depth) is_occluded = true;
    const names = names_of(hit.tag);
    things.push({
      kind: hit.tag.kind,
      id: hit.tag.id,
      bone: names.bone,
      layer: names.layer,
      is_mirror_copy: hit.is_mirror_copy,
      side: hit.side,
      depth: hit.depth,
      distance_pixels: hit.distance_pixels,
      is_occluded,
    });
  }
  things.sort((a, b) => a.depth - b.depth);
  return things;
}

function is_fill(kind: DrawnThingKind): boolean {
  return kind === "patch_fill" || kind === "sphere_fill" || kind === "socket_bowl_fill";
}

// A tag's nearest triangle on each side it is on, when within the radius; a fill only where
// it covers the point.
function hits_of_tag(tag: DrawnThingTag, screen: V2, radius_pixels: number, view: DrawnThingView): DrawnThingHit[] {
  const best_by_side = new Map<boolean, DrawnThingHit>();
  const floats_per_triangle = 3 * tag.floats_per_vertex;
  const is_fill_tag = is_fill(tag.kind);
  for (let triangle_start = tag.start; triangle_start + floats_per_triangle <= tag.end; triangle_start += floats_per_triangle) {
    const corners = screen_corners(tag.sink, triangle_start, tag.floats_per_vertex, view);
    if (corners === null) continue;
    if (tag.kind === "socket_bowl_fill" && !faces_camera(corners)) continue;
    const nearest = nearest_on_triangle(corners, screen);
    if (nearest.distance_pixels > radius_pixels) continue;
    if (is_fill_tag && nearest.distance_pixels > 0) continue;
    const depth = depth_at(corners, nearest);
    let tested_depth = depth;
    if (is_fill_tag) tested_depth = depth + fill_depth_push(tag.sink, triangle_start, tag.floats_per_vertex, view.camera_forward);
    let own_depth: number | null = null;
    if (tag.unpulled_sink !== null) {
      const unpulled_triangle_start = tag.unpulled_start + (triangle_start - tag.start);
      const unpulled_corners = screen_corners(tag.unpulled_sink, unpulled_triangle_start, tag.floats_per_vertex, view);
      if (unpulled_corners !== null) own_depth = depth_at(unpulled_corners, nearest);
    }
    const is_mirror_copy = side_of_triangle(tag, triangle_start);
    const side = figure_side_of_x(world_x_at(tag.sink, triangle_start, tag.floats_per_vertex, corners, nearest));
    const hit: DrawnThingHit = { tag, is_mirror_copy, side, distance_pixels: nearest.distance_pixels, depth: own_depth ?? depth, tested_depth, own_depth };
    const best = best_by_side.get(is_mirror_copy);
    const is_better = best === undefined
      || hit.distance_pixels < best.distance_pixels
      || (hit.distance_pixels === best.distance_pixels && hit.depth < best.depth);
    if (is_better) best_by_side.set(is_mirror_copy, hit);
  }
  return [...best_by_side.values()];
}

function side_of_triangle(tag: DrawnThingTag, triangle_start: number): boolean {
  if (tag.side_centers === null) return tag.is_mirror_copy;
  const data = tag.sink.data;
  const corner = { x: data[triangle_start], y: data[triangle_start + 1], z: data[triangle_start + 2] };
  let nearest_side = tag.is_mirror_copy;
  let nearest_distance_squared = Infinity;
  for (const side of tag.side_centers) {
    const dx = corner.x - side.center.x;
    const dy = corner.y - side.center.y;
    const dz = corner.z - side.center.z;
    const distance_squared = dx * dx + dy * dy + dz * dz;
    if (distance_squared >= nearest_distance_squared) continue;
    nearest_distance_squared = distance_squared;
    nearest_side = side.is_mirrored_side;
  }
  return nearest_side;
}

// The world x of the weighted point, perspective-correct like depth_at.
function world_x_at(sink: VertexSink, triangle_start: number, floats_per_vertex: number, corners: ScreenCorner[], nearest: NearestOnTriangle): number {
  const data = sink.data;
  const weights = [nearest.weight_0 / corners[0].w, nearest.weight_1 / corners[1].w, nearest.weight_2 / corners[2].w];
  let weighted_x = 0;
  let weight_sum = 0;
  for (let corner = 0; corner < 3; corner++) {
    weighted_x += weights[corner] * data[triangle_start + corner * floats_per_vertex];
    weight_sum += weights[corner];
  }
  return weighted_x / weight_sum;
}

function figure_side_of_x(x: number): DrawnSide {
  if (x > MIDLINE_HALF_WIDTH) return "left";
  if (x < -MIDLINE_HALF_WIDTH) return "right";
  return "middle";
}

// The triangle's corners on screen, in CSS pixels, with their clip w (the depth along the
// camera's forward); null when a corner is behind the camera.
function screen_corners(sink: VertexSink, triangle_start: number, floats_per_vertex: number, view: DrawnThingView): ScreenCorner[] | null {
  const m = view.view_projection;
  const data = sink.data;
  const corners: ScreenCorner[] = [];
  for (let corner = 0; corner < 3; corner++) {
    const at = triangle_start + corner * floats_per_vertex;
    const x = data[at];
    const y = data[at + 1];
    const z = data[at + 2];
    const clip_w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (clip_w <= 0) return null;
    const clip_x = m[0] * x + m[4] * y + m[8] * z + m[12];
    const clip_y = m[1] * x + m[5] * y + m[9] * z + m[13];
    const screen_x = (clip_x / clip_w * 0.5 + 0.5) * view.viewport_width;
    const screen_y = (0.5 - clip_y / clip_w * 0.5) * view.viewport_height;
    corners.push({ x: screen_x, y: screen_y, w: clip_w });
  }
  return corners;
}

// Whether a screen triangle is drawn where render.ts culls the back faces (a socket bowl's,
// set_inside_only_surface_ranges): counterclockwise with y up, so clockwise in these
// y-down pixels.
function faces_camera(corners: ScreenCorner[]): boolean {
  const [a, b, c] = corners;
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0;
}

// The depth at the weighted point, perspective-correct: 1 / w is linear on screen.
function depth_at(corners: ScreenCorner[], nearest: NearestOnTriangle): number {
  const inverse_depth = nearest.weight_0 / corners[0].w + nearest.weight_1 / corners[1].w + nearest.weight_2 / corners[2].w;
  return 1 / inverse_depth;
}

function nearest_on_triangle(corners: ScreenCorner[], point: V2): NearestOnTriangle {
  const [a, b, c] = corners;
  const twice_area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (twice_area !== 0) {
    const weight_0 = ((b.x - point.x) * (c.y - point.y) - (b.y - point.y) * (c.x - point.x)) / twice_area;
    const weight_1 = ((c.x - point.x) * (a.y - point.y) - (c.y - point.y) * (a.x - point.x)) / twice_area;
    const weight_2 = 1 - weight_0 - weight_1;
    const is_inside = weight_0 >= 0 && weight_1 >= 0 && weight_2 >= 0;
    if (is_inside) return { distance_pixels: 0, weight_0, weight_1, weight_2 };
  }
  const on_edge_ab = nearest_on_segment(a, b, point);
  const on_edge_bc = nearest_on_segment(b, c, point);
  const on_edge_ca = nearest_on_segment(c, a, point);
  let nearest: NearestOnTriangle = { distance_pixels: on_edge_ab.distance_pixels, weight_0: 1 - on_edge_ab.t, weight_1: on_edge_ab.t, weight_2: 0 };
  if (on_edge_bc.distance_pixels < nearest.distance_pixels) {
    nearest = { distance_pixels: on_edge_bc.distance_pixels, weight_0: 0, weight_1: 1 - on_edge_bc.t, weight_2: on_edge_bc.t };
  }
  if (on_edge_ca.distance_pixels < nearest.distance_pixels) {
    nearest = { distance_pixels: on_edge_ca.distance_pixels, weight_0: on_edge_ca.t, weight_1: 0, weight_2: 1 - on_edge_ca.t };
  }
  return nearest;
}

function nearest_on_segment(from: ScreenCorner, to: ScreenCorner, point: V2): { distance_pixels: number; t: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length_squared = dx * dx + dy * dy;
  let t = 0;
  if (length_squared > 0) t = Math.min(1, Math.max(0, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length_squared));
  const nearest_x = from.x + dx * t;
  const nearest_y = from.y + dy * t;
  const distance_pixels = Math.hypot(point.x - nearest_x, point.y - nearest_y);
  return { distance_pixels, t };
}

// How far render.ts tests a fill's triangle behind its own depth (SHADED_SURFACE_VERTEX_SHADER),
// from its first corner's normal.
function fill_depth_push(sink: VertexSink, triangle_start: number, floats_per_vertex: number, camera_forward: V3): number {
  const data = sink.data;
  const normal_x = data[triangle_start + 6];
  const normal_y = data[triangle_start + 7];
  const normal_z = data[triangle_start + 8];
  const normal_length_squared = normal_x * normal_x + normal_y * normal_y + normal_z * normal_z;
  let push = SURFACE_DEPTH_PUSH_FIXED;
  if (floats_per_vertex < 9 || normal_length_squared === 0) return push;
  const facing = Math.abs(normal_x * camera_forward.x + normal_y * camera_forward.y + normal_z * camera_forward.z) / Math.sqrt(normal_length_squared);
  const lowest_facing = Math.cos(LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES * Math.PI / 180);
  const capped_facing = Math.min(1, Math.max(lowest_facing, facing));
  const tan_tilt = Math.sqrt(1 - capped_facing * capped_facing) / capped_facing;
  push += DEFAULT_LINE_HALF_WIDTH * tan_tilt;
  return push;
}
