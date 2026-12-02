// Sphere primitives (Sphere in document.ts): a centre vertex and a radius. A sphere is
// drawn as one more surface grid, like a patch's fill; it has no strokes and no patch,
// so it is not picked, pinned to or drawn on. Every sphere also draws its outline, the
// circle where the view rays graze it (sphere_outline_points), as a line on its bone
// (plan-head-eye-holes-and-cornea.md step 1). A transparent sphere (Sphere.transparent)
// draws only its outline: no grid, so it hides nothing.
import { OrbitCamera, camera_basis, camera_eye } from "./camera";
import {
  DEFAULT_STROKE_WIDTHS, EYEBALL_BONE_ID, Sphere, TabletDocument, bone_by_id, mirrored_across_midline, sphere_is_on_bone, vertex_by_id, vertex_is_on_midline,
  vertex_world_position_of_side, world_from_bone,
} from "./document";
import { Mat4, V3, mat4_invert, mat4_transform_direction, mat4_transform_point, v3, v3_add, v3_cross, v3_dot, v3_length, v3_normalize, v3_scale, v3_sub } from "./math";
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

// The socket bowl (plan-eye-inner-corner-caruncle.md): behind each opaque sphere on the
// eyeball bone the renderer draws the back of a larger sphere with the same centre, a fill
// only (no outline), so a view ray that goes in through the eye opening and misses the
// eyeball ends on it instead of going on through the head to the far eye. It is no
// document data: it is derived from the eyeball sphere each frame.
// NOTE: the numbers were measured on head-corrected (2026-12-02) by casting rays from the
// eyeball centre (r = 13.2 mm) against the skin layer's patch fills, the ones the picture
// draws (tmp/eye_inner_corner/bowl/, fit_edges.mjs):
// - seen from the centre, around a middle 40 degrees toward the ear and 2.5 degrees down
//   from straight ahead, each direction is first the opening (no skin: the ray leaves the
//   head through the lids), then the lids and the skin right around them (nearer than the
//   bowl's radius), then a band 16 to 40 degrees wide of brow, cheek and nose skin farther
//   than the radius, then the inside of the head (nothing drawn but the flat skin patch
//   10 mm behind the centre, which hides the bowl's back from the front);
// - so the bowl starts, in each direction around the middle, at or just inside the start of
//   that band (SOCKET_BOWL_EDGE_DEGREES), so a ray that goes in through the opening and
//   misses the eyeball cannot get past the edge into the head (a round cut, 74.5 degrees
//   all round, overshot by up to 35 degrees and let a ray in the side view leave below the
//   inner eye corner and end on the far cheek);
// - the edge is 41 to 54 degrees from the middle all round except toward the nose (130 to
//   210 degrees around), where the opening reaches farther along the inner eye corner (the
//   fit put the edge at 64 to 83 degrees there); the edge is held at 62 to 64 instead, as rays into the corner from the side leave
//   the sphere 65.6 degrees out (the reproduce view);
// - the bowl is drawn only where it is seen from inside (its triangles face in; render.ts
//   set_inside_only_surface_ranges): toward the nose the edge is then out in the open, and
//   a ray from the front can meet the bowl's outside before the eyeball (71 degrees out,
//   0.7 mm in front of it); seen from inside, the bowl is met only where a ray leaves the
//   sphere, always past the eyeball, which is inside it;
// - the radius, 1.42 x 13.2 = 18.8 mm, is 5.5 mm outside the eyeball, so the bowl shows
//   behind the eyeball, where the strip between the inner eye corner and the eyeball used
//   to look through the head to the far eye.
const SOCKET_BOWL_RADIUS_PER_EYEBALL_RADIUS = 1.42;
// The middle of the opening cut out of the bowl, turned from the skull's forward (+z)
// toward the ear (the side of the midline the eye is on) and then down.
const SOCKET_BOWL_OPENING_TOWARD_EAR_DEGREES = 40;
const SOCKET_BOWL_OPENING_DOWN_DEGREES = 2.5;
// Where the bowl starts, as the angle from the opening's middle seen from the centre, every
// 10 degrees around the middle starting toward the ear and going up (90: up, 180: toward the
// nose, 270: down). One grid column each.
const SOCKET_BOWL_EDGE_DEGREES = [
  54.4, 53.7, 50.1, 46.5, 44.3, 42.4, 41.7, 41.6, 41.6, 42.9, 44.8, 48.2, // ear to up to nose
  53.0, 62.1, 64.0, 63.6, 64.0, 64.0, 64.0, 64.0, 62.4, 58.2, 56.0, 54.0, // nose, then down
  51.7, 48.7, 46.4, 45.6, 45.5, 45.9, 46.9, 48.9, 50.3, 52.5, 54.3, 54.3, // down to ear
];
const SOCKET_BOWL_ROWS = 12; // from the edge to the back pole

// Whether the sphere has a socket bowl: an opaque sphere on the eyeball bone (the eyeball,
// not the transparent cornea).
export function sphere_has_socket_bowl(sphere: Sphere, tablet_document: TabletDocument): boolean {
  return sphere.transparent !== true && sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID);
}

