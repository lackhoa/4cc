// Whether the animation on screen is the one that was authored: which frames of the playing loops
// were drawn, and how long each stayed on screen. Plain data and functions of times in milliseconds;
// the page passes the times in (sketchpad.ts), the speed readout shows the count (speed_readout.ts).
//
// Only a frame that brings a new pose counts: skipping one that holds the pose before it changes
// nothing on screen. Below, "pose number" is the running count of those frames since the loops
// started, over all rounds. A pose ends when the next one that is drawn comes on screen, and is then
//   dropped       it was never drawn, because the page was still drawing an earlier one;
//   mistimed      it was drawn, but its time on screen is off by more than ALLOWED_TIME_OFF_MS;
//   as authored   neither.
// Loops that run late by the same time throughout lose nothing: only the time between draws is read.
// NOTE: a dropped pose usually leaves the one before it on screen too long: one dropped, one mistimed.
import { AnimationLoopPart, AnimationTrack, DocumentAnimation, loop_frames_played, track_value_at_frame } from "./animation";
import { PartWeights, moving_track_value_at_frame } from "./animation_moves";

export const ALLOWED_TIME_OFF_MS = 40; // about half a frame at 12 frames a second
export const JUDGED_WINDOW_MS = 5000;

type JudgedLoop = {
  animation: DocumentAnimation;
  played_frame_count: number; // of the whole loop, or of the part of it that plays
  new_pose_frames: number[]; // sorted, counted from the first frame that plays; [] = the loop stands still
  drawn_pose_number: number | null; // the pose on screen; null = none drawn since the start
  drawn_at_ms: number;
  drawn_pose_is_first: boolean; // the first since the start came on screen at any moment: not judged
};

type FrameVerdict = "as_authored" | "dropped" | "mistimed";
type JudgedFrame = { verdict: FrameVerdict; ended_at_ms: number };

// Of one start of the loops; a new start gets a new one.
export type FrameJudge = {
  loops: JudgedLoop[];
  judged_frames: JudgedFrame[]; // of the last JUDGED_WINDOW_MS, all loops together
};

export type JudgedFrameCount = { due: number; as_authored: number; dropped: number; mistimed: number };

// `animations`: the loops that are on. `loop_part`: the part that plays of the loop it names.
export function create_frame_judge(animations: readonly DocumentAnimation[], part_weights: PartWeights, loop_part: AnimationLoopPart | null): FrameJudge {
  const loops = animations.map((animation, i): JudgedLoop => {
    // Of two loops with a track for the same pose value the later one is on screen.
    const later_tracks = animations.slice(i + 1).flatMap((later_animation) => later_animation.tracks);
    const shown_tracks = animation.tracks.filter((track) => !later_tracks.some((later) => later.pose_value === track.pose_value));
    let first_frame = 0;
    let played_frame_count = animation.frame_count;
    if (loop_part !== null && loop_part.animation_name === animation.name) {
      first_frame = loop_part.first_frame;
      played_frame_count = loop_part.last_frame - loop_part.first_frame + 1;
    }
    return {
      animation,
      played_frame_count,
      new_pose_frames: new_pose_frames_of_tracks(animation, shown_tracks, part_weights, first_frame, played_frame_count),
      drawn_pose_number: null,
      drawn_at_ms: 0,
      drawn_pose_is_first: true,
    };
  });
  return { loops, judged_frames: [] };
}

// The frames whose values differ from the frame before; the one before the first is the last.
function new_pose_frames_of_tracks(animation: DocumentAnimation, tracks: readonly AnimationTrack[], part_weights: PartWeights, first_frame: number, played_frame_count: number): number[] {
  const new_pose_frames: number[] = [];
  let previous_values = shown_values_at_frame(animation, tracks, part_weights, first_frame + played_frame_count - 1);
  for (let i = 0; i < played_frame_count; i++) {
    const values = shown_values_at_frame(animation, tracks, part_weights, first_frame + i);
    if (values !== previous_values) new_pose_frames.push(i);
    previous_values = values;
  }
  return new_pose_frames;
}

// As text, to compare. A held ball is under the palm whatever its height is.
function shown_values_at_frame(animation: DocumentAnimation, tracks: readonly AnimationTrack[], part_weights: PartWeights, frame: number): string {
  const ball_is_held = tracks.some((track) => track.pose_value === "ball_is_held" && track_value_at_frame(track, frame) === 1);
  const shown_tracks = ball_is_held ? tracks.filter((track) => track.pose_value !== "ball_height_above_floor") : tracks;
  return shown_tracks.map((track) => `${track.pose_value} ${moving_track_value_at_frame(animation, track, part_weights, frame)}`).join(",");
}

