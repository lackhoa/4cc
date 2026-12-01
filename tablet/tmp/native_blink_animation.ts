// The native head's idle loop, movie_shot_blinking (game/driver/driver_animate.kc, played by
// game/game_anime.cpp shot_go), as a tablet animation. Shared by
// tmp/add_native_blink_animation.ts (writes it into a document) and
// tmp/check_pose_values_at_animation_frame.ts (checks the playback against the native frames).
//
// Natively an eye number n is the pose value teye_phi2 = n/6 and the eyeball turns
// 0.13 * teye_phi2 turn (game/driver/driver.kc, the eyeball bone); a blink number n is
// tblink = n/6. The yaw keeps its native sign: the native eyeball rotation (kv_math.h
// rotateY) and the tablet's (document.ts bone_turn_rotation) are the same matrix, and the
// tablet document is the native head space scaled, with no axis flipped
// (tmp/convert_native_ad_to_tablet_document.ts tablet_point), so a positive value turns the
// eyes the same way on both.
import { DocumentAnimation } from "../src/animation";

const NATIVE_EYE_TURNS_PER_EYE_NUMBER = 0.13 / 6;
const NATIVE_BLINK_WEIGHT_PER_BLINK_NUMBER = 1 / 6;

export function native_blink_animation(): DocumentAnimation {
  return {
    name: "idle_blink",
    frames_per_second: 12,
    frame_count: 29,
    tracks: [
      {
        pose_value: "eye_yaw_turns",
        keys: [
          { frame: 0, value: 3 * NATIVE_EYE_TURNS_PER_EYE_NUMBER },
          { frame: 8, value: -2 * NATIVE_EYE_TURNS_PER_EYE_NUMBER },
          { frame: 9, value: -3 * NATIVE_EYE_TURNS_PER_EYE_NUMBER },
          { frame: 16, value: 0 },
        ],
      },
      {
        pose_value: "blink_weight",
        keys: [
          { frame: 0, value: 0 },
          { frame: 13, value: 1 * NATIVE_BLINK_WEIGHT_PER_BLINK_NUMBER },
          { frame: 14, value: 6 * NATIVE_BLINK_WEIGHT_PER_BLINK_NUMBER },
          { frame: 16, value: 1 * NATIVE_BLINK_WEIGHT_PER_BLINK_NUMBER },
          { frame: 17, value: 0 },
        ],
      },
    ],
  };
}