// The grids the sphere's socket bowl is drawn as, one per side it is drawn on, in the order
// of sphere_drawn_sides; none for a sphere without a bowl (sphere_has_socket_bowl).
// NOTE: the bowl is fixed to the skull, the eyeball bone's parent: its cap faces the same
// way whatever the eye sliders turn the eyeball bone to. Its centre is the eyeball's drawn
// centre, which the turn does not move while the centre vertex is at the bone's origin
// (head-corrected: 1e-9 m off), as the eyeball bone sits at the centre of the eyeball.
export function socket_bowl_drawn_grids(sphere: Sphere, tablet_document: TabletDocument, mirrored_side_drawn: boolean): SurfaceGrid[] {
  const grids: SurfaceGrid[] = [];
  if (!sphere_has_socket_bowl(sphere, tablet_document)) return grids;
  const radius = sphere.radius * SOCKET_BOWL_RADIUS_PER_EYEBALL_RADIUS;
  const eyeball_bone = bone_by_id(tablet_document, vertex_by_id(tablet_document, sphere.center_vertex).bone_id);
  const world_from_skull = eyeball_bone.parent_id === "" ? null : world_from_bone(tablet_document, eyeball_bone.parent_id);
  for (const side of sphere_drawn_sides(sphere, tablet_document, mirrored_side_drawn)) {
    if (!side.is_mirrored_side) {
      const ear_sign = socket_bowl_ear_sign(side.center, world_from_skull);
      grids.push(socket_bowl_grid_at(side.center, radius, socket_bowl_opening_direction(ear_sign, world_from_skull), ear_sign));
      continue;
    }
    // As sphere_drawn_grids: built on the stored side and mirrored as a whole. Mirroring turns
    // the triangles to face out; the columns are read backwards to face them in again.
    const unmirrored_center = mirrored_across_midline(side.center);
    const ear_sign = socket_bowl_ear_sign(unmirrored_center, world_from_skull);
    const unmirrored_grid = socket_bowl_grid_at(unmirrored_center, radius, socket_bowl_opening_direction(ear_sign, world_from_skull), ear_sign);
    const mirrored_grid = mirrored_surface_grid(unmirrored_grid);
    grids.push({ columns: mirrored_grid.columns, rows: mirrored_grid.rows, positions: [...mirrored_grid.positions].reverse() });
  }
  return grids;
}

// The sign of the skull's x toward the ear for an eye centred at `center`: the side of the
// skull's midline the eye is on.
function socket_bowl_ear_sign(center: V3, world_from_skull: Mat4 | null): number {
  const skull_center = world_from_skull === null ? center : mat4_transform_point(mat4_invert(world_from_skull), center);
  return skull_center.x < 0 ? -1 : 1;
}

// The middle of the bowl's cut-out opening, in world space, for an eye whose ear is on the
// skull's `ear_sign` side: the skull's forward turned toward the ear, then down.
function socket_bowl_opening_direction(ear_sign: number, world_from_skull: Mat4 | null): V3 {
  const toward_ear = (SOCKET_BOWL_OPENING_TOWARD_EAR_DEGREES * Math.PI) / 180;
  const down = (SOCKET_BOWL_OPENING_DOWN_DEGREES * Math.PI) / 180;
  const in_skull = v3(ear_sign * Math.cos(down) * Math.sin(toward_ear), -Math.sin(down), Math.cos(down) * Math.cos(toward_ear));
  if (world_from_skull === null) return in_skull;
  return v3_normalize(mat4_transform_direction(world_from_skull, in_skull));
}

// The part of the sphere at `center` of `radius` outside the opening around `opening`
// (SOCKET_BOWL_EDGE_DEGREES): rows from the edge to the back pole, columns around `opening`.
// Its triangles face in: corners 00, 10, 11 (patch.ts append_grid_mesh_with_normals) turn
// counterclockwise seen from the centre, so (10 - 00) x (11 - 00) points at the centre.
function socket_bowl_grid_at(center: V3, radius: number, opening: V3, ear_sign: number): SurfaceGrid {
  // Two directions across the opening, square to it and to each other.
  let not_along = v3(0, 1, 0);
  if (Math.abs(opening.y) > 0.9) not_along = v3(1, 0, 0);
  const across = v3_normalize(v3_cross(not_along, opening));
  const across_too = v3_cross(opening, across);
  const columns = SOCKET_BOWL_EDGE_DEGREES.length;
  const positions = [];
  for (let i = 0; i <= columns; i++) {
    // The last column is the first again, exactly, so the seam is closed.
    const around = ((i % columns) / columns) * Math.PI * 2;
    // `across` is toward the ear and `across_too` up when the ear is on +x; on the other side
    // `across` is toward the nose, so the table is read from the nose end, going up.
    const edge_index = ear_sign > 0 ? i % columns : (columns / 2 - (i % columns) + columns) % columns;
    const edge_angle = (SOCKET_BOWL_EDGE_DEGREES[edge_index] * Math.PI) / 180;
    const column = [];
    for (let j = 0; j <= SOCKET_BOWL_ROWS; j++) {
      const from_opening = edge_angle + (j / SOCKET_BOWL_ROWS) * (Math.PI - edge_angle);
      const ring = v3_add(v3_scale(across, Math.cos(around)), v3_scale(across_too, Math.sin(around)));
      const direction = v3_add(v3_scale(opening, Math.cos(from_opening)), v3_scale(ring, Math.sin(from_opening)));
      column.push(v3_add(center, v3_scale(direction, radius)));
    }
    positions.push(column);
  }
  return { columns, rows: SOCKET_BOWL_ROWS, positions };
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
