// The step-2 check (verify_eye_outline_visibility.ts) reports, in the three-quarter views,
// iris and eyeball-outline samples of the far eye drawn outside the eye opening. Its
// opening is the screen polygon of the lid strokes 117 and 118 (even-odd rule). Seen from
// an angle the two lid curves can cross each other on screen, and then the even-odd rule
// calls part of the real opening "outside". This script takes every sample that no skin
// hides (no surface off the eyeball bone in front of it, not behind its own eyeball) and
// asks three questions besides the even-odd one:
// - does the lid polygon cross itself on screen (and how often)?
// - is the sample inside by the nonzero winding rule?
// - does the ray from the camera to the sample pass through the opening in 3D: through
//   the fan of triangles from the lid loop's centroid to the loop (the "cap")? A sample
//   seen through the cap is seen through the opening; one that is not, and that no skin
//   hides, would be seen through a gap in the skin or past the skin's edge.
// The skin is every patch not on the eyeball bone (render.ts draw_eyeball_lines: no head
// start against it); the spheres on the eyeball bone hide what is behind them.
// Usage (from tablet/): npx tsx tmp/classify_eye_samples_outside_opening.ts [document name]
import { readFileSync } from "node:fs";
import { OrbitCamera, camera_eye, camera_world_to_screen } from "../src/camera";
import {
  EYEBALL_BONE_ID, TabletDocument, bezier_point, empty_document, enforce_midline, patch_has_mirrored_picture, patch_is_on_bone, set_bone_turns,
  sphere_is_on_bone, stroke_by_id, stroke_drawn_control_points_of_side, vertex_by_id,
} from "../src/document";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_normalize, v3_scale, v3_sub } from "../src/math";
import { SurfaceGrid, cached_mirrored_grid, cached_patch_geometry, create_patch_geometry_cache, update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state } from "../src/persistence";
import { sphere_drawn_sides, sphere_outline_points } from "../src/sphere";

const document_name = process.argv[2] ?? "head-corrected";
const VIEWPORT_WIDTH = 1200;
const VIEWPORT_HEIGHT = 800;
const DEGREES = Math.PI / 180;
const CAMERA_PIVOT = v3(0, -0.03, 0.06);
const CAMERA_DISTANCE = 0.2;
const UPPER_LID_STROKE_ID = 117;
const LOWER_LID_STROKE_ID = 118;
const LID_SAMPLES = 40;
const IRIS_SAMPLES_PER_STROKE = 50;
const OUTLINE_SUBDIVISIONS = 10;
// The step-2 check's margin: a sample this far outside the polygon counts as outside.
const OUTSIDE_OPENING_MARGIN_PIXELS = 1.5;
// A sphere hides a sample on its own surface only when it is this much nearer (the iris
// lies on the eyeball; the outline lies on its silhouette).
const OWN_SPHERE_TOLERANCE = 0.0003;
const EYE_TURN_TURNS = 0.13;

type ScreenPoint = { x: number; y: number };
type Triangle = { a: V3; b: V3; c: V3; patch_label?: string };
type Ball = { center: V3; radius: number };
type Tally = { visible: number; outside_even_odd: number; outside_nonzero: number; through_cap: number; outside_even_odd_through_cap: number; outside_even_odd_not_through_cap: number; farthest_not_through_cap_pixels: number; details: string[] };

const CAMERAS: { name: string; camera: OrbitCamera }[] = [
  { name: "front", camera: orbit_camera(0, 0) },
  { name: "three_quarter_stored_side", camera: orbit_camera(45, 0) },
  { name: "three_quarter_mirrored_side", camera: orbit_camera(-45, 0) },
  { name: "side_stored", camera: orbit_camera(90, 0) },
  { name: "above", camera: orbit_camera(0, 30) },
  { name: "below", camera: orbit_camera(0, -30) },
];
const POSES: { name: string; yaw_turns: number; pitch_turns: number }[] = [
  { name: "rest", yaw_turns: 0, pitch_turns: 0 },
  { name: "yaw+0.13", yaw_turns: EYE_TURN_TURNS, pitch_turns: 0 },
  { name: "yaw-0.13", yaw_turns: -EYE_TURN_TURNS, pitch_turns: 0 },
  { name: "pitch+0.13", yaw_turns: 0, pitch_turns: EYE_TURN_TURNS },
  { name: "pitch-0.13", yaw_turns: 0, pitch_turns: -EYE_TURN_TURNS },
];

