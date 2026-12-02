// Sphere primitives (Sphere in document.ts): a centre vertex and a radius. A sphere is
// drawn as one more surface grid, like a patch's fill; it has no strokes and no patch,
// so it is not picked, pinned to or drawn on. Every sphere also draws its outline, the
// circle where the view rays graze it (sphere_outline_points), as a line on its bone
// (plan-head-eye-holes-and-cornea.md step 1). A transparent sphere (Sphere.transparent)
// draws only its outline: no grid, so it hides nothing.
import { OrbitCamera, camera_basis, camera_eye } from "./camera";
import {
  DEFAULT_STROKE_WIDTHS, EYEBALL_BONE_ID, Sphere, TabletDocument, mirrored_across_midline, sphere_is_on_bone, vertex_by_id, vertex_is_on_midline,
  vertex_world_position_of_side,
} from "./document";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_normalize, v3_scale, v3_sub } from "./math";
import { SurfaceGrid, mirrored_surface_grid } from "./patch";
import { BOTH_ENDS_CAPPED, FULL_OUTLINE_PULL, NO_OUTLINE_PULL, WHOLE_TAPER_WINDOW, append_sampled_ribbon } from "./ribbon";
import { Rgb, VertexSink } from "./vertex_sink";

export const SPHERE_COLOR: Rgb = { r: 0.95, g: 0.95, b: 0.95 };

const SPHERE_COLUMNS = 24; // around the front-back axis
const SPHERE_ROWS = 12; // from the front pole to the back pole
// Straight pieces of a sphere's outline circle.
const SPHERE_OUTLINE_SAMPLES = 72;

// The poles are on the front-back (z) axis: an eye is looked at from the front, where a
// pole's thin triangles sit in the middle of the ball, not on its edge.
export function sphere_surface_grid(sphere: Sphere, tablet_document: TabletDocument): SurfaceGrid {
  const center = vertex_world_position_of_side(tablet_document, vertex_by_id(tablet_document, sphere.center_vertex), /* is_mirrored_side */ false);
  return sphere_surface_grid_at(center, sphere.radius);
}

function sphere_surface_grid_at(center: V3, radius: number): SurfaceGrid {
  const positions = [];
  for (let i = 0; i <= SPHERE_COLUMNS; i++) {
    // The last column is the first again, exactly, so the seam is closed.
    const around = ((i % SPHERE_COLUMNS) / SPHERE_COLUMNS) * Math.PI * 2;
    const column = [];
    for (let j = 0; j <= SPHERE_ROWS; j++) {
      const from_front = (j / SPHERE_ROWS) * Math.PI;
      const ring_radius = radius * Math.sin(from_front);
      column.push(v3(
        center.x + ring_radius * Math.cos(around),
        center.y + ring_radius * Math.sin(around),
        center.z + radius * Math.cos(from_front),
      ));
    }
    positions.push(column);
  }
  return { columns: SPHERE_COLUMNS, rows: SPHERE_ROWS, positions };
}

// Where a sphere is drawn, one entry per side it is drawn on: the stored side, and the
// mirrored side when the other side of the head is drawn (`mirrored_side_drawn`) and its
// centre is not on the midline.
// NOTE: the mirrored side's centre is found with the mirrored side's bone turns
// (vertex_world_position_of_side), then mirrored across x = 0, as a stroke's points are
// (stroke_control_points_of_side). A sphere whose centre is off its bone's origin (the
// cornea on the eyeball bone) then turns the same way as the strokes on its bone on both
// sides; mirroring the stored side's sphere would turn it the other way there.
export type SphereSide = { center: V3; is_mirrored_side: boolean };

export function sphere_drawn_sides(sphere: Sphere, tablet_document: TabletDocument, mirrored_side_drawn: boolean): SphereSide[] {
  const center_vertex = vertex_by_id(tablet_document, sphere.center_vertex);
  const stored_side: SphereSide = { center: vertex_world_position_of_side(tablet_document, center_vertex, /* is_mirrored_side */ false), is_mirrored_side: false };
  if (!mirrored_side_drawn) return [stored_side];
  if (vertex_is_on_midline(tablet_document, sphere.center_vertex)) return [stored_side];
  const mirrored_center = mirrored_across_midline(vertex_world_position_of_side(tablet_document, center_vertex, /* is_mirrored_side */ true));
  return [stored_side, { center: mirrored_center, is_mirrored_side: true }];
}

// The grids a sphere is drawn as: itself, and its mirror image when the other side of
// the head is drawn (`mirrored_side_drawn`) and its centre is not on the midline. None
// for a transparent sphere: it has no fill, so it hides nothing and is not picked.
export function sphere_drawn_grids(sphere: Sphere, tablet_document: TabletDocument, mirrored_side_drawn: boolean): SurfaceGrid[] {
  const grids: SurfaceGrid[] = [];
  if (sphere.transparent === true) return grids;
  for (const side of sphere_drawn_sides(sphere, tablet_document, mirrored_side_drawn)) {
    if (!side.is_mirrored_side) {
      grids.push(sphere_surface_grid_at(side.center, sphere.radius));
      continue;
    }
    // Built around the unmirrored centre and mirrored as a whole, so its triangles keep the
    // winding mirrored_surface_grid gives every mirrored fill.
    const unmirrored_grid = sphere_surface_grid_at(mirrored_across_midline(side.center), sphere.radius);
    grids.push(mirrored_surface_grid(unmirrored_grid));
  }
  return grids;
}

