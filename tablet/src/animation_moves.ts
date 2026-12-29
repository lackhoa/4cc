// The frames between two keys: how a pose value gets from one key to the next. Without a PoseMove
// it holds and then jumps. With one, the last frames before the key are the wind-up (a little the
// other way) and the move, and the frames after it are the overshoot, which swings back.
//
// A key is always exact: its own frame shows its value, whatever the moves before and after it add.
// A move takes frames only from the hold before it, so it never shifts anything in time.
import type { AnimationKey, AnimationPoseValues, AnimationTrack, DocumentAnimation } from "./animation";

export type MoveKind = "hold_then_jump" | "even" | "slow_start" | "slow_start_and_end";

// How she gets into the pose that starts at `frame`. It counts for the values with a key there.
export type PoseMove = {
  frame: number;
  kind: MoveKind;
  move_frame_count: number; // between the two keys; hold_then_jump has none
  // Fractions of the way from the value before to the new one.
  wind_up_fraction: number;
  wind_up_frame_count: number;
  overshoot_fraction: number;
};

export type PoseMoveSettings = Omit<PoseMove, "frame">;

export const HOLD_THEN_JUMP: Readonly<PoseMoveSettings> = {
  kind: "hold_then_jump", move_frame_count: 3, wind_up_fraction: 0, wind_up_frame_count: 3, overshoot_fraction: 0,
};

// How heavy a part of her body is: a heavy one takes longer to swing back from an overshoot.
export type PartWeight = "light" | "normal" | "heavy";
export type BodyPart = "head" | "eyes" | "arm" | "hand";
export type PartWeights = Record<BodyPart, PartWeight>;

export const PART_WEIGHTS_WHEN_NOT_SET: Readonly<PartWeights> = { head: "normal", eyes: "normal", arm: "normal", hand: "normal" };

const SWINGS_PER_SECOND: Readonly<Record<PartWeight, number>> = { light: 5, normal: 3, heavy: 2 };
const DAMPING_RATIO = 0.5;
// An overshoot is over when no more than this fraction of it can be left.
const OVERSHOOT_IS_OVER_BELOW = 0.02;
// Cut off by the next move, an overshoot shrinks to nothing over this many frames.
const OVERSHOOT_FADE_FRAME_COUNT = 3;
const SLOW_START_EXPONENT = 1.8;

type MovedValue = {
  body_part: BodyPart;
  // The hard ends: shut eyes cannot shut further, and an elbow does not bend backward.
  min: number;
  max: number;
};

// The values that move. The others (the moved shape, the ball) hold and jump whatever the pose says.
const MOVED_VALUES: Partial<Record<keyof AnimationPoseValues, MovedValue>> = {
  head_yaw_turns: { body_part: "head", min: -Infinity, max: Infinity },
  head_nod_turns: { body_part: "head", min: -Infinity, max: Infinity },
  head_roll_turns: { body_part: "head", min: -Infinity, max: Infinity },
  blink_weight: { body_part: "eyes", min: 0, max: 1 },
  eye_yaw_turns: { body_part: "eyes", min: -Infinity, max: Infinity },
  eye_pitch_turns: { body_part: "eyes", min: -Infinity, max: Infinity },
  arm_elbow_turns: { body_part: "arm", min: 0, max: Infinity },
  arm_forearm_twist_turns: { body_part: "arm", min: -Infinity, max: Infinity },
  arm_wrist_turns: { body_part: "hand", min: -Infinity, max: Infinity },
};

function eased(kind: MoveKind, share_of_time: number): number {
  switch (kind) {
    case "hold_then_jump": return 0;
    case "even": return share_of_time;
    case "slow_start": return share_of_time ** SLOW_START_EXPONENT;
    case "slow_start_and_end": return share_of_time * share_of_time * (3 - 2 * share_of_time);
  }
}

// A damped spring that was kicked: 0 at the start, 1 at its furthest, then back past 0 and to rest.
export function overshoot_swing(part_weight: PartWeight, seconds: number): number {
  const turns_per_second = 2 * Math.PI * SWINGS_PER_SECOND[part_weight];
  const damped_speed = turns_per_second * Math.sqrt(1 - DAMPING_RATIO * DAMPING_RATIO);
  const kicked = (t: number): number => Math.exp(-DAMPING_RATIO * turns_per_second * t) * Math.sin(damped_speed * t);
  const seconds_to_furthest = Math.acos(DAMPING_RATIO) / damped_speed;
  const furthest = kicked(seconds_to_furthest);
  const most_that_is_left = Math.exp(-DAMPING_RATIO * turns_per_second * seconds) / furthest;
  if (most_that_is_left < OVERSHOOT_IS_OVER_BELOW) return 0;
  return kicked(seconds) / furthest;
}

function pose_move_at_frame(animation: DocumentAnimation, frame: number): PoseMoveSettings {
  return animation.pose_moves?.find((move) => move.frame === frame) ?? HOLD_THEN_JUMP;
}

