// The posed copy: what the page draws while a loop turns the head or moves the right arm. A new
// document with both halves stored, in which every point and every handle of the head and of that
// arm is turned by its own weights (turned_copy.ts makes it). The ball of a loop is in it too. The stored document is only read.
import { LoopBall } from "./animation";
import { add_ball_to_copy } from "./ball";
import {
  Bone, EYEBALL_BONE_ID, Layer, MIRRORED_EYEBALL_BONE_ID, Patch, PatchId, SKULL_BONE_ID, Stroke, StrokeId, TabletDocument, Vertex, VertexId,
  mirrored_across_midline, patch_has_mirrored_picture, stroke_by_id, stroke_has_mirrored_picture, vertex_by_id, vertex_position,
} from "./document";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_normalize, v3_rotate_about_axis, v3_scale, v3_sub } from "./math";
import {
  begin_patch_geometry_check_pass, cached_patch_geometry, document_patch_geometry_cache, nearest_point_on_patch, patch_by_id,
  update_pinned_vertex_positions,
} from "./patch";

// In turns, as the eye values are. Yaw turns the face to the side, nod tips it, roll tilts it
// to a shoulder; applied in the order roll, nod, yaw.
type HeadPose = { yaw_turns: number; nod_turns: number; roll_turns: number };

// Of her right arm (x < 0), in turns. The elbow lifts the forearm to the front, the forearm twist
// turns the palm from facing forward at rest to facing back, the wrist bends the hand toward the
// palm when positive and toward the back of the hand when negative.
export type RightArmPose = { elbow_turns: number; forearm_twist_turns: number; wrist_turns: number };

export type BodyPose = { head: HeadPose; right_arm: RightArmPose };

export function right_arm_is_at_rest(arm_pose: RightArmPose): boolean {
  return arm_pose.elbow_turns === 0 && arm_pose.forearm_twist_turns === 0 && arm_pose.wrist_turns === 0;
}

function head_poses_equal(a: HeadPose, b: HeadPose): boolean {
  return a.yaw_turns === b.yaw_turns && a.nod_turns === b.nod_turns && a.roll_turns === b.roll_turns;
}

export function right_arm_poses_equal(a: RightArmPose, b: RightArmPose): boolean {
  return a.elbow_turns === b.elbow_turns && a.forearm_twist_turns === b.forearm_twist_turns && a.wrist_turns === b.wrist_turns;
}

export function body_poses_equal(a: BodyPose | null, b: BodyPose | null): boolean {
  if (a === null || b === null) return a === b;
  return head_poses_equal(a.head, b.head) && right_arm_poses_equal(a.right_arm, b.right_arm);
}

// The bone the eyeballs hang on in the posed copy: it has the head's whole turn.
export const TURNED_HEAD_BONE_ID = "turned_head";

// The head turns about two joints. The skull joint, on the pivot bone at the base of the skull,
// takes the whole yaw. The base joint, low in the neck, takes most of the nod and the roll, so that
// the neck leans with the head.
const SKULL_JOINT = v3(0, -0.075, -0.004);
const BASE_JOINT = v3(0, -0.165, -0.02);
const BASE_JOINT_SHARE_OF_TILT = 0.7;
// Both weights are 0 from the pit of the neck down and 1 from the head up. The head ends at the chin
// in front, and higher at the back, at the base of the skull. Below it the weights also fade out
// sideways, toward the shoulders.
const WEIGHT_0_BELOW_Y = -0.18;
const WEIGHT_1_ABOVE_Y_IN_FRONT = -0.118;
const WEIGHT_1_ABOVE_Y_AT_BACK = -0.06;
const NECK_BACK_Z = -0.04;
const NECK_FRONT_Z = 0.06;
const SIDEWAYS_FADE_START_X = 0.05;
const SIDEWAYS_FADE_LENGTH = 0.03;
// The lower edge of the jaw, seen from the side: from the angle of the jaw it goes down to the chin
// in front, and up to the base of the skull behind.
const JAW_ANGLE_Y = -0.089;
const JAW_ANGLE_Z = 0.018;
const JAW_SLOPE_TO_CHIN = 0.55;
const JAW_SLOPE_TO_SKULL = 0.76;
const SIDEWAYS_FADE_DEPTH_BELOW_JAW = 0.02;
const ON_MIDLINE_EPSILON = 1e-7;

