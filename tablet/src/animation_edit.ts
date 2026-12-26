// The edits of the animation editor (the pose panel, src/pose_panel.ts) on a document's
// `animations`, as plain data: nothing here touches the page, the drawing or the history. Every
// function returns new animations and leaves the given ones as they are.
//
// An animation is edited as a list of poses and written back as stepped tracks (animation.ts).
// The moved shape is not part of a pose: its tracks stay as they are.
import { AnimationKey, AnimationLoopPart, AnimationPoseValues, AnimationTrack, DocumentAnimation, POSE_VALUES_AT_REST, animation_has_poses, held_pose_values_at_frame, pose_boxes_of_animation } from "./animation";

export type AnimationPose = { held_frame_count: number; pose_values: AnimationPoseValues };

export type PoseValueName = keyof AnimationPoseValues;

const NEW_ANIMATION_FRAME_COUNT = 12;
const NEW_ANIMATION_FRAMES_PER_SECOND = 12;
// The length of a pose added while none is marked.
export const NEW_POSE_FRAME_COUNT = 3;

export function poses_of_animation(animation: DocumentAnimation): AnimationPose[] {
  return pose_boxes_of_animation(animation).map((box) => ({
    held_frame_count: box.last_frame - box.first_frame + 1,
    pose_values: held_pose_values_at_frame(animation, box.first_frame),
  }));
}

// The animation with these poses in place of its own. It keeps the tracks it has and gets one for
// each other value that is not 0 somewhere. It always has one for the turn of the head, which also
// marks the start of a pose equal to the one before it: a pose starts where a track has a key.
export function animation_with_poses_replaced(animation: DocumentAnimation, poses: readonly AnimationPose[]): DocumentAnimation {
  const first_frames: number[] = [];
  let frame_count = 0;
  for (const pose of poses) {
    first_frames.push(frame_count);
    frame_count += pose.held_frame_count;
  }

  const pose_values_with_track = animation.tracks.map((track) => track.pose_value);
  for (const name of Object.keys(POSE_VALUES_AT_REST) as PoseValueName[]) {
    if (name === "moved_shape_mix" || pose_values_with_track.includes(name)) continue;
    const is_needed = name === "head_yaw_turns" || poses.some((pose) => pose.pose_values[name] !== 0);
    if (is_needed) pose_values_with_track.push(name);
  }

  const frames_with_key = new Set<number>();
  const tracks: AnimationTrack[] = pose_values_with_track.map((name) => {
    if (name === "moved_shape_mix") return animation.tracks.find((track) => track.pose_value === name)!;
    const keys: AnimationKey[] = [];
    for (const [i, pose] of poses.entries()) {
      const value = pose.pose_values[name];
      if (i > 0 && value === poses[i - 1].pose_values[name]) continue;
      keys.push({ frame: first_frames[i], value });
      frames_with_key.add(first_frames[i]);
    }
    return { pose_value: name, keys };
  });

  const head_yaw_keys = tracks.find((track) => track.pose_value === "head_yaw_turns")!.keys;
  for (const [i, pose] of poses.entries()) {
    if (frames_with_key.has(first_frames[i])) continue;
    head_yaw_keys.push({ frame: first_frames[i], value: pose.pose_values.head_yaw_turns });
  }
  head_yaw_keys.sort((a, b) => a.frame - b.frame);
  return { ...animation, frame_count, tracks };
}

export function animation_with_pose_value(animation: DocumentAnimation, pose_index: number, name: PoseValueName, value: number): DocumentAnimation {
  const poses = poses_of_animation(animation);
  poses[pose_index].pose_values[name] = value;
  return animation_with_poses_replaced(animation, poses);
}

// The new pose gets the place `pose_index`; the ones from there on come after it.
export function animation_with_pose_inserted(animation: DocumentAnimation, pose_index: number, pose: AnimationPose): DocumentAnimation {
  const poses = poses_of_animation(animation);
  poses.splice(pose_index, 0, pose);
  return animation_with_poses_replaced(animation, poses);
}

// A new pose of one frame after the pose `pose_index`, every value halfway to the pose that follows.
// After the last pose the loop goes on with the first. The ball is held or not as in the pose before,
// and its height is halfway only between two poses in the air: a held ball has no height of its own.
export function animation_with_in_between_inserted(animation: DocumentAnimation, pose_index: number): DocumentAnimation {
  const poses = poses_of_animation(animation);
  const before = poses[pose_index].pose_values;
  const after = poses[(pose_index + 1) % poses.length].pose_values;
  const pose_values = { ...before };
  for (const name of Object.keys(pose_values) as PoseValueName[]) pose_values[name] = (before[name] + after[name]) / 2;
  pose_values.ball_is_held = before.ball_is_held;
  const ball_stays_in_the_air = before.ball_is_held === 0 && after.ball_is_held === 0;
  if (!ball_stays_in_the_air) pose_values.ball_height_above_floor = before.ball_height_above_floor;
  return animation_with_pose_inserted(animation, pose_index + 1, { held_frame_count: 1, pose_values });
}

