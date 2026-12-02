// Is the skin around the eye closed, apart from the eye opening itself?
// (plan-head-eye-holes-and-cornea.md step 6, hole A by the inner eye corner (vertex 111),
// hole B below the lower lid (stroke 118).)
// Two independent checks, on the stored side (the mirrored side is its mirror picture):
// 1. By the patches' strokes: every stroke piece a patch's sides run along, per stroke and
//    t range, and how many patches use it. Near the eye a piece used by one patch is an
//    edge of the skin; only the lid strokes 117 and 118 may be such edges.
// 2. By the fill grids: every point on the border of each patch's grid (and half way
//    between grid points), and its distance to the nearest border segment of any other
//    patch grid (stored and mirrored). A point with no other border within
//    WELD_TOLERANCE is a free edge of the skin. Near the eye it must lie on 117 or 118.
//    For the points that do have a neighbor, the largest distance is the widest sliver.
// Usage (from tablet/): npx tsx tmp/check_eye_skin_topology.ts [document name]
import { readFileSync } from "node:fs";
import { OrbitCamera, camera_world_to_screen } from "../src/camera";
import { EYEBALL_BONE_ID, Patch, TabletDocument, bezier_point, empty_document, enforce_midline, patch_has_mirrored_picture, patch_is_on_bone, patch_layer, set_bone_turns, stroke_by_id, stroke_drawn_control_points_of_side, vertex_position } from "../src/document";
import { V3, v3_add, v3_dot, v3_length, v3_scale, v3_sub } from "../src/math";
import { SurfaceGrid, cached_mirrored_grid, cached_patch_geometry, create_patch_geometry_cache, resolve_patch_fill, update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state } from "../src/persistence";

const document_name = process.argv[2] ?? "head-corrected";
const UPPER_LID_STROKE_ID = 117;
const LOWER_LID_STROKE_ID = 118;
const INNER_EYE_CORNER_VERTEX_ID = 111;
const OUTER_EYE_CORNER_VERTEX_ID = 112;
// Strokes and grid points within this distance of the eyeball's centre count as "near the eye".
const NEAR_EYE_RADIUS = 0.025;
// Two grid borders closer than this are one seam (a hundredth of a millimeter).
const WELD_TOLERANCE = 0.00001;
// A free grid border point this close to a lid stroke lies on the eye opening. Wider than
// WELD_TOLERANCE: the half-way points between grid points lie on the grid's straight chord
// of the curved lid, up to 0.03 mm off it (the "lid strokes against the nearest patch
// border" lines print that sag).
const ON_LID_TOLERANCE = 0.00005;
const LID_SAMPLES = 400;
// The front camera of the checks, to give sizes in pixels too.
const FRONT_CAMERA: OrbitCamera = { pivot: { x: 0, y: -0.03, z: 0.06 }, yaw: 0, pitch: 0, distance: 0.2 };
const VIEWPORT_WIDTH = 1200;
const VIEWPORT_HEIGHT = 800;

type PatchBorder = { label: string; points: V3[][] }; // four border polylines of one grid
type StrokePiece = { patch_id: number; t_from: number; t_to: number };

function load_document(name: string): TabletDocument {
  const tablet_document = empty_document();
  const camera: OrbitCamera = { pivot: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 0.8 };
  if (!apply_document_state(readFileSync(`documents/${name}.json`, "utf8"), tablet_document, camera)) throw new Error(`cannot load ${name}`);
  enforce_midline(tablet_document);
  update_pinned_vertex_positions(tablet_document);
  return tablet_document;
}

// The skin: patches on the lid strokes' layer and not on the eyeball bone. The "skull"
// layer's patches lie 4 to 7 mm under the skin; their eye socket rim (strokes 0, 2, 5, 21
// between vertices 9, 15, 16, 21) is an edge of the skull, not of the skin.
function is_lid_layer_skin(patch: Patch, tablet_document: TabletDocument): boolean {
  if (patch_is_on_bone(patch, tablet_document, EYEBALL_BONE_ID)) return false;
  return patch_layer(patch, tablet_document) === stroke_by_id(tablet_document, UPPER_LID_STROKE_ID).layer;
}

function eyeball_center(tablet_document: TabletDocument): V3 {
  const eyeball = tablet_document.spheres.find((sphere) => sphere.name === "eyeball") ?? tablet_document.spheres[0];
  return vertex_position(tablet_document, eyeball.center_vertex);
}

function millimeters(length: number): string {
  return (length * 1000).toFixed(4);
}