function orbit_camera(yaw_degrees: number, pitch_degrees: number): OrbitCamera {
  return { pivot: CAMERA_PIVOT, yaw: yaw_degrees * DEGREES, pitch: pitch_degrees * DEGREES, distance: CAMERA_DISTANCE };
}

function load_document(name: string): TabletDocument {
  const tablet_document = empty_document();
  const camera: OrbitCamera = { pivot: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 0.8 };
  if (!apply_document_state(readFileSync(`documents/${name}.json`, "utf8"), tablet_document, camera)) throw new Error(`cannot load ${name}`);
  enforce_midline(tablet_document);
  update_pinned_vertex_positions(tablet_document);
  return tablet_document;
}

function append_grid_triangles(grid: SurfaceGrid, patch_label: string, out: Triangle[]): void {
  for (let column = 0; column < grid.columns; column++) {
    for (let row = 0; row < grid.rows; row++) {
      const p00 = grid.positions[column][row];
      const p10 = grid.positions[column + 1][row];
      const p01 = grid.positions[column][row + 1];
      const p11 = grid.positions[column + 1][row + 1];
      out.push({ a: p00, b: p10, c: p11, patch_label }, { a: p00, b: p11, c: p01, patch_label });
    }
  }
}

function skin_triangles(tablet_document: TabletDocument): Triangle[] {
  const cache = create_patch_geometry_cache();
  const triangles: Triangle[] = [];
  for (const patch of tablet_document.patches) {
    if (patch_is_on_bone(patch, tablet_document, EYEBALL_BONE_ID)) continue;
    const geometry = cached_patch_geometry(cache, patch, tablet_document);
    if (geometry === null) continue;
    append_grid_triangles(geometry.grid, `P${patch.id}`, triangles);
    if (patch_has_mirrored_picture(patch, tablet_document)) append_grid_triangles(cached_mirrored_grid(geometry), `P${patch.id}m`, triangles);
  }
  return triangles;
}

function eyeball_balls(tablet_document: TabletDocument): Ball[] {
  const balls: Ball[] = [];
  const mirrored_side_drawn = tablet_document.is_mirrored_across_midline === true;
  for (const sphere of tablet_document.spheres) {
    if (sphere.transparent === true) continue;
    if (!sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID)) continue;
    for (const side of sphere_drawn_sides(sphere, tablet_document, mirrored_side_drawn)) balls.push({ center: side.center, radius: sphere.radius });
  }
  return balls;
}

function ray_triangle(origin: V3, direction: V3, triangle: Triangle): number | null {
  const edge_1 = v3_sub(triangle.b, triangle.a);
  const edge_2 = v3_sub(triangle.c, triangle.a);
  const p = v3_cross(direction, edge_2);
  const determinant = v3_dot(edge_1, p);
  if (Math.abs(determinant) < 1e-18) return null;
  const inverse = 1 / determinant;
  const s = v3_sub(origin, triangle.a);
  const u = v3_dot(s, p) * inverse;
  if (u < 0 || u > 1) return null;
  const q = v3_cross(s, edge_1);
  const v = v3_dot(direction, q) * inverse;
  if (v < 0 || u + v > 1) return null;
  const distance = v3_dot(edge_2, q) * inverse;
  return distance > 0 ? distance : null;
}

function ray_ball_near_distance(origin: V3, direction: V3, ball: Ball): number | null {
  const to_origin = v3_sub(origin, ball.center);
  const b = v3_dot(to_origin, direction);
  const discriminant = b * b - (v3_dot(to_origin, to_origin) - ball.radius * ball.radius);
  if (discriminant < 0) return null;
  const near = -b - Math.sqrt(discriminant);
  return near > 0 ? near : null;
}

// The skin triangles whose screen box, padded by a pixel, holds `screen`.
type ScreenBoxedTriangle = { triangle: Triangle; min_x: number; max_x: number; min_y: number; max_y: number };

function screen_boxed_triangles(triangles: Triangle[], camera: OrbitCamera): ScreenBoxedTriangle[] {
  const boxed: ScreenBoxedTriangle[] = [];
  for (const triangle of triangles) {
    const corners = [triangle.a, triangle.b, triangle.c].map((point) => camera_world_to_screen(camera, point, VIEWPORT_WIDTH, VIEWPORT_HEIGHT));
    if (corners.some((corner) => corner === null)) continue;
    const xs = corners.map((corner) => corner!.x), ys = corners.map((corner) => corner!.y);
    boxed.push({ triangle, min_x: Math.min(...xs) - 1, max_x: Math.max(...xs) + 1, min_y: Math.min(...ys) - 1, max_y: Math.max(...ys) + 1 });
  }
  return boxed;
}

