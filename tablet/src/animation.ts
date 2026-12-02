// Stored loops over the page's pose values (the eye turns and the blink), kept in the
// document's `animations` list and saved, loaded and undone with it. A loop is key frames:
// a value holds from its key until the next key of its track, then jumps, as the native
// head's loops do (game/driver/driver_animate.kc, game/game_anime.cpp shot_go).

// One key frame: from `frame` on, the track's pose value is `value`, until the next key.
export type AnimationKey = { frame: number; value: number };

// The key frames of one pose value, sorted by frame.
export type AnimationTrack = {
  pose_value: "blink_weight" | "eye_yaw_turns" | "eye_pitch_turns";
  keys: AnimationKey[];
};

// One loop. `frame_count` is its length in frames: the last key holds until the loop ends,
// then the loop starts again at frame 0.
export type DocumentAnimation = {
  name: string;
  frames_per_second: number;
  frame_count: number;
  tracks: AnimationTrack[];
};

export type AnimationPoseValues = { blink_weight: number; eye_yaw_turns: number; eye_pitch_turns: number };

// The value of the last key at or before `frame`; 0 before the first key.
function track_value_at_frame(track: AnimationTrack, frame: number): number {
  let value = 0;
  for (const key of track.keys) {
    if (key.frame > frame) break;
    value = key.value;
  }
  return value;
}

// The three pose values of a loop at a frame number (0 or more). The frame wraps by `frame_count`
// (frame 29 of a 29-frame loop is frame 0). A pose value with no track is 0.
export function pose_values_at_animation_frame(animation: DocumentAnimation, frame: number): AnimationPoseValues {
  const frame_in_loop = frame % animation.frame_count;
  const pose_values: AnimationPoseValues = { blink_weight: 0, eye_yaw_turns: 0, eye_pitch_turns: 0 };
  for (const track of animation.tracks) {
    pose_values[track.pose_value] = track_value_at_frame(track, frame_in_loop);
  }
  return pose_values;
}

// Playing: the page plays its document's first loop from the moment the document is loaded,
// pauses it for an edit and plays it again from frame 0 once the pen (or a pose slider) has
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
  // When frame 0 of the playing loop was shown.
  loop_started_at_ms: number;
  // The frame last handed out by animation_frame_to_show; null = none since the loop
  // (re)started, so its first frame is handed out whatever it is.
  shown_frame: number | null;
};

// Playing, with nothing shown yet; animation_playback_play gives the loop its start time.
export function create_animation_playback(): AnimationPlayback {
  return {
    animation_play_is_on: true,
    pen_or_slider_is_held: false,
    loop_is_paused_for_edit: false,
    resume_at_ms: null,
    loop_started_at_ms: 0,
    shown_frame: null,
  };
}

// The play button, and a document that gained a loop: the loop plays from frame 0 at `now_ms`.
export function animation_playback_play(playback: AnimationPlayback, now_ms: number): void {
  playback.animation_play_is_on = true;
  playback.loop_is_paused_for_edit = false;
  playback.resume_at_ms = null;
  playback.loop_started_at_ms = now_ms;
  playback.shown_frame = null;
}

// The stop button: no frame until play, and no resume after an edit.
export function animation_playback_stop(playback: AnimationPlayback): void {
  playback.animation_play_is_on = false;
  playback.loop_is_paused_for_edit = false;
  playback.resume_at_ms = null;
  playback.shown_frame = null;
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
  playback.shown_frame = null;
  if (playback.pen_or_slider_is_held) {
    playback.resume_at_ms = null;
  } else {
    playback.resume_at_ms = now_ms + ANIMATION_RESUME_DELAY_MS;
  }
}

// The frame to show at `now_ms`, or null when nothing is to be shown: stopped, paused, or the
// same frame as last time. A paused loop whose wait is over plays again from frame 0, counted
// from the moment the wait ended. frame = floor(seconds playing * frames_per_second); the
// frame is not wrapped here (pose_values_at_animation_frame wraps it).
export function animation_frame_to_show(playback: AnimationPlayback, now_ms: number, frames_per_second: number): number | null {
  if (!playback.animation_play_is_on) return null;
  if (playback.loop_is_paused_for_edit) {
    if (playback.resume_at_ms === null) return null;
    if (now_ms < playback.resume_at_ms) return null;
    playback.loop_is_paused_for_edit = false;
    playback.loop_started_at_ms = playback.resume_at_ms;
    playback.resume_at_ms = null;
    playback.shown_frame = null;
  }
  const seconds_playing = (now_ms - playback.loop_started_at_ms) / 1000;
  const frame = Math.floor(seconds_playing * frames_per_second);
  if (frame === playback.shown_frame) return null;
  playback.shown_frame = frame;
  return frame;
}
