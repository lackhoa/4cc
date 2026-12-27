// Checks the loop's play / pause / resume decision (src/animation.ts, plan-native-head-animation.md
// steps 4-6) as a function of events and times in milliseconds, the way the sketchpad feeds it:
// pen or pose slider down / up, an edit starting, play, stop, and a display frame asking which
// frame to show. With a document path, also checks that every pose of the document's loops,
// applied as the page applies it (the pose values, then the per-request passes),
// leaves the document's text (history snapshot and saved file) unchanged.
// Prints each check; exits 1 when one fails.
//   npx tsx tmp/check_animation_playback.ts [documents/animation-check.json]
import { readFileSync } from "node:fs";
import {
  ANIMATION_RESUME_DELAY_MS, AnimationPlayback, animation_seconds_playing, animation_playback_edit_started, animation_playback_pen_or_slider_down,
  animation_playback_pen_or_slider_up, animation_playback_play, animation_playback_stop, create_animation_playback, pose_values_of_animations,
} from "../src/animation";
import { default_camera } from "../src/camera";
import { EYEBALL_BONE_ID, empty_document, enforce_midline, set_blink_weight, set_bone_turns, set_moved_shape_mix } from "../src/document";
import { begin_patch_geometry_check_pass, cached_mirrored_grid, cached_patch_geometry, document_patch_geometry_cache, update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { DocumentAnimation } from "../src/animation";
import { native_blink_animation } from "./native_blink_animation";

const FRAMES_PER_SECOND = 12;
const FRAME_MS = 1000 / FRAMES_PER_SECOND;

let failure_count = 0;
function check(condition: boolean, message: string): void {
  if (condition) {
    console.log(`ok   ${message}`);
  } else {
    console.log(`FAIL ${message}`);
    failure_count++;
  }
}

function playing_from(start_ms: number): AnimationPlayback {
  const playback = create_animation_playback();
  animation_playback_play(playback, start_ms);
  return playback;
}

// The frame a loop of `frames_per_second` is at, not wrapped; null while the loops do not play.
function animation_frame_to_show(playback: AnimationPlayback, now_ms: number, frames_per_second: number): number | null {
  const seconds_playing = animation_seconds_playing(playback, now_ms);
  return seconds_playing === null ? null : Math.floor(seconds_playing * frames_per_second);
}

// The different frames a display-frame callback every `step_ms` from `from_ms` to `to_ms` would show.
function frames_shown(playback: AnimationPlayback, from_ms: number, to_ms: number, step_ms: number): { time_ms: number; frame: number }[] {
  const shown: { time_ms: number; frame: number }[] = [];
  for (let time_ms = from_ms; time_ms <= to_ms; time_ms += step_ms) {
    const frame = animation_frame_to_show(playback, time_ms, FRAMES_PER_SECOND);
    if (frame !== null && frame !== shown.at(-1)?.frame) shown.push({ time_ms, frame });
  }
  return shown;
}

// Playing: stepped frames from elapsed time.
{
  const playback = playing_from(1000);
  const shown = frames_shown(playback, 1000, 2000, 5);
  const frames = shown.map((entry) => entry.frame);
  check(frames.length === 13 && frames.every((frame, index) => frame === index), `200 display frames a second for 1 s (both ends included) show frames 0..12 once each (got ${frames.join(",")})`);
  check(shown.every((entry) => entry.frame === Math.floor(((entry.time_ms - 1000) / 1000) * FRAMES_PER_SECOND)), "each frame is floor(seconds playing * frames per second)");
  check(animation_seconds_playing(playback, 990) === 0, "a display frame timed just before the start is at 0 s");
  check(animation_frame_to_show(playback, 1000 + 40 * FRAME_MS + 1, FRAMES_PER_SECOND) === 40, "a long gap jumps straight to the frame for the time (no wrap here: 40)");
}

// An orbit (pen down and up, no edit) while playing changes nothing.
{
  const playback = playing_from(0);
  check(animation_frame_to_show(playback, 10, FRAMES_PER_SECOND) === 0, "orbit: frame 0 shown before the pen comes down");
  animation_playback_pen_or_slider_down(playback);
  check(animation_frame_to_show(playback, 3 * FRAME_MS + 1, FRAMES_PER_SECOND) === 3, "orbit: the loop goes on while the pen is down");
  animation_playback_pen_or_slider_up(playback, 5000);
  check(animation_frame_to_show(playback, 5000, FRAMES_PER_SECOND) === 60, "orbit: the loop goes on after the pen-up, on the same clock");
}

// A 10 s pen edit: no frame while held, none until the resume delay after the pen-up, then
// frame 0 counted from the end of the wait.
{
  const playback = playing_from(0);
  check(animation_frame_to_show(playback, 10, FRAMES_PER_SECOND) === 0, "edit: frame 0 shown before the edit");
  animation_playback_pen_or_slider_down(playback);
  animation_playback_edit_started(playback, 100);
  check(frames_shown(playback, 100, 10100, 10).length === 0, "edit: nothing shown during a 10 s pen hold");
  animation_playback_pen_or_slider_up(playback, 10100);
  const resume_ms = 10100 + ANIMATION_RESUME_DELAY_MS;
  check(frames_shown(playback, 10100, resume_ms - 1, 10).length === 0, "edit: nothing shown until the delay after the pen-up is over");
  check(animation_frame_to_show(playback, resume_ms, FRAMES_PER_SECOND) === 0, "edit: frame 0 shown when the delay is over (frame 0 was also the last one shown before)");
  check(animation_frame_to_show(playback, resume_ms + FRAME_MS + 1, FRAMES_PER_SECOND) === 1, "edit: then frame 1 one frame later, counted from the end of the wait");
}

// A late display frame after the wait still counts from the end of the wait.
{
  const playback = playing_from(0);
  animation_playback_edit_started(playback, 0);
  check(animation_frame_to_show(playback, ANIMATION_RESUME_DELAY_MS + 5 * FRAME_MS + 1, FRAMES_PER_SECOND) === 5, "button edit (nothing held): the wait starts at once; a late display frame shows frame 5");
}

// A new pen-down during the wait cancels it; the wait counts from the last pen-up.
{
  const playback = playing_from(0);
  animation_playback_pen_or_slider_down(playback);
  animation_playback_edit_started(playback, 0);
  animation_playback_pen_or_slider_up(playback, 1000);
  animation_playback_pen_or_slider_down(playback);
  check(frames_shown(playback, 1000, 1000 + 2 * ANIMATION_RESUME_DELAY_MS, 10).length === 0, "second pen-down during the wait: nothing shown while it is held, past the first wait's end");
  animation_playback_pen_or_slider_up(playback, 6000);
  check(frames_shown(playback, 6000, 6000 + ANIMATION_RESUME_DELAY_MS - 1, 10).length === 0, "second pen-up: nothing shown until the delay after it");
  check(animation_frame_to_show(playback, 6000 + ANIMATION_RESUME_DELAY_MS, FRAMES_PER_SECOND) === 0, "second pen-up: frame 0 when the delay after it is over");
}

// A button or key edit during the wait pushes it back.
{
  const playback = playing_from(0);
  animation_playback_edit_started(playback, 0);
  animation_playback_edit_started(playback, 1500);
  check(animation_frame_to_show(playback, ANIMATION_RESUME_DELAY_MS + 100, FRAMES_PER_SECOND) === null, "second button edit: the first wait's end shows nothing");
  check(animation_frame_to_show(playback, 1500 + ANIMATION_RESUME_DELAY_MS, FRAMES_PER_SECOND) === 0, "second button edit: frame 0 at the delay after it");
}

// A held pose slider: same as the pen.
{
  const playback = playing_from(0);
  animation_playback_pen_or_slider_down(playback);
  animation_playback_edit_started(playback, 200);
  animation_playback_edit_started(playback, 300); // its input events while held
  check(frames_shown(playback, 200, 5000, 10).length === 0, "slider held: nothing shown");
  animation_playback_pen_or_slider_up(playback, 5000);
  check(animation_frame_to_show(playback, 5000 + ANIMATION_RESUME_DELAY_MS - 1, FRAMES_PER_SECOND) === null, "slider let go: nothing just before the delay is over");
  check(animation_frame_to_show(playback, 5000 + ANIMATION_RESUME_DELAY_MS, FRAMES_PER_SECOND) === 0, "slider let go: frame 0 when it is over");
}

// Stop: nothing shown, no resume after an edit; play starts again from frame 0.
{
  const playback = playing_from(0);
  check(animation_frame_to_show(playback, 10 * FRAME_MS + 1, FRAMES_PER_SECOND) === 10, "stop: frame 10 shown before stopping");
  animation_playback_stop(playback);
  check(frames_shown(playback, 1000, 3000, 10).length === 0, "stop: nothing shown");
  animation_playback_pen_or_slider_down(playback);
  animation_playback_edit_started(playback, 3000);
  animation_playback_pen_or_slider_up(playback, 3100);
  check(frames_shown(playback, 3100, 3100 + 3 * ANIMATION_RESUME_DELAY_MS, 10).length === 0, "stop: an edit while stopped does not start the loop after the delay");
  animation_playback_play(playback, 20000);
  check(animation_frame_to_show(playback, 20000, FRAMES_PER_SECOND) === 0, "play: frame 0 at once");
  check(animation_frame_to_show(playback, 20000 + 2 * FRAME_MS + 1, FRAMES_PER_SECOND) === 2, "play: frame 2 two frames later");
}

// Stop during the wait of an edit: the wait is dropped.
{
  const playback = playing_from(0);
  animation_playback_edit_started(playback, 0);
  animation_playback_stop(playback);
  check(animation_frame_to_show(playback, 10 * ANIMATION_RESUME_DELAY_MS, FRAMES_PER_SECOND) === null, "stop during the wait: no resume");
}

// The pose of every frame leaves the stored document unchanged.
const document_path = process.argv[2];
if (document_path !== undefined) {
  const tablet_document = empty_document();
  if (!apply_document_state(readFileSync(document_path, "utf8"), tablet_document, default_camera())) throw new Error(`could not load ${document_path}`);
  check(tablet_document.animations.length > 0, `${document_path} has a loop`);
  // What request_pose_render runs, and what its frame then reads.
  const per_request_pass = (): void => {
    enforce_midline(tablet_document);
    update_pinned_vertex_positions(tablet_document);
    const cache = document_patch_geometry_cache(tablet_document);
    begin_patch_geometry_check_pass(cache, tablet_document);
    for (const patch of tablet_document.patches) {
      const geometry = cached_patch_geometry(cache, patch, tablet_document);
      if (geometry !== null) cached_mirrored_grid(geometry);
    }
  };
  per_request_pass();
  const text_at_rest = JSON.stringify(tablet_document) + "\n" + serialize_document_state(tablet_document, default_camera());
  // The moments at which any loop jumps to a new key, over the first turn of every loop.
  const key_seconds = new Set<number>();
  for (const animation of tablet_document.animations) {
    for (const track of animation.tracks) for (const key of track.keys) key_seconds.add((key.frame + 0.5) / animation.frames_per_second);
  }
  let changed_frame_count = 0;
  for (const seconds of key_seconds) {
    const pose_values = pose_values_of_animations(tablet_document.animations, seconds, null);
    set_blink_weight(tablet_document, pose_values.blink_weight);
    set_moved_shape_mix(tablet_document, pose_values.moved_shape_mix);
    set_bone_turns(tablet_document, [{ bone_id: EYEBALL_BONE_ID, yaw_turns: pose_values.eye_yaw_turns, pitch_turns: pose_values.eye_pitch_turns }]);
    per_request_pass();
    const text = JSON.stringify(tablet_document) + "\n" + serialize_document_state(tablet_document, default_camera());
    if (text !== text_at_rest) changed_frame_count++;
  }
  check(changed_frame_count === 0, `the pose at each of the ${key_seconds.size} key times of ${tablet_document.animations.map((animation) => animation.name).join(" + ")} leaves the document text unchanged (${changed_frame_count} changed it)`);
}

// Two loops of different length and speed side by side: at every moment each gives what it
// gives alone, also over the points where one of them starts over.
{
  const blink = native_blink_animation();
  const hair: DocumentAnimation = {
    name: "hair", frames_per_second: 100, frame_count: 550,
    tracks: [{ pose_value: "moved_shape_mix", keys: [{ frame: 0, value: 0 }, { frame: 15, value: -0.3 }, { frame: 31, value: 1.2 }, { frame: 260, value: 0 }] }],
  };
  let wrong_count = 0;
  for (let ms = 0; ms < 60000; ms += 7) {
    const both = pose_values_of_animations([blink, hair], ms / 1000, null);
    const blink_alone = pose_values_of_animations([blink], ms / 1000, null);
    const hair_alone = pose_values_of_animations([hair], (ms % 5500) / 1000, null);
    if (JSON.stringify(both) !== JSON.stringify({ ...blink_alone, moved_shape_mix: hair_alone.moved_shape_mix })) wrong_count++;
  }
  check(wrong_count === 0, `two loops over 60 s: each plays as it does alone (${wrong_count} moments differ)`);
}

console.log(failure_count === 0 ? "all checks passed" : `${failure_count} check(s) failed`);
process.exit(failure_count === 0 ? 0 : 1);
