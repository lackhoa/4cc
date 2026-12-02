// Where the sphere outlines and the iris lines of a document show, from six camera angles
// and five eye poses (plan-head-eye-holes-and-cornea.md steps 2 and 5). No WebGL: a ray-cast
// model of what render.ts draws.
// - Occluders: the patch fills (append_patch_geometry_mesh_with_normals, and the mirrored
//   grid on the mirrored side) and the sphere grids (sphere_drawn_grids), as
//   sketchpad.ts rebuild_surface_mesh builds them with the surfaces on and no layer hidden.
//   Each is pushed away from the camera by the fill shader's push (render.ts
//   SHADED_SURFACE_VERTEX_SHADER), from its vertex normals, interpolated across the triangle.
//   Lines hide nothing here.
// - A sample P of a line on the eyeball bone, at view depth d_P, pulled by `pull`
//   (the outline pull of its sphere, 0 for an iris line), is drawn by draw_eyeball_lines when
//   1. no surface's pushed depth is at or in front of d_P - pull (step 1, the mark), and
//   2. no skin surface (not on the eyeball bone) is in front of the depth buffer after step 2,
//      min(d_P, the nearest pushed surface depth) (step 3, the unmark).
// - A sample of a line on another bone: rule 1 alone (an ordinary line).
// Each outline sample is also tested against its own sphere alone (centre line and the band's
// inner edge), which must never hide it.
// Outline samples are classed as inside or outside the eye opening: the screen polygon of
// the upper lid stroke and the lower lid stroke reversed, on the sample's side.
//   npx tsx tmp/verify_eye_outline_visibility.ts <document name> [output folder]
// Writes <output folder>/<camera>.svg (one panel per eye pose) and summary.json; prints the
// numbers. Node-only (no dev server).
import fs from "node:fs";
import path from "node:path";
import { OrbitCamera, camera_basis, camera_eye, camera_screen_projector, default_camera } from "../src/camera";
import {
  EYEBALL_BONE_ID, Sphere, Stroke, TabletDocument, bezier_point, empty_document, patch_has_mirrored_picture, patch_is_on_bone,
  set_bone_turns, sphere_is_on_bone, stroke_by_id, stroke_drawn_control_points_of_side, vertex_by_id, vertex_world_position_of_side,
  mirrored_across_midline,
} from "../src/document";
import { DEFAULT_LINE_HALF_WIDTH, LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES, OUTLINE_LINE_DEPTH_PULL, SURFACE_DEPTH_PUSH_FIXED } from "../src/line_depth";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_normalize, v3_scale, v3_sub } from "../src/math";
import { append_grid_mesh_with_normals, append_patch_geometry_mesh_with_normals, cached_mirrored_grid, cached_patch_geometry, create_patch_geometry_cache } from "../src/patch";
import { apply_document_state } from "../src/persistence";
import { SPHERE_COLOR, sphere_drawn_grids, sphere_drawn_sides, sphere_outline_points } from "../src/sphere";
import { FLOATS_PER_SHADED_VERTEX, create_vertex_sink, reset_vertex_sink } from "../src/vertex_sink";

const VIEWPORT_WIDTH = 1200;
const VIEWPORT_HEIGHT = 800;
const CAMERA_PIVOT = v3(0, -0.03, 0.06);
const CAMERA_DISTANCE = 0.2;
const DEGREES = Math.PI / 180;
// Pieces each straight piece of sphere_outline_points is cut into for testing.
const OUTLINE_SUBDIVISIONS = 10;
const LID_SAMPLES = 40;
const IRIS_SAMPLES_PER_STROKE = 50;
// The eye opening's lines (head-corrected.json): upper and lower lid, both from the inner
// eye corner (vertex 111) to the outer one (112).
const UPPER_LID_STROKE_ID = 117;
const LOWER_LID_STROKE_ID = 118;
const INNER_EYE_CORNER_VERTEX_ID = 111;
// An outline sample this far outside the opening polygon is past the lid line's own band
// (half of 0.5 mm is about 1.2 px at the pivot's depth here).
const OUTSIDE_OPENING_MARGIN_PIXELS = 1.5;
const EYE_TURN_TURNS = 0.13;

