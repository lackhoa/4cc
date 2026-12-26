// Stored loops over the page's pose values (the eye turns, the blink and the moved shape's mix), kept in the
// document's `animations` list and saved, loaded and undone with it. A loop is key frames:
// a value holds from its key until the next key of its track, then jumps, as the native
// head's loops do (game/driver/driver_animate.kc, game/game_anime.cpp shot_go).

// One key frame: from `frame` on, the track's pose value is `value`, until the next key.
export type AnimationKey = { frame: number; value: number };

// The key frames of one pose value, sorted by frame.
export type AnimationTrack = {
  pose_value: keyof AnimationPoseValues;
  keys: AnimationKey[];
};

// One loop. A document's loops that are on all play at the same time, each at its own length and speed.
// `frame_count` is its length in frames: the last key holds until the loop ends,
// then the loop starts again at frame 0.
export type DocumentAnimation = {
  name: string;
  frames_per_second: number;
  frame_count: number;
  tracks: AnimationTrack[];
  // The ball this loop plays with. Absent = none. Only the loop describes it: the document's
  // points, lines and spheres hold nothing of it (ball.ts).
  ball?: LoopBall;
  // Kept in the document but not playing: another animation is chosen in the pose panel. Absent = on.
  is_off?: true;
};

// Metres, in world space. The ball is under the right palm while `ball_is_held` is 1. Otherwise it
// is in the air at `in_air_x` and `in_air_z`, `ball_height_above_floor` above where it lies on the floor.
export type LoopBall = { radius: number; floor_height: number; in_air_x: number; in_air_z: number };

// The loops that play. What plays or measures a document's loops asks for these.
export function animations_that_are_on(animations: readonly DocumentAnimation[]): DocumentAnimation[] {
  return animations.filter((animation) => animation.is_off !== true);
}

// Whether the loop sets more than the moved shape's mix: then the pose panel lists it. The moved
// shape alone has no poses, it is at rest while a pose is held.
export function animation_has_poses(animation: DocumentAnimation): boolean {
  return animation.tracks.some((track) => track.pose_value !== "moved_shape_mix");
}

export type AnimationPoseValues = {
  blink_weight: number; eye_yaw_turns: number; eye_pitch_turns: number; moved_shape_mix: number;
  head_yaw_turns: number; head_nod_turns: number; head_roll_turns: number;
  // Of her right arm (posed_copy.ts RightArmPose).
  arm_elbow_turns: number; arm_forearm_twist_turns: number; arm_wrist_turns: number;
  // Of the loop's ball (LoopBall): 1 = held, 0 = in the air; the height is in metres.
  ball_is_held: number; ball_height_above_floor: number;
};

export const POSE_VALUES_AT_REST: Readonly<AnimationPoseValues> = {
  blink_weight: 0, eye_yaw_turns: 0, eye_pitch_turns: 0, moved_shape_mix: 0, head_yaw_turns: 0, head_nod_turns: 0, head_roll_turns: 0,
  arm_elbow_turns: 0, arm_forearm_twist_turns: 0, arm_wrist_turns: 0,
  ball_is_held: 0, ball_height_above_floor: 0,
};

// The value of the last key at or before `frame`; 0 before the first key.
export function track_value_at_frame(track: AnimationTrack, frame: number): number {
  let value = 0;
  for (const key of track.keys) {
    if (key.frame > frame) break;
    value = key.value;
  }
  return value;
}

// The pose values of all loops together, `seconds_playing` after they started. Each loop is at
// frame floor(seconds_playing * frames_per_second), wrapped by its own `frame_count` (frame 29
// of a 29-frame loop is frame 0). The loop that `loop_part` names plays only that part. A pose
// value with no track is 0; of two loops with a track for the same pose value the later one counts.
export function pose_values_of_animations(animations: readonly DocumentAnimation[], seconds_playing: number, loop_part: AnimationLoopPart | null): AnimationPoseValues {
  const pose_values: AnimationPoseValues = { ...POSE_VALUES_AT_REST };
  for (const animation of animations) {
    const has_loop_part = loop_part !== null && loop_part.animation_name === animation.name;
    const frame_in_loop = loop_frame_at_time(animation, seconds_playing, has_loop_part ? loop_part : null);
    for (const track of animation.tracks) {
      pose_values[track.pose_value] = track_value_at_frame(track, frame_in_loop);
    }
  }
  return pose_values;
}

// Whether a loop sets the moved shape's mix. In a document where none does, the mix stays
// where its slider put it while the loops play.
export function animations_set_moved_shape_mix(animations: readonly DocumentAnimation[]): boolean {
  return animations.some((animation) => animation.tracks.some((track) => track.pose_value === "moved_shape_mix"));
}