// Pixels per meter at `point` in the front camera, measured along x.
function front_pixels_per_meter(point: V3): number {
  const a = camera_world_to_screen(FRONT_CAMERA, point, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!;
  const b = camera_world_to_screen(FRONT_CAMERA, v3_add(point, { x: 0.001, y: 0, z: 0 }), VIEWPORT_WIDTH, VIEWPORT_HEIGHT)!;
  return Math.hypot(b.x - a.x, b.y - a.y) / 0.001;
}

// Check 1.
function report_stroke_pieces(tablet_document: TabletDocument, center: V3): void {
  console.log("== Check 1: stroke pieces bounding the patches near the eye ==");
  const pieces_by_stroke = new Map<number, StrokePiece[]>();
  const unfilled: number[] = [];
  for (const patch of tablet_document.patches) {
    if (!is_lid_layer_skin(patch, tablet_document)) continue;
    const fill = resolve_patch_fill(patch, tablet_document);
    if (fill === null) {
      unfilled.push(patch.id);
      continue;
    }
    const sides = fill.kind === "loft" ? [fill.side_a, fill.side_b] : fill.sides;
    for (const side of sides) {
      for (const oriented of side) {
        const piece = { patch_id: patch.id, t_from: Math.min(oriented.start.t, oriented.end.t), t_to: Math.max(oriented.start.t, oriented.end.t) };
        if (piece.t_to - piece.t_from < 1e-9) continue;
        const list = pieces_by_stroke.get(oriented.stroke.id) ?? [];
        list.push(piece);
        pieces_by_stroke.set(oriented.stroke.id, list);
      }
    }
  }
  console.log(`patches without a fill (drawn as nothing): ${unfilled.join(", ") || "none"}`);
  for (const patch_id of unfilled) {
    const patch = tablet_document.patches.find((candidate) => candidate.id === patch_id)!;
    const nearest = Math.min(...patch.strokes.map((stroke_id) => {
      const stroke = stroke_by_id(tablet_document, stroke_id);
      return Math.min(v3_length(v3_sub(vertex_position(tablet_document, stroke.p0_vertex), center)), v3_length(v3_sub(vertex_position(tablet_document, stroke.p3_vertex), center)));
    }));
    console.log(`  patch ${patch_id}: strokes ${patch.strokes.join(", ")}, nearest end vertex ${millimeters(nearest)} mm from the eyeball centre`);
  }
  const edge_lines: string[] = [];
  for (const [stroke_id, pieces] of [...pieces_by_stroke.entries()].sort((a, b) => a[0] - b[0])) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    const points = stroke_drawn_control_points_of_side(stroke, tablet_document, false);
    let nearest = Infinity;
    for (let k = 0; k <= 20; k++) nearest = Math.min(nearest, v3_length(v3_sub(bezier_point(points, k / 20), center)));
    if (nearest > NEAR_EYE_RADIUS) continue;
    const breaks = new Set<number>([0, 1]);
    for (const piece of pieces) {
      breaks.add(piece.t_from);
      breaks.add(piece.t_to);
    }
    const sorted_breaks = [...breaks].sort((a, b) => a - b);
    const spans: string[] = [];
    for (let i = 0; i + 1 < sorted_breaks.length; i++) {
      const middle = (sorted_breaks[i] + sorted_breaks[i + 1]) / 2;
      const users = pieces.filter((piece) => piece.t_from <= middle && middle <= piece.t_to).map((piece) => piece.patch_id);
      spans.push(`t ${sorted_breaks[i].toFixed(3)}..${sorted_breaks[i + 1].toFixed(3)}: ${users.length === 0 ? "no patch" : "patches " + users.join(", ")}`);
      if (users.length === 1) edge_lines.push(`stroke ${stroke_id} (${stroke.p0_vertex}->${stroke.p3_vertex}) t ${sorted_breaks[i].toFixed(3)}..${sorted_breaks[i + 1].toFixed(3)}: only patch ${users[0]}`);
    }
    console.log(`stroke ${stroke_id} (${stroke.p0_vertex}->${stroke.p3_vertex}), ${millimeters(nearest)} mm from the eyeball centre: ${spans.join("; ")}`);
  }
  console.log("\nskin edges near the eye (a stroke piece used by exactly one patch):");
  for (const line of edge_lines) console.log(`  ${line}`);
  const stray = edge_lines.filter((line) => !line.startsWith(`stroke ${UPPER_LID_STROKE_ID} `) && !line.startsWith(`stroke ${LOWER_LID_STROKE_ID} `));
  console.log(`edges other than the lid strokes ${UPPER_LID_STROKE_ID} and ${LOWER_LID_STROKE_ID}: ${stray.length === 0 ? "none" : stray.length}`);
}