function triangles_at(boxed: ScreenBoxedTriangle[], screen: ScreenPoint): Triangle[] {
  return boxed.filter((box) => screen.x >= box.min_x && screen.x <= box.max_x && screen.y >= box.min_y && screen.y <= box.max_y).map((box) => box.triangle);
}

function is_hidden(eye: V3, sample: V3, skin: Triangle[], balls: Ball[]): boolean {
  const direction = v3_normalize(v3_sub(sample, eye));
  const sample_distance = v3_length(v3_sub(sample, eye));
  for (const triangle of skin) {
    const distance = ray_triangle(eye, direction, triangle);
    if (distance !== null && distance < sample_distance) return true;
  }
  for (const ball of balls) {
    const distance = ray_ball_near_distance(eye, direction, ball);
    if (distance !== null && distance < sample_distance - OWN_SPHERE_TOLERANCE) return true;
  }
  return false;
}

function lid_loop(tablet_document: TabletDocument, is_mirrored_side: boolean): V3[] {
  const upper = stroke_drawn_control_points_of_side(stroke_by_id(tablet_document, UPPER_LID_STROKE_ID), tablet_document, is_mirrored_side);
  const lower = stroke_drawn_control_points_of_side(stroke_by_id(tablet_document, LOWER_LID_STROKE_ID), tablet_document, is_mirrored_side);
  const loop: V3[] = [];
  for (let i = 0; i <= LID_SAMPLES; i++) loop.push(bezier_point(upper, i / LID_SAMPLES));
  for (let i = LID_SAMPLES - 1; i >= 1; i--) loop.push(bezier_point(lower, i / LID_SAMPLES));
  return loop;
}

function cap_triangles(loop: V3[]): Triangle[] {
  let centroid = v3(0, 0, 0);
  for (const point of loop) centroid = v3_add(centroid, point);
  centroid = v3_scale(centroid, 1 / loop.length);
  return loop.map((point, index) => ({ a: centroid, b: point, c: loop[(index + 1) % loop.length] }));
}

// Whether the line from the camera through the sample meets the cap anywhere (in front of
// the sample or behind it: the front of the eyeball stands out of the cap's surface).
function is_seen_through_cap(eye: V3, sample: V3, cap: Triangle[]): boolean {
  const direction = v3_normalize(v3_sub(sample, eye));
  return cap.some((triangle) => ray_triangle(eye, direction, triangle) !== null);
}

function screen_segments_cross(a: ScreenPoint, b: ScreenPoint, c: ScreenPoint, d: ScreenPoint): boolean {
  const orientation = (p: ScreenPoint, q: ScreenPoint, r: ScreenPoint): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = orientation(c, d, a), d2 = orientation(c, d, b), d3 = orientation(a, b, c), d4 = orientation(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function polygon_self_crossings(polygon: ScreenPoint[]): number {
  let crossings = 0;
  const count = polygon.length;
  for (let i = 0; i < count; i++) {
    for (let j = i + 2; j < count; j++) {
      if (i === 0 && j === count - 1) continue;
      if (screen_segments_cross(polygon[i], polygon[(i + 1) % count], polygon[j], polygon[(j + 1) % count])) crossings++;
    }
  }
  return crossings;
}

function is_inside_even_odd(point: ScreenPoint, polygon: ScreenPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function winding_number(point: ScreenPoint, polygon: ScreenPoint[]): number {
  let winding = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const side = (b.x - a.x) * (point.y - a.y) - (point.x - a.x) * (b.y - a.y);
    if (a.y <= point.y && b.y > point.y && side > 0) winding++;
    if (a.y > point.y && b.y <= point.y && side < 0) winding--;
  }
  return winding;
}

function distance_to_polygon_boundary(point: ScreenPoint, polygon: ScreenPoint[]): number {
  let nearest = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const length_squared = dx * dx + dy * dy;
    const t = length_squared > 0 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length_squared)) : 0;
    nearest = Math.min(nearest, Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy)));
  }
  return nearest;
}

function iris_samples(tablet_document: TabletDocument, is_mirrored_side: boolean): V3[] {
  const samples: V3[] = [];
  for (const stroke of tablet_document.strokes) {
    if (vertex_by_id(tablet_document, stroke.p0_vertex).bone_id !== EYEBALL_BONE_ID) continue;
    if (vertex_by_id(tablet_document, stroke.p3_vertex).bone_id !== EYEBALL_BONE_ID) continue;
    const control_points = stroke_drawn_control_points_of_side(stroke, tablet_document, is_mirrored_side);
    for (let i = 0; i <= IRIS_SAMPLES_PER_STROKE; i++) samples.push(bezier_point(control_points, i / IRIS_SAMPLES_PER_STROKE));
  }
  return samples;
}