const HEAD_POSE_VALUES: readonly (keyof AnimationPoseValues)[] = ["head_yaw_turns", "head_nod_turns", "head_roll_turns"];
const ARM_POSE_VALUES: readonly (keyof AnimationPoseValues)[] = ["arm_elbow_turns", "arm_forearm_twist_turns", "arm_wrist_turns"];

export function animations_turn_head(animations: readonly DocumentAnimation[]): boolean {
  return animations.some((animation) => animation.tracks.some((track) => HEAD_POSE_VALUES.includes(track.pose_value)));
}

function animations_move_arm(animations: readonly DocumentAnimation[]): boolean {
  return animations.some((animation) => animation.tracks.some((track) => ARM_POSE_VALUES.includes(track.pose_value)));
}

// The ball of the first loop that has one: a document shows one ball at most.
export function ball_of_animations(animations: readonly DocumentAnimation[]): LoopBall | null {
  for (const animation of animations) if (animation.ball !== undefined) return animation.ball;
  return null;
}

// Whether a loop turns the head, moves the arm or has a ball: while it plays the page draws the
// posed copy (posed_copy.ts).
export function animations_need_posed_copy(animations: readonly DocumentAnimation[]): boolean {
  return animations_turn_head(animations) || animations_move_arm(animations) || ball_of_animations(animations) !== null;
}

// The loop whose poses the pose panel steps through: the one that turns the head, or the longest
// one when none does. Null when no loop has poses (animation_has_poses).
export function animation_with_poses(animations: readonly DocumentAnimation[]): DocumentAnimation | null {
  const animations_with_poses = animations.filter(animation_has_poses);
  const animation_that_turns_head = animations_with_poses.find((animation) => animations_turn_head([animation]));
  if (animation_that_turns_head !== undefined) return animation_that_turns_head;
  let longest_animation: DocumentAnimation | null = null;
  let longest_seconds = 0;
  for (const animation of animations_with_poses) {
    const seconds = animation.frame_count / animation.frames_per_second;
    if (seconds <= longest_seconds) continue;
    longest_animation = animation;
    longest_seconds = seconds;
  }
  return longest_animation;
}

// One pose of a loop: the frames it is held, both ends included.
export type AnimationPoseBox = { first_frame: number; last_frame: number };

// The loop's poses in order. A new one starts at each frame where any track but the moved shape's
// has a key; together they cover the whole loop.
export function pose_boxes_of_animation(animation: DocumentAnimation): AnimationPoseBox[] {
  const first_frames = new Set<number>([0]);
  for (const track of animation.tracks) {
    if (track.pose_value === "moved_shape_mix") continue;
    for (const key of track.keys) {
      if (key.frame < animation.frame_count) first_frames.add(key.frame);
    }
  }
  const sorted_first_frames = [...first_frames].sort((a, b) => a - b);
  return sorted_first_frames.map((first_frame, i) => {
    const next_first_frame = sorted_first_frames[i + 1] ?? animation.frame_count;
    return { first_frame, last_frame: next_first_frame - 1 };
  });
}

// The pose values of one loop alone at one of its frames, the moved shape at rest.
export function held_pose_values_at_frame(animation: DocumentAnimation, frame: number): AnimationPoseValues {
  const pose_values: AnimationPoseValues = { ...POSE_VALUES_AT_REST };
  for (const track of animation.tracks) {
    if (track.pose_value === "moved_shape_mix") continue;
    pose_values[track.pose_value] = track_value_at_frame(track, frame);
  }
  return pose_values;
}

// Which of `boxes` (pose_boxes_of_animation) has this frame.
export function pose_box_index_at_frame(boxes: readonly AnimationPoseBox[], frame: number): number {
  return boxes.findIndex((box) => frame <= box.last_frame);
}

// The frames of one loop that play over and over in place of all of it, both ends included.
export type AnimationLoopPart = { animation_name: string; first_frame: number; last_frame: number };

// How many of its frames the loop has gone on by `seconds_playing` after it started, over all rounds.
export function loop_frames_played(animation: DocumentAnimation, seconds_playing: number): number {
  return Math.floor(seconds_playing * animation.frames_per_second);
}

// The frame the loop shows `seconds_playing` after it started, when all of it plays or only `loop_part`.
export function loop_frame_at_time(animation: DocumentAnimation, seconds_playing: number, loop_part: AnimationLoopPart | null): number {
  const frames_played = loop_frames_played(animation, seconds_playing);
  if (loop_part === null) return frames_played % animation.frame_count;
  const part_frame_count = loop_part.last_frame - loop_part.first_frame + 1;
  return loop_part.first_frame + (frames_played % part_frame_count);
}