function grid_borders(grid: SurfaceGrid): V3[][] {
  const bottom: V3[] = [], top: V3[] = [], left: V3[] = [], right: V3[] = [];
  for (let column = 0; column <= grid.columns; column++) {
    bottom.push(grid.positions[column][0]);
    top.push(grid.positions[column][grid.rows]);
  }
  for (let row = 0; row <= grid.rows; row++) {
    left.push(grid.positions[0][row]);
    right.push(grid.positions[grid.columns][row]);
  }
  return [bottom, right, top, left];
}

function distance_to_segment(point: V3, a: V3, b: V3): number {
  const along = v3_sub(b, a);
  const length_squared = v3_dot(along, along);
  let t = 0;
  if (length_squared > 0) t = Math.max(0, Math.min(1, v3_dot(v3_sub(point, a), along) / length_squared));
  return v3_length(v3_sub(point, v3_add(a, v3_scale(along, t))));
}

function distance_to_polyline(point: V3, polyline: V3[]): number {
  let nearest = Infinity;
  for (let i = 0; i + 1 < polyline.length; i++) nearest = Math.min(nearest, distance_to_segment(point, polyline[i], polyline[i + 1]));
  return nearest;
}

function lid_polyline(tablet_document: TabletDocument, stroke_id: number): V3[] {
  const points = stroke_drawn_control_points_of_side(stroke_by_id(tablet_document, stroke_id), tablet_document, false);
  const polyline: V3[] = [];
  for (let k = 0; k <= LID_SAMPLES; k++) polyline.push(bezier_point(points, k / LID_SAMPLES));
  return polyline;
}