// The sphere's outline for `camera`: the circle where the view rays graze it, as
// SPHERE_OUTLINE_SAMPLES + 1 points with the last the first again, so a ribbon through them
// is closed. For a perspective camera the rays fan out from the eye and the circle is where
// the eye's tangent cone touches the sphere, a little nearer the eye than the centre and a
// little smaller than the sphere; for an orthographic one the rays all run along the
// forward and it is the great circle across them. Null when the eye is inside the sphere.
export function sphere_outline_points(center: V3, radius: number, camera: OrbitCamera): V3[] | null {
  const basis = camera_basis(camera);
  let toward_eye = v3_scale(basis.forward, -1);
  let circle_center = center;
  let circle_radius = radius;
  if (camera.is_orthographic !== true) {
    const to_eye = v3_sub(camera_eye(camera), center);
    const eye_distance = v3_length(to_eye);
    if (eye_distance <= radius) return null;
    toward_eye = v3_scale(to_eye, 1 / eye_distance);
    circle_center = v3_add(center, v3_scale(toward_eye, (radius * radius) / eye_distance));
    circle_radius = radius * Math.sqrt(1 - (radius / eye_distance) ** 2);
  }
  // Two directions across the view ray to the centre: the camera's right made square to it,
  // and the third one square to both.
  const across = v3_normalize(v3_sub(basis.right, v3_scale(toward_eye, v3_dot(basis.right, toward_eye))));
  const across_too = v3_normalize(v3_cross(toward_eye, across));
  const points: V3[] = [];
  for (let i = 0; i <= SPHERE_OUTLINE_SAMPLES; i++) {
    // The last point is the first again, exactly.
    const angle = ((i % SPHERE_OUTLINE_SAMPLES) / SPHERE_OUTLINE_SAMPLES) * 2 * Math.PI;
    const offset = v3_add(v3_scale(across, circle_radius * Math.cos(angle)), v3_scale(across_too, circle_radius * Math.sin(angle)));
    points.push(v3_add(circle_center, offset));
  }
  return points;
}

// Where the outline ribbons go: `line_sink` for a sphere on any bone but the eyeball's;
// for a sphere on the eyeball bone the two eyeball sinks (render.ts draw_eyeball_lines),
// the drawn ribbon and the same ribbon at its own depth, as for the iris strokes.
export type SphereOutlineSinks = { line_sink: VertexSink; eyeball_line_sink: VertexSink; eyeball_unpulled_line_sink: VertexSink };

// The sphere's outline on every side it is drawn on (sphere_drawn_sides), for `camera`: a
// line of the default width (DEFAULT_STROKE_WIDTHS) in `color`.
// NOTE: the outline lies on the sphere's own silhouette, where its surface turns away from
// the eye, so the inner half of the band lies over the sphere and its pushed fill
// (line_depth.ts) rises up to about 1.8 mm in front of it there (the eyeball, r = 13.2 mm).
// It is pulled like a contour chain, which lies on a patch's silhouette the same way
// (FULL_OUTLINE_PULL, 6 mm at the default width), so its own sphere does not hide half of it.
// NOTE: a transparent sphere has no fill of its own to rise over the line, so its outline
// is not pulled (NO_OUTLINE_PULL): a 6 mm pull would carry the cornea's outline through
// the eyeball it stands on, and the eyeball is what hides the part of the cornea's
// outline that crosses in front of the iris from the front.
export function append_sphere_outline_ribbons(
  sphere: Sphere, tablet_document: TabletDocument, camera: OrbitCamera, color: Rgb, mirrored_side_drawn: boolean, sinks: SphereOutlineSinks,
): void {
  const is_on_eyeball_bone = sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID);
  let outline_pull = FULL_OUTLINE_PULL;
  if (sphere.transparent === true) outline_pull = NO_OUTLINE_PULL;
  for (const side of sphere_drawn_sides(sphere, tablet_document, mirrored_side_drawn)) {
    const points = sphere_outline_points(side.center, sphere.radius, camera);
    if (points === null) continue;
    if (!is_on_eyeball_bone) {
      append_sampled_ribbon(points, DEFAULT_STROKE_WIDTHS, camera, color, sinks.line_sink, null, BOTH_ENDS_CAPPED, null, WHOLE_TAPER_WINDOW, outline_pull);
      continue;
    }
    append_sampled_ribbon(points, DEFAULT_STROKE_WIDTHS, camera, color, sinks.eyeball_line_sink, null, BOTH_ENDS_CAPPED, null, WHOLE_TAPER_WINDOW, outline_pull);
    append_sampled_ribbon(points, DEFAULT_STROKE_WIDTHS, camera, color, sinks.eyeball_unpulled_line_sink, null, BOTH_ENDS_CAPPED, null, WHOLE_TAPER_WINDOW, NO_OUTLINE_PULL, /* has_depth_pull */ false);
  }
}