function smoothstep(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

// How much of each joint's rotation a point at rest takes, from 0 to 1.
export type HeadTurnWeights = { skull_joint: number; base_joint: number };

const HEAD_WEIGHTS: HeadTurnWeights = { skull_joint: 1, base_joint: 1 };
const TRUNK_WEIGHTS: HeadTurnWeights = { skull_joint: 0, base_joint: 0 };

function lower_edge_of_jaw_y(z: number): number {
  if (z > JAW_ANGLE_Z) return JAW_ANGLE_Y - (z - JAW_ANGLE_Z) * JAW_SLOPE_TO_CHIN;
  return Math.min(WEIGHT_1_ABOVE_Y_AT_BACK, JAW_ANGLE_Y + (JAW_ANGLE_Z - z) * JAW_SLOPE_TO_SKULL);
}

// For the turned copy (turned_copy.ts). There a line is not drawn anew through its turned
// points, so every change in how fast the weight falls shows as a bend: the weight falls in one smooth
// curve from the jaw to the pit of the neck.
export function smooth_neck_head_turn_weights(layer: Layer, position: V3, weight_start_y = WEIGHT_0_BELOW_Y): HeadTurnWeights {
  if (layer === "hair") return HEAD_WEIGHTS;
  if (layer === "arm" || layer === "leg") return TRUNK_WEIGHTS;
  const frontness = Math.min(1, Math.max(0, (position.z - NECK_BACK_Z) / (NECK_FRONT_Z - NECK_BACK_Z)));
  const sideways_fade = smoothstep((Math.abs(position.x) - SIDEWAYS_FADE_START_X) / SIDEWAYS_FADE_LENGTH);
  return {
    skull_joint: smooth_skull_joint_weight(position, frontness, sideways_fade, weight_start_y),
    base_joint: base_joint_weight(position, frontness, sideways_fade, weight_start_y),
  };
}

// Over this distance below the jaw the weight begins to fall.
const SMOOTH_NECK_START_ROUNDING = 0.01;

function smooth_skull_joint_weight(position: V3, frontness: number, sideways_fade: number, weight_start_y: number): number {
  const jaw_y = lower_edge_of_jaw_y(position.z);
  if (position.y >= jaw_y) return 1;
  const rounded_start = (distance: number): number => Math.hypot(distance, SMOOTH_NECK_START_ROUNDING) - SMOOTH_NECK_START_ROUNDING;
  const distance_below_jaw = jaw_y - position.y;
  const share_left = Math.max(0, 1 - rounded_start(distance_below_jaw) / rounded_start(jaw_y - weight_start_y));
  // At the back most of the twist is right under the skull, as in a real neck, where the top joint
  // makes about half of the turn. Spread evenly there, the nape swings out over the shoulders.
  const weight_of_height = share_left ** 1.5 * frontness + share_left ** 2 * (1 - frontness);
  // The sideways fade begins gradually below the jaw, whose corner is as wide as where it starts.
  const sideways_fade_below_jaw = sideways_fade * smoothstep(distance_below_jaw / SIDEWAYS_FADE_DEPTH_BELOW_JAW);
  return weight_of_height * (1 - sideways_fade_below_jaw);
}

function base_joint_weight(position: V3, frontness: number, sideways_fade: number, weight_start_y: number): number {
  const weight_1_above_y = WEIGHT_1_ABOVE_Y_AT_BACK + (WEIGHT_1_ABOVE_Y_IN_FRONT - WEIGHT_1_ABOVE_Y_AT_BACK) * frontness;
  if (position.y >= weight_1_above_y) return 1;
  const height = Math.max(0, (position.y - weight_start_y) / (weight_1_above_y - weight_start_y));
  const weight_of_height = smoothstep(height) * frontness + height ** 3 * (1 - frontness);
  // The power makes the weight rise soon above the joint, so that the neck leans as a whole.
  return 1 - (1 - weight_of_height * (1 - sideways_fade)) ** 3;
}

// About the origin, first the roll and then the nod, in radians.
function tilted(point: V3, nod: number, roll: number): V3 {
  const x = point.x * Math.cos(roll) - point.y * Math.sin(roll);
  const y = point.x * Math.sin(roll) + point.y * Math.cos(roll);
  return v3(x, y * Math.cos(nod) - point.z * Math.sin(nod), y * Math.sin(nod) + point.z * Math.cos(nod));
}

// About the vertical through the origin, in radians.
function turned_to_side(point: V3, yaw: number): V3 {
  return v3(point.x * Math.cos(yaw) + point.z * Math.sin(yaw), point.y, -point.x * Math.sin(yaw) + point.z * Math.cos(yaw));
}

// The weights multiply the angles, so the rotation of each joint is interpolated and not the position.
export function turned_with_head(point: V3, head_pose: HeadPose, weights: HeadTurnWeights, base_joint = BASE_JOINT): V3 {
  if (weights.skull_joint === 0 && weights.base_joint === 0) return point;
  const yaw = head_pose.yaw_turns * 2 * Math.PI;
  const nod = head_pose.nod_turns * 2 * Math.PI;
  const roll = head_pose.roll_turns * 2 * Math.PI;

  const skull_joint_share = (1 - BASE_JOINT_SHARE_OF_TILT) * weights.skull_joint;
  const tilted_at_skull_joint = tilted(v3_sub(point, SKULL_JOINT), nod * skull_joint_share, roll * skull_joint_share);
  const turned_at_skull_joint = v3_add(turned_to_side(tilted_at_skull_joint, yaw * weights.skull_joint), SKULL_JOINT);

  // The base joint tilts every point about the same axes, those of the head after its whole yaw.
  const base_joint_share = BASE_JOINT_SHARE_OF_TILT * weights.base_joint;
  const in_head_axes = turned_to_side(v3_sub(turned_at_skull_joint, base_joint), -yaw);
  const tilted_at_base_joint = tilted(in_head_axes, nod * base_joint_share, roll * base_joint_share);
  return v3_add(turned_to_side(tilted_at_base_joint, yaw), base_joint);
}

// Half the length along the arm over which the elbow's and the wrist's weights go from 0 to 1.
const ELBOW_BAND_HALF_LENGTH = 0.03;
const WRIST_BAND_HALF_LENGTH = 0.02;
// The elbow curve (with_elbow_curve) is full from this depth behind the joint on.
const ELBOW_CURVE_FULL_DEPTH = 0.03;
// The share of the band's length, at each end, over which the curve is mixed in.
const ELBOW_CURVE_END_SHARE = 0.3;
// How strongly the corner between the two edges pulls the curve: more makes a sharper elbow.
const ELBOW_CURVE_SHARPNESS = 1.3;
// Half the bend counts as at most this for the corner, which would go far out in a sharp bend.
const ELBOW_CURVE_MAX_HALF_BEND = 50 / 180 * Math.PI;
// The twist weight is the square of the distance below the elbow, and 1 from this distance on. Real
// forearms turn like that, little near the elbow and most near the wrist (plan-forearm-twist.md Q2).
const FOREARM_TWIST_END_BELOW_ELBOW = 0.18;
// Nearer to the midline than this nothing belongs to the arm.
const ARM_MIN_DISTANCE_FROM_MIDLINE = 0.06;

// The joints of the arm at rest, on the stored side (x > 0). The directions have length 1.
export type ArmJoints = {
  forearm_twist_length: number;
  elbow: V3;
  wrist: V3;
  forearm_direction: V3;
  // The elbow and the wrist both turn about this direction, square to the upper arm and to z.
  hinge_axis: V3;
  // Halfway between the directions of the two parts that meet at the joint.
  direction_through_elbow: V3;
  direction_through_wrist: V3;
};

const ARM_JOINT_POINT_NAMES = ["shoulder_joint", "elbow", "wrist", "middle_finger_tip"];

// Null: the document has no arm, or its joints are not named.
export function arm_joints_if_named(tablet_document: TabletDocument): ArmJoints | null {
  const names = new Set(tablet_document.vertices.map((vertex) => vertex.name));
  if (!ARM_JOINT_POINT_NAMES.every((name) => names.has(name))) return null;
  return arm_joints_of_document(tablet_document);
}

export function arm_joints_of_document(tablet_document: TabletDocument): ArmJoints {
  const position_of_named_point = (name: string): V3 => {
    const vertex = tablet_document.vertices.find((candidate) => candidate.name === name);
    if (vertex === undefined) throw new Error(`a loop moves the arm, and the document has no point named ${name}`);
    return vertex.position;
  };
  const shoulder = position_of_named_point("shoulder_joint");
  const elbow = position_of_named_point("elbow");
  const wrist = position_of_named_point("wrist");
  const fingertip = position_of_named_point("middle_finger_tip");
  const upper_arm_direction = v3_normalize(v3_sub(elbow, shoulder));
  const forearm_direction = v3_normalize(v3_sub(wrist, elbow));
  const hand_direction = v3_normalize(v3_sub(fingertip, wrist));
  return {
    elbow, wrist, forearm_direction,
    forearm_twist_length: tablet_document.pose_rig?.forearm_twist_length ?? FOREARM_TWIST_END_BELOW_ELBOW,
    hinge_axis: v3_normalize(v3_cross(upper_arm_direction, v3(0, 0, 1))),
    direction_through_elbow: v3_normalize(v3_add(upper_arm_direction, forearm_direction)),
    direction_through_wrist: v3_normalize(v3_add(forearm_direction, hand_direction)),
  };
}

// How much of each joint's angle a point at rest takes, from 0 to 1.
export type ArmTurnWeights = { elbow: number; forearm_twist: number; wrist: number };

// `point_on_stored_side`: a point of the right arm mirrored across x = 0.
export function arm_turn_weights(point_on_stored_side: V3, joints: ArmJoints): ArmTurnWeights {
  if (point_on_stored_side.x < ARM_MIN_DISTANCE_FROM_MIDLINE) return { elbow: 0, forearm_twist: 0, wrist: 0 };
  const from_elbow = v3_sub(point_on_stored_side, joints.elbow);
  const from_wrist = v3_sub(point_on_stored_side, joints.wrist);
  const distance_through_elbow = v3_dot(from_elbow, joints.direction_through_elbow);
  const distance_through_wrist = v3_dot(from_wrist, joints.direction_through_wrist);
  const distance_below_elbow = v3_dot(from_elbow, joints.forearm_direction);
  return {
    elbow: smoothstep((distance_through_elbow + ELBOW_BAND_HALF_LENGTH) / (2 * ELBOW_BAND_HALF_LENGTH)),
    forearm_twist: Math.min(1, Math.max(0, distance_below_elbow / joints.forearm_twist_length)) ** 2,
    wrist: smoothstep((distance_through_wrist + WRIST_BAND_HALF_LENGTH) / (2 * WRIST_BAND_HALF_LENGTH)),
  };
}

// Right-handed about the line through `center` along `axis` (length 1), in radians.
export function rotated_about_axis(point: V3, center: V3, axis: V3, angle: number): V3 {
  return v3_add(center, v3_rotate_about_axis(v3_sub(point, center), axis, angle));
}

// Turning about the joint alone lays the skin at the back of the elbow on an arc. The elbow curve gives it a
// soft corner: a rational Bezier from the back edge of the upper arm to that of the bent forearm. Its control
// point is where the two edges meet, so it never goes out past them.
// `unbent`: the point on the stored side before the elbow bends; `turned`: the same point after.
function with_elbow_curve(unbent: V3, turned: V3, bend: number, joints: ArmJoints): V3 {
  if (bend <= 0) return turned;
  const along_arm = joints.direction_through_elbow;
  const across_arm = v3_normalize(v3_cross(joints.hinge_axis, along_arm));
  const toward_back = v3_scale(across_arm, across_arm.z < 0 ? 1 : -1);
  const from_elbow = v3_sub(unbent, joints.elbow);
  const distance_along = v3_dot(from_elbow, along_arm);
  const depth = v3_dot(from_elbow, toward_back);
  if (depth <= 0 || Math.abs(distance_along) >= ELBOW_BAND_HALF_LENGTH) return turned;

  // The edges: the line along the arm through the point, unbent and with the whole bend.
  const on_upper_arm_edge = (distance: number): V3 => v3_add(unbent, v3_scale(along_arm, distance - distance_along));
  const on_forearm_edge = (distance: number): V3 => rotated_about_axis(on_upper_arm_edge(distance), joints.elbow, joints.hinge_axis, bend);
  const corner_distance = depth * Math.tan(Math.min(bend / 2, ELBOW_CURVE_MAX_HALF_BEND));
  const corner = v3_scale(v3_add(on_upper_arm_edge(corner_distance), on_forearm_edge(-corner_distance)), 0.5);

  // NOTE: with t even along the arm, the points near the curve's ends would slide along the arm toward the corner.
  // Two neighbouring surfaces have their border points at different places of their shared line, so the slide opens
  // a gap between them, seen as a light line. With this speed at the ends, no point slides there.
  const corner_pull = 1 + ELBOW_CURVE_SHARPNESS * Math.sin(bend / 2);
  const speed_at_ends = ELBOW_BAND_HALF_LENGTH / (corner_pull * (ELBOW_BAND_HALF_LENGTH + corner_distance));
  const share_along_arm = (distance_along + ELBOW_BAND_HALF_LENGTH) / (2 * ELBOW_BAND_HALF_LENGTH);
  const t = speed_at_ends * share_along_arm + (1 - speed_at_ends) * smoothstep(share_along_arm);
  const start_share = (1 - t) ** 2;
  const corner_share = 2 * t * (1 - t) * corner_pull;
  const end_share = t * t;
  const start_part = v3_scale(on_upper_arm_edge(-ELBOW_BAND_HALF_LENGTH), start_share);
  const corner_part = v3_scale(corner, corner_share);
  const end_part = v3_scale(on_forearm_edge(ELBOW_BAND_HALF_LENGTH), end_share);
  const on_curve = v3_scale(v3_add(v3_add(start_part, corner_part), end_part), 1 / (start_share + corner_share + end_share));

  const mix = smoothstep(depth / ELBOW_CURVE_FULL_DEPTH) * smoothstep(Math.min(share_along_arm, 1 - share_along_arm) / ELBOW_CURVE_END_SHARE);
  return v3_add(v3_scale(turned, 1 - mix), v3_scale(on_curve, mix));
}

// From the hand upward, so that each joint is still at its place at rest when it turns. As at the
// head, the weights multiply the angles: blended positions would make the twisted forearm thin.
// Takes a point of the right arm mirrored to the stored side, and gives its place on the right.
export function turned_at_arm_joints(on_stored_side: V3, arm_pose: RightArmPose, joints: ArmJoints, weights: ArmTurnWeights): V3 {
  const wrist_angle = arm_pose.wrist_turns * 2 * Math.PI * weights.wrist;
  const twist_angle = arm_pose.forearm_twist_turns * 2 * Math.PI * weights.forearm_twist;
  const elbow_angle = arm_pose.elbow_turns * 2 * Math.PI * weights.elbow;
  const bent_at_wrist = rotated_about_axis(on_stored_side, joints.wrist, joints.hinge_axis, wrist_angle);
  const twisted = rotated_about_axis(bent_at_wrist, joints.elbow, joints.forearm_direction, twist_angle);
  const bent_at_elbow = rotated_about_axis(twisted, joints.elbow, joints.hinge_axis, elbow_angle);
  // NOTE: with elbow weight 0 or 1 a point stays off the elbow curve wherever the twist takes it. A stiff piece
  // (stiff_turn_of in turned_copy.ts) is turned as four points far from it are, and one of them can come to lie
  // in the curve's reach: the whole hand would be torn.
  if (weights.elbow === 0 || weights.elbow === 1) return mirrored_across_midline(bent_at_elbow);
  return mirrored_across_midline(with_elbow_curve(twisted, bent_at_elbow, arm_pose.elbow_turns * 2 * Math.PI, joints));
}

export type BallPose = { is_held: boolean; height_above_floor: number };

export function ball_poses_equal(a: BallPose | null, b: BallPose | null): boolean {
  if (a === null || b === null) return a === b;
  return a.is_held === b.is_held && a.height_above_floor === b.height_above_floor;
}

// The middle of the palm at rest, on the stored side. The palm faces +z there.
const PALM_AT_REST = v3(0.203, -0.635, -0.002);
export const HAND_WEIGHTS: ArmTurnWeights = { elbow: 1, forearm_twist: 1, wrist: 1 };

// The ball's centre: held, it touches the palm in every arm pose.
export function ball_center(stored: TabletDocument, ball: LoopBall, ball_pose: BallPose, arm_pose: RightArmPose): V3 {
  if (!ball_pose.is_held) return v3(ball.in_air_x, ball.floor_height + ball.radius + ball_pose.height_above_floor, ball.in_air_z);
  const held_at_rest = v3_add(stored.pose_rig?.palm ?? PALM_AT_REST, v3(0, 0, ball.radius));
  const joints = arm_joints_if_named(stored);
  if (joints === null) return mirrored_across_midline(held_at_rest); // the arm stays at rest (turned_copy.ts)
  return turned_at_arm_joints(held_at_rest, arm_pose, joints, HAND_WEIGHTS);
}

// The turn of a point with both weights 1, as a bone.
export function turned_head_bone(head_pose: HeadPose, base_joint = BASE_JOINT): Bone {
  const turn = (point: V3): V3 => turned_with_head(point, head_pose, HEAD_WEIGHTS, base_joint);
  const origin = turn(v3(0, 0, 0));
  const x_axis = v3_sub(turn(v3(1, 0, 0)), origin);
  const y_axis = v3_sub(turn(v3(0, 1, 0)), origin);
  const z_axis = v3_sub(turn(v3(0, 0, 1)), origin);
  const parent_from_bone = [
    x_axis.x, x_axis.y, x_axis.z, 0,
    y_axis.x, y_axis.y, y_axis.z, 0,
    z_axis.x, z_axis.y, z_axis.z, 0,
    origin.x, origin.y, origin.z, 1,
  ];
  return { id: TURNED_HEAD_BONE_ID, parent_id: "", parent_from_bone };
}

function mirrored_eyeball_bone(eyeball: Bone): Bone {
  const parent_from_bone = [...eyeball.parent_from_bone];
  // Mirroring across x = 0 on both sides of the matrix: the entries with x in only one of
  // row and column change sign (column-major).
  for (const index of [1, 2, 4, 8, 12]) parent_from_bone[index] = -parent_from_bone[index];
  return { id: MIRRORED_EYEBALL_BONE_ID, parent_id: eyeball.parent_id, parent_from_bone };
}

// A copy of the document at rest with the mirrored half stored as its own points, lines and
// patches. The stored items keep their ids and their places in the lists; the second half
// comes after them, and then `ball`, which the page has to put in its place.
export function document_with_both_halves_stored(stored: TabletDocument, ball: LoopBall | null): TabletDocument {
  // The bone meshes stay the page's: they do not turn with the head.
  const { imported_meshes: _imported_meshes, landmark_fits: _landmark_fits, ...drawn_parts } = stored;
  const copy: TabletDocument = structuredClone(drawn_parts);
  copy.animations = [];
  if (stored.is_mirrored_across_midline === true) store_mirrored_half(copy, stored);
  // The midline of a turned head is not at x = 0.
  for (const vertex of copy.vertices) delete vertex.midline;
  for (const stroke of copy.strokes) delete stroke.midline;
  if (ball !== null) add_ball_to_copy(copy, ball);
  return copy;
}

function store_mirrored_half(copy: TabletDocument, stored: TabletDocument): void {
  delete copy.is_mirrored_across_midline;
  const eyeball = copy.bones.find((bone) => bone.id === EYEBALL_BONE_ID);
  if (eyeball !== undefined) copy.bones.push(mirrored_eyeball_bone(eyeball));

  // A point has one pin, so both halves cannot share one that is pinned to a line with a
  // mirrored half: the mirrored patch would find no point on the mirrored line, and not close.
  const vertices_on_mirrored_lines = new Set<VertexId>();
  for (const pin of stored.vertex_pins) {
    if (stroke_has_mirrored_picture(stroke_by_id(stored, pin.host_stroke), stored)) vertices_on_mirrored_lines.add(pin.vertex);
  }

  const mirrored_vertex_ids = new Map<VertexId, VertexId>();
  const mirrored_vertex_of = (id: VertexId): VertexId => {
    const known_id = mirrored_vertex_ids.get(id);
    if (known_id !== undefined) return known_id;
    const vertex = vertex_by_id(copy, id);
    const is_on_midline = vertex.bone_id === SKULL_BONE_ID && Math.abs(vertex.position.x) < ON_MIDLINE_EPSILON;
    if (is_on_midline && !vertices_on_mirrored_lines.has(id)) return id;
    const mirrored: Vertex = { ...vertex, id: copy.next_vertex_id++, position: mirrored_across_midline(vertex.position) };
    delete mirrored.name;
    if (vertex.bone_id === EYEBALL_BONE_ID) mirrored.bone_id = MIRRORED_EYEBALL_BONE_ID;
    if (vertex.moved_shape_offset !== undefined) mirrored.moved_shape_offset = mirrored_across_midline(vertex.moved_shape_offset);
    mirrored_vertex_ids.set(id, mirrored.id);
    copy.vertices.push(mirrored);
    return mirrored.id;
  };

  const mirrored_stroke_ids = new Map<StrokeId, StrokeId>();
  const mirrored_strokes: Stroke[] = [];
  for (const stroke of copy.strokes) {
    if (stroke.midline === true) mirrored_stroke_ids.set(stroke.id, stroke.id);
    if (!stroke_has_mirrored_picture(stroke, stored)) continue;
    const mirrored: Stroke = {
      ...stroke, id: copy.next_stroke_id++,
      p0_vertex: mirrored_vertex_of(stroke.p0_vertex), p3_vertex: mirrored_vertex_of(stroke.p3_vertex),
      d0: mirrored_across_midline(stroke.d0), d3: mirrored_across_midline(stroke.d3),
    };
    delete mirrored.name;
    const moved_offsets = stroke.moved_shape_handle_offsets;
    if (moved_offsets !== undefined) {
      mirrored.moved_shape_handle_offsets = { d0: mirrored_across_midline(moved_offsets.d0), d3: mirrored_across_midline(moved_offsets.d3) };
    }
    mirrored_stroke_ids.set(stroke.id, mirrored.id);
    mirrored_strokes.push(mirrored);
  }
  for (const mirrored of mirrored_strokes) {
    if (mirrored.closes_onto_stroke !== undefined) mirrored.closes_onto_stroke = mirrored_stroke_ids.get(mirrored.closes_onto_stroke);
  }
  copy.strokes.push(...mirrored_strokes);

  const mirrored_patch_ids = new Map<PatchId, PatchId>();
  const mirrored_patches: Patch[] = [];
  for (const patch of copy.patches) {
    if (!patch_has_mirrored_picture(patch, stored)) continue;
    const strokes = patch.strokes.map((id) => mirrored_stroke_ids.get(id)).filter((id) => id !== undefined);
    if (strokes.length !== patch.strokes.length) throw new Error(`patch ${patch.id} has a mirrored picture and a one-sided line`);
    // Read the other way round, so that the mirrored patch faces outward too.
    const mirrored: Patch = { ...patch, id: copy.next_patch_id++, strokes: strokes.reverse() };
    mirrored_patch_ids.set(patch.id, mirrored.id);
    mirrored_patches.push(mirrored);
  }
  copy.patches.push(...mirrored_patches);

  for (const pin of [...copy.vertex_pins]) {
    const vertex = mirrored_vertex_ids.get(pin.vertex);
    const host_stroke = mirrored_stroke_ids.get(pin.host_stroke);
    if (vertex !== undefined && host_stroke !== undefined) copy.vertex_pins.push({ vertex, host_stroke, t: pin.t });
  }
  for (const knot of [...copy.smooth_knots]) {
    const vertex = mirrored_vertex_ids.get(knot.vertex);
    const stroke_a = mirrored_stroke_ids.get(knot.stroke_a);
    const stroke_b = mirrored_stroke_ids.get(knot.stroke_b);
    if (vertex !== undefined && stroke_a !== undefined && stroke_b !== undefined) copy.smooth_knots.push({ vertex, stroke_a, stroke_b });
  }
  // After the pins and knots above, which decide where a patch's sides run. The mirrored patch
  // is read the other way round, so its (u, v) are other ones: looked up at the mirrored point.
  for (const pin of [...copy.vertex_surface_pins]) {
    const vertex = mirrored_vertex_ids.get(pin.vertex);
    const patch_id = mirrored_patch_ids.get(pin.patch);
    if (vertex === undefined || patch_id === undefined) continue;
    const patch = patch_by_id(copy, patch_id);
    if (patch === null) continue;
    const nearest = nearest_point_on_patch(copy, patch, vertex_position(copy, vertex));
    if (nearest !== null) copy.vertex_surface_pins.push({ vertex, patch: patch_id, u: nearest.u, v: nearest.v });
  }

  let next_sphere_id = Math.max(-1, ...copy.spheres.map((sphere) => sphere.id)) + 1;
  for (const sphere of [...copy.spheres]) {
    const center_vertex = mirrored_vertex_of(sphere.center_vertex);
    if (center_vertex === sphere.center_vertex) continue;
    copy.spheres.push({ ...sphere, id: next_sphere_id++, center_vertex });
  }
}

// The point a third of the way from `near` to `far`: a handle offset counts from there.
export function third_of_the_way(near: V3, far: V3): V3 {
  return v3_scale(v3_add(v3_scale(near, 2), far), 1 / 3);
}

// Enough for the longest chain of pins on pins, and for two pinned points that move each other's
// host: those come to rest step by step (17 passes on character-1's bent arm).
const PIN_PASSES_AT_MOST = 32;

// Puts the pinned points of a document_with_both_halves_stored on their lines and patches and builds
// its patches, once for all posed copies made from it.
export function prepare_both_halves_at_rest(both_halves_at_rest: TabletDocument): void {
  for (let pass = 0; pass < PIN_PASSES_AT_MOST; pass++) {
    if (!update_pinned_vertex_positions(both_halves_at_rest)) break;
  }
  begin_patch_geometry_check_pass(document_patch_geometry_cache(both_halves_at_rest), both_halves_at_rest);
  build_all_patches(both_halves_at_rest);
}

// Before other copies are made from the document: they take the patches they can (take_built_patch_geometries).
export function build_all_patches(tablet_document: TabletDocument): void {
  const geometry_cache = document_patch_geometry_cache(tablet_document);
  for (const patch of tablet_document.patches) cached_patch_geometry(geometry_cache, patch, tablet_document);
}
