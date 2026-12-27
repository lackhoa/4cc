// The posed copy: what the page draws while a loop turns the head or moves the right arm. A new
// document with both halves stored, in which every point and every handle of the head and of that
// arm is turned by its own weights. The ball of a loop is in it too. The stored document is only read.
import { LoopBall } from "./animation";
import { add_ball_to_copy } from "./ball";
import {
  Bone, EYEBALL_BONE_ID, Layer, MIRRORED_EYEBALL_BONE_ID, Patch, PatchId, SKULL_BONE_ID, Stroke, StrokeHandleOffsets, StrokeId, TabletDocument, Vertex, VertexId,
  mirrored_across_midline, patch_has_mirrored_picture, stroke_control_points, stroke_has_mirrored_picture, vertex_by_id, vertex_position,
} from "./document";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_normalize, v3_rotate_about_axis, v3_scale, v3_sub } from "./math";
import {
  begin_patch_geometry_check_pass, cached_patch_geometry, document_patch_geometry_cache, nearest_point_on_patch, patch_by_id, set_shared_strokes,
  set_shared_strokes_of_parts, take_built_patch_geometries, update_pinned_vertex_positions,
} from "./patch";

// In turns, as the eye values are. Yaw turns the face to the side, nod tips it, roll tilts it
// to a shoulder; applied in the order roll, nod, yaw.
export type HeadPose = { yaw_turns: number; nod_turns: number; roll_turns: number };

// Of her right arm (x < 0), in turns. The elbow lifts the forearm to the front, the forearm twist
// turns the palm from facing forward at rest to facing back, the wrist bends the hand toward the
// palm when positive and toward the back of the hand when negative.
export type RightArmPose = { elbow_turns: number; forearm_twist_turns: number; wrist_turns: number };

export type BodyPose = { head: HeadPose; right_arm: RightArmPose };

export function head_is_at_rest(head_pose: HeadPose): boolean {
  return head_pose.yaw_turns === 0 && head_pose.nod_turns === 0 && head_pose.roll_turns === 0;
}

export function right_arm_is_at_rest(arm_pose: RightArmPose): boolean {
  return arm_pose.elbow_turns === 0 && arm_pose.forearm_twist_turns === 0 && arm_pose.wrist_turns === 0;
}

export function head_poses_equal(a: HeadPose, b: HeadPose): boolean {
  return a.yaw_turns === b.yaw_turns && a.nod_turns === b.nod_turns && a.roll_turns === b.roll_turns;
}

export function body_poses_equal(a: BodyPose | null, b: BodyPose | null): boolean {
  if (a === null || b === null) return a === b;
  return head_poses_equal(a.head, b.head)
    && a.right_arm.elbow_turns === b.right_arm.elbow_turns
    && a.right_arm.forearm_twist_turns === b.right_arm.forearm_twist_turns
    && a.right_arm.wrist_turns === b.right_arm.wrist_turns;
}

