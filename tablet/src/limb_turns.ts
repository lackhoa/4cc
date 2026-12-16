// The fitted man's arms and legs turned to lie on the drawing's. The fit leaves them in the
// man's own directions (posed_body_landmarks in body_fit.ts); here each part of a limb gets one
// stiff turn about the joint it hangs on, the smallest that points it the way it is drawn. A part
// also follows the turns of the parts before it.
// A bone takes its part's turns whole (LandmarkFit.imported_mesh_turns); the skin and the lines
// take them spread out over a length near the joint, so they bend there and do not tear.
// No DOM here: scripts run this under node.
import { BodyLandmark, BodyLandmarkName, template_named_vertex_world_position } from "./body_landmarks";
import { ImportedMeshTurns, JointTurn, TabletDocument } from "./document";
import { LimbPartName, limb_part_of_bone_name } from "./limb_bone_names";
import { ThinPlateWarp, point_turned_about_joint, thin_plate_warp_point } from "./landmark_fit";
import { V3, v3_add, v3_cross, v3_dot, v3_length, v3_normalize, v3_rotate_about_axis, v3_sub } from "./math";

// One part of a limb: the joint it turns about, and the two landmarks whose drawn direction it
// takes. The spread: the distances from the joint, along the limb, where the turn starts and
// where it is whole (world units; below 0 = before the joint).
type LimbPart = {
  name: LimbPartName;
  joint_name: BodyLandmarkName;
  direction_from_name: BodyLandmarkName;
  direction_to_name: BodyLandmarkName;
  spread_start_distance: number;
  spread_end_distance: number;
};

// From the body outward. The upper arm and the thigh start to turn below their joint, where the
// skin of the trunk ends: the trunk's lines stay on their marks.
export const ARM_PARTS: readonly LimbPart[] = [
  { name: "upper_arm", joint_name: "shoulder_joint", direction_from_name: "shoulder_joint", direction_to_name: "elbow", spread_start_distance: 0.04, spread_end_distance: 0.15 },
  { name: "forearm", joint_name: "elbow", direction_from_name: "elbow", direction_to_name: "wrist", spread_start_distance: -0.03, spread_end_distance: 0.03 },
  { name: "hand", joint_name: "wrist", direction_from_name: "wrist", direction_to_name: "middle_finger_tip", spread_start_distance: -0.018, spread_end_distance: 0.018 },
];
export const LEG_PARTS: readonly LimbPart[] = [
  { name: "thigh", joint_name: "hip_joint", direction_from_name: "hip_joint", direction_to_name: "knee", spread_start_distance: 0.075, spread_end_distance: 0.25 },
  { name: "shin", joint_name: "knee", direction_from_name: "knee", direction_to_name: "ankle", spread_start_distance: -0.05, spread_end_distance: 0.05 },
  { name: "foot", joint_name: "ankle", direction_from_name: "heel", direction_to_name: "big_toe_tip", spread_start_distance: -0.02, spread_end_distance: 0.02 },
];

// One part's own turn, in the fitted man's pose, and the direction along the limb its spread is
// measured in.
export type LimbPartTurn = {
  part: LimbPart;
  joint_turn: JointTurn;
  spread_direction: V3;
};

function smallest_turn_between_directions(joint_position: V3, from: V3, to: V3): JointTurn {
  const cross = v3_cross(from, to);
  const sine = v3_length(cross);
  if (sine === 0) return { joint_position, axis: { x: 1, y: 0, z: 0 }, angle: 0 };
  return { joint_position, axis: v3_normalize(cross), angle: Math.atan2(sine, v3_dot(from, to)) };
}

// The turns of one limb's parts, from the body outward. `warp` is the fit that moves the limb. A
// part whose drawn direction lacks a landmark (removed) gets a turn of angle 0.
export function limb_part_turns(man_document: TabletDocument, warp: ThinPlateWarp, drawn_landmarks: readonly BodyLandmark[], parts: readonly LimbPart[]): LimbPartTurn[] {
  const fitted_position = (name: BodyLandmarkName): V3 => thin_plate_warp_point(warp, template_named_vertex_world_position(man_document, name));
  const fitted_direction = (part: LimbPart): V3 => v3_normalize(v3_sub(fitted_position(part.direction_to_name), fitted_position(part.direction_from_name)));
  const part_turns: LimbPartTurn[] = [];
  for (const part of parts) {
    const from_direction = fitted_direction(part);
    const drawn_from = drawn_landmarks.find((landmark) => landmark.vertex_name === part.direction_from_name);
    const drawn_to = drawn_landmarks.find((landmark) => landmark.vertex_name === part.direction_to_name);
    let to_direction = from_direction;
    if (drawn_from !== undefined && drawn_to !== undefined) {
      to_direction = v3_normalize(v3_sub(drawn_to.target_position, drawn_from.target_position));
      // The parts before this one turn it too, after its own turn: their share is taken out.
      for (const { joint_turn } of part_turns) to_direction = v3_rotate_about_axis(to_direction, joint_turn.axis, -joint_turn.angle);
    }
    part_turns.push({
      part,
      joint_turn: smallest_turn_between_directions(fitted_position(part.joint_name), from_direction, to_direction),
      spread_direction: spread_direction_of_part(part, parts, fitted_direction),
    });
  }
  return part_turns;
}

