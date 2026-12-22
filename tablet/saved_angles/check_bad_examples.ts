// Does a version of a character go as far as something Khoa rejected before? Run from tablet/:
//   node node_modules/esbuild/bin/esbuild saved_angles/check_bad_examples.ts --bundle --platform=node --format=esm --outfile=tmp/check_bad_examples.mjs && node tmp/check_bad_examples.mjs <character> <document name or file.json> ...
// Reports like a compiler: an error for each complaint that is back (as bad as the version he
// rejected, or worse), a warning when it is between what he accepted and what he rejected.
// Exit code 1 when there is an error. Only reads; needs no server.
//
// The bad examples are in saved_angles/<character>.json (`bad_examples`), each at one of the
// saved angles there. Everything they do not name may change freely.
// Design: ~/notes/tasks/autodraw_ai_authored_drawing/plan-paint-over-fitting.md, Q8.
//
// An outline is measured as numbers, not from a picture: at each picture row, the leftmost x of
// the skin patches that form it.
//   measure "fatter"  how far the outline is outside `outline_before`, at most, in mm
//   measure "wobble"  how far a point of the outline is off the straight line between its
//                     neighbours `neighbour_rows` rows away, at most, in picture pixels
// `rejected_at` and `accepted_at` are that number for the version he rejected and the one he
// accepted. Between the two nobody knows what he thinks: that is the warning.
// A new example has to give an error on the version he rejected and nothing on the one he
// accepted. A complaint neither measure fits needs a new `measure` here.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { OrbitCamera, camera_world_to_screen, default_camera } from "../src/camera";
import { TabletDocument, empty_document, patch_layer } from "../src/document";
import { V3 } from "../src/math";
import { mirrored_surface_grid, patch_surface_grid } from "../src/patch";
import { apply_document_state } from "../src/persistence";
import { parse_view_pose } from "../src/view_link";

const WINDOW_WIDTH = 1384;
const WINDOW_HEIGHT = 811;
const PICTURE_PIXELS_PER_CSS_PIXEL = 2; // rows and x are in pixels of a double-size picture

type OutlineRows = { first: number; step: number; count: number };
type BadExample = {
  words: string;
  said_on: string;
  angle: string;
  rows: OutlineRows;
  // Only patches wholly in front of and above this form the outline (not the shoulder or the ear).
  patches_above_y: number;
  patches_in_front_of_z: number;
  rejected_at: number;
  accepted_at: number;
} & (
  | { measure: "fatter"; pixels_per_mm: number; outline_before: number[] }
  | { measure: "wobble"; neighbour_rows: number }
);
type SavedAngles = { angles: { name: string; link: string }[]; bad_examples: BadExample[] };

function load_document(name_or_path: string): TabletDocument {
  const path = name_or_path.endsWith(".json") ? name_or_path : `documents/${name_or_path}.json`;
  const loaded = empty_document();
  if (!apply_document_state(readFileSync(path, "utf8"), loaded, default_camera())) throw new Error(`${path}: load failed`);
  return loaded;
}

function camera_of_angle(saved: SavedAngles, name: string): OrbitCamera {
  const angle = saved.angles.find((candidate) => candidate.name === name);
  if (angle === undefined) throw new Error(`no saved angle named '${name}'`);
  const parsed = parse_view_pose(new URL(angle.link).search);
  if (parsed.kind !== "view_pose") throw new Error(`angle '${name}': ${parsed.message}`);
  const { camera_pivot, camera_yaw, camera_pitch, camera_distance } = parsed.view_pose;
  if (camera_pivot === null || camera_yaw === null || camera_pitch === null || camera_distance === null) throw new Error(`angle '${name}': the link has no whole camera`);
  return { ...default_camera(), pivot: camera_pivot, yaw: camera_yaw, pitch: camera_pitch, distance: camera_distance };
}

