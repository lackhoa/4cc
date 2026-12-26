// The basketball of a loop (animation.ts DocumentAnimation.ball). No document stores it: it is
// added to the posed copy (posed_copy.ts), a sphere with its seams as strokes, on a bone of its
// own at the ball's centre. The page moves that bone (document.ts set_bone_turns), so a new place
// of the ball needs no new posed copy.
import { LoopBall } from "./animation";
import { ALWAYS_DRAWN_FACING_WITHIN_TURNS, BoneId, Layer, TabletDocument, VertexId } from "./document";
import { V3, mat4_identity, v3, v3_add, v3_rotate_about_axis, v3_scale, v3_sub } from "./math";

export const BALL_BONE_ID: BoneId = "ball";
const BALL_LAYER: Layer = "arm";
const SEAM_WIDTH = 0.001;
// Just above the surface, so that the sphere's fill hides only the seams on its far side.
const SEAM_RADIUS_FACTOR = 1.004;
const STROKES_PER_SEAM = 12;
// How the ball is held, first about x and then about y: with no tilt the seams are straight lines
// from the front and from the side.
const TILT_ABOUT_X = 20 * Math.PI / 180;
const TILT_ABOUT_Y = 18 * Math.PI / 180;
// The angle between a side seam and the ball's x axis: widest where it crosses the level seam in
// front and at the back, narrowest at the top and the bottom.
const SIDE_SEAM_MIDDLE_ANGLE = 48 * Math.PI / 180;
const SIDE_SEAM_BOW_ANGLE = 14 * Math.PI / 180;

// A point of a seam, on a sphere of radius 1, for an angle around the ball.
type Seam = (angle: number) => V3;

// Two great circles at right angles and a bowed seam on each side of the upright one: 8 panels.
const level_seam: Seam = (angle) => v3(Math.cos(angle), 0, Math.sin(angle));
const upright_seam: Seam = (angle) => v3(0, Math.sin(angle), Math.cos(angle));
function side_seam(side: 1 | -1): Seam {
  return (angle) => {
    const angle_from_x_axis = SIDE_SEAM_MIDDLE_ANGLE + SIDE_SEAM_BOW_ANGLE * Math.cos(2 * angle);
    const distance_from_x_axis = Math.sin(angle_from_x_axis);
    return v3(side * Math.cos(angle_from_x_axis), distance_from_x_axis * Math.sin(angle), distance_from_x_axis * Math.cos(angle));
  };
}
const SEAMS: readonly Seam[] = [level_seam, upright_seam, side_seam(1), side_seam(-1)];

function tilted_with_ball(point: V3): V3 {
  return v3_rotate_about_axis(v3_rotate_about_axis(point, v3(1, 0, 0), TILT_ABOUT_X), v3(0, 1, 0), TILT_ABOUT_Y);
}

function add_seam(copy: TabletDocument, seam: Seam, seam_radius: number): void {
  const point_at = (angle: number): V3 => v3_scale(tilted_with_ball(seam(angle)), seam_radius);
  const angle_step = 2 * Math.PI / STROKES_PER_SEAM;
  // From a stroke's end to its handle, along the seam: a third of the way at the speed there.
  const to_handle_at = (angle: number): V3 => {
    const small_angle = 1e-4;
    const speed = v3_scale(v3_sub(point_at(angle + small_angle), point_at(angle - small_angle)), 1 / (2 * small_angle));
    return v3_scale(speed, angle_step / 3);
  };
  const vertex_ids: VertexId[] = [];
  for (let i = 0; i < STROKES_PER_SEAM; i++) {
    const id = copy.next_vertex_id++;
    copy.vertices.push({ id, bone_id: BALL_BONE_ID, position: point_at(i * angle_step), width: SEAM_WIDTH });
    vertex_ids.push(id);
  }
  for (let i = 0; i < STROKES_PER_SEAM; i++) {
    const p0 = point_at(i * angle_step);
    const p3 = point_at((i + 1) * angle_step);
    const p1 = v3_add(p0, to_handle_at(i * angle_step));
    const p2 = v3_sub(p3, to_handle_at((i + 1) * angle_step));
    // Handle offsets count from the points a third of the way along the chord (Stroke.d0).
    const third_of_chord = v3_scale(v3_sub(p3, p0), 1 / 3);
    copy.strokes.push({
      id: copy.next_stroke_id++, layer: BALL_LAYER,
      p0_vertex: vertex_ids[i], p3_vertex: vertex_ids[(i + 1) % STROKES_PER_SEAM],
      d0: v3_sub(p1, v3_add(p0, third_of_chord)), d3: v3_sub(p2, v3_sub(p3, third_of_chord)),
      drawn_whole_facing_within_turns: ALWAYS_DRAWN_FACING_WITHIN_TURNS,
    });
  }
}

export function add_ball_to_copy(copy: TabletDocument, ball: LoopBall): void {
  copy.bones.push({ id: BALL_BONE_ID, parent_id: "", parent_from_bone: [...mat4_identity()] });
  const center_vertex = copy.next_vertex_id++;
  copy.vertices.push({ id: center_vertex, bone_id: BALL_BONE_ID, position: v3(0, 0, 0) });
  const id = Math.max(-1, ...copy.spheres.map((sphere) => sphere.id)) + 1;
  copy.spheres.push({ id, center_vertex, radius: ball.radius, layer: BALL_LAYER });
  for (const seam of SEAMS) add_seam(copy, seam, ball.radius * SEAM_RADIUS_FACTOR);
}