type NamedCamera = { name: string; camera: OrbitCamera };
type EyePose = { name: string; yaw_turns: number; pitch_turns: number };
type Triangle = {
  a: V3; b: V3; c: V3;
  push_a: number; push_b: number; push_c: number; // filled per camera
  normal_a: V3; normal_b: V3; normal_c: V3;
  is_skin: boolean;
  owner: string; // "sphere <id> <side>" or "patch <id> <side>"
  min_x: number; max_x: number; min_y: number; max_y: number; // screen box, per camera
  is_projected: boolean;
};
type ScreenPoint = { x: number; y: number };
type OutlineSample = { position: V3; length: number; inner_edge: V3 };
type SampleResult = { is_visible: boolean; is_hidden_by_own_sphere: boolean; is_inside_opening: boolean; outside_distance_pixels: number; screen: ScreenPoint; in_front_of_skin: number };
type OutlineRun = {
  sample_count: number; length_millimeters: number; length_pixels: number;
  first_clock: number; last_clock: number; outside_opening_samples: number; farthest_outside_opening_pixels: number;
  nearest_inner_corner_pixels: number; screen_centroid: ScreenPoint;
};
type SideReport = {
  sphere_name: string; side: string; sample_count: number;
  visible_samples: number; visible_length_millimeters: number; visible_length_pixels: number;
  outside_opening_samples: number; outside_opening_length_millimeters: number;
  // Of the samples drawn outside the opening: with skin behind them along the ray (the line
  // stands in front of the skin: the sphere pokes through it), and with none (seen past the
  // skin's edge or through a hole).
  outside_opening_skin_behind_samples: number; outside_opening_no_skin_behind_samples: number; outside_opening_farthest_in_front_of_skin_millimeters: number;
  hidden_by_own_sphere_centre: number; hidden_by_own_sphere_inner_edge: number;
  runs: OutlineRun[];
};
type IrisReport = { side: string; sample_count: number; visible_samples: number; visible_outside_opening_samples: number; farthest_visible_outside_opening_pixels: number; visible_sample_marks: string };
type ViewReport = { camera: string; pose: string; outlines: SideReport[]; iris: IrisReport[] };

const CAMERAS: NamedCamera[] = [
  { name: "front", camera: orbit_camera(0, 0) },
  { name: "three_quarter_stored_side", camera: orbit_camera(45, 0) },
  { name: "three_quarter_mirrored_side", camera: orbit_camera(-45, 0) },
  { name: "side_stored", camera: orbit_camera(90, 0) },
  { name: "above", camera: orbit_camera(0, 30) },
  { name: "below", camera: orbit_camera(0, -30) },
];
const POSES: EyePose[] = [
  { name: "rest", yaw_turns: 0, pitch_turns: 0 },
  { name: "yaw+0.13", yaw_turns: EYE_TURN_TURNS, pitch_turns: 0 },
  { name: "yaw-0.13", yaw_turns: -EYE_TURN_TURNS, pitch_turns: 0 },
  { name: "pitch+0.13", yaw_turns: 0, pitch_turns: EYE_TURN_TURNS },
  { name: "pitch-0.13", yaw_turns: 0, pitch_turns: -EYE_TURN_TURNS },
];

function orbit_camera(yaw_degrees: number, pitch_degrees: number): OrbitCamera {
  return { pivot: CAMERA_PIVOT, yaw: yaw_degrees * DEGREES, pitch: pitch_degrees * DEGREES, distance: CAMERA_DISTANCE };
}

function loaded_document(document_name: string): TabletDocument {
  const text = fs.readFileSync(path.join("documents", `${document_name}.json`), "utf8");
  const tablet_document = empty_document();
  apply_document_state(text, tablet_document, default_camera());
  return tablet_document;
}

function side_name(is_mirrored_side: boolean): string {
  if (is_mirrored_side) return "mirrored";
  return "stored";
}

// The fill shader's push for a vertex normal (render.ts SHADED_SURFACE_VERTEX_SHADER).
const COSINE_OF_STEEPEST_PUSHED_TILT = Math.cos(LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES * DEGREES);
function surface_push(normal: V3, forward: V3): number {
  const normal_length = v3_length(normal);
  if (normal_length === 0) return SURFACE_DEPTH_PUSH_FIXED;
  const facing = Math.abs(v3_dot(normal, forward)) / normal_length;
  const capped_facing = Math.min(1, Math.max(COSINE_OF_STEEPEST_PUSHED_TILT, facing));
  const tilt_tangent = Math.sqrt(1 - capped_facing * capped_facing) / capped_facing;
  return SURFACE_DEPTH_PUSH_FIXED + DEFAULT_LINE_HALF_WIDTH * tilt_tangent;
}

