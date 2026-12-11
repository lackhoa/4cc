// Check of plan-difference-shading.md Q7 A, outside the browser: a point whose nearest
// reference surface is the head skin, the skull or the mandible keeps the plain colour
// ("untrusted (blue)"); every other point is measured, with its sign.
// The meshes are loaded as the skin-draw and skull-draw pages load them (drawing_pages.ts,
// with the imported meshes and landmark fits of documents/skull-zanatomy.json, read only),
// and each point is asked against its layer's mesh list (difference_shading_meshes_of_layer),
// as the sketchpad does. The loading itself (references_of_page) is this script's own: it
// loads every mesh the page record names at once, where the sketchpad loads a layer's meshes
// the first time the layer is shown; the record and the mesh list are the page's. Sample points: triangle centres of each source mesh, stepped along
// the triangle's outward face normal (the search grid's, turned to face out) by +-0.5, 3, 6 mm.
// Expected: head skin / skull / mandible nearly all untrusted; the others nearly all measured,
// + outward and - inward.
// Since plan step 8 (measuring copies, ReferenceMesh measuring_mesh) the pages measure the
// head skin, skull and mandible against their copies, so nothing is untrusted any more (0 in
// every row) and their rows are measured, with mixed signs: the samples here are every
// triangle of the drawn mesh, inner walls and rims included, stepped along the drawn mesh's
// own turned normals, so half of them are not on the outer wall the copy measures. The
// copies' own test is tmp/measuring_copy_depth_walk_check.ts. The untrusted marking stays
// as the fallback for a copy that does not load.
// fetch("/reference/<file>") is answered from ../data/reference-models/. Run from tablet/:
//   npx --no-install tsx tmp/check_difference_shading_untrusted_meshes.ts
import { readFileSync } from "node:fs";
import { Layer } from "../src/document";
import { find_drawing_page } from "../src/drawing_pages";
import { load_imported_meshes_of_layer_and_side } from "../src/drawing_page_meshes";
import { DifferenceShadingReferences, difference_shading_meshes_of_layer, mesh_search_grid_of, trusted_surface_difference_mm } from "../src/difference_shading";
import { ReferenceMesh } from "../src/reference";
import { WORLD_PER_MM, load_mandible, load_skull, load_teeth_upper } from "../src/reference_skull_view";

const REFERENCE_MODELS_DIRECTORY = `${import.meta.dirname}/../../data/reference-models`;
globalThis.fetch = (async (url: string) => {
  const file_name = url.slice("/reference/".length);
  const text = readFileSync(`${REFERENCE_MODELS_DIRECTORY}/${file_name}`, "utf8");
  return { ok: true, status: 200, text: async () => text } as Response;
}) as typeof fetch;

// The document file wraps the document: { version, camera, document }. Another document
// name can be given as the first argument (a copy of the current main model, say).
const document_name = process.argv[2] ?? "skull-zanatomy";
const document_file = JSON.parse(readFileSync(`${import.meta.dirname}/../documents/${document_name}.json`, "utf8"));
const document = document_file.document ?? document_file;
const imported_meshes = document.imported_meshes ?? [];
const landmark_fits = document.landmark_fits ?? [];
console.log(`skull-zanatomy: ${imported_meshes.length} imported meshes, ${landmark_fits.length} landmark fits`);

const PAGE_NAME = "check-difference-shading-untrusted-meshes";

