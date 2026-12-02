// Why the 2026-12-01 probes (facts-native-head-blink.md) found holes A and B in the skin
// around the eye, and the step-2 check (verify_eye_outline_visibility.ts) does not.
// The old probes built their occluder triangles with
//   for (i = 0; i + 1 < columns; i++) for (j = 0; j + 1 < rows; j++)
// and `columns` / `rows` of a SurfaceGrid are cell counts, so that loop drops the last
// column and the last row of cells of every patch. This script repeats both old
// measurements (iris samples outside the opening, and eyeball-sphere coverage) with the
// old loop and with the full grid, and for each sample only the old loop leaves open it
// prints the full-grid cell that covers it.
// Usage (from tablet/): npx tsx tmp/explain_old_eye_hole_measurement.ts [document name]
import { readFileSync } from "node:fs";
import { OrbitCamera, camera_eye, camera_pen_ray, camera_world_to_screen } from "../src/camera";
import { TabletDocument, empty_document, enforce_midline, set_bone_turns, stroke_by_id, stroke_control_points_of_side, vertex_position } from "../src/document";
import { V3, v3_cross, v3_dot, v3_length, v3_normalize, v3_scale, v3_sub } from "../src/math";
import { SurfaceGrid, cached_mirrored_grid, cached_patch_geometry, create_patch_geometry_cache, update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state } from "../src/persistence";

const document_name = process.argv[2] ?? "head-corrected";
const VIEWPORT_WIDTH = 1200;
const VIEWPORT_HEIGHT = 800;
const IRIS_STROKES = [269, 270, 271, 272];
const UPPER_LID_STROKE = 117;
const LOWER_LID_STROKE = 118;
// The old probes' cameras, converted to meters: "front" and "front-close".
const CAMERAS: { name: string; camera: OrbitCamera }[] = [
  { name: "front", camera: { pivot: { x: 0, y: -0.03, z: 0.06 }, yaw: 0, pitch: 0, distance: 0.2 } },
  { name: "front-close", camera: { pivot: { x: 0, y: -0.03, z: 0.06 }, yaw: 0, pitch: 0, distance: 0.1 } },
];
// iris_probe.ts counted an iris sample as uncovered when the first patch hit lay more
// than 0.05 old units (5 mm) behind it.
const UNCOVERED_BEHIND_MARGIN = 0.005;

type ScreenPoint = { x: number; y: number };
type CellTriangle = { a: V3; b: V3; c: V3; patch_label: string; column: number; row: number; columns: number; rows: number };
type Hit = { distance: number; triangle: CellTriangle };
type ControlPoints = { p0: V3; p1: V3; p2: V3; p3: V3 };

function load_document(name: string): TabletDocument {
  const tablet_document = empty_document();
  const camera: OrbitCamera = { pivot: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 0.8 };
  if (!apply_document_state(readFileSync(`documents/${name}.json`, "utf8"), tablet_document, camera)) throw new Error(`cannot load ${name}`);
  enforce_midline(tablet_document);
  update_pinned_vertex_positions(tablet_document);
  return tablet_document;
}

function mirrored_point(point: V3): V3 {
  return { x: -point.x, y: point.y, z: point.z };
}

function bezier_at(points: ControlPoints, t: number): V3 {
  const u = 1 - t;
  const weights = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  const corners = [points.p0, points.p1, points.p2, points.p3];
  let x = 0, y = 0, z = 0;
  for (let k = 0; k < 4; k++) {
    x += weights[k] * corners[k].x;
    y += weights[k] * corners[k].y;
    z += weights[k] * corners[k].z;
  }
  return { x, y, z };
}

function control_points_of_side(tablet_document: TabletDocument, stroke_id: number, mirrored: boolean): ControlPoints {
  const points = stroke_control_points_of_side(stroke_by_id(tablet_document, stroke_id), tablet_document, mirrored);
  if (!mirrored) return points;
  return { p0: mirrored_point(points.p0), p1: mirrored_point(points.p1), p2: mirrored_point(points.p2), p3: mirrored_point(points.p3) };
}

// `skip_last_row_and_column` reproduces the 2026-12-01 loop.
function append_cell_triangles(grid: SurfaceGrid, patch_label: string, skip_last_row_and_column: boolean, out: CellTriangle[]): void {
  const column_count = skip_last_row_and_column ? grid.columns - 1 : grid.columns;
  const row_count = skip_last_row_and_column ? grid.rows - 1 : grid.rows;
  for (let column = 0; column < column_count; column++) {
    for (let row = 0; row < row_count; row++) {
      const p00 = grid.positions[column][row];
      const p10 = grid.positions[column + 1][row];
      const p01 = grid.positions[column][row + 1];
      const p11 = grid.positions[column + 1][row + 1];
      const cell = { patch_label, column, row, columns: grid.columns, rows: grid.rows };
      out.push({ a: p00, b: p10, c: p11, ...cell }, { a: p00, b: p11, c: p01, ...cell });
    }
  }
}

