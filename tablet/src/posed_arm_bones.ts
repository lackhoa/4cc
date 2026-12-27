// The posed bones: her right arm's bone mesh moved to one arm pose, for the frames that draw a
// posed copy (posed_copy.ts). Every bone stays rigid. The skin twists along the forearm, which a bone
// cannot do: the radius and the ulna cross instead, their upper ends staying at the elbow and
// their lower ends going round with the hand.
import { TabletDocument, mirrored_across_midline } from "./document";
import { limb_part_of_bone_name } from "./limb_bone_names";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_normalize, v3_scale, v3_sub } from "./math";
import { ArmJoints, ArmTurnWeights, HAND_WEIGHTS, RightArmPose, arm_joints_of_document, rotated_about_axis, turned_at_arm_joints } from "./posed_copy";
import { ReferenceMesh, reference_mesh_from_positions } from "./reference";

// An end of a forearm bone is the middle of its last centimetre.
const FOREARM_BONE_END_LENGTH = 0.01;
const ELBOW_ONLY_WEIGHTS: ArmTurnWeights = { elbow: 1, forearm_twist: 0, wrist: 0 };

// Takes a point of a right arm bone mirrored to the stored side, and gives its place on the right.
type BoneMovement = (on_stored_side: V3) => V3;

// `right_arm_mesh`: the arm's imported bones on the mirrored side, at rest.
export function posed_right_arm_bones(right_arm_mesh: ReferenceMesh, stored: TabletDocument, arm_pose: RightArmPose): ReferenceMesh {
  const bone_names = right_arm_mesh.triangle_bone_names;
  if (bone_names === undefined) throw new Error("the right arm's bone mesh does not say which bone each triangle is of");
  const joints = arm_joints_of_document(stored);
  const corners_by_bone_name = new Map<string, V3[]>();
  bone_names.forEach((bone_name, triangle) => {
    const corners = corners_by_bone_name.get(bone_name) ?? [];
    corners_by_bone_name.set(bone_name, corners);
    corners.push(...right_arm_mesh.triangle_positions.slice(3 * triangle, 3 * triangle + 3));
  });
  // The triangles of a bone share their corners' position objects, so each corner is moved once.
  const moved_positions = new Map<V3, V3>();
  for (const [bone_name, corners] of corners_by_bone_name) {
    const movement = movement_of_arm_bone(bone_name, corners.map(mirrored_across_midline), arm_pose, joints);
    for (const corner of corners) {
      if (!moved_positions.has(corner)) moved_positions.set(corner, movement(mirrored_across_midline(corner)));
    }
  }
  const positions = right_arm_mesh.triangle_positions.map((corner) => moved_positions.get(corner)!);
  return reference_mesh_from_positions(positions, positions.map((_, index) => index), right_arm_mesh.triangle_colors);
}

// The scapula and the humerus stand still: no angle of the pose moves the shoulder.
function movement_of_arm_bone(bone_name: string, corners_on_stored_side: V3[], arm_pose: RightArmPose, joints: ArmJoints): BoneMovement {
  const limb_part = limb_part_of_bone_name(bone_name);
  if (limb_part === "hand") return (point) => turned_at_arm_joints(point, arm_pose, joints, HAND_WEIGHTS);
  if (limb_part === "forearm") return movement_of_forearm_bone(bone_name, corners_on_stored_side, arm_pose, joints);
  return mirrored_across_midline;
}

function movement_of_forearm_bone(bone_name: string, corners_on_stored_side: V3[], arm_pose: RightArmPose, joints: ArmJoints): BoneMovement {
  const twist_angle = arm_pose.forearm_twist_turns * 2 * Math.PI;
  const distances_below_elbow = corners_on_stored_side.map((corner) => v3_dot(v3_sub(corner, joints.elbow), joints.forearm_direction));
  const upper_limit = Math.min(...distances_below_elbow) + FOREARM_BONE_END_LENGTH;
  const lower_limit = Math.max(...distances_below_elbow) - FOREARM_BONE_END_LENGTH;
  const upper_end = middle_of_points(corners_on_stored_side.filter((_, index) => distances_below_elbow[index] < upper_limit));
  const lower_end = middle_of_points(corners_on_stored_side.filter((_, index) => distances_below_elbow[index] > lower_limit));
  const twisted_lower_end = rotated_about_axis(lower_end, joints.elbow, joints.forearm_direction, twist_angle);

  const bone_direction = v3_normalize(v3_sub(lower_end, upper_end));
  const twisted_bone_direction = v3_normalize(v3_sub(twisted_lower_end, upper_end));
  const swing_cross = v3_cross(bone_direction, twisted_bone_direction);
  const swing_axis = v3_normalize(swing_cross);
  const swing_angle = Math.atan2(v3_length(swing_cross), v3_dot(bone_direction, twisted_bone_direction));
  // The radius carries the hand, so it also turns about its own length. The ulna does not.
  let own_turn_angle = 0;
  if (bone_name.startsWith("Radius")) own_turn_angle = twist_angle;

  return (point) => {
    const turned = rotated_about_axis(point, upper_end, bone_direction, own_turn_angle);
    const swung = rotated_about_axis(turned, upper_end, swing_axis, swing_angle);
    return turned_at_arm_joints(swung, arm_pose, joints, ELBOW_ONLY_WEIGHTS);
  };
}

function middle_of_points(points: V3[]): V3 {
  return v3_scale(points.reduce(v3_add, v3(0, 0, 0)), 1 / points.length);
}