async function references_of_page(page_name: string): Promise<DifferenceShadingReferences> {
  const page = find_drawing_page(page_name)!;
  const reference_mesh = page.load_reference_mesh === null ? null : await page.load_reference_mesh(PAGE_NAME);
  const body_mesh = page.load_body_mesh === null ? null : await page.load_body_mesh(PAGE_NAME, imported_meshes);
  const layer_meshes_of_stored_side = new Map<Layer, ReferenceMesh>();
  const layer_meshes_of_mirrored_side = new Map<Layer, ReferenceMesh>();
  for (const [layer, loaders] of Object.entries(page.layer_reference_meshes)) {
    const stored_side = await loaders!.stored_side(PAGE_NAME, imported_meshes);
    const mirrored_side = loaders!.mirrored_side === null ? null : await loaders!.mirrored_side(PAGE_NAME, imported_meshes);
    if (stored_side !== null) layer_meshes_of_stored_side.set(layer as Layer, stored_side);
    if (mirrored_side !== null) layer_meshes_of_mirrored_side.set(layer as Layer, mirrored_side);
  }
  const layer_imported_meshes_of_stored_side = new Map<Layer, ReferenceMesh>();
  const layer_imported_meshes_of_mirrored_side = new Map<Layer, ReferenceMesh>();
  for (const layer of ["skull", "arm", "leg"] as Layer[]) {
    const stored_side = await load_imported_meshes_of_layer_and_side(PAGE_NAME, layer, false, imported_meshes, landmark_fits);
    const mirrored_side = await load_imported_meshes_of_layer_and_side(PAGE_NAME, layer, true, imported_meshes, landmark_fits);
    if (stored_side !== null) layer_imported_meshes_of_stored_side.set(layer, stored_side);
    if (mirrored_side !== null) layer_imported_meshes_of_mirrored_side.set(layer, mirrored_side);
  }
  // The page's measuring-only meshes, read from its record like the rest (not imported here),
  // so a row fails if the record does not name them.
  const layer_measuring_only_meshes = new Map<Layer, ReferenceMesh>();
  for (const [layer, loader] of Object.entries(page.layer_measuring_only_meshes)) {
    const mesh = await loader!(PAGE_NAME);
    if (mesh !== null) layer_measuring_only_meshes.set(layer as Layer, mesh);
  }
  return {
    page_meshes_layer: page.difference_shading_reference_layer, layers_measured_against_page_meshes_only: page.layers_measured_against_page_meshes_only,
    reference_mesh, body_mesh, layer_meshes_of_stored_side, layer_meshes_of_mirrored_side,
    layer_imported_meshes_of_stored_side, layer_imported_meshes_of_mirrored_side, layer_measuring_only_meshes,
  };
}

const skin_draw = await references_of_page("skin-draw");
const skull_draw = await references_of_page("skull-draw");

// The skull-draw reference mesh is skull + mandible + upper teeth, in that order.
const skull = (await load_skull(PAGE_NAME))!;
const skull_triangle_count = skull.triangle_indices.length / 3;
const mandible_triangle_count = (await load_mandible(PAGE_NAME, skull.frame))!.triangle_indices.length / 3;
const teeth_upper_triangle_count = (await load_teeth_upper(PAGE_NAME, skull.frame))!.triangle_indices.length / 3;
const skull_mandible_teeth = skull_draw.reference_mesh!;
console.log(`skull-draw reference mesh: ${skull_mandible_teeth.triangle_colors.length} triangles = skull ${skull_triangle_count} + mandible ${mandible_triangle_count} + upper teeth ${teeth_upper_triangle_count}; untrusted ranges ${JSON.stringify(skull_mandible_teeth.triangle_ranges_with_untrusted_inside_sign)}`);