// The pose in two, the same pose in both: the first is held for `first_frame_count` frames, the
// second for the rest. The animation plays as before until one of them is changed.
export function animation_with_pose_cut(animation: DocumentAnimation, pose_index: number, first_frame_count: number): DocumentAnimation {
  const poses = poses_of_animation(animation);
  const pose = poses[pose_index];
  const second_pose: AnimationPose = { held_frame_count: pose.held_frame_count - first_frame_count, pose_values: { ...pose.pose_values } };
  poses.splice(pose_index, 1, { ...pose, held_frame_count: first_frame_count }, second_pose);
  return animation_with_poses_replaced(animation, poses);
}

export function animation_without_pose(animation: DocumentAnimation, pose_index: number): DocumentAnimation {
  const poses = poses_of_animation(animation);
  poses.splice(pose_index, 1);
  return animation_with_poses_replaced(animation, poses);
}

export function animation_with_pose_length(animation: DocumentAnimation, pose_index: number, held_frame_count: number): DocumentAnimation {
  const poses = poses_of_animation(animation);
  poses[pose_index].held_frame_count = held_frame_count;
  return animation_with_poses_replaced(animation, poses);
}

// The part of the loop that plays, after an edit (or its undo) made `before` into `after`: it keeps
// its poses when frames are added or removed before it, and grows or shrinks when they are inside
// it. Null, the whole loop, when nothing of it is left or `after` is another animation.
export function loop_part_after_edit(loop_part: AnimationLoopPart, before: DocumentAnimation, after: DocumentAnimation): AnimationLoopPart | null {
  if (after.name !== loop_part.animation_name) return null;
  const added_frame_count = after.frame_count - before.frame_count;
  if (added_frame_count === 0) return loop_part;

  // The start of the first pose that differs, the same frame in both.
  const poses_after = poses_of_animation(after);
  let changed_frame = 0;
  for (const [i, pose] of poses_of_animation(before).entries()) {
    if (JSON.stringify(pose) !== JSON.stringify(poses_after[i])) break;
    changed_frame += pose.held_frame_count;
  }

  let { first_frame, last_frame } = loop_part;
  if (changed_frame < first_frame) first_frame = Math.max(0, first_frame + added_frame_count);
  if (changed_frame <= last_frame) last_frame += added_frame_count;
  last_frame = Math.min(last_frame, after.frame_count - 1);
  if (last_frame < first_frame) return null;
  return { ...loop_part, first_frame, last_frame };
}

// `wanted_name`, or with the first number from 2 on that makes it unlike the others.
export function unused_animation_name(animations: readonly DocumentAnimation[], wanted_name: string): string {
  const is_used = (name: string): boolean => animations.some((animation) => animation.name === name);
  let name = wanted_name;
  for (let number = 2; is_used(name); number++) name = `${wanted_name}_${number}`;
  return name;
}

// One pose at rest.
export function new_animation(name: string): DocumentAnimation {
  const empty_animation: DocumentAnimation = { name, frames_per_second: NEW_ANIMATION_FRAMES_PER_SECOND, frame_count: 0, tracks: [] };
  return animation_with_poses_replaced(empty_animation, [{ held_frame_count: NEW_ANIMATION_FRAME_COUNT, pose_values: { ...POSE_VALUES_AT_REST } }]);
}

export function animations_with_one_replaced(animations: readonly DocumentAnimation[], index: number, replacement: DocumentAnimation): DocumentAnimation[] {
  return animations.map((animation, i) => (i === index ? replacement : animation));
}

// The chosen animation is on and every other one with poses is off. One that only moves the moved
// shape is not chosen from: it stays on.
export function animations_with_one_chosen(animations: readonly DocumentAnimation[], chosen_index: number): DocumentAnimation[] {
  return animations.map((animation, i) => {
    if (!animation_has_poses(animation)) return animation;
    const { is_off: _is_off, ...animation_that_is_on } = animation;
    if (i === chosen_index) return animation_that_is_on;
    return { ...animation_that_is_on, is_off: true };
  });
}