function triangles_of_sink_floats(data: Float32Array, length: number, is_skin: boolean, owner: string, out: Triangle[]): void {
  const point_at = (vertex: number): V3 => v3(data[vertex * FLOATS_PER_SHADED_VERTEX], data[vertex * FLOATS_PER_SHADED_VERTEX + 1], data[vertex * FLOATS_PER_SHADED_VERTEX + 2]);
  const normal_at = (vertex: number): V3 => v3(data[vertex * FLOATS_PER_SHADED_VERTEX + 6], data[vertex * FLOATS_PER_SHADED_VERTEX + 7], data[vertex * FLOATS_PER_SHADED_VERTEX + 8]);
  const vertex_count = length / FLOATS_PER_SHADED_VERTEX;
  for (let first = 0; first + 2 < vertex_count; first += 3) {
    out.push({
      a: point_at(first), b: point_at(first + 1), c: point_at(first + 2),
      push_a: 0, push_b: 0, push_c: 0,
      normal_a: normal_at(first), normal_b: normal_at(first + 1), normal_c: normal_at(first + 2),
      is_skin, owner, min_x: 0, max_x: 0, min_y: 0, max_y: 0, is_projected: false,
    });
  }
}

// Every surface the sketchpad draws with the surfaces on and no layer hidden
// (sketchpad.ts rebuild_surface_mesh), as triangles.
function occluder_triangles(tablet_document: TabletDocument): Triangle[] {
  const triangles: Triangle[] = [];
  const sink = create_vertex_sink(1 << 12);
  const cache = create_patch_geometry_cache();
  for (const patch of tablet_document.patches) {
    const geometry = cached_patch_geometry(cache, patch, tablet_document);
    if (geometry === null) continue;
    const is_skin = !patch_is_on_bone(patch, tablet_document, EYEBALL_BONE_ID);
    reset_vertex_sink(sink);
    append_patch_geometry_mesh_with_normals(geometry, SPHERE_COLOR, sink);
    triangles_of_sink_floats(sink.data, sink.length, is_skin, `patch ${patch.id} stored`, triangles);
    if (!patch_has_mirrored_picture(patch, tablet_document)) continue;
    reset_vertex_sink(sink);
    append_grid_mesh_with_normals(cached_mirrored_grid(geometry), SPHERE_COLOR, sink);
    triangles_of_sink_floats(sink.data, sink.length, is_skin, `patch ${patch.id} mirrored`, triangles);
  }
  const mirrored_side_drawn = tablet_document.is_mirrored_across_midline === true;
  for (const sphere of tablet_document.spheres) {
    const is_skin = !sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID);
    const sides = sphere_drawn_sides(sphere, tablet_document, mirrored_side_drawn);
    const grids = sphere_drawn_grids(sphere, tablet_document, mirrored_side_drawn);
    // A sphere that hides nothing has no grids (plan step 3).
    for (let index = 0; index < grids.length; index++) {
      reset_vertex_sink(sink);
      append_grid_mesh_with_normals(grids[index], SPHERE_COLOR, sink);
      triangles_of_sink_floats(sink.data, sink.length, is_skin, `sphere ${sphere.id} ${side_name(sides[index].is_mirrored_side)}`, triangles);
    }
  }
  return triangles;
}

