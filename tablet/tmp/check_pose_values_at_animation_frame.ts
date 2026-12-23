// Checks pose_values_of_animations on the native blink loop (tmp/native_blink_animation.ts)
// against the native frames written out by hand from movie_shot_blinking
// (game/driver/driver_animate.kc): every frame of the loop, and frames 29 and 58, which are
// frame 0 again. Prints each mismatch; exits 1 on any.
//   npx tsx tmp/check_pose_values_at_animation_frame.ts
import { AnimationPoseValues, pose_values_of_animations } from "../src/animation";
import { native_blink_animation } from "./native_blink_animation";

const TOLERANCE = 1e-12;

// The expected values, frame by frame, independent of the key frames in the loop.
function expected_pose_values_at_frame(frame: number): AnimationPoseValues {
  const frame_in_loop = frame % 29;
  let eye_yaw_turns = 0;
  let blink_weight = 0;
  if (frame_in_loop <= 7) {
    eye_yaw_turns = 0.065;
  } else if (frame_in_loop === 8) {
    eye_yaw_turns = (-2 / 6) * 0.13;
  } else if (frame_in_loop <= 12) {
    eye_yaw_turns = -0.065;
  } else if (frame_in_loop === 13) {
    eye_yaw_turns = -0.065;
    blink_weight = 1 / 6;
  } else if (frame_in_loop <= 15) {
    eye_yaw_turns = -0.065;
    blink_weight = 1;
  } else if (frame_in_loop === 16) {
    blink_weight = 1 / 6;
  }
  return { blink_weight, eye_yaw_turns, eye_pitch_turns: 0, moved_shape_mix: 0 };
}

const animation = native_blink_animation();
const checked_frames: number[] = [];
for (let frame = 0; frame <= 28; frame += 1) checked_frames.push(frame);
checked_frames.push(29, 58);

let mismatch_count = 0;
for (const frame of checked_frames) {
  const actual = pose_values_of_animations([animation], (frame + 0.5) / animation.frames_per_second); // the middle of the frame
  const expected = expected_pose_values_at_frame(frame);
  for (const pose_value of ["blink_weight", "eye_yaw_turns", "eye_pitch_turns", "moved_shape_mix"] as const) {
    if (Math.abs(actual[pose_value] - expected[pose_value]) > TOLERANCE) {
      console.log(`MISMATCH frame ${frame} ${pose_value}: got ${actual[pose_value]}, expected ${expected[pose_value]}`);
      mismatch_count += 1;
    }
  }
}
console.log(`checked ${checked_frames.length} frames (0..28, 29, 58): ${mismatch_count} mismatch(es)`);
if (mismatch_count > 0) process.exit(1);
