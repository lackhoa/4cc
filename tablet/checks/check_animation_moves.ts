// Node check of the moves between keys (src/animation_moves.ts) and of the pose edits (src/animation_edit.ts).
// Run from tablet/:
//   node_modules/.bin/esbuild checks/check_animation_moves.ts --bundle --platform=node --format=esm --outfile=tmp/check_animation_moves.mjs && node tmp/check_animation_moves.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { AnimationPoseValues, DocumentAnimation, held_pose_values_at_frame, pose_boxes_of_animation, shown_pose_values_at_frame } from "../src/animation";
import { PoseValueName, animation_with_in_between_inserted, animation_with_pose_cut, animation_with_pose_length, animation_with_pose_move, animation_with_pose_value, animation_with_pose_value_let_go, animation_with_poses_replaced, animation_without_pose, poses_of_animation } from "../src/animation_edit";
import { HOLD_THEN_JUMP, MoveKind, PART_WEIGHTS_WHEN_NOT_SET, PartWeights, PoseMoveSettings, frames_before_pose } from "../src/animation_moves";

const WEIGHTS = PART_WEIGHTS_WHEN_NOT_SET;
const move_of = (change: Partial<PoseMoveSettings>): PoseMoveSettings => ({ ...HOLD_THEN_JUMP, ...change });
function shown(animation: DocumentAnimation, weights: PartWeights = WEIGHTS): AnimationPoseValues[] {
  return Array.from({ length: animation.frame_count }, (_, frame) => shown_pose_values_at_frame(animation, weights, frame));
}
function held(animation: DocumentAnimation): AnimationPoseValues[] {
  return Array.from({ length: animation.frame_count }, (_, frame) => held_pose_values_at_frame(animation, frame));
}
function yaw(animation: DocumentAnimation, weights: PartWeights = WEIGHTS): number[] {
  return shown(animation, weights).map((values) => values.head_yaw_turns);
}
function assert_keys_are_exact(animation: DocumentAnimation): void {
  const frames = shown(animation);
  for (const track of animation.tracks) {
    if (track.pose_value === "moved_shape_mix") continue;
    for (const key of track.keys) assert.equal(frames[key.frame][track.pose_value], key.value, `${track.pose_value} at ${key.frame}`);
  }
}

// The loops of the drawings play as their keys say, and an edit that changes nothing keeps them.
for (const document_name of ["character-1", "character-1-head-only"]) {
  const animations: DocumentAnimation[] = JSON.parse(fs.readFileSync(`documents/${document_name}.json`, "utf8")).document.animations;
  for (const animation of animations) {
    if (animation.pose_moves !== undefined) continue;
    assert.deepEqual(shown(animation), held(animation));
    if (animation.name === "hair_flutter") continue; // it has no poses
    const written_back = animation_with_poses_replaced(animation, poses_of_animation(animation));
    assert.deepEqual(shown(written_back), shown(animation));
    assert.deepEqual(pose_boxes_of_animation(written_back), pose_boxes_of_animation(animation));
    // Every edit of a pose leaves the look of the other frames alone.
    const poses = poses_of_animation(animation);
    for (let i = 0; i < poses.length; i++) {
      const box = pose_boxes_of_animation(animation)[i];
      const without_pose = poses.length > 1 ? animation_without_pose(animation, i) : animation;
      if (poses.length > 1) assert.deepEqual(shown(without_pose), shown(animation).filter((_, frame) => frame < box.first_frame || frame > box.last_frame));
      if (poses[i].held_frame_count > 1) {
        const cut = animation_with_pose_cut(animation, i, 1);
        assert.deepEqual(shown(cut), shown(animation));
        assert.equal(poses_of_animation(cut).length, poses.length + 1);
        assert.deepEqual(poses_of_animation(cut)[i + 1].set_values, []);
      }
      const longer = shown(animation_with_pose_length(animation, i, poses[i].held_frame_count + 1));
      longer.splice(box.last_frame, 1);
      assert.deepEqual(longer, shown(animation));
      const with_in_between = shown(animation_with_in_between_inserted(animation, i));
      with_in_between.splice(box.last_frame + 1, 1);
      assert.deepEqual(with_in_between, shown(animation));
    }
    console.log(`ok   ${document_name} ${animation.name}: plays as its keys, edits keep the other frames`);
  }
}