// Check 2.
function report_grid_seams(tablet_document: TabletDocument, center: V3, pose_name: string): void {
  const cache = create_patch_geometry_cache();
  const borders: PatchBorder[] = [];
  for (const patch of tablet_document.patches) {
    if (!is_lid_layer_skin(patch, tablet_document)) continue;
    const geometry = cached_patch_geometry(cache, patch, tablet_document);
    if (geometry === null) continue;
    borders.push({ label: `P${patch.id}`, points: grid_borders(geometry.grid) });
    if (patch_has_mirrored_picture(patch, tablet_document)) borders.push({ label: `P${patch.id}m`, points: grid_borders(cached_mirrored_grid(geometry)) });
  }
  const upper_lid = lid_polyline(tablet_document, UPPER_LID_STROKE_ID);
  const lower_lid = lid_polyline(tablet_document, LOWER_LID_STROKE_ID);
  const pixels_per_meter = front_pixels_per_meter(center);
  let border_point_count = 0;
  let on_lid_count = 0;
  const free_points: string[] = [];
  let widest_seam = 0;
  let widest_seam_where = "";
  let widest_weld = 0;
  const widest_seam_by_patch_pair = new Map<string, number>();
  for (const border of borders) {
    if (border.label.endsWith("m")) continue; // stored side only; the mirror has the same seams
    for (let side_index = 0; side_index < 4; side_index++) {
      const polyline = border.points[side_index];
      for (let i = 0; i < polyline.length; i++) {
        const candidates = [polyline[i]];
        if (i + 1 < polyline.length) candidates.push(v3_scale(v3_add(polyline[i], polyline[i + 1]), 0.5));
        for (const point of candidates) {
          if (v3_length(v3_sub(point, center)) > NEAR_EYE_RADIUS) continue;
          border_point_count++;
          let nearest = Infinity;
          let nearest_label = "";
          for (const other of borders) {
            if (other.label === border.label) continue;
            for (const other_polyline of other.points) {
              const distance = distance_to_polyline(point, other_polyline);
              if (distance < nearest) {
                nearest = distance;
                nearest_label = other.label;
              }
            }
          }
          if (nearest <= WELD_TOLERANCE) {
            widest_weld = Math.max(widest_weld, nearest);
            continue;
          }
          const lid_distance = Math.min(distance_to_polyline(point, upper_lid), distance_to_polyline(point, lower_lid));
          if (lid_distance <= ON_LID_TOLERANCE) {
            on_lid_count++;
            continue;
          }
          free_points.push(`${border.label} border ${["v=0", "u=1", "v=1", "u=0"][side_index]} #${i}${candidates.length > 1 && point !== candidates[0] ? "+" : ""}: nearest other border ${nearest_label} at ${millimeters(nearest)} mm (${(nearest * pixels_per_meter).toFixed(3)} px front), lid at ${millimeters(lid_distance)} mm`);
          if (nearest < 0.001) {
            const pair = `${border.label}/${nearest_label}`;
            widest_seam_by_patch_pair.set(pair, Math.max(widest_seam_by_patch_pair.get(pair) ?? 0, nearest));
            if (nearest > widest_seam) {
              widest_seam = nearest;
              widest_seam_where = pair;
            }
          }
        }
      }
    }
  }
  console.log(`\n== Check 2 (${pose_name}): grid borders within ${NEAR_EYE_RADIUS * 1000} mm of the eyeball centre ==`);
  console.log(`border points: ${border_point_count}; on another patch's border within ${millimeters(WELD_TOLERANCE)} mm: ${border_point_count - on_lid_count - free_points.length}; on the lid strokes (the opening): ${on_lid_count}; neither: ${free_points.length}`);
  console.log(`widest distance between two borders taken as one seam: ${millimeters(widest_weld)} mm (${(widest_weld * pixels_per_meter).toFixed(4)} px front)`);
  console.log(`front camera scale at the eyeball centre: ${(pixels_per_meter / 1000).toFixed(2)} px per mm`);
  if (free_points.length > 0) {
    console.log(`widest gap between two patch borders that nearly meet (under 1 mm): ${millimeters(widest_seam)} mm (${(widest_seam * pixels_per_meter).toFixed(3)} px front) at ${widest_seam_where}`);
    for (const [pair, width] of [...widest_seam_by_patch_pair.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${pair}: up to ${millimeters(width)} mm`);
    for (const line of free_points.slice(0, 40)) console.log(`  ${line}`);
    if (free_points.length > 40) console.log(`  ... ${free_points.length - 40} more`);
  }
}

// How far the lid curves lie from the patch borders along them: the sliver between
// patch 38's edge row (or any lid-side patch) and the lid curve itself.
function report_lid_to_border_distance(tablet_document: TabletDocument, center: V3): void {
  const cache = create_patch_geometry_cache();
  const pixels_per_meter = front_pixels_per_meter(center);
  console.log("\n== Lid strokes against the nearest patch border ==");
  for (const stroke_id of [UPPER_LID_STROKE_ID, LOWER_LID_STROKE_ID]) {
    const lid = lid_polyline(tablet_document, stroke_id);
    let farthest = 0;
    let farthest_t = 0;
    const nearest_patches = new Set<string>();
    for (let k = 0; k <= LID_SAMPLES; k += 4) {
      let nearest = Infinity;
      let nearest_label = "";
      for (const patch of tablet_document.patches) {
        if (!is_lid_layer_skin(patch, tablet_document)) continue;
        const geometry = cached_patch_geometry(cache, patch, tablet_document);
        if (geometry === null) continue;
        for (const polyline of grid_borders(geometry.grid)) {
          const distance = distance_to_polyline(lid[k], polyline);
          if (distance < nearest) {
            nearest = distance;
            nearest_label = `P${patch.id}`;
          }
        }
      }
      nearest_patches.add(nearest_label);
      if (nearest > farthest) {
        farthest = nearest;
        farthest_t = k / LID_SAMPLES;
      }
    }
    console.log(`stroke ${stroke_id}: along t 0..1 the nearest patch border is at most ${millimeters(farthest)} mm away (${(farthest * pixels_per_meter).toFixed(4)} px front, at t ${farthest_t.toFixed(3)}); patches along it: ${[...nearest_patches].join(", ")}`);
  }
  for (const vertex_id of [INNER_EYE_CORNER_VERTEX_ID, OUTER_EYE_CORNER_VERTEX_ID]) {
    console.log(`vertex ${vertex_id} at ${JSON.stringify(vertex_position(tablet_document, vertex_id))}, ${millimeters(v3_length(v3_sub(vertex_position(tablet_document, vertex_id), center)))} mm from the eyeball centre`);
  }
}

const tablet_document = load_document(document_name);
const center = eyeball_center(tablet_document);
console.log(`document ${document_name}, eyeball centre ${JSON.stringify(center)}\n`);
report_stroke_pieces(tablet_document, center);
report_lid_to_border_distance(tablet_document, center);
for (const [pose_name, yaw_turns, pitch_turns] of [["rest", 0, 0], ["yaw+0.13", 0.13, 0], ["yaw-0.13", -0.13, 0], ["pitch+0.13", 0, 0.13], ["pitch-0.13", 0, -0.13]] as [string, number, number][]) {
  set_bone_turns(tablet_document, [{ bone_id: EYEBALL_BONE_ID, yaw_turns, pitch_turns }]);
  report_grid_seams(tablet_document, center, pose_name);
}