function prepare_triangles_for_camera(triangles: Triangle[], camera: OrbitCamera): void {
  const project = camera_screen_projector(camera, VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
  const forward = camera_basis(camera).forward;
  for (const triangle of triangles) {
    triangle.push_a = surface_push(triangle.normal_a, forward);
    triangle.push_b = surface_push(triangle.normal_b, forward);
    triangle.push_c = surface_push(triangle.normal_c, forward);
    const screen_a = project(triangle.a);
    const screen_b = project(triangle.b);
    const screen_c = project(triangle.c);
    triangle.is_projected = screen_a !== null && screen_b !== null && screen_c !== null;
    if (!triangle.is_projected) continue;
    triangle.min_x = Math.min(screen_a!.x, screen_b!.x, screen_c!.x) - 1;
    triangle.max_x = Math.max(screen_a!.x, screen_b!.x, screen_c!.x) + 1;
    triangle.min_y = Math.min(screen_a!.y, screen_b!.y, screen_c!.y) - 1;
    triangle.max_y = Math.max(screen_a!.y, screen_b!.y, screen_c!.y) + 1;
  }
}

// The triangles whose screen box overlaps the box of `points` (padded).
function triangles_near(triangles: Triangle[], points: ScreenPoint[]): Triangle[] {
  const min_x = Math.min(...points.map((point) => point.x)) - 4;
  const max_x = Math.max(...points.map((point) => point.x)) + 4;
  const min_y = Math.min(...points.map((point) => point.y)) - 4;
  const max_y = Math.max(...points.map((point) => point.y)) + 4;
  return triangles.filter((triangle) => triangle.is_projected && triangle.max_x >= min_x && triangle.min_x <= max_x && triangle.max_y >= min_y && triangle.min_y <= max_y);
}

type Hit = { depth: number; pushed_depth: number; is_skin: boolean; owner: string };

// Möller-Trumbore along the ray from the eye through `point`; the hits' view depths.
function hits_along_ray(eye: V3, forward: V3, point: V3, screen: ScreenPoint, triangles: Triangle[], out: Hit[]): void {
  out.length = 0;
  const direction = v3_normalize(v3_sub(point, eye));
  const depth_per_ray_length = v3_dot(direction, forward);
  for (const triangle of triangles) {
    if (screen.x < triangle.min_x || screen.x > triangle.max_x || screen.y < triangle.min_y || screen.y > triangle.max_y) continue;
    const edge_1 = v3_sub(triangle.b, triangle.a);
    const edge_2 = v3_sub(triangle.c, triangle.a);
    const p = v3_cross(direction, edge_2);
    const determinant = v3_dot(edge_1, p);
    if (Math.abs(determinant) < 1e-18) continue;
    const inverse = 1 / determinant;
    const to_eye = v3_sub(eye, triangle.a);
    const u = v3_dot(to_eye, p) * inverse;
    if (u < 0 || u > 1) continue;
    const q = v3_cross(to_eye, edge_1);
    const v = v3_dot(direction, q) * inverse;
    if (v < 0 || u + v > 1) continue;
    const ray_length = v3_dot(edge_2, q) * inverse;
    if (ray_length <= 0) continue;
    const depth = ray_length * depth_per_ray_length;
    const push = (1 - u - v) * triangle.push_a + u * triangle.push_b + v * triangle.push_c;
    out.push({ depth, pushed_depth: depth + push, is_skin: triangle.is_skin, owner: triangle.owner });
  }
}

// draw_eyeball_lines (or an ordinary line when not `is_on_eyeball_bone`) for one sample.
function is_drawn(hits: Hit[], sample_depth: number, pull: number, is_on_eyeball_bone: boolean): boolean {
  let nearest_pushed_depth = Infinity;
  for (const hit of hits) nearest_pushed_depth = Math.min(nearest_pushed_depth, hit.pushed_depth);
  if (nearest_pushed_depth <= sample_depth - pull) return false;
  if (!is_on_eyeball_bone) return true;
  const depth_after_step_2 = Math.min(sample_depth, nearest_pushed_depth);
  for (const hit of hits) if (hit.is_skin && hit.depth < depth_after_step_2) return false;
  return true;
}

function view_depth(point: V3, eye: V3, forward: V3): number {
  return v3_dot(v3_sub(point, eye), forward);
}

function stroke_screen_points(stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean, project: (world: V3) => ScreenPoint | null, sample_count: number): ScreenPoint[] {
  const control_points = stroke_drawn_control_points_of_side(stroke, tablet_document, is_mirrored_side);
  const points: ScreenPoint[] = [];
  for (let i = 0; i <= sample_count; i++) {
    const screen = project(bezier_point(control_points, i / sample_count));
    if (screen !== null) points.push(screen);
  }
  return points;
}

function eye_opening_polygon(tablet_document: TabletDocument, is_mirrored_side: boolean, project: (world: V3) => ScreenPoint | null): ScreenPoint[] {
  const upper = stroke_screen_points(stroke_by_id(tablet_document, UPPER_LID_STROKE_ID), tablet_document, is_mirrored_side, project, LID_SAMPLES);
  const lower = stroke_screen_points(stroke_by_id(tablet_document, LOWER_LID_STROKE_ID), tablet_document, is_mirrored_side, project, LID_SAMPLES);
  return [...upper, ...lower.reverse()];
}

function is_inside_polygon(point: ScreenPoint, polygon: ScreenPoint[]): boolean {
  let is_inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    const crosses = (a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
    if (crosses) is_inside = !is_inside;
  }
  return is_inside;
}

function distance_to_segment(point: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length_squared = dx * dx + dy * dy;
  let t = 0;
  if (length_squared > 0) t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length_squared));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

function distance_to_polygon_boundary(point: ScreenPoint, polygon: ScreenPoint[]): number {
  let nearest = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) nearest = Math.min(nearest, distance_to_segment(point, polygon[j], polygon[i]));
  return nearest;
}

// The clock position of `point` around `center` on screen: 12 up, 3 to the screen's right.
function clock_position(point: ScreenPoint, center: ScreenPoint): number {
  const degrees = (Math.atan2(point.x - center.x, center.y - point.y) / DEGREES + 360) % 360;
  const clock = degrees / 30;
  if (clock < 0.5) return clock + 12;
  return clock;
}