// The frame each loop of the judge is at, counted on over the rounds: what add_drawn_frames takes.
export function frames_played_by_loops(judge: FrameJudge, seconds_playing: number): number[] {
  return judge.loops.map((loop) => loop_frames_played(loop.animation, seconds_playing));
}

// -1 = the loop has not come to its first new pose yet.
function pose_number_at_frame(loop: JudgedLoop, frames_played: number): number {
  const rounds_played = Math.floor(frames_played / loop.played_frame_count);
  const frame_in_round = frames_played % loop.played_frame_count;
  const poses_begun_in_round = loop.new_pose_frames.filter((frame) => frame <= frame_in_round).length;
  return rounds_played * loop.new_pose_frames.length + poses_begun_in_round - 1;
}

// When a pose is due, on the loop's own clock.
function pose_due_ms(loop: JudgedLoop, pose_number: number): number {
  const round = Math.floor(pose_number / loop.new_pose_frames.length);
  const index_in_round = pose_number - round * loop.new_pose_frames.length;
  const frames_before = round * loop.played_frame_count + loop.new_pose_frames[index_in_round];
  return (frames_before * 1000) / loop.animation.frames_per_second;
}

// A picture came on screen at `drawn_at_ms`, with each loop at its frame of `frames_played`
// (frames_played_by_loops). A picture with the poses of the one before changes nothing.
export function add_drawn_frames(judge: FrameJudge, frames_played: readonly number[], drawn_at_ms: number): void {
  judge.loops.forEach((loop, i) => add_drawn_frame_of_loop(judge, loop, frames_played[i], drawn_at_ms));
}

function add_drawn_frame_of_loop(judge: FrameJudge, loop: JudgedLoop, frames_played: number, drawn_at_ms: number): void {
  if (loop.new_pose_frames.length === 0) return;
  const pose_number = pose_number_at_frame(loop, frames_played);
  const ended_pose_number = loop.drawn_pose_number;
  if (pose_number === ended_pose_number) return;
  if (ended_pose_number !== null) {
    if (!loop.drawn_pose_is_first) {
      const authored_ms = pose_due_ms(loop, ended_pose_number + 1) - pose_due_ms(loop, ended_pose_number);
      const time_off_ms = Math.abs(drawn_at_ms - loop.drawn_at_ms - authored_ms);
      const verdict = time_off_ms > ALLOWED_TIME_OFF_MS ? "mistimed" : "as_authored";
      judge.judged_frames.push({ verdict, ended_at_ms: drawn_at_ms });
    }
    add_dropped_poses(judge, loop, ended_pose_number, pose_number, drawn_at_ms);
  }
  loop.drawn_pose_is_first = ended_pose_number === null;
  loop.drawn_pose_number = pose_number;
  loop.drawn_at_ms = drawn_at_ms;
}

// The poses between two that were drawn one after the other, from the last one back: after a long
// stop only those of the last JUDGED_WINDOW_MS matter.
function add_dropped_poses(judge: FrameJudge, loop: JudgedLoop, pose_number_before: number, pose_number_after: number, drawn_at_ms: number): void {
  for (let dropped = pose_number_after - 1; dropped > pose_number_before; dropped--) {
    const ended_at_ms = drawn_at_ms - (pose_due_ms(loop, pose_number_after) - pose_due_ms(loop, dropped + 1));
    if (ended_at_ms <= drawn_at_ms - JUDGED_WINDOW_MS) return;
    judge.judged_frames.push({ verdict: "dropped", ended_at_ms });
  }
}

// The frames that ended in the last JUDGED_WINDOW_MS. Forgets the older ones.
export function count_judged_frames(judge: FrameJudge, now_ms: number): JudgedFrameCount {
  judge.judged_frames = judge.judged_frames.filter((frame) => frame.ended_at_ms > now_ms - JUDGED_WINDOW_MS);
  const count: JudgedFrameCount = { due: judge.judged_frames.length, as_authored: 0, dropped: 0, mistimed: 0 };
  for (const frame of judge.judged_frames) count[frame.verdict]++;
  return count;
}
