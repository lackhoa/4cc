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