function eyeball_outline_samples(tablet_document: TabletDocument, is_mirrored_side: boolean, camera: OrbitCamera): V3[] {
  const mirrored_side_drawn = tablet_document.is_mirrored_across_midline === true;
  const samples: V3[] = [];
  for (const sphere of tablet_document.spheres) {
    if (sphere.transparent === true || !sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID)) continue;
    for (const side of sphere_drawn_sides(sphere, tablet_document, mirrored_side_drawn)) {
      if (side.is_mirrored_side !== is_mirrored_side) continue;
      const points = sphere_outline_points(side.center, sphere.radius, camera);
      if (points === null) continue;
      for (let i = 0; i + 1 < points.length; i++) {
        for (let k = 0; k < OUTLINE_SUBDIVISIONS; k++) samples.push(v3_add(points[i], v3_scale(v3_sub(points[i + 1], points[i]), k / OUTLINE_SUBDIVISIONS)));
      }
    }
  }
  return samples;
}

// For a sample outside the opening that no skin hides and that is not seen through the cap:
// the first skin on the same ray behind it. Skin behind means the sample is drawn over the
// skin (the eyeball stands out in front of the skin there); none behind means the ray
// misses the head (the sample is seen against the background, past the head's outline).
// Also: how far the sample stands in front of the cap's plane (the plane through the lid
// loop's centroid, normal = the summed fan normals turned to face the camera side of the
// face, +z), and how far on screen the nearest skin is (0 when skin covers that pixel
// behind the sample).
function cap_plane(cap: Triangle[]): { point: V3; normal: V3 } {
  let normal = v3(0, 0, 0);
  for (const triangle of cap) normal = v3_add(normal, v3_cross(v3_sub(triangle.b, triangle.a), v3_sub(triangle.c, triangle.a)));
  normal = v3_normalize(normal);
  if (normal.z < 0) normal = v3_scale(normal, -1);
  return { point: cap[0].a, normal };
}

function screen_distance_to_triangle(point: ScreenPoint, corners: ScreenPoint[]): number {
  const signs = corners.map((a, i) => {
    const b = corners[(i + 1) % 3];
    return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
  });
  if (signs.every((sign) => sign >= 0) || signs.every((sign) => sign <= 0)) return 0;
  return distance_to_polygon_boundary(point, corners);
}