function skin_triangles(tablet_document: TabletDocument, skip_last_row_and_column: boolean): CellTriangle[] {
  const cache = create_patch_geometry_cache();
  const triangles: CellTriangle[] = [];
  for (const patch of tablet_document.patches) {
    const geometry = cached_patch_geometry(cache, patch, tablet_document);
    if (geometry === null) continue;
    append_cell_triangles(geometry.grid, `P${patch.id}`, skip_last_row_and_column, triangles);
    if (tablet_document.is_mirrored_across_midline === true && patch.is_one_sided !== true) {
      append_cell_triangles(cached_mirrored_grid(geometry), `P${patch.id}m`, skip_last_row_and_column, triangles);
    }
  }
  return triangles;
}

function ray_triangle(origin: V3, direction: V3, triangle: CellTriangle): number | null {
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

function first_hit(origin: V3, direction: V3, triangles: CellTriangle[]): Hit | null {
  let best: Hit | null = null;
  for (const triangle of triangles) {
    const distance = ray_triangle(origin, direction, triangle);
    if (distance !== null && (best === null || distance < best.distance)) best = { distance, triangle };
  }
  return best;
}

function is_inside_polygon(point: ScreenPoint, polygon: ScreenPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function opening_polygon(tablet_document: TabletDocument, camera: OrbitCamera, mirrored: boolean, samples: number): ScreenPoint[] {
  const upper = control_points_of_side(tablet_document, UPPER_LID_STROKE, mirrored);
  const lower = control_points_of_side(tablet_document, LOWER_LID_STROKE, mirrored);
  const polygon: ScreenPoint[] = [];
  for (let i = 0; i <= samples; i++) polygon.push(camera_world_to_screen(camera, bezier_at(upper, i / samples), VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!);
  for (let i = samples; i >= 0; i--) polygon.push(camera_world_to_screen(camera, bezier_at(lower, i / samples), VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!);
  return polygon;
}

function describe_cell(triangle: CellTriangle): string {
  const edges: string[] = [];
  if (triangle.column === triangle.columns - 1) edges.push("last column");
  if (triangle.row === triangle.rows - 1) edges.push("last row");
  return `${triangle.patch_label} cell (${triangle.column}, ${triangle.row}) of ${triangle.columns}x${triangle.rows}${edges.length > 0 ? " = " + edges.join(" and ") : " = interior cell"}`;
}

function is_uncovered(hit: Hit | null, sample_distance: number): boolean {
  return hit === null || hit.distance > sample_distance + UNCOVERED_BEHIND_MARGIN;
}

// Part 1: iris_probe.ts item 1. Iris samples outside the opening on screen with no patch
// in front of them.
function report_iris_samples(tablet_document: TabletDocument): void {
  console.log("== Part 1: iris samples outside the opening with no patch in front (iris_probe.ts item 1) ==");
  for (const yaw_turns of [0, 0.13, -0.13]) {
    set_bone_turns(tablet_document, [{ bone_id: "eyeball", yaw_turns, pitch_turns: 0 }]);
    const old_triangles = skin_triangles(tablet_document, true);
    const full_triangles = skin_triangles(tablet_document, false);
    for (const { name, camera } of CAMERAS) {
      const eye = camera_eye(camera);
      for (const mirrored of [false, true]) {
        const polygon = opening_polygon(tablet_document, camera, mirrored, 40);
        let outside_count = 0;
        const old_uncovered: string[] = [];
        let full_uncovered_count = 0;
        for (const stroke_id of IRIS_STROKES) {
          const points = control_points_of_side(tablet_document, stroke_id, mirrored);
          for (let k = 0; k <= 16; k++) {
            const t = k / 16;
            const sample = bezier_at(points, t);
            const screen = camera_world_to_screen(camera, sample, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!;
            if (is_inside_polygon(screen, polygon)) continue;
            outside_count++;
            const direction = v3_normalize(v3_sub(sample, eye));
            const sample_distance = v3_length(v3_sub(sample, eye));
            const old_hit = first_hit(eye, direction, old_triangles);
            const full_hit = first_hit(eye, direction, full_triangles);
            if (is_uncovered(full_hit, sample_distance)) full_uncovered_count++;
            if (!is_uncovered(old_hit, sample_distance)) continue;
            const covered_by = is_uncovered(full_hit, sample_distance)
              ? "nothing (a real hole)"
              : `${describe_cell(full_hit!.triangle)}, ${((sample_distance - full_hit!.distance) * 1000).toFixed(2)} mm in front of the iris`;
            old_uncovered.push(`    iris ${stroke_id} t=${t.toFixed(3)} screen (${screen.x.toFixed(1)}, ${screen.y.toFixed(1)}): full grid hits ${covered_by}`);
          }
        }
        console.log(`yaw ${yaw_turns} camera ${name} side ${mirrored ? "mirrored" : "stored"}: ${outside_count} of 68 outside the opening; no patch in front: old loop ${old_uncovered.length}, full grid ${full_uncovered_count}`);
        for (const line of old_uncovered) console.log(line);
      }
    }
  }
  set_bone_turns(tablet_document, [{ bone_id: "eyeball", yaw_turns: 0, pitch_turns: 0 }]);
}

// Part 2: hole_probe.ts. Screen samples (1.5 px apart) over the stored-side eyeball sphere
// and outside the opening, at rest, front camera: is the sphere's front the first surface?
function report_sphere_coverage(tablet_document: TabletDocument): void {
  console.log("\n== Part 2: eyeball sphere seen outside the opening, rest, front camera (hole_probe.ts) ==");
  const camera = CAMERAS[0].camera;
  const eyeball = tablet_document.spheres.find((sphere) => sphere.name === "eyeball") ?? tablet_document.spheres[0];
  const center = vertex_position(tablet_document, eyeball.center_vertex);
  const center_on_screen = camera_world_to_screen(camera, center, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!;
  const polygon = opening_polygon(tablet_document, camera, false, 60);
  for (const skip_last_row_and_column of [true, false]) {
    const triangles = skin_triangles(tablet_document, skip_last_row_and_column);
    let sample_count = 0;
    const uncovered_cells = new Map<string, number>();
    let uncovered_count = 0;
    let rescued_by_edge_cells = 0;
    const full_triangles = skip_last_row_and_column ? skin_triangles(tablet_document, false) : triangles;
    for (let y = center_on_screen.y - 70; y <= center_on_screen.y + 70; y += 1.5) {
      for (let x = center_on_screen.x - 70; x <= center_on_screen.x + 70; x += 1.5) {
        if (is_inside_polygon({ x, y }, polygon)) continue;
        const ray = camera_pen_ray(camera, { x, y }, VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
        const direction = v3_normalize(ray.direction);
        const to_origin = v3_sub(ray.origin, center);
        const b = v3_dot(to_origin, direction);
        const discriminant = b * b - (v3_dot(to_origin, to_origin) - eyeball.radius ** 2);
        if (discriminant < 0) continue;
        const sphere_distance = -b - Math.sqrt(discriminant);
        sample_count++;
        const hit = first_hit(ray.origin, direction, triangles);
        if (hit !== null && hit.distance <= sphere_distance) continue;
        uncovered_count++;
        if (skip_last_row_and_column) {
          const full_hit = first_hit(ray.origin, direction, full_triangles);
          if (full_hit !== null && full_hit.distance <= sphere_distance) {
            rescued_by_edge_cells++;
            const key = describe_cell(full_hit.triangle).replace(/cell \(\d+, \d+\) of \d+x\d+ = /, "");
            uncovered_cells.set(key, (uncovered_cells.get(key) ?? 0) + 1);
          }
        }
      }
    }
    console.log(`${skip_last_row_and_column ? "old loop" : "full grid"}: ${sample_count} samples over the sphere outside the opening, sphere is the first surface at ${uncovered_count}`);
    if (skip_last_row_and_column) {
      console.log(`  of those, covered in the full grid: ${rescued_by_edge_cells}; by patch and cell kind:`);
      for (const [key, count] of [...uncovered_cells.entries()].sort((a, b) => b[1] - a[1])) console.log(`    ${key}: ${count}`);
    }
  }
}

const tablet_document = load_document(document_name);
const missing = tablet_document.patches.filter((patch) => cached_patch_geometry(create_patch_geometry_cache(), patch, tablet_document) === null).map((patch) => patch.id);
console.log(`document ${document_name}: ${tablet_document.patches.length} patches, without geometry: ${missing.join(", ") || "none"}\n`);
report_iris_samples(tablet_document);
report_sphere_coverage(tablet_document);
void v3_scale;