export function body_pose_key(body_pose: BodyPose): string {
  const { head, right_arm } = body_pose;
  return [head.yaw_turns, head.nod_turns, head.roll_turns, right_arm.elbow_turns, right_arm.forearm_twist_turns, right_arm.wrist_turns].join(",");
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
const THROAT_FADE_LENGTH = 0.03;
const PIT_OF_NECK_FADE_LENGTH = 0.02;
const ON_MIDLINE_EPSILON = 1e-7;

function smoothstep(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

// How much of each joint's rotation a point at rest takes, from 0 to 1.
export type HeadTurnWeights = { skull_joint: number; base_joint: number };

const HEAD_WEIGHTS: HeadTurnWeights = { skull_joint: 1, base_joint: 1 };
const TRUNK_WEIGHTS: HeadTurnWeights = { skull_joint: 0, base_joint: 0 };

function head_turn_weights(layer: Layer, position: V3): HeadTurnWeights {
  if (layer === "hair") return HEAD_WEIGHTS;
  if (layer === "arm" || layer === "leg") return TRUNK_WEIGHTS;
  const frontness = Math.min(1, Math.max(0, (position.z - NECK_BACK_Z) / (NECK_FRONT_Z - NECK_BACK_Z)));
  const sideways_fade = smoothstep((Math.abs(position.x) - SIDEWAYS_FADE_START_X) / SIDEWAYS_FADE_LENGTH);
  return {
    skull_joint: skull_joint_weight(position, frontness, sideways_fade),
    base_joint: base_joint_weight(position, frontness, sideways_fade),
  };
}

function lower_edge_of_jaw_y(z: number): number {
  if (z > JAW_ANGLE_Z) return JAW_ANGLE_Y - (z - JAW_ANGLE_Z) * JAW_SLOPE_TO_CHIN;
  return Math.min(WEIGHT_1_ABOVE_Y_AT_BACK, JAW_ANGLE_Y + (JAW_ANGLE_Z - z) * JAW_SLOPE_TO_SKULL);
}

function skull_joint_weight(position: V3, frontness: number, sideways_fade: number): number {
  const jaw_y = lower_edge_of_jaw_y(position.z);
  if (position.y >= jaw_y) return 1;
  const height = Math.max(0, (position.y - WEIGHT_0_BELOW_Y) / (jaw_y - WEIGHT_0_BELOW_Y));
  // In front half of the twist is right under the jaw and the other half is spread evenly down the
  // neck. Otherwise the top of the throat turns with the chin, and the short stretch below it twists.
  const weight_in_front = (height + smoothstep(1 - (jaw_y - position.y) / THROAT_FADE_LENGTH)) / 2;
  // At the back most of the twist is right under the skull, as in a real neck, where the top joint
  // makes about half of the turn. Spread evenly there, the nape swings out over the shoulders.
  const weight_of_height = weight_in_front * frontness + height ** 3 * (1 - frontness);
  const pit_of_neck_fade = smoothstep((position.y - WEIGHT_0_BELOW_Y) / PIT_OF_NECK_FADE_LENGTH);
  // The sideways fade begins gradually below the jaw, whose corner is as wide as where it starts.
  const sideways_fade_below_jaw = sideways_fade * smoothstep((jaw_y - position.y) / SIDEWAYS_FADE_DEPTH_BELOW_JAW);
  return weight_of_height * pit_of_neck_fade * (1 - sideways_fade_below_jaw);
}

// head_turn_weights for the turned copy (turned_copy.ts). There a line is not drawn anew through its turned
// points, so every change in how fast the weight falls shows as a bend: the weight falls in one smooth
// curve from the jaw to the pit of the neck.
export function smooth_neck_head_turn_weights(layer: Layer, position: V3): HeadTurnWeights {
  const weights = head_turn_weights(layer, position);
  const is_below_jaw = weights !== HEAD_WEIGHTS && weights !== TRUNK_WEIGHTS && position.y < lower_edge_of_jaw_y(position.z);
  if (!is_below_jaw) return weights;
  const frontness = Math.min(1, Math.max(0, (position.z - NECK_BACK_Z) / (NECK_FRONT_Z - NECK_BACK_Z)));
  const sideways_fade = smoothstep((Math.abs(position.x) - SIDEWAYS_FADE_START_X) / SIDEWAYS_FADE_LENGTH);
  return { skull_joint: smooth_skull_joint_weight(position, frontness, sideways_fade), base_joint: weights.base_joint };
}

// Over this distance below the jaw the weight begins to fall.
const SMOOTH_NECK_START_ROUNDING = 0.01;

function smooth_skull_joint_weight(position: V3, frontness: number, sideways_fade: number): number {
  const jaw_y = lower_edge_of_jaw_y(position.z);
  const rounded_start = (distance: number): number => Math.hypot(distance, SMOOTH_NECK_START_ROUNDING) - SMOOTH_NECK_START_ROUNDING;
  const distance_below_jaw = jaw_y - position.y;
  const share_left = Math.max(0, 1 - rounded_start(distance_below_jaw) / rounded_start(jaw_y - WEIGHT_0_BELOW_Y));
  const weight_of_height = share_left ** 1.5 * frontness + share_left ** 2 * (1 - frontness);
  const sideways_fade_below_jaw = sideways_fade * smoothstep(distance_below_jaw / SIDEWAYS_FADE_DEPTH_BELOW_JAW);
  return weight_of_height * (1 - sideways_fade_below_jaw);
}

function base_joint_weight(position: V3, frontness: number, sideways_fade: number): number {
  const weight_1_above_y = WEIGHT_1_ABOVE_Y_AT_BACK + (WEIGHT_1_ABOVE_Y_IN_FRONT - WEIGHT_1_ABOVE_Y_AT_BACK) * frontness;
  if (position.y >= weight_1_above_y) return 1;
  const height = Math.max(0, (position.y - WEIGHT_0_BELOW_Y) / (weight_1_above_y - WEIGHT_0_BELOW_Y));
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
export function turned_with_head(point: V3, head_pose: HeadPose, weights: HeadTurnWeights): V3 {
  if (weights.skull_joint === 0 && weights.base_joint === 0) return point;
  const yaw = head_pose.yaw_turns * 2 * Math.PI;
  const nod = head_pose.nod_turns * 2 * Math.PI;
  const roll = head_pose.roll_turns * 2 * Math.PI;

  const skull_joint_share = (1 - BASE_JOINT_SHARE_OF_TILT) * weights.skull_joint;
  const tilted_at_skull_joint = tilted(v3_sub(point, SKULL_JOINT), nod * skull_joint_share, roll * skull_joint_share);
  const turned_at_skull_joint = v3_add(turned_to_side(tilted_at_skull_joint, yaw * weights.skull_joint), SKULL_JOINT);

  // The base joint tilts every point about the same axes, those of the head after its whole yaw.
  const base_joint_share = BASE_JOINT_SHARE_OF_TILT * weights.base_joint;
  const in_head_axes = turned_to_side(v3_sub(turned_at_skull_joint, BASE_JOINT), -yaw);
  const tilted_at_base_joint = tilted(in_head_axes, nod * base_joint_share, roll * base_joint_share);
  return v3_add(turned_to_side(tilted_at_base_joint, yaw), BASE_JOINT);
}

// Half the length along the arm over which the elbow's and the wrist's weights go from 0 to 1.
const ELBOW_BAND_HALF_LENGTH = 0.03;
const WRIST_BAND_HALF_LENGTH = 0.02;
// The forearm twist is spread evenly between these distances below the elbow.
const FOREARM_TWIST_START_BELOW_ELBOW = 0.02;
const FOREARM_TWIST_END_BELOW_ELBOW = 0.17;
// Nearer to the midline than this nothing belongs to the arm.
const ARM_MIN_DISTANCE_FROM_MIDLINE = 0.06;

// The joints of the arm at rest, on the stored side (x > 0). The directions have length 1.
export type ArmJoints = {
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
  const twist_length = FOREARM_TWIST_END_BELOW_ELBOW - FOREARM_TWIST_START_BELOW_ELBOW;
  return {
    elbow: smoothstep((distance_through_elbow + ELBOW_BAND_HALF_LENGTH) / (2 * ELBOW_BAND_HALF_LENGTH)),
    forearm_twist: Math.min(1, Math.max(0, (distance_below_elbow - FOREARM_TWIST_START_BELOW_ELBOW) / twist_length)),
    wrist: smoothstep((distance_through_wrist + WRIST_BAND_HALF_LENGTH) / (2 * WRIST_BAND_HALF_LENGTH)),
  };
}

// Right-handed about the line through `center` along `axis` (length 1), in radians.
export function rotated_about_axis(point: V3, center: V3, axis: V3, angle: number): V3 {
  return v3_add(center, v3_rotate_about_axis(v3_sub(point, center), axis, angle));
}

// Whether a point of the arm layer is one that no joint of the right arm moves.
function arm_point_is_unmoved(point: V3, joints: ArmJoints): boolean {
  const weights = arm_turn_weights(mirrored_across_midline(point), joints);
  return weights.elbow === 0 && weights.forearm_twist === 0 && weights.wrist === 0;
}

function moved_with_right_arm(point: V3, arm_pose: RightArmPose, joints: ArmJoints): V3 {
  if (arm_point_is_unmoved(point, joints)) return point;
  const on_stored_side = mirrored_across_midline(point);
  return turned_at_arm_joints(on_stored_side, arm_pose, joints, arm_turn_weights(on_stored_side, joints));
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
  return mirrored_across_midline(rotated_about_axis(twisted, joints.elbow, joints.hinge_axis, elbow_angle));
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
  const held_at_rest = v3_add(PALM_AT_REST, v3(0, 0, ball.radius));
  const joints = arm_joints_if_named(stored);
  if (joints === null) return mirrored_across_midline(held_at_rest); // the arm stays at rest (turned_copy.ts)
  return turned_at_arm_joints(held_at_rest, arm_pose, joints, HAND_WEIGHTS);
}

// The turn of a point with both weights 1, as a bone.
export function turned_head_bone(head_pose: HeadPose): Bone {
  const origin = turned_with_head(v3(0, 0, 0), head_pose, HEAD_WEIGHTS);
  const x_axis = v3_sub(turned_with_head(v3(1, 0, 0), head_pose, HEAD_WEIGHTS), origin);
  const y_axis = v3_sub(turned_with_head(v3(0, 1, 0), head_pose, HEAD_WEIGHTS), origin);
  const z_axis = v3_sub(turned_with_head(v3(0, 0, 1), head_pose, HEAD_WEIGHTS), origin);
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

  const mirrored_vertex_ids = new Map<VertexId, VertexId>();
  const mirrored_vertex_of = (id: VertexId): VertexId => {
    const known_id = mirrored_vertex_ids.get(id);
    if (known_id !== undefined) return known_id;
    const vertex = vertex_by_id(copy, id);
    if (vertex.bone_id === SKULL_BONE_ID && Math.abs(vertex.position.x) < ON_MIDLINE_EPSILON) return id;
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

// Of `candidates`, the strokes that nothing outside them moves or widens: no end is pinned to a
// surface or to a stroke outside, and no smooth knot is where they meet one outside. So a point
// moved along with a line outside (document.ts move_vertex) writes none of them.
function strokes_independent_of_others(tablet_document: TabletDocument, candidates: Iterable<Stroke>): Set<Stroke> {
  const independent = new Set(candidates);
  const strokes_by_vertex = new Map<VertexId, Stroke[]>();
  const stroke_by_its_id = new Map<StrokeId, Stroke>();
  for (const stroke of tablet_document.strokes) {
    stroke_by_its_id.set(stroke.id, stroke);
    for (const id of [stroke.p0_vertex, stroke.p3_vertex]) {
      const strokes = strokes_by_vertex.get(id);
      if (strokes === undefined) strokes_by_vertex.set(id, [stroke]);
      else strokes.push(stroke);
    }
  }
  const drop_strokes_at_vertex = (id: VertexId): void => {
    for (const stroke of strokes_by_vertex.get(id) ?? []) independent.delete(stroke);
  };
  for (const pin of tablet_document.vertex_surface_pins) drop_strokes_at_vertex(pin.vertex);
  const is_independent = (id: StrokeId): boolean => independent.has(stroke_by_its_id.get(id)!);
  let last_size = -1;
  while (last_size !== independent.size) {
    last_size = independent.size;
    for (const pin of tablet_document.vertex_pins) if (!is_independent(pin.host_stroke)) drop_strokes_at_vertex(pin.vertex);
    for (const knot of tablet_document.smooth_knots) {
      const strokes_at_knot = strokes_by_vertex.get(knot.vertex) ?? [];
      if (strokes_at_knot.every((stroke) => independent.has(stroke))) continue;
      independent.delete(stroke_by_its_id.get(knot.stroke_a)!);
      independent.delete(stroke_by_its_id.get(knot.stroke_b)!);
    }
  }
  return independent;
}

function points_equal(a: V3, b: V3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

// The posed copy of a document made ready by prepare_both_halves_at_rest, which is only read. What
// the pose leaves where it is (trunk, legs, an arm at rest) is shared with it: the stroke objects,
// and through them everything built from them. With no turn at all it is that document itself.
// To turn the head of a copy whose arm is moved already, give that copy as `both_halves_at_rest` and
// the arm at rest in `body_pose`: the moved arm is then shared too.
export function posed_copy_of(both_halves_at_rest: TabletDocument, body_pose: BodyPose): TabletDocument {
  const head_pose = body_pose.head;
  const head_is_turned = !head_is_at_rest(head_pose);
  const right_arm_is_moved = !right_arm_is_at_rest(body_pose.right_arm);
  if (!head_is_turned && !right_arm_is_moved) return both_halves_at_rest;
  const rest = both_halves_at_rest;
  const arm_joints = right_arm_is_moved ? arm_joints_of_document(rest) : null;
  // The pin pass writes vertices, so the copy has its own; patches, pins and knots are only read.
  const copy: TabletDocument = { ...rest, vertices: rest.vertices.map((vertex) => ({ ...vertex })), bones: structuredClone(rest.bones) };
  // A vertex between hair and another layer goes with the other layer.
  const layer_by_vertex = new Map<VertexId, Layer>();
  for (const stroke of rest.strokes) {
    for (const id of [stroke.p0_vertex, stroke.p3_vertex]) {
      const known_layer = layer_by_vertex.get(id);
      if (known_layer === undefined || known_layer === "hair") layer_by_vertex.set(id, stroke.layer);
    }
  }
  // The head's points and the arm's are never the same ones: head_turn_weights is 0 on the arm layer.
  const turned_point = (point: V3, layer: Layer): V3 => {
    if (layer === "arm") {
      if (arm_joints === null) return point;
      return moved_with_right_arm(point, body_pose.right_arm, arm_joints);
    }
    if (!head_is_turned) return point;
    return turned_with_head(point, head_pose, head_turn_weights(layer, point));
  };
  const turned_vertex_point = (id: VertexId, point: V3): V3 => turned_point(point, layer_by_vertex.get(id) ?? "skin");
  const turned_handle_offsets = (stroke: Stroke, p0: V3, p3: V3, offsets: StrokeHandleOffsets): StrokeHandleOffsets => {
    const p1 = v3_add(third_of_the_way(p0, p3), offsets.d0);
    const p2 = v3_add(third_of_the_way(p3, p0), offsets.d3);
    const turned_p0 = turned_vertex_point(stroke.p0_vertex, p0);
    const turned_p3 = turned_vertex_point(stroke.p3_vertex, p3);
    return {
      d0: v3_sub(turned_point(p1, stroke.layer), third_of_the_way(turned_p0, turned_p3)),
      d3: v3_sub(turned_point(p2, stroke.layer), third_of_the_way(turned_p3, turned_p0)),
    };
  };
  const moved_shape_position = (vertex: Vertex): V3 => {
    if (vertex.moved_shape_offset === undefined) return vertex.position;
    return v3_add(vertex.position, vertex.moved_shape_offset);
  };

  // The head's points count as moved also while only the arm moves: a blink writes to its lines.
  const point_is_unmoved = (point: V3, layer: Layer): boolean => {
    if (layer === "arm") return arm_joints === null || arm_point_is_unmoved(point, arm_joints);
    const weights = head_turn_weights(layer, point);
    return weights.skull_joint === 0 && weights.base_joint === 0;
  };
  const stroke_is_unmoved = (stroke: Stroke): boolean => {
    if (stroke.on_surface === true) return false; // it lies on patches that may move
    if (stroke.moved_shape_handle_offsets !== undefined || stroke.closes_onto_stroke !== undefined) return false;
    const p0_vertex = vertex_by_id(rest, stroke.p0_vertex);
    const p3_vertex = vertex_by_id(rest, stroke.p3_vertex);
    for (const vertex of [p0_vertex, p3_vertex]) {
      if (vertex.bone_id !== SKULL_BONE_ID || vertex.moved_shape_offset !== undefined) return false;
      if (!point_is_unmoved(vertex.position, layer_by_vertex.get(vertex.id) ?? "skin")) return false;
    }
    const p1 = v3_add(third_of_the_way(p0_vertex.position, p3_vertex.position), stroke.d0);
    const p2 = v3_add(third_of_the_way(p3_vertex.position, p0_vertex.position), stroke.d3);
    return point_is_unmoved(p1, stroke.layer) && point_is_unmoved(p2, stroke.layer);
  };
  // Never written by the pin pass below: it moves only what hangs on a moved line or surface.
  const shared_strokes = strokes_independent_of_others(rest, rest.strokes.filter(stroke_is_unmoved));
  copy.strokes = rest.strokes.map((stroke) => (shared_strokes.has(stroke) ? stroke : { ...stroke }));

  for (const stroke of copy.strokes) {
    if (shared_strokes.has(stroke)) continue;
    const p0_vertex = vertex_by_id(rest, stroke.p0_vertex);
    const p3_vertex = vertex_by_id(rest, stroke.p3_vertex);
    // The eyeballs' and the ball's lines are moved by their bone.
    if (p0_vertex.bone_id !== SKULL_BONE_ID || p3_vertex.bone_id !== SKULL_BONE_ID) continue;
    const turned = turned_handle_offsets(stroke, p0_vertex.position, p3_vertex.position, { d0: stroke.d0, d3: stroke.d3 });
    const moved_offsets = stroke.moved_shape_handle_offsets;
    if (moved_offsets !== undefined) {
      const moved = { d0: v3_add(stroke.d0, moved_offsets.d0), d3: v3_add(stroke.d3, moved_offsets.d3) };
      const turned_moved = turned_handle_offsets(stroke, moved_shape_position(p0_vertex), moved_shape_position(p3_vertex), moved);
      stroke.moved_shape_handle_offsets = { d0: v3_sub(turned_moved.d0, turned.d0), d3: v3_sub(turned_moved.d3, turned.d3) };
    }
    stroke.d0 = turned.d0;
    stroke.d3 = turned.d3;
    // Two handles turned by different weights are no longer one.
    delete stroke.has_one_handle;
  }
  for (const vertex of copy.vertices) {
    if (vertex.bone_id !== SKULL_BONE_ID) continue;
    const rest_vertex = vertex_by_id(rest, vertex.id);
    vertex.position = turned_vertex_point(vertex.id, rest_vertex.position);
    if (rest_vertex.moved_shape_offset !== undefined) {
      vertex.moved_shape_offset = v3_sub(turned_vertex_point(vertex.id, moved_shape_position(rest_vertex)), vertex.position);
    }
  }
  copy.bones = copy.bones.filter((bone) => bone.id !== TURNED_HEAD_BONE_ID); // a copy with a moved arm has one
  copy.bones.push(turned_head_bone(head_pose));
  for (const bone of copy.bones) {
    if (bone.id === EYEBALL_BONE_ID || bone.id === MIRRORED_EYEBALL_BONE_ID) bone.parent_id = TURNED_HEAD_BONE_ID;
  }
  take_built_patch_geometries(copy, () => rest);
  // Until the pins rest: a pin left on its way would move at a later blink or flutter.
  for (let pass = 0; pass < PIN_PASSES_AT_MOST; pass++) {
    const pins_moved_vertices = update_pinned_vertex_positions(copy);
    begin_patch_geometry_check_pass(document_patch_geometry_cache(copy), copy);
    if (!pins_moved_vertices) break;
  }
  for (const stroke of shared_strokes) {
    for (const id of [stroke.p0_vertex, stroke.p3_vertex]) {
      if (!points_equal(vertex_by_id(copy, id).position, vertex_by_id(rest, id).position)) throw new Error(`shared stroke ${stroke.id} moved with the head or the arm`);
    }
  }
  set_shared_strokes(copy, rest, shared_strokes);
  return copy;
}

// The posed copy with the head of `head_copy` and the right arm of `arm_copy`, which has the head at
// rest. No line and no surface is made: the copy has the lines and the built patches of those two.
// Null when the arm carries something of the rest of her along, or the head something of the arm: then
// neither copy has that in its place.
export function posed_copy_from_parts(head_copy: TabletDocument, arm_copy: TabletDocument): TabletDocument | null {
  const arm_vertices = new Set<VertexId>();
  const other_vertices = new Set<VertexId>();
  for (const stroke of head_copy.strokes) {
    const vertices_of_part = stroke.layer === "arm" ? arm_vertices : other_vertices;
    vertices_of_part.add(stroke.p0_vertex);
    vertices_of_part.add(stroke.p3_vertex);
  }
  const arm_strokes = new Set(head_copy.strokes.filter((stroke) => stroke.layer === "arm").map((stroke) => stroke.id));
  const patch_is_on_arm = (patch: Patch): boolean => patch.strokes.some((id) => arm_strokes.has(id));
  const stroke_index = new Map(head_copy.strokes.map((stroke, i) => [stroke.id, i]));
  const line_is_same_in_both = (id: StrokeId): boolean => {
    const i = stroke_index.get(id);
    if (i === undefined) throw new Error(`no stroke ${id} in the posed copy`);
    const in_head_copy = stroke_control_points(head_copy.strokes[i], head_copy);
    const in_arm_copy = stroke_control_points(arm_copy.strokes[i], arm_copy);
    return points_equal(in_head_copy.p0, in_arm_copy.p0) && points_equal(in_head_copy.p1, in_arm_copy.p1)
      && points_equal(in_head_copy.p2, in_arm_copy.p2) && points_equal(in_head_copy.p3, in_arm_copy.p3);
  };
  // A surface with sides of both parts, and what lies on it, is right only where neither moves its sides.
  for (const patch of head_copy.patches) {
    const has_sides_of_both_parts = patch_is_on_arm(patch) && !patch.strokes.every((id) => arm_strokes.has(id));
    if (has_sides_of_both_parts && !patch.strokes.every(line_is_same_in_both)) return null;
  }
  // A point of one part pinned on the other part rests where its own copy has it only when the line or
  // the surface it is on is the same in both.
  for (const pin of head_copy.vertex_pins) {
    const vertices_of_other_part = arm_strokes.has(pin.host_stroke) ? other_vertices : arm_vertices;
    if (vertices_of_other_part.has(pin.vertex) && !line_is_same_in_both(pin.host_stroke)) return null;
  }
  for (const pin of head_copy.vertex_surface_pins) {
    const host = patch_by_id(head_copy, pin.patch);
    if (host === null) continue;
    const vertices_of_other_part = patch_is_on_arm(host) ? other_vertices : arm_vertices;
    if (vertices_of_other_part.has(pin.vertex) && !host.strokes.every(line_is_same_in_both)) return null;
  }
  // The pin pass writes vertices, so the copy has its own.
  const vertices: Vertex[] = [];
  for (let i = 0; i < head_copy.vertices.length; i++) {
    const vertex = head_copy.vertices[i];
    const arm_vertex = arm_copy.vertices[i];
    if (arm_vertex.id !== vertex.id) throw new Error(`vertex ${vertex.id} is not at the same index in both copies`);
    // Where the arm meets the trunk the two parts share points, which neither may move.
    const is_on_both_parts = arm_vertices.has(vertex.id) && other_vertices.has(vertex.id);
    if (is_on_both_parts && !points_equal(vertex.position, arm_vertex.position)) return null;
    vertices.push(arm_vertices.has(vertex.id) ? { ...arm_vertex } : { ...vertex });
  }
  const copy_with_layer = (layer: Layer): TabletDocument => (layer === "arm" ? arm_copy : head_copy);
  const strokes = head_copy.strokes.map((stroke, i) => copy_with_layer(stroke.layer).strokes[i]);
  // Several copies have these lines now: a write to one would change the others too, so it throws.
  for (const stroke of strokes) Object.freeze(stroke);
  const copy: TabletDocument = { ...head_copy, vertices, strokes, bones: structuredClone(head_copy.bones) };
  take_built_patch_geometries(copy, (patch) => (patch_is_on_arm(patch) ? arm_copy : head_copy));
  if (update_pinned_vertex_positions(copy)) throw new Error("a pinned point moved in a copy made from parts");
  begin_patch_geometry_check_pass(document_patch_geometry_cache(copy), copy);
  set_shared_strokes_of_parts(copy, head_copy, (stroke) => copy_with_layer(stroke.layer));
  return copy;
}
