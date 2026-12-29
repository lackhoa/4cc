// Node check of the count of frames that are as authored (src/animation_as_authored.ts), on made-up
// draw times. Run from tablet/:
//   node_modules/.bin/esbuild checks/check_animation_as_authored.ts --bundle --platform=node --format=esm --outfile=tmp/check_animation_as_authored.mjs && node tmp/check_animation_as_authored.mjs
import { AnimationLoopPart, DocumentAnimation } from "../src/animation";
import { PART_WEIGHTS_WHEN_NOT_SET } from "../src/animation_moves";
import { FrameJudge, add_drawn_frames, count_judged_frames, create_frame_judge, frames_played_by_loops } from "../src/animation_as_authored";

let failures = 0;
function check_count(name: string, judge: FrameJudge, now_ms: number, expected: { as_authored: number; dropped: number; mistimed: number }): void {
  const count = count_judged_frames(judge, now_ms);
  const ok = count.as_authored === expected.as_authored && count.dropped === expected.dropped && count.mistimed === expected.mistimed
    && count.due === expected.as_authored + expected.dropped + expected.mistimed;
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(count)}`);
}

// A new head turn on every frame, 100 ms each.
function loop_with_new_pose_every_frame(name: string, frame_count: number): DocumentAnimation {
  const keys = Array.from({ length: frame_count }, (_, frame) => ({ frame, value: frame / 100 }));
  return { name, frames_per_second: 10, frame_count, tracks: [{ pose_value: "head_yaw_turns", keys }] };
}
type Draw = { frame: number; at_ms: number };
function draw_all(judge: FrameJudge, draws: Draw[]): void {
  for (const draw of draws) add_drawn_frames(judge, judge.loops.map(() => draw.frame), draw.at_ms);
}
// Frame n at n * 100 ms, plus what `off_ms` says for it.
function draws_of_frames(frames: number[], off_ms: (frame: number) => number = () => 0): Draw[] {
  return frames.map((frame) => ({ frame, at_ms: frame * 100 + off_ms(frame) }));
}
const FRAMES_0_TO_10 = Array.from({ length: 11 }, (_, frame) => frame); // judged: 1 to 9, the first and the last are not
const four_frames = loop_with_new_pose_every_frame("four", 4); // wraps twice in those

let judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10));
check_count("a perfect run, over the wrap", judge, 1000, { as_authored: 9, dropped: 0, mistimed: 0 });
check_count("4 s later only the last 5 s count", judge, 5400, { as_authored: 6, dropped: 0, mistimed: 0 });
check_count("later still nothing is left", judge, 7000, { as_authored: 0, dropped: 0, mistimed: 0 });

judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10, () => 700));
check_count("late by the same time throughout", judge, 1700, { as_authored: 9, dropped: 0, mistimed: 0 });

judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10.filter((frame) => frame !== 5)));
check_count("frame 5 dropped, so frame 4 stays too long", judge, 1000, { as_authored: 7, dropped: 1, mistimed: 1 });

judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10, (frame) => (frame === 5 ? 50 : 0)));
check_count("frame 5 is 50 ms late: 4 too long, 5 too short", judge, 1000, { as_authored: 7, dropped: 0, mistimed: 2 });

judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10, (frame) => (frame > 5 ? 50 : 0)));
check_count("only frame 5 too long, the rest late with it", judge, 1050, { as_authored: 8, dropped: 0, mistimed: 1 });

judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10, (frame) => (frame > 5 ? -50 : 0)));
check_count("only frame 5 too short", judge, 1000, { as_authored: 8, dropped: 0, mistimed: 1 });

for (const [off_ms, mistimed] of [[39, 0], [-39, 0], [41, 1], [-41, 1]]) {
  judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
  draw_all(judge, draws_of_frames(FRAMES_0_TO_10, (frame) => (frame > 5 ? off_ms : 0)));
  check_count(`frame 5 off by ${off_ms} ms`, judge, 1050, { as_authored: 9 - mistimed, dropped: 0, mistimed });
}

// Frame 2 has a key with the value of frame 1, frame 3 has none: both hold. Frame 0 differs from the last.
const with_held_frames: DocumentAnimation = {
  name: "held", frames_per_second: 10, frame_count: 5,
  tracks: [{ pose_value: "blink_weight", keys: [{ frame: 0, value: 0 }, { frame: 1, value: 1 }, { frame: 2, value: 1 }, { frame: 4, value: 0.5 }] }],
};
judge = create_frame_judge([with_held_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames([0, 1, 4, 5, 6, 9, 10])); // never a held one
check_count("held frames skipped", judge, 1000, { as_authored: 5, dropped: 0, mistimed: 0 });
judge = create_frame_judge([with_held_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10));
check_count("held frames drawn", judge, 1000, { as_authored: 5, dropped: 0, mistimed: 0 });

// The last frame has the value of the first: the wrap brings no new pose.
const same_over_wrap: DocumentAnimation = {
  name: "wrap", frames_per_second: 10, frame_count: 4,
  tracks: [{ pose_value: "blink_weight", keys: [{ frame: 0, value: 0 }, { frame: 1, value: 1 }, { frame: 3, value: 0 }] }],
};
judge = create_frame_judge([same_over_wrap], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames([0, 1, 3, 5, 7, 9]));
check_count("no new pose at the wrap", judge, 900, { as_authored: 4, dropped: 0, mistimed: 0 });

// Two loops at their own speeds, the first one drawn on time, the second with every other frame missing.
const blinks: DocumentAnimation = {
  name: "blinks", frames_per_second: 20, frame_count: 2, tracks: [{ pose_value: "blink_weight", keys: [{ frame: 0, value: 0 }, { frame: 1, value: 1 }] }],
};
judge = create_frame_judge([four_frames, blinks], PART_WEIGHTS_WHEN_NOT_SET, null);
for (let i = 0; i <= 10; i++) add_drawn_frames(judge, frames_played_by_loops(judge, i / 10), i * 100);
// Of `blinks` 50 ms each is due, and each drawn one stays 100 ms: 9 mistimed, 10 dropped.
check_count("two loops summed", judge, 1000, { as_authored: 9, dropped: 10, mistimed: 9 });

// The later of two loops with the same pose value is the one on screen.
judge = create_frame_judge([blinks, { ...blinks, name: "stands still", tracks: [{ pose_value: "blink_weight", keys: [{ frame: 0, value: 0 }] }] }], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10));
check_count("a loop hidden by a later one", judge, 1000, { as_authored: 0, dropped: 0, mistimed: 0 });

const eight_frames = loop_with_new_pose_every_frame("eight", 8);
const frames_2_to_4: AnimationLoopPart = { animation_name: "eight", first_frame: 2, last_frame: 4 };
judge = create_frame_judge([eight_frames], PART_WEIGHTS_WHEN_NOT_SET, frames_2_to_4);
draw_all(judge, draws_of_frames(FRAMES_0_TO_10.filter((frame) => frame !== 6)));
check_count("a loop played in part, one frame dropped", judge, 1000, { as_authored: 7, dropped: 1, mistimed: 1 });
judge = create_frame_judge([with_held_frames], PART_WEIGHTS_WHEN_NOT_SET, { animation_name: "held", first_frame: 1, last_frame: 3 });
draw_all(judge, draws_of_frames(FRAMES_0_TO_10));
check_count("a part that holds one pose", judge, 1000, { as_authored: 0, dropped: 0, mistimed: 0 });

// A restart is a new judge: the pause before it counts nothing, and neither does its first frame.
judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, [{ frame: 0, at_ms: 90_030 }, { frame: 1, at_ms: 90_100 }, { frame: 2, at_ms: 90_200 }]);
check_count("after a restart", judge, 90_200, { as_authored: 1, dropped: 0, mistimed: 0 });

judge = create_frame_judge([four_frames], PART_WEIGHTS_WHEN_NOT_SET, null);
draw_all(judge, [{ frame: 0, at_ms: 0 }, { frame: 1, at_ms: 100 }, { frame: 1_000_000, at_ms: 100_000_000 }]);
check_count("a very long stop counts the last 5 s", judge, 100_000_000, { as_authored: 0, dropped: 50, mistimed: 1 });

console.log(failures === 0 ? "all checks pass" : `${failures} check(s) FAIL`);
process.exit(failures === 0 ? 0 : 1);