type Source = { name: string; mesh: ReferenceMesh; first_triangle: number; triangle_count: number; page: string; layer: Layer; references: DifferenceShadingReferences };
const sources: Source[] = [
  { name: "head skin", mesh: skin_draw.reference_mesh!, first_triangle: 0, triangle_count: skin_draw.reference_mesh!.triangle_colors.length, page: "skin-draw", layer: "skin", references: skin_draw },
  { name: "body skin", mesh: skin_draw.body_mesh!, first_triangle: 0, triangle_count: skin_draw.body_mesh!.triangle_colors.length, page: "skin-draw", layer: "skin", references: skin_draw },
  { name: "skull", mesh: skull_mandible_teeth, first_triangle: 0, triangle_count: skull_triangle_count, page: "skull-draw", layer: "skull", references: skull_draw },
  { name: "mandible", mesh: skull_mandible_teeth, first_triangle: skull_triangle_count, triangle_count: mandible_triangle_count, page: "skull-draw", layer: "skull", references: skull_draw },
  { name: "upper teeth", mesh: skull_mandible_teeth, first_triangle: skull_triangle_count + mandible_triangle_count, triangle_count: teeth_upper_triangle_count, page: "skull-draw", layer: "skull", references: skull_draw },
  { name: "trunk bones", mesh: skull_draw.body_mesh!, first_triangle: 0, triangle_count: skull_draw.body_mesh!.triangle_colors.length, page: "skull-draw", layer: "skull", references: skull_draw },
  // The same skull and mandible points on skin-draw's skull layer, which measures against them
  // without drawing them (drawing_pages.ts layer_measuring_only_meshes): expected as on
  // skull-draw, nearly all untrusted.
  { name: "skull", mesh: skull_mandible_teeth, first_triangle: 0, triangle_count: skull_triangle_count, page: "skin-draw", layer: "skull", references: skin_draw },
  { name: "mandible", mesh: skull_mandible_teeth, first_triangle: skull_triangle_count, triangle_count: mandible_triangle_count, page: "skin-draw", layer: "skull", references: skin_draw },
  { name: "trunk bones", mesh: skin_draw.layer_meshes_of_stored_side.get("skull")!, first_triangle: 0, triangle_count: skin_draw.layer_meshes_of_stored_side.get("skull")!.triangle_colors.length, page: "skin-draw", layer: "skull", references: skin_draw },
  { name: "arm bones (stored side)", mesh: skull_draw.layer_meshes_of_stored_side.get("arm")!, first_triangle: 0, triangle_count: skull_draw.layer_meshes_of_stored_side.get("arm")!.triangle_colors.length, page: "skull-draw", layer: "arm", references: skull_draw },
  { name: "arm bones (mirrored side)", mesh: skull_draw.layer_meshes_of_mirrored_side.get("arm")!, first_triangle: 0, triangle_count: skull_draw.layer_meshes_of_mirrored_side.get("arm")!.triangle_colors.length, page: "skull-draw", layer: "arm", references: skull_draw },
];

const SAMPLES_PER_SOURCE = 300;
// Step 0: the triangle centre itself, nearest to its own triangle; untrusted there only on
// the flagged meshes (a check of the triangle ranges, apart from the geometry around).
const STEPS_MM = [-6, -3, -0.5, 0, 0.5, 3, 6];

// The search grids first, so their build lines come before the table.
const grids_of_sources = sources.map((source) => {
  // Both sides have the same list (difference_shading_meshes_of_layer).
  const meshes = difference_shading_meshes_of_layer(source.references, source.layer).stored_side;
  return { meshes, grids: meshes.map(mesh_search_grid_of), source_grid: mesh_search_grid_of(source.mesh) };
});

console.log("");
console.log("source                     page       layer  step mm  untrusted (blue)  measured +  measured -");
for (const [source_index, source] of sources.entries()) {
  const { meshes, grids, source_grid } = grids_of_sources[source_index];
  const stride = Math.max(1, Math.floor(source.triangle_count / SAMPLES_PER_SOURCE));
  for (const step_mm of STEPS_MM) {
    let untrusted = 0;
    let measured_plus = 0;
    let measured_minus = 0;
    for (let k = 0; k < source.triangle_count; k += stride) {
      const triangle = source.first_triangle + k;
      const a = source.mesh.triangle_positions[3 * triangle];
      const b = source.mesh.triangle_positions[3 * triangle + 1];
      const c = source.mesh.triangle_positions[3 * triangle + 2];
      const n = { x: source_grid.face_normals[3 * triangle], y: source_grid.face_normals[3 * triangle + 1], z: source_grid.face_normals[3 * triangle + 2] };
      const step = step_mm * WORLD_PER_MM;
      const point = { x: (a.x + b.x + c.x) / 3 + n.x * step, y: (a.y + b.y + c.y) / 3 + n.y * step, z: (a.z + b.z + c.z) / 3 + n.z * step };
      const difference_mm = trusted_surface_difference_mm(grids, meshes, point);
      if (difference_mm === null) untrusted++;
      else if (difference_mm >= 0) measured_plus++;
      else measured_minus++;
    }
    const step_text = (step_mm > 0 ? "+" : "") + step_mm.toString();
    console.log(`${source.name.padEnd(26)} ${source.page.padEnd(10)} ${source.layer.padEnd(6)} ${step_text.padStart(7)}  ${untrusted.toString().padStart(16)}  ${measured_plus.toString().padStart(10)}  ${measured_minus.toString().padStart(10)}`);
  }
}