function screen_distance(a: ScreenPoint, b: ScreenPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// The outline cut finer, each sample with the length of the piece it starts, and the point
// half a default line in from it toward the circle's centre (the band's inner edge).
function outline_samples(points: V3[]): OutlineSample[] {
  let circle_center = v3(0, 0, 0);
  for (let i = 0; i + 1 < points.length; i++) circle_center = v3_add(circle_center, points[i]);
  circle_center = v3_scale(circle_center, 1 / (points.length - 1));
  const samples: OutlineSample[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    for (let k = 0; k < OUTLINE_SUBDIVISIONS; k++) {
      const position = v3_add(points[i], v3_scale(v3_sub(points[i + 1], points[i]), k / OUTLINE_SUBDIVISIONS));
      const length = v3_length(v3_sub(points[i + 1], points[i])) / OUTLINE_SUBDIVISIONS;
      const inner_edge = v3_add(position, v3_scale(v3_normalize(v3_sub(circle_center, position)), DEFAULT_LINE_HALF_WIDTH));
      samples.push({ position, length, inner_edge });
    }
  }
  return samples;
}

// The outline pull of the sphere's line (sphere.ts append_sphere_outline_ribbons).
function sphere_outline_pull(sphere: Sphere): number {
  if (sphere.transparent === true) return 0;
  return OUTLINE_LINE_DEPTH_PULL;
}

type SideDrawing = { opening: ScreenPoint[]; outline: { screen: ScreenPoint; is_visible: boolean }[][]; iris: { screen: ScreenPoint; is_visible: boolean }[] };

function report_view(tablet_document: TabletDocument, triangles: Triangle[], camera: OrbitCamera, drawing_by_side: Map<string, SideDrawing>): { outlines: SideReport[]; iris: IrisReport[] } {
  const eye = camera_eye(camera);
  const forward = camera_basis(camera).forward;
  const project = camera_screen_projector(camera, VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
  const mirrored_side_drawn = tablet_document.is_mirrored_across_midline === true;
  const hits: Hit[] = [];
  const outlines: SideReport[] = [];
  for (const sphere of tablet_document.spheres) {
    const is_on_eyeball_bone = sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID);
    const pull = sphere_outline_pull(sphere);
    for (const side of sphere_drawn_sides(sphere, tablet_document, mirrored_side_drawn)) {
      const name_of_side = side_name(side.is_mirrored_side);
      const own_owner = `sphere ${sphere.id} ${name_of_side}`;
      const points = sphere_outline_points(side.center, sphere.radius, camera);
      if (points === null) continue;
      const samples = outline_samples(points);
      const screens = samples.map((sample) => project(sample.position)!);
      const nearby = triangles_near(triangles, screens);
      const own_triangles = nearby.filter((triangle) => triangle.owner === own_owner);
      const opening = eye_opening_polygon(tablet_document, side.is_mirrored_side, project);
      const inner_corner = project(mirrored_point_of_side(vertex_world_position_of_side(tablet_document, vertex_by_id(tablet_document, INNER_EYE_CORNER_VERTEX_ID), side.is_mirrored_side), side.is_mirrored_side))!;
      const sphere_center_screen = project(side.center)!;
      const results: SampleResult[] = samples.map((sample, index) => {
        const screen = screens[index];
        const depth = view_depth(sample.position, eye, forward);
        hits_along_ray(eye, forward, sample.position, screen, nearby, hits);
        const is_visible = is_drawn(hits, depth, pull, is_on_eyeball_bone);
        // How far the sample stands in front of the nearest skin behind it along its ray
        // (Infinity: no skin behind it, it is seen past the skin's edge or through a hole).
        let in_front_of_skin = Infinity;
        for (const hit of hits) {
          if (!hit.is_skin) continue;
          if (hit.depth <= depth) continue;
          in_front_of_skin = Math.min(in_front_of_skin, hit.depth - depth);
        }
        hits_along_ray(eye, forward, sample.position, screen, own_triangles, hits);
        const is_hidden_by_own_sphere = !is_drawn(hits, depth, pull, is_on_eyeball_bone);
        const is_inside_opening = is_inside_polygon(screen, opening);
        let outside_distance_pixels = 0;
        if (!is_inside_opening) outside_distance_pixels = distance_to_polygon_boundary(screen, opening);
        return { is_visible, is_hidden_by_own_sphere, is_inside_opening, outside_distance_pixels, screen, in_front_of_skin };
      });
      let hidden_by_own_sphere_inner_edge = 0;
      for (const sample of samples) {
        const screen = project(sample.inner_edge)!;
        hits_along_ray(eye, forward, sample.inner_edge, screen, own_triangles, hits);
        if (!is_drawn(hits, view_depth(sample.inner_edge, eye, forward), pull, is_on_eyeball_bone)) hidden_by_own_sphere_inner_edge += 1;
      }
      const report: SideReport = {
        sphere_name: sphere.name ?? `sphere ${sphere.id}`, side: name_of_side, sample_count: samples.length,
        visible_samples: 0, visible_length_millimeters: 0, visible_length_pixels: 0,
        outside_opening_samples: 0, outside_opening_length_millimeters: 0,
        outside_opening_skin_behind_samples: 0, outside_opening_no_skin_behind_samples: 0, outside_opening_farthest_in_front_of_skin_millimeters: 0,
        hidden_by_own_sphere_centre: results.filter((result) => result.is_hidden_by_own_sphere).length,
        hidden_by_own_sphere_inner_edge,
        runs: [],
      };
      for (let index = 0; index < results.length; index++) {
        const result = results[index];
        if (!result.is_visible) continue;
        const next_screen = results[(index + 1) % results.length].screen;
        report.visible_samples += 1;
        report.visible_length_millimeters += samples[index].length * 1000;
        report.visible_length_pixels += screen_distance(result.screen, next_screen);
        if (result.outside_distance_pixels > OUTSIDE_OPENING_MARGIN_PIXELS) {
          report.outside_opening_samples += 1;
          report.outside_opening_length_millimeters += samples[index].length * 1000;
          if (result.in_front_of_skin === Infinity) report.outside_opening_no_skin_behind_samples += 1;
          if (result.in_front_of_skin !== Infinity) {
            report.outside_opening_skin_behind_samples += 1;
            report.outside_opening_farthest_in_front_of_skin_millimeters = Math.max(report.outside_opening_farthest_in_front_of_skin_millimeters, result.in_front_of_skin * 1000);
          }
        }
      }
      report.runs = visible_runs(results, samples, sphere_center_screen, inner_corner);
      outlines.push(report);
      const drawing = side_drawing(drawing_by_side, name_of_side, opening);
      drawing.outline.push(results.map((result) => ({ screen: result.screen, is_visible: result.is_visible })));
    }
  }
  const iris: IrisReport[] = [];
  const iris_strokes = tablet_document.strokes.filter((stroke) => vertex_by_id(tablet_document, stroke.p0_vertex).bone_id === EYEBALL_BONE_ID && vertex_by_id(tablet_document, stroke.p3_vertex).bone_id === EYEBALL_BONE_ID);
  const sides_drawn = [false];
  if (mirrored_side_drawn) sides_drawn.push(true);
  for (const is_mirrored_side of sides_drawn) {
    const iris_points: V3[] = [];
    for (const stroke of iris_strokes) {
      const control_points = stroke_drawn_control_points_of_side(stroke, tablet_document, is_mirrored_side);
      for (let i = 0; i < IRIS_SAMPLES_PER_STROKE; i++) iris_points.push(bezier_point(control_points, i / IRIS_SAMPLES_PER_STROKE));
    }
    if (iris_points.length === 0) continue;
    const screens = iris_points.map((point) => project(point)!);
    const nearby = triangles_near(triangles, screens);
    const drawing = side_drawing(drawing_by_side, side_name(is_mirrored_side), eye_opening_polygon(tablet_document, is_mirrored_side, project));
    let visible_samples = 0;
    let visible_outside_opening_samples = 0;
    let farthest_visible_outside_opening_pixels = 0;
    // One character per sample, "1" drawn and "0" hidden, to compare two documents sample by sample.
    let visible_sample_marks = "";
    iris_points.forEach((point, index) => {
      hits_along_ray(eye, forward, point, screens[index], nearby, hits);
      // The iris lines are of about the default width: no pull (ribbon.ts wide_line_depth_pull).
      const is_visible = is_drawn(hits, view_depth(point, eye, forward), 0, /* is_on_eyeball_bone */ true);
      drawing.iris.push({ screen: screens[index], is_visible });
      if (is_visible) visible_sample_marks += "1";
      if (!is_visible) visible_sample_marks += "0";
      if (!is_visible) return;
      visible_samples += 1;
      if (is_inside_polygon(screens[index], drawing.opening)) return;
      const outside_distance_pixels = distance_to_polygon_boundary(screens[index], drawing.opening);
      farthest_visible_outside_opening_pixels = Math.max(farthest_visible_outside_opening_pixels, outside_distance_pixels);
      if (outside_distance_pixels > OUTSIDE_OPENING_MARGIN_PIXELS) visible_outside_opening_samples += 1;
    });
    iris.push({ side: side_name(is_mirrored_side), sample_count: iris_points.length, visible_samples, visible_outside_opening_samples, farthest_visible_outside_opening_pixels, visible_sample_marks });
  }
  return { outlines, iris };
}

// A world point of `is_mirrored_side` as vertex_world_position_of_side gives it (before the
// mirroring), where that side draws it.
function mirrored_point_of_side(point: V3, is_mirrored_side: boolean): V3 {
  if (is_mirrored_side) return mirrored_across_midline(point);
  return point;
}

function side_drawing(drawing_by_side: Map<string, SideDrawing>, name_of_side: string, opening: ScreenPoint[]): SideDrawing {
  let drawing = drawing_by_side.get(name_of_side);
  if (drawing === undefined) {
    drawing = { opening, outline: [], iris: [] };
    drawing_by_side.set(name_of_side, drawing);
  }
  return drawing;
}

// The runs of consecutive visible samples, going round the closed outline.
function visible_runs(results: SampleResult[], samples: OutlineSample[], center: ScreenPoint, inner_corner: ScreenPoint): OutlineRun[] {
  const count = results.length;
  let start = results.findIndex((result) => !result.is_visible);
  if (start === -1) start = 0;
  const runs: OutlineRun[] = [];
  let current: number[] = [];
  const close_run = (): void => {
    if (current.length === 0) return;
    let length_millimeters = 0;
    let length_pixels = 0;
    let outside_opening_samples = 0;
    let farthest_outside_opening_pixels = 0;
    let nearest_inner_corner_pixels = Infinity;
    let centroid_x = 0;
    let centroid_y = 0;
    for (const index of current) {
      length_millimeters += samples[index].length * 1000;
      length_pixels += screen_distance(results[index].screen, results[(index + 1) % count].screen);
      if (results[index].outside_distance_pixels > OUTSIDE_OPENING_MARGIN_PIXELS) outside_opening_samples += 1;
      farthest_outside_opening_pixels = Math.max(farthest_outside_opening_pixels, results[index].outside_distance_pixels);
      nearest_inner_corner_pixels = Math.min(nearest_inner_corner_pixels, screen_distance(results[index].screen, inner_corner));
      centroid_x += results[index].screen.x;
      centroid_y += results[index].screen.y;
    }
    runs.push({
      sample_count: current.length, length_millimeters, length_pixels,
      first_clock: clock_position(results[current[0]].screen, center),
      last_clock: clock_position(results[current[current.length - 1]].screen, center),
      outside_opening_samples, farthest_outside_opening_pixels, nearest_inner_corner_pixels,
      screen_centroid: { x: centroid_x / current.length, y: centroid_y / current.length },
    });
    current = [];
  };
  for (let step = 0; step < count; step++) {
    const index = (start + step) % count;
    if (results[index].is_visible) current.push(index);
    else close_run();
  }
  close_run();
  return runs;
}

const SVG_PANEL_SIZE = 360;
const SVG_PANEL_GAP = 10;

function svg_of_camera(camera_name: string, panels: { pose: string; drawing_by_side: Map<string, SideDrawing> }[]): string {
  const parts: string[] = [];
  const width = panels.length * (SVG_PANEL_SIZE + SVG_PANEL_GAP);
  const height = 2 * (SVG_PANEL_SIZE + SVG_PANEL_GAP) + 30;
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="sans-serif" font-size="12">`);
  parts.push(`<rect width="${width}" height="${height}" fill="white"/>`);
  parts.push(`<text x="4" y="16">${camera_name}: red = outline drawn, light grey = outline hidden, black = iris drawn, blue = eye opening (lid strokes 117, 118); one row per side</text>`);
  panels.forEach((panel, column) => {
    ["stored", "mirrored"].forEach((name_of_side, row) => {
      const drawing = panel.drawing_by_side.get(name_of_side);
      if (drawing === undefined) return;
      const all_points = [...drawing.opening, ...drawing.outline.flat().map((sample) => sample.screen)];
      const min_x = Math.min(...all_points.map((point) => point.x));
      const max_x = Math.max(...all_points.map((point) => point.x));
      const min_y = Math.min(...all_points.map((point) => point.y));
      const max_y = Math.max(...all_points.map((point) => point.y));
      const scale = (SVG_PANEL_SIZE - 20) / Math.max(max_x - min_x, max_y - min_y, 1);
      const left = column * (SVG_PANEL_SIZE + SVG_PANEL_GAP);
      const top = 30 + row * (SVG_PANEL_SIZE + SVG_PANEL_GAP);
      const to_panel = (point: ScreenPoint): string => `${(left + 10 + (point.x - min_x) * scale).toFixed(1)},${(top + 10 + (point.y - min_y) * scale).toFixed(1)}`;
      parts.push(`<rect x="${left}" y="${top}" width="${SVG_PANEL_SIZE}" height="${SVG_PANEL_SIZE}" fill="none" stroke="#ccc"/>`);
      parts.push(`<text x="${left + 4}" y="${top + 14}">${panel.pose}, ${name_of_side} side</text>`);
      parts.push(`<polygon points="${drawing.opening.map(to_panel).join(" ")}" fill="none" stroke="blue" stroke-width="1"/>`);
      for (const sample of drawing.iris) {
        const color = sample.is_visible ? "black" : "#ddd";
        const [x, y] = to_panel(sample.screen).split(",");
        parts.push(`<circle cx="${x}" cy="${y}" r="1" fill="${color}"/>`);
      }
      for (const outline of drawing.outline) {
        for (const sample of outline) {
          const color = sample.is_visible ? "red" : "#ccc";
          const radius = sample.is_visible ? 1.6 : 0.8;
          const [x, y] = to_panel(sample.screen).split(",");
          parts.push(`<circle cx="${x}" cy="${y}" r="${radius}" fill="${color}"/>`);
        }
      }
    });
  });
  parts.push("</svg>");
  return parts.join("\n");
}

function format_run(run: OutlineRun): string {
  return `${run.length_millimeters.toFixed(2)} mm / ${run.length_pixels.toFixed(1)} px, clock ${run.first_clock.toFixed(1)}->${run.last_clock.toFixed(1)}, `
    + `${run.outside_opening_samples}/${run.sample_count} samples outside opening (farthest ${run.farthest_outside_opening_pixels.toFixed(1)} px), nearest inner corner ${run.nearest_inner_corner_pixels.toFixed(1)} px, `
    + `centroid (${run.screen_centroid.x.toFixed(1)}, ${run.screen_centroid.y.toFixed(1)})`;
}

const document_name = process.argv[2];
if (document_name === undefined) {
  console.error("usage: npx tsx tmp/verify_eye_outline_visibility.ts <document name> [output folder]");
  process.exit(2);
}
const output_folder = process.argv[3] ?? path.join("tmp", "eye_outline_visibility", document_name);
fs.mkdirSync(output_folder, { recursive: true });
const tablet_document = loaded_document(document_name);
const reports: ViewReport[] = [];
const panels_by_camera = new Map<string, { pose: string; drawing_by_side: Map<string, SideDrawing> }[]>();
for (const pose of POSES) {
  set_bone_turns(tablet_document, [{ bone_id: EYEBALL_BONE_ID, yaw_turns: pose.yaw_turns, pitch_turns: pose.pitch_turns }]);
  const triangles = occluder_triangles(tablet_document);
  for (const named_camera of CAMERAS) {
    prepare_triangles_for_camera(triangles, named_camera.camera);
    const drawing_by_side = new Map<string, SideDrawing>();
    const { outlines, iris } = report_view(tablet_document, triangles, named_camera.camera, drawing_by_side);
    reports.push({ camera: named_camera.name, pose: pose.name, outlines, iris });
    const panels = panels_by_camera.get(named_camera.name) ?? [];
    panels.push({ pose: pose.name, drawing_by_side });
    panels_by_camera.set(named_camera.name, panels);
  }
}
for (const [camera_name, panels] of panels_by_camera) fs.writeFileSync(path.join(output_folder, `${camera_name}.svg`), svg_of_camera(camera_name, panels));
fs.writeFileSync(path.join(output_folder, "summary.json"), JSON.stringify(reports, null, 1));

console.log(`document ${document_name}: ${CAMERAS.length} cameras x ${POSES.length} eye poses, viewport ${VIEWPORT_WIDTH}x${VIEWPORT_HEIGHT}, pivot (0, -0.03, 0.06), distance ${CAMERA_DISTANCE}`);
for (const report of reports) {
  console.log(`\n[${report.camera}, ${report.pose}] iris drawn: ${report.iris.map((entry) => `${entry.side} ${entry.visible_samples}/${entry.sample_count} (outside opening ${entry.visible_outside_opening_samples}, farthest ${entry.farthest_visible_outside_opening_pixels.toFixed(1)} px)`).join(", ")}`);
  for (const outline of report.outlines) {
    console.log(
      `  ${outline.sphere_name} ${outline.side}: drawn ${outline.visible_samples}/${outline.sample_count} samples, ${outline.visible_length_millimeters.toFixed(2)} mm, `
      + `${outline.visible_length_pixels.toFixed(1)} px; outside opening ${outline.outside_opening_samples} samples (${outline.outside_opening_length_millimeters.toFixed(2)} mm, `
      + `${outline.outside_opening_skin_behind_samples} with skin behind, up to ${outline.outside_opening_farthest_in_front_of_skin_millimeters.toFixed(2)} mm in front of it, ${outline.outside_opening_no_skin_behind_samples} with none); `
      + `hidden by own sphere: centre ${outline.hidden_by_own_sphere_centre}, inner edge ${outline.hidden_by_own_sphere_inner_edge}`,
    );
    for (const run of outline.runs) console.log(`    run: ${format_run(run)}`);
  }
}
console.log(`\nwrote ${output_folder}/*.svg and summary.json`);
