// Compares the iris samples drawn in two runs of verify_eye_outline_visibility.ts, sample by
// sample, for every camera, pose and side (plan-head-eye-holes-and-cornea.md step 5).
// Run: npx tsx tmp/compare_iris_samples.ts <first summary.json> <second summary.json>
import { readFileSync } from "node:fs";

type IrisEntry = { side: string; visible_sample_marks: string };
type ViewEntry = { camera: string; pose: string; iris: IrisEntry[] };

const first: ViewEntry[] = JSON.parse(readFileSync(process.argv[2], "utf8"));
const second: ViewEntry[] = JSON.parse(readFileSync(process.argv[3], "utf8"));
let compared_samples = 0;
let different_samples = 0;
let compared_sides = 0;
for (const first_view of first) {
  const second_view = second.find((candidate) => candidate.camera === first_view.camera && candidate.pose === first_view.pose);
  if (second_view === undefined) throw new Error(`no ${first_view.camera} ${first_view.pose} in the second run`);
  for (const first_side of first_view.iris) {
    const second_side = second_view.iris.find((candidate) => candidate.side === first_side.side);
    if (second_side === undefined) throw new Error(`no ${first_side.side} iris in ${first_view.camera} ${first_view.pose}`);
    if (first_side.visible_sample_marks.length !== second_side.visible_sample_marks.length) throw new Error("sample counts differ");
    compared_sides += 1;
    for (let i = 0; i < first_side.visible_sample_marks.length; i++) {
      compared_samples += 1;
      if (first_side.visible_sample_marks[i] !== second_side.visible_sample_marks[i]) different_samples += 1;
    }
  }
}
console.log(`compared ${compared_sides} camera/pose/side cases, ${compared_samples} iris samples: ${different_samples} differ`);