// The leftmost x of the skin at each row.
function left_outline(doc: TabletDocument, camera: OrbitCamera, example: BadExample): number[] {
  const { first, step, count } = example.rows;
  const outline: number[] = Array(count).fill(Infinity);
  const cross_rows = (a: V3, b: V3): void => {
    const from = camera_world_to_screen(camera, a, WINDOW_WIDTH, WINDOW_HEIGHT);
    const to = camera_world_to_screen(camera, b, WINDOW_WIDTH, WINDOW_HEIGHT);
    if (from === null || to === null || from.y === to.y) return;
    for (let i = 0; i < count; i++) {
      const y = (first + i * step) / PICTURE_PIXELS_PER_CSS_PIXEL;
      if ((from.y - y) * (to.y - y) > 0) continue;
      const x = from.x + (to.x - from.x) * (y - from.y) / (to.y - from.y);
      outline[i] = Math.min(outline[i], x * PICTURE_PIXELS_PER_CSS_PIXEL);
    }
  };
  for (const patch of doc.patches) {
    if (patch_layer(patch, doc) !== "skin") continue;
    const grid = patch_surface_grid(patch, doc);
    if (grid === null) continue;
    const forms_outline = grid.positions.flat().every((point) => point.y >= example.patches_above_y && point.z >= example.patches_in_front_of_z);
    if (!forms_outline) continue;
    for (const { positions } of [grid, mirrored_surface_grid(grid)]) {
      for (let i = 0; i < positions.length; i++) {
        for (let j = 0; j < positions[i].length; j++) {
          if (i + 1 < positions.length) cross_rows(positions[i][j], positions[i + 1][j]);
          if (j + 1 < positions[i].length) cross_rows(positions[i][j], positions[i][j + 1]);
        }
      }
    }
  }
  if (!outline.every(Number.isFinite)) throw new Error(`'${example.words}': no skin at some of the rows`);
  return outline;
}

function measured(outline: number[], example: BadExample): number {
  if (example.measure === "fatter") {
    return Math.max(...outline.map((x, i) => (example.outline_before[i] - x) / example.pixels_per_mm));
  }
  const reach = example.neighbour_rows;
  let largest = 0;
  for (let i = reach; i + reach < outline.length; i++) {
    largest = Math.max(largest, Math.abs(outline[i] - (outline[i - reach] + outline[i + reach]) / 2));
  }
  return largest;
}

// Both limits are rounded to one decimal in the file, so the number is too.
function verdict(value: number, example: BadExample): "error" | "warning" | "fine" {
  const rounded = Number(value.toFixed(1));
  if (rounded >= example.rejected_at) return "error";
  if (rounded <= example.accepted_at) return "fine";
  return "warning";
}

const [character, ...versions] = process.argv.slice(2);
if (character === undefined || versions.length === 0) throw new Error("give the character and at least one document");
const saved: SavedAngles = JSON.parse(readFileSync(`saved_angles/${character}.json`, "utf8"));
if (process.env.PRINT_OUTLINE !== undefined) {
  // For a new "fatter" example: the outline_before of the first version given, at that example's rows.
  const example = saved.bad_examples[Number(process.env.PRINT_OUTLINE)];
  console.log(JSON.stringify(left_outline(load_document(versions[0]), camera_of_angle(saved, example.angle), example).map((x) => Number(x.toFixed(1)))));
  process.exit(0);
}
let total_error_count = 0;
for (const version of versions) {
  const doc = load_document(version);
  console.log(`${character}, ${basename(version, ".json")}`);
  let error_count = 0;
  let warning_count = 0;
  for (const example of saved.bad_examples) {
    const value = measured(left_outline(doc, camera_of_angle(saved, example.angle), example), example);
    const unit = example.measure === "fatter" ? "mm" : "px";
    const complaint = `"${example.words}" (${example.angle}): ${value.toFixed(1)} ${unit}`;
    const says = verdict(value, example);
    if (says === "error") {
      error_count++;
      console.log(`  error:   ${complaint}, you rejected ${example.rejected_at} ${unit}`);
    }
    if (says === "warning") {
      warning_count++;
      console.log(`  warning: ${complaint}, you accepted ${example.accepted_at} and rejected ${example.rejected_at}`);
    }
  }
  console.log(`  ${error_count} errors, ${warning_count} warnings, ${saved.bad_examples.length} bad examples checked`);
  total_error_count += error_count;
}
if (total_error_count > 0) process.exit(1);
