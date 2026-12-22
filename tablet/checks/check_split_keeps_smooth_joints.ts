// Node check: cutting a line keeps the smooth joints at both its ends (split_stroke). Run from tablet/:
//   node_modules/.bin/esbuild checks/check_split_keeps_smooth_joints.ts --bundle --platform=node --format=esm --outfile=tmp/check_split_keeps_smooth_joints.mjs && node tmp/check_split_keeps_smooth_joints.mjs
// Cuts, one at a time and on copies in memory, every line of z-anatomy-man and character-1 that has a
// smooth joint at an end. After a cut each joint must name two lines that end at its point, and
// moving the joint's point by a hair (which makes the app smooth it again) must not make a line jump.

import { readFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { SmoothKnot, TabletDocument, empty_document, move_vertex, split_stroke, stroke_by_id, stroke_control_points, vertex_position } from "../src/document";
import { apply_document_state } from "../src/persistence";
import { v3, v3_add, v3_length, v3_sub } from "../src/math";

const CUT_AT = 0.6;
const HAIR = 1e-7; // meters
const JUMP = 1e-5; // meters: 0.01 mm

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${detail}`);
}

function load_document(name: string): TabletDocument {
  const loaded = empty_document();
  if (!apply_document_state(readFileSync(`documents/${name}.json`, "utf8"), loaded, default_camera())) throw new Error(`${name}: load failed`);
  return loaded;
}

function joint_lines_end_at_its_point(doc: TabletDocument, knot: SmoothKnot): boolean {
  return [knot.stroke_a, knot.stroke_b].every((stroke_id) => {
    const stroke = stroke_by_id(doc, stroke_id);
    return stroke.p0_vertex === knot.vertex || stroke.p3_vertex === knot.vertex;
  });
}

// How far the handles of the joint's two lines go when its point moves by a hair.
function largest_jump_at_joint(doc: TabletDocument, knot: SmoothKnot): number {
  const moved = structuredClone(doc);
  move_vertex(moved, knot.vertex, v3_add(vertex_position(moved, knot.vertex), v3(0, HAIR, 0)));
  let largest = 0;
  for (const stroke_id of [knot.stroke_a, knot.stroke_b]) {
    const before = stroke_control_points(stroke_by_id(doc, stroke_id), doc);
    const after = stroke_control_points(stroke_by_id(moved, stroke_id), moved);
    largest = Math.max(largest, v3_length(v3_sub(before.p1, after.p1)), v3_length(v3_sub(before.p2, after.p2)));
  }
  return largest;
}

for (const name of ["z-anatomy-man", "character-1"]) {
  const source = load_document(name);
  // A joint that is already wrong or not smooth in the file says nothing about the cut.
  const good_joint_indexes = source.smooth_knots
    .map((_, index) => index)
    .filter((index) => joint_lines_end_at_its_point(source, source.smooth_knots[index]))
    .filter((index) => largest_jump_at_joint(source, source.smooth_knots[index]) < JUMP);
  let cut_count = 0;
  let far_end_count = 0;
  const wrong_joints: string[] = [];
  const jumps: string[] = [];
  for (const index of good_joint_indexes) {
    const joint = source.smooth_knots[index];
    for (const stroke_id of [joint.stroke_a, joint.stroke_b]) {
      const cut = structuredClone(source);
      if (split_stroke(cut, stroke_id, CUT_AT, null, CUT_AT) === null) continue;
      cut_count++;
      if (stroke_by_id(source, stroke_id).p3_vertex === joint.vertex) far_end_count++;
      const joint_after = cut.smooth_knots[index];
      const what = `line ${stroke_id} cut, joint at point ${joint.vertex}`;
      if (!joint_lines_end_at_its_point(cut, joint_after)) wrong_joints.push(what);
      if (largest_jump_at_joint(cut, joint_after) >= JUMP) jumps.push(what);
    }
  }
  check(`${name}: there are far-end cuts to look at`, far_end_count > 0, `${cut_count} cuts, ${far_end_count} with the joint at the line's far end`);
  check(`${name}: both lines of the joint end at it after the cut`, wrong_joints.length === 0, wrong_joints.length === 0 ? "all" : `${wrong_joints.length} wrong, first: ${wrong_joints[0]}`);
  check(`${name}: nothing jumps when the joint's point moves a hair`, jumps.length === 0, jumps.length === 0 ? "none" : `${jumps.length} jump, first: ${jumps[0]}`);
}
if (failures > 0) process.exit(1);
