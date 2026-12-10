// plan-difference-shading.md step 5: the difference in mm over a 5x5 grid of each flat test
// patch of documents/skull-zanatomy.json (made by make_difference_shading_test_document.ts),
// against the skin-draw skin layer's mesh list, as the page measures it.
// Run from tablet/: npx --no-install tsx tmp/difference_shading_test_patch_numbers.ts
import { readFileSync } from "node:fs";
import { find_drawing_page } from "../src/drawing_pages";
import { mesh_search_grid_of, trusted_surface_difference_mm } from "../src/difference_shading";

const REFERENCE_MODELS_DIRECTORY = `${import.meta.dirname}/../../data/reference-models`;
globalThis.fetch = (async (url: string) => {
  const text = readFileSync(`${REFERENCE_MODELS_DIRECTORY}/${url.slice("/reference/".length)}`, "utf8");
  return { ok: true, status: 200, text: async () => text } as Response;
}) as typeof fetch;
// The document must be one made by make_difference_shading_test_document.ts: its last 4 patches are the test squares.
const document_name = process.argv[2];
if (document_name === undefined) throw new Error("usage: tsx tmp/difference_shading_test_patch_numbers.ts <test document name>");
const tablet_document = JSON.parse(readFileSync(`${import.meta.dirname}/../documents/${document_name}.json`, "utf8")).document;
const page = find_drawing_page("skin-draw")!;
const head_skin = (await page.load_reference_mesh!("numbers"))!;
const body_skin = (await page.load_body_mesh!("numbers", tablet_document.imported_meshes, tablet_document.landmark_fits ?? []))!;
const meshes = [head_skin, body_skin];
let min_x = Infinity, max_x = -Infinity;
for (const position of body_skin.triangle_positions) { min_x = Math.min(min_x, position.x); max_x = Math.max(max_x, position.x); }
console.log(`body skin spans x ${min_x.toFixed(3)} to ${max_x.toFixed(3)} m (both sides of the body when the two are opposite)`);
const grids = meshes.map(mesh_search_grid_of);
const NAMES = ["inner upper arm", "flank under the armpit", "inner thigh", "front of the thigh"];
const test_patches = tablet_document.patches.slice(-4);
for (const [index, patch] of test_patches.entries()) {
  const corners = patch.strokes.map((stroke_id: number) => {
    const stroke = tablet_document.strokes.find((s: { id: number }) => s.id === stroke_id);
    return tablet_document.vertices.find((v: { id: number }) => v.id === stroke.p0_vertex).position;
  });
  console.log(`${NAMES[index]} (patch ${patch.id}), mm, rows bottom to top:`);
  for (let j = 0; j <= 4; j++) {
    const row: string[] = [];
    for (let i = 0; i <= 4; i++) {
      const u = i / 4, v = j / 4;
      const mix = (k: "x" | "y" | "z") => (1 - u) * (1 - v) * corners[0][k] + u * (1 - v) * corners[1][k] + u * v * corners[2][k] + (1 - u) * v * corners[3][k];
      const mm = trusted_surface_difference_mm(grids, meshes, { x: mix("x"), y: mix("y"), z: mix("z") });
      row.push(mm === null ? "  blue" : mm.toFixed(1).padStart(6));
    }
    console.log("  " + row.join(" "));
  }
}