// Along the limb at the part's joint: across the plane that halves the bend between the part
// before and this one. At the ankle it is the shin's own direction: the heel and the toes
// both lie below the joint, on two sides of it.
function spread_direction_of_part(part: LimbPart, parts: readonly LimbPart[], fitted_direction: (part: LimbPart) => V3): V3 {
  const place = parts.indexOf(part);
  if (place === 0) return fitted_direction(part);
  const direction_before = fitted_direction(parts[place - 1]);
  if (part.name === "foot") return direction_before;
  return v3_normalize(v3_add(direction_before, fitted_direction(part)));
}

// 0 before the spread, 1 after it, smooth between.
function turn_share_at_point(part_turn: LimbPartTurn, p: V3): number {
  const { spread_start_distance, spread_end_distance } = part_turn.part;
  const distance = v3_dot(v3_sub(p, part_turn.joint_turn.joint_position), part_turn.spread_direction);
  const share = Math.min(1, Math.max(0, (distance - spread_start_distance) / (spread_end_distance - spread_start_distance)));
  return share * share * (3 - 2 * share);
}

// The turns at a point of the limb's skin or lines as the fit put it, in the order they are
// applied. The outermost part turns first, so each joint is still where the fit put it when its
// turn comes.
function turns_at_point(part_turns: readonly LimbPartTurn[], p: V3): JointTurn[] {
  const joint_turns = part_turns.map((part_turn) => ({ ...part_turn.joint_turn, angle: part_turn.joint_turn.angle * turn_share_at_point(part_turn, p) }));
  return joint_turns.filter((joint_turn) => joint_turn.angle !== 0).reverse();
}

// Where a point of the limb's skin or lines lands, from where the fit put it.
export function limb_point_turned(part_turns: readonly LimbPartTurn[], p: V3): V3 {
  return point_with_turns(turns_at_point(part_turns, p), p);
}

export function point_with_turns(joint_turns: readonly JointTurn[], p: V3): V3 {
  return joint_turns.reduce((turned, joint_turn) => point_turned_about_joint(joint_turn, turned), p);
}

const INVERSE_SAMPLES_PER_PART = 20;
const INVERSE_HALVINGS = 30;

// The point the fit has to give so that limb_point_turned puts it on `target`; of several (the
// skin folds over itself at a strongly bent joint) the one nearest to `near`.
// The turn at a point depends on how far down the limb the point is. Down the limb the shares
// rise from 0 to 1 one part after the other, so their sum says what each one is, and each sum
// gives one point: the target with those turns taken back out. The point looked for is one
// whose own shares have that sum. There is always one: at sum 0 the point's own sum is not
// smaller, at the largest sum it is not larger.
export function limb_point_before_turn(part_turns: readonly LimbPartTurn[], target: V3, near: V3): V3 {
  const point_for_sum = (share_sum: number): V3 => {
    const joint_turns = part_turns.map(({ joint_turn }, place) => ({ ...joint_turn, angle: joint_turn.angle * Math.min(1, Math.max(0, share_sum - place)) }));
    return point_with_turns_undone(joint_turns.reverse(), target);
  };
  const own_sum_excess = (share_sum: number): number => {
    const point = point_for_sum(share_sum);
    return part_turns.reduce((sum, part_turn) => sum + turn_share_at_point(part_turn, point), 0) - share_sum;
  };
  let nearest = point_for_sum(part_turns.length);
  let nearest_distance = Infinity;
  for (let sample = 0; sample < INVERSE_SAMPLES_PER_PART * part_turns.length; sample++) {
    let low = sample / INVERSE_SAMPLES_PER_PART;
    let high = (sample + 1) / INVERSE_SAMPLES_PER_PART;
    const is_positive_at_low = own_sum_excess(low) >= 0;
    if (is_positive_at_low === own_sum_excess(high) > 0) continue;
    for (let halving = 0; halving < INVERSE_HALVINGS; halving++) {
      const middle = (low + high) / 2;
      if (own_sum_excess(middle) >= 0 === is_positive_at_low) low = middle;
      else high = middle;
    }
    const point = point_for_sum(low);
    const distance = v3_length(v3_sub(point, near));
    if (distance >= nearest_distance) continue;
    nearest = point;
    nearest_distance = distance;
  }
  return nearest;
}

// The whole turns a bone of this part gets, in the order they are applied: its own first, then
// those of the parts before it.
export function whole_turns_of_limb_part(part_turns: readonly LimbPartTurn[], part_name: LimbPartName): JointTurn[] {
  const place = part_turns.findIndex(({ part }) => part.name === part_name);
  return part_turns.slice(0, place + 1).map((part_turn) => part_turn.joint_turn).reverse();
}

export function point_with_turns_undone(joint_turns: readonly JointTurn[], p: V3): V3 {
  return joint_turns.reduceRight((turned, joint_turn) => point_turned_about_joint({ ...joint_turn, angle: -joint_turn.angle }, turned), p);
}

// The whole turns of the limb's bones among `object_names`, one entry per part, as a landmark
// fit stores them. A part that does not turn has no entry.
export function imported_mesh_turns_of_limb(part_turns: readonly LimbPartTurn[], object_names: readonly string[]): ImportedMeshTurns[] {
  const imported_mesh_turns: ImportedMeshTurns[] = [];
  for (const { part } of part_turns) {
    const joint_turns = whole_turns_of_limb_part(part_turns, part.name).filter((joint_turn) => joint_turn.angle !== 0);
    const names_of_part = object_names.filter((object_name) => limb_part_of_bone_name(object_name) === part.name);
    if (joint_turns.length === 0 || names_of_part.length === 0) continue;
    imported_mesh_turns.push({ imported_mesh_names: names_of_part, joint_turns: structuredClone(joint_turns) });
  }
  return imported_mesh_turns;
}
