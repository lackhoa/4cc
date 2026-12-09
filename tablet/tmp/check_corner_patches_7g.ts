// Step 7g node check: patches_with_junction_at_vertex (the lock buttons' prefiltered walk)
// gives the same patches, in the same order, as filtering every patch by
// patch_junction_vertices, for every vertex of the frozen models (whole and leg-only); and
// pin_is_locked (now through it) answers as that filter does.
//   npx --no-install tsx tmp/check_corner_patches_7g.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { empty_document } from "../src/document";
import { patch_junction_vertices, patches_with_junction_at_vertex, pin_is_locked } from "../src/patch";
import { apply_document_state } from "../src/persistence";

let failures = 0;
for (const name of ["skull-zanatomy.frozen-for-profiling.json", "skull-zanatomy.leg-only-for-profiling.json"]) {
  const doc = empty_document();
  assert.equal(apply_document_state(readFileSync(`tmp/${name}`, "utf8"), doc, default_camera()), true);
  // Junction vertices of every patch, resolved once (the old walk's answer for any vertex).
  const junctions_by_patch = doc.patches.map((patch) => patch_junction_vertices(patch, doc));
  let corners = 0;
  let old_ms = 0;
  let new_ms = 0;
  for (const vertex of doc.vertices) {
    const expected = doc.patches.filter((_, index) => junctions_by_patch[index].includes(vertex.id));
    const got = patches_with_junction_at_vertex(doc, vertex.id);
    if (expected.length !== got.length || expected.some((patch, index) => patch !== got[index])) {
      failures++;
      if (failures <= 5) console.log(`${name} vertex ${vertex.id}: expected ${expected.map((p) => p.id)} got ${got.map((p) => p.id)}`);
    }
    // pin_is_locked: before step 7g, some patch's junction vertices include the vertex.
    if (pin_is_locked(doc, vertex.id) !== (expected.length > 0)) {
      failures++;
      if (failures <= 5) console.log(`${name} vertex ${vertex.id}: pin_is_locked ${pin_is_locked(doc, vertex.id)}, expected ${expected.length > 0}`);
    }
    if (expected.length > 0) corners++;
  }
  // Timing of both walks on a few vertices (the old one resolves every fill).
  const sample = doc.vertices.slice(0, 20);
  let started = performance.now();
  for (const vertex of sample) doc.patches.filter((patch) => patch_junction_vertices(patch, doc).includes(vertex.id));
  old_ms = (performance.now() - started) / sample.length;
  started = performance.now();
  for (const vertex of sample) patches_with_junction_at_vertex(doc, vertex.id);
  new_ms = (performance.now() - started) / sample.length;
  console.log(`${name}: ${doc.vertices.length} vertices (${corners} are patch corners), ${doc.patches.length} patches, ${doc.vertex_pins.length} line pins; per vertex old ${old_ms.toFixed(2)} ms, new ${new_ms.toFixed(3)} ms`);
}
console.log(failures === 0 ? "CORNER PATCHES CHECK: PASS" : `CORNER PATCHES CHECK: FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