// The frames that the wind-up and the move into a key take, out of `room`, the frames that the key
// before it is held after its own. The move comes first: the wind-up gets what it leaves.
type FramesBeforeKey = { wind_up_frame_count: number; move_frame_count: number };

function frames_before_key(move: PoseMoveSettings, room: number): FramesBeforeKey {
  let move_frame_count = 0;
  if (move.kind !== "hold_then_jump") move_frame_count = Math.min(move.move_frame_count, room);
  let wind_up_frame_count = 0;
  if (move.wind_up_fraction !== 0) wind_up_frame_count = Math.min(move.wind_up_frame_count, room - move_frame_count);
  return { wind_up_frame_count, move_frame_count };
}

// One stretch of a track: from a key up to the frame before the next one. The loop goes round, so
// the key after the last is the first, one round later.
type KeyStretch = {
  value_before: number; // of the key before this one
  key: AnimationKey;
  next_key: AnimationKey;
  held_frame_count: number; // from `key` up to the frame before the next key
};

function key_stretch_at_frame(animation: DocumentAnimation, keys: readonly AnimationKey[], frame: number): KeyStretch {
  const index_of_next_key = keys.findIndex((key) => key.frame > frame);
  const index = index_of_next_key === -1 ? keys.length - 1 : index_of_next_key - 1;
  const key = keys[index];
  const next_key = keys[(index + 1) % keys.length];
  const next_frame = index === keys.length - 1 ? next_key.frame + animation.frame_count : next_key.frame;
  return { value_before: keys.at(index - 1)!.value, key, next_key, held_frame_count: next_frame - key.frame };
}

// What the track shows at `frame`, a frame of the loop.
export function moving_track_value_at_frame(animation: DocumentAnimation, track: AnimationTrack, part_weights: PartWeights, frame: number): number {
  // Before the first key a value is at rest.
  if (track.keys.length === 0 || frame < track.keys[0].frame) return 0;
  const { value_before, key, next_key, held_frame_count } = key_stretch_at_frame(animation, track.keys, frame);
  const moved_value = MOVED_VALUES[track.pose_value];
  const frames_after_key = frame - key.frame;
  if (moved_value === undefined || animation.pose_moves === undefined || frames_after_key === 0) return key.value;

  const next_move = pose_move_at_frame(animation, next_key.frame);
  const way = next_key.value - key.value;
  let taken: FramesBeforeKey = { wind_up_frame_count: 0, move_frame_count: 0 };
  if (way !== 0) taken = frames_before_key(next_move, held_frame_count - 1);
  const { wind_up_frame_count, move_frame_count } = taken;
  const first_move_frame = held_frame_count - move_frame_count; // counted from the key, as below
  const first_wind_up_frame = first_move_frame - wind_up_frame_count;

  let value: number;
  const wound_up_value = wind_up_frame_count === 0 ? key.value : key.value - next_move.wind_up_fraction * way;
  if (frames_after_key >= first_move_frame) {
    const share_of_time = (frames_after_key - first_move_frame + 1) / (move_frame_count + 1);
    value = wound_up_value + (next_key.value - wound_up_value) * eased(next_move.kind, share_of_time);
  } else if (frames_after_key >= first_wind_up_frame) {
    const share_of_time = (frames_after_key - first_wind_up_frame + 1) / wind_up_frame_count;
    value = key.value + (wound_up_value - key.value) * Math.sin((share_of_time * Math.PI) / 2);
  } else {
    const { overshoot_fraction } = pose_move_at_frame(animation, key.frame);
    const swing = overshoot_swing(part_weights[moved_value.body_part], frames_after_key / animation.frames_per_second);
    const fade = Math.min(1, (first_wind_up_frame - frames_after_key) / OVERSHOOT_FADE_FRAME_COUNT);
    value = key.value + overshoot_fraction * (key.value - value_before) * swing * fade;
  }
  return Math.min(moved_value.max, Math.max(moved_value.min, value));
}

// The frames that the wind-up and the move into the pose at `pose_frame` take: the most of all the
// values that move there. `room`: the frames they could take. Null: no value moves into that pose.
export type FramesBeforePose = FramesBeforeKey & { room: number };

export function frames_before_pose(animation: DocumentAnimation, pose_frame: number): FramesBeforePose | null {
  const move = pose_move_at_frame(animation, pose_frame);
  let most: FramesBeforePose | null = null;
  for (const track of animation.tracks) {
    if (MOVED_VALUES[track.pose_value] === undefined) continue;
    const index = track.keys.findIndex((key) => key.frame === pose_frame);
    if (index === -1) continue;
    const key_before = track.keys.at(index - 1)!;
    if (key_before.value === track.keys[index].value) continue;
    const frame_of_key_before = index === 0 ? key_before.frame - animation.frame_count : key_before.frame;
    const room = pose_frame - frame_of_key_before - 1;
    if (most === null || room > most.room) most = { ...frames_before_key(move, room), room };
  }
  return most;
}