function nearest_skin_on_screen(screen: ScreenPoint, skin: ScreenBoxedTriangle[], camera: OrbitCamera): number {
  const SEARCH_PIXELS = 40;
  let nearest = Infinity;
  for (const box of skin) {
    if (screen.x < box.min_x - SEARCH_PIXELS || screen.x > box.max_x + SEARCH_PIXELS || screen.y < box.min_y - SEARCH_PIXELS || screen.y > box.max_y + SEARCH_PIXELS) continue;
    const corners = [box.triangle.a, box.triangle.b, box.triangle.c].map((point) => camera_world_to_screen(camera, point, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!);
    nearest = Math.min(nearest, screen_distance_to_triangle(screen, corners));
  }
  return nearest;
}

function describe_sample_behind(eye: V3, sample: V3, screen: ScreenPoint, skin: Triangle[], polygon: ScreenPoint[], cap: Triangle[], all_skin: ScreenBoxedTriangle[], camera: OrbitCamera): string {
  const plane = cap_plane(cap);
  const in_front_of_cap = v3_dot(v3_sub(sample, plane.point), plane.normal);
  const nearest_skin_pixels = nearest_skin_on_screen(screen, all_skin, camera);
  const direction = v3_normalize(v3_sub(sample, eye));
  const sample_distance = v3_length(v3_sub(sample, eye));
  let nearest_behind: { distance: number; patch_label: string } | null = null;
  for (const triangle of skin) {
    const distance = ray_triangle(eye, direction, triangle);
    if (distance === null || distance < sample_distance) continue;
    if (nearest_behind === null || distance < nearest_behind.distance) nearest_behind = { distance, patch_label: triangle.patch_label ?? "?" };
  }
  const behind = nearest_behind === null ? "no skin behind" : `skin ${nearest_behind.patch_label} ${((nearest_behind.distance - sample_distance) * 1000).toFixed(2)} mm behind`;
  return `screen (${screen.x.toFixed(1)}, ${screen.y.toFixed(1)}), ${distance_to_polygon_boundary(screen, polygon).toFixed(1)} px outside: ${behind}; ` +
    `${(in_front_of_cap * 1000).toFixed(2)} mm in front of the cap plane; nearest skin on screen ${nearest_skin_pixels.toFixed(1)} px away`;
}

function tally_samples(samples: V3[], camera: OrbitCamera, polygon: ScreenPoint[], cap: Triangle[], skin: ScreenBoxedTriangle[], balls: Ball[]): Tally {
  const eye = camera_eye(camera);
  const tally: Tally = { visible: 0, outside_even_odd: 0, outside_nonzero: 0, through_cap: 0, outside_even_odd_through_cap: 0, outside_even_odd_not_through_cap: 0, farthest_not_through_cap_pixels: 0, details: [] };
  for (const sample of samples) {
    const screen = camera_world_to_screen(camera, sample, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!;
    if (is_hidden(eye, sample, triangles_at(skin, screen), balls)) continue;
    tally.visible++;
    const outside_distance = is_inside_even_odd(screen, polygon) ? 0 : distance_to_polygon_boundary(screen, polygon);
    const is_outside_even_odd = outside_distance > OUTSIDE_OPENING_MARGIN_PIXELS;
    const is_outside_nonzero = winding_number(screen, polygon) === 0 && distance_to_polygon_boundary(screen, polygon) > OUTSIDE_OPENING_MARGIN_PIXELS;
    const through_cap = is_seen_through_cap(eye, sample, cap);
    if (is_outside_even_odd) tally.outside_even_odd++;
    if (is_outside_nonzero) tally.outside_nonzero++;
    if (through_cap) tally.through_cap++;
    if (is_outside_even_odd && through_cap) tally.outside_even_odd_through_cap++;
    if (is_outside_even_odd && !through_cap) {
      tally.outside_even_odd_not_through_cap++;
      tally.details.push(describe_sample_behind(eye, sample, screen, triangles_at(skin, screen), polygon, cap, skin, camera));
    }
    if (!through_cap) tally.farthest_not_through_cap_pixels = Math.max(tally.farthest_not_through_cap_pixels, distance_to_polygon_boundary(screen, polygon));
  }
  return tally;
}

function format_tally(name: string, total: number, tally: Tally): string {
  return `${name}: ${tally.visible}/${total} unhidden; outside (even-odd) ${tally.outside_even_odd}, outside (nonzero) ${tally.outside_nonzero}; ray through the cap ${tally.through_cap}; outside (even-odd) but through the cap ${tally.outside_even_odd_through_cap}; outside (even-odd) and not through the cap ${tally.outside_even_odd_not_through_cap}` +
    (tally.visible - tally.through_cap > 0 ? ` (unhidden, not through the cap: ${tally.visible - tally.through_cap}, up to ${tally.farthest_not_through_cap_pixels.toFixed(1)} px from the lid polygon)` : "");
}

const tablet_document = load_document(document_name);
console.log(`document ${document_name}; margin ${OUTSIDE_OPENING_MARGIN_PIXELS} px; sides: stored, mirrored`);
for (const pose of POSES) {
  set_bone_turns(tablet_document, [{ bone_id: EYEBALL_BONE_ID, yaw_turns: pose.yaw_turns, pitch_turns: pose.pitch_turns }]);
  const skin = skin_triangles(tablet_document);
  const balls = eyeball_balls(tablet_document);
  for (const { name, camera } of CAMERAS) {
    const boxed_skin = screen_boxed_triangles(skin, camera);
    for (const is_mirrored_side of [false, true]) {
      const loop = lid_loop(tablet_document, is_mirrored_side);
      const polygon = loop.map((point) => camera_world_to_screen(camera, point, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!);
      const cap = cap_triangles(loop);
      const iris = iris_samples(tablet_document, is_mirrored_side);
      const outline = eyeball_outline_samples(tablet_document, is_mirrored_side, camera);
      const iris_tally = tally_samples(iris, camera, polygon, cap, boxed_skin, balls);
      const outline_tally = tally_samples(outline, camera, polygon, cap, boxed_skin, balls);
      console.log(`${pose.name} ${name} ${is_mirrored_side ? "mirrored" : "stored"}: lid polygon crosses itself ${polygon_self_crossings(polygon)} times`);
      console.log(`  ${format_tally("iris", iris.length, iris_tally)}`);
      for (const detail of iris_tally.details) console.log(`    iris ${detail}`);
      console.log(`  ${format_tally("eyeball outline", outline.length, outline_tally)}`);
      for (const detail of outline_tally.details) console.log(`    outline ${detail}`);
    }
  }
}