// Playing: the page plays all its document's loops from the moment the document is loaded,
// pauses them for an edit and plays them again from frame 0 once the pen (or a pose slider) has
// been let go for this long. Only the decision lives here, as plain data and functions of a
// time in milliseconds; the page's display-frame callback only passes the time in.
export const ANIMATION_RESUME_DELAY_MS = 2000;

export type AnimationPlayback = {
  // The play / stop button: false = stopped, the head at rest and no frame shown until play.
  animation_play_is_on: boolean;
  // The pen is down on the canvas, or a pose slider is held.
  pen_or_slider_is_held: boolean;
  // An edit paused the loop; it plays again at `resume_at_ms`.
  loop_is_paused_for_edit: boolean;
  // When the paused loop plays again: the last release plus ANIMATION_RESUME_DELAY_MS. Null
  // while the pen or slider is still held (or nothing is paused).
  resume_at_ms: number | null;
  // When the playing loops were at frame 0, all of them.
  loop_started_at_ms: number;
  // How many times the loops were started: by play, or again after an edit. A wait is no start.
  start_count: number;
};

// Playing, with nothing shown yet; animation_playback_play gives the loop its start time.
export function create_animation_playback(): AnimationPlayback {
  return {
    animation_play_is_on: true,
    pen_or_slider_is_held: false,
    loop_is_paused_for_edit: false,
    resume_at_ms: null,
    loop_started_at_ms: 0,
    start_count: 0,
  };
}

// The play button, and a document that gained a loop: the loop plays, at frame 0 at `started_at_ms`.
// With a time in the past it is that far on already.
export function animation_playback_play(playback: AnimationPlayback, started_at_ms: number): void {
  playback.animation_play_is_on = true;
  playback.loop_is_paused_for_edit = false;
  playback.resume_at_ms = null;
  playback.loop_started_at_ms = started_at_ms;
  playback.start_count++;
}

// The loops stand still for `wait_ms` and go on from the frame they were at.
export function animation_playback_wait(playback: AnimationPlayback, wait_ms: number): void {
  playback.loop_started_at_ms += wait_ms;
}

// The stop button: no frame until play, and no resume after an edit.
export function animation_playback_stop(playback: AnimationPlayback): void {
  playback.animation_play_is_on = false;
  playback.loop_is_paused_for_edit = false;
  playback.resume_at_ms = null;
}

// The pen touches the canvas, or a pose slider is grabbed. Not an edit by itself (an orbit
// starts this way too): a playing loop goes on. A loop waiting to resume waits on, until
// this is let go.
export function animation_playback_pen_or_slider_down(playback: AnimationPlayback): void {
  playback.pen_or_slider_is_held = true;
  playback.resume_at_ms = null;
}

// The pen is lifted, or the slider let go: a paused loop resumes ANIMATION_RESUME_DELAY_MS later.
export function animation_playback_pen_or_slider_up(playback: AnimationPlayback, now_ms: number): void {
  playback.pen_or_slider_is_held = false;
  if (!playback.loop_is_paused_for_edit) return;
  playback.resume_at_ms = now_ms + ANIMATION_RESUME_DELAY_MS;
}

// An edit starts (the pen, a pose slider, a button or a key): the loop pauses. While the pen
// or a slider is held the wait starts at its release; an edit with nothing held (a button, a
// key) starts the wait at once. Does nothing while stopped.
export function animation_playback_edit_started(playback: AnimationPlayback, now_ms: number): void {
  if (!playback.animation_play_is_on) return;
  playback.loop_is_paused_for_edit = true;
  if (playback.pen_or_slider_is_held) {
    playback.resume_at_ms = null;
  } else {
    playback.resume_at_ms = now_ms + ANIMATION_RESUME_DELAY_MS;
  }
}

// How long the loops have played at `now_ms`, in seconds, or null when they do not play:
// stopped or paused. Paused loops whose wait is over play again from frame 0, counted from
// the moment the wait ended. One clock for all loops; pose_values_of_animations wraps each at
// its own length.
export function animation_seconds_playing(playback: AnimationPlayback, now_ms: number): number | null {
  if (!playback.animation_play_is_on) return null;
  if (playback.loop_is_paused_for_edit) {
    if (playback.resume_at_ms === null) return null;
    if (now_ms < playback.resume_at_ms) return null;
    playback.loop_is_paused_for_edit = false;
    playback.loop_started_at_ms = playback.resume_at_ms;
    playback.start_count++;
    playback.resume_at_ms = null;
  }
  // A display frame's time can lie just before the start: never below 0.
  return Math.max(0, now_ms - playback.loop_started_at_ms) / 1000;
}