// Held at 0, then 0.1 from frame 20 on, chin at frame 40.
const two_turns: DocumentAnimation = {
  name: "turns", frames_per_second: 24, frame_count: 60,
  tracks: [
    { pose_value: "head_yaw_turns", keys: [{ frame: 0, value: 0 }, { frame: 20, value: 0.1 }] },
    { pose_value: "head_nod_turns", keys: [{ frame: 0, value: 0 }, { frame: 40, value: 0.05 }] },
    { pose_value: "blink_weight", keys: [{ frame: 0, value: 0 }, { frame: 20, value: 1 }] },
  ],
};
const full_move = move_of({ kind: "slow_start", move_frame_count: 3, wind_up_fraction: 0.15, wind_up_frame_count: 4, overshoot_fraction: 0.1 });
const moving = animation_with_pose_move(two_turns, 1, full_move);
const turn = yaw(moving);
assert.deepEqual(turn.slice(0, 13), Array(13).fill(0)); // held until the wind-up
assert(turn[13] < 0 && turn[16] < turn[13] && Math.abs(turn[16] + 0.015) < 1e-9); // 15% back
assert(turn[17] > turn[16] && turn[18] > turn[17] && turn[19] > turn[18] && turn[19] < 0.1);
assert.equal(turn[20], 0.1);
assert(Math.max(...turn) > 0.108 && Math.max(...turn) <= 0.11); // about 10% too far
assert.equal(turn[59], 0.1);
assert(shown(moving).every((values) => values.blink_weight >= 0 && values.blink_weight <= 1)); // the lids stop at shut
assert.deepEqual(frames_before_pose(moving, 20), { wind_up_frame_count: 4, move_frame_count: 3, room: 19 });
const frames_off = (weights: PartWeights): number => yaw(moving, weights).slice(20, 45).filter((value) => Math.abs(value - 0.1) > 0.001).length;
assert(frames_off({ ...WEIGHTS, head: "light" }) < frames_off(WEIGHTS) && frames_off(WEIGHTS) < frames_off({ ...WEIGHTS, head: "heavy" }));
console.log("ok   wind-up, move, exact key, overshoot, weights");

// Any mix of settings: exact at every key, and never a number that is not one.
let mix_count = 0;
const kinds: MoveKind[] = ["hold_then_jump", "even", "slow_start", "slow_start_and_end"];
for (const kind of kinds) for (const move_frame_count of [1, 3, 24]) for (const wind_up_frame_count of [1, 3, 12]) for (const fraction of [0, 0.4]) {
  const move = move_of({ kind, move_frame_count, wind_up_frame_count, wind_up_fraction: fraction, overshoot_fraction: fraction });
  const look_left_right = JSON.parse(fs.readFileSync("documents/character-1.json", "utf8")).document.animations.find((animation: DocumentAnimation) => animation.name === "look_left_right");
  for (const start of [two_turns, look_left_right]) {
    let animation: DocumentAnimation = start;
    for (let i = 0; i < poses_of_animation(start).length; i++) animation = animation_with_pose_move(animation, i, move);
    assert_keys_are_exact(animation);
    assert(shown(animation).every((values) => Object.values(values).every(Number.isFinite)));
    assert.deepEqual(held(animation), held(start));
    mix_count++;
  }
}
console.log(`ok   exact at every key in ${mix_count} mixes`);

// Set and run through: a changed turn runs on into the poses that do not set it.
const name: PoseValueName = "head_yaw_turns";
const changed = animation_with_pose_value(two_turns, 1, name, 0.07);
assert.equal(poses_of_animation(changed)[2].pose_values[name], 0.07);
const set_again = animation_with_pose_value(changed, 2, name, 0.07);
assert.equal(poses_of_animation(animation_with_pose_value(set_again, 1, name, 0.02))[2].pose_values[name], 0.07);
const let_go = animation_with_pose_value_let_go(set_again, 2, name);
assert.deepEqual(shown(let_go), shown(changed));
// A pose that sets nothing is still a pose, and an overshoot runs on through it.
const cut_in_overshoot = animation_with_pose_cut(moving, 1, 2);
assert.deepEqual(yaw(cut_in_overshoot), turn);
assert.deepEqual(poses_of_animation(animation_with_poses_replaced(cut_in_overshoot, poses_of_animation(cut_in_overshoot))), poses_of_animation(cut_in_overshoot));
console.log("ok   set, runs through, let go, a pose that sets nothing");
