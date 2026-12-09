// Node check: "merge patches" on one ring of Femur.l in the main model, in memory (nothing
// is written). Patch and line counts before and after, and every patch that had a fill
// still has one.
//   npx --no-install tsx tmp/check_merge_patches_femur_ring.ts <path to skull-zanatomy.json> [ring line ids, comma separated]
// The document is a path argument: Femur.l is in Khoa's working copy of the main model, not
// (yet) in a committed one.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { empty_document } from "../src/document";
import { resolve_patch_fill } from "../src/patch";
import { merge_patches_across_lines, merge_patches_refusal_reason } from "../src/patch_merge";
import { apply_document_state } from "../src/persistence";
import { expect, expect_true, finish } from "./merge_patches_test_documents";

const [document_path, ring_argument = "361,362,364,365"] = process.argv.slice(2);
assert.ok(document_path !== undefined, "usage: check_merge_patches_femur_ring.ts <document.json> [ring line ids]");
const ring = ring_argument.split(",").map(Number);
const doc = empty_document();
assert.equal(apply_document_state(readFileSync(document_path, "utf8"), doc, default_camera()), true);

const femur_patches = () => doc.patches.filter((patch) => patch.converted_from_reference_bone === "Femur.l");
const femur_lines = () => doc.strokes.filter((stroke) => stroke.converted_from_reference_bone === "Femur.l");
for (const line_id of ring) {
  const beside = doc.patches.filter((patch) => patch.strokes.includes(line_id)).map((patch) => patch.converted_from_reference_bone);
  expect(`line ${line_id} lies between two Femur.l patches`, beside, ["Femur.l", "Femur.l"]);
}

const filled_before = new Set(doc.patches.filter((patch) => resolve_patch_fill(patch, doc) !== null));
console.log(`before: ${doc.patches.length} patches (${filled_before.size} filled), ${doc.strokes.length} lines, ${doc.vertices.length} points; Femur.l ${femur_patches().length} patches, ${femur_lines().length} lines`);

let started = performance.now();
const reason = merge_patches_refusal_reason(doc, ring);
console.log(`refusal check: ${(performance.now() - started).toFixed(0)} ms`);
expect("refusal", reason, null);
started = performance.now();
const merged = merge_patches_across_lines(doc, ring);
console.log(`merge (checks again, then merges): ${(performance.now() - started).toFixed(0)} ms`);
assert.ok(merged !== null);

console.log(`after: ${doc.patches.length} patches, ${doc.strokes.length} lines, ${doc.vertices.length} points; Femur.l ${femur_patches().length} patches, ${femur_lines().length} lines`);
console.log(`merged ${JSON.stringify(merged.merged_from)} into ${JSON.stringify(merged.merged_patch_ids)}; lines joined ${JSON.stringify(merged.merged_lines)}`);
expect("Femur.l patches", femur_patches().length, 14);
expect("Femur.l lines", femur_lines().length, 28);
const lost = [...filled_before].filter((patch) => doc.patches.includes(patch) && resolve_patch_fill(patch, doc) === null);
expect("patches that had a fill and lost it", lost.map((patch) => patch.id), []);
const merged_without_fill = merged.merged_patch_ids.filter((id) => resolve_patch_fill(doc.patches.find((patch) => patch.id === id)!, doc) === null);
expect("merged patches without a fill", merged_without_fill, []);
expect_true("every merged patch has 4 lines", merged.merged_patch_ids.every((id) => doc.patches.find((patch) => patch.id === id)!.strokes.length === 4));
finish();
