// Checks the four patches with five or more sides in Khoa's working copy get a fill, the
// bends at the junctions that barely turn (plan-five-sided-patch-surface.md step 2, Q3 A).
// Reads ~/4ed/code/tablet/documents/skull-zanatomy.json into memory and writes nothing.
// Run from tablet/: npx tsx tmp/check_five_sided_old_patches.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { default_camera } from "../src/camera";
import { empty_document, stroke_by_id } from "../src/document";
import {
  chain_into_loop, cut_loop_into_sides, patches_with_junction_at_vertex, pin_is_locked, resolve_patch_fill, turn_between_sides,
} from "../src/patch";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { expect, expect_true, finish } from "./merge_patches_test_documents";

const path = `${homedir()}/4ed/code/tablet/documents/skull-zanatomy.json`;
const hash = (): string => createHash("sha256").update(readFileSync(path)).digest("hex");
const hash_before = hash();
const text = readFileSync(path, "utf8");

// The patches as stored in the file, wherever the file keeps them.
function stored_patches(json: unknown): { id: number; strokes: number[] }[] {
  const root = json as { patches?: unknown; document?: { patches?: unknown } };
  return (root.patches ?? root.document?.patches) as { id: number; strokes: number[] }[];
}

const doc = empty_document();
expect("loads", apply_document_state(text, doc, default_camera()), true);
const in_file = stored_patches(JSON.parse(text));

for (const id of [1052, 1073, 1090, 1092]) {
  const patch = doc.patches.find((p) => p.id === id)!;
  expect_true(`${id}: is there`, patch !== undefined);
  if (patch === undefined) continue;
  const loop = chain_into_loop(patch.strokes.map((s) => stroke_by_id(doc, s)), doc)!;
  const sides = cut_loop_into_sides(loop, doc)!;
  // The turn at the junction where side i ends and side i + 1 starts, in degrees.
  const turns = sides.map((side, i) => (turn_between_sides(side, sides[(i + 1) % sides.length], doc) * 180) / Math.PI);
  const junction_after = sides.map((_, i) => sides[(i + 1) % sides.length][0].start.vertex);
  console.log(`   ${id}: ${sides.length} sides, turns ${turns.map((t) => t.toFixed(0)).join(", ")}`);
  const fill = resolve_patch_fill(patch, doc);
  expect(`${id}: a fill with four sides`, fill !== null && fill.kind === "coons" ? fill.sides.length : null, 4);
  if (fill === null || fill.kind !== "coons") continue;
  const bends = fill.sides.flatMap((side) => side.slice(1).map((piece) => piece.start.vertex)).sort();
  const flat_junctions = junction_after.filter((_, i) => turns[i] < 10).sort();
  expect(`${id}: the bends are the junctions that turn under 10 degrees`, bends, flat_junctions);
  // Locked like any patch's: every junction, bends included, lists this patch.
  expect_true(`${id}: every junction is locked to it`, junction_after.every((v) => pin_is_locked(doc, v) && patches_with_junction_at_vertex(doc, v).includes(patch)));
}

const stored_by_id = new Map(in_file.map((p) => [p.id, p.strokes]));
expect("loading changes no patch's lines", doc.patches.every((p) => JSON.stringify(p.strokes) === JSON.stringify(stored_by_id.get(p.id))), true);
const round_trip = stored_patches(JSON.parse(serialize_document_state(doc, default_camera())));
expect("written back as text, the patches are the file's", JSON.stringify(round_trip) === JSON.stringify(in_file), true);
expect("the file's hash is unchanged", hash(), hash_before);

finish();
