// plan-difference-shading.md steps 4 and 5: a test document for the difference shading.
// Reads documents/<source>.json (a copy of the current main model), adds flat square test
// patches on the skin layer where two body parts are close (inner upper arm, flank under
// the armpit, inner thigh), and writes documents/<target>.json. Each square is tangent to
// the body skin at its centre and lifted outward by LIFT_MM, so its centre should show
// that difference and its corners more (the skin curves away under a flat square).
// Run from tablet/:
//   npx --no-install tsx tmp/make_difference_shading_test_document.ts <source> <target>
import { readFileSync, writeFileSync } from "node:fs";
import { find_drawing_page } from "../src/drawing_pages";
import { mesh_search_grid_of } from "../src/difference_shading";
import { WORLD_PER_MM } from "../src/reference_skull_view";

type V3 = { x: number; y: number; z: number };

const REFERENCE_MODELS_DIRECTORY = `${import.meta.dirname}/../../data/reference-models`;
globalThis.fetch = (async (url: string) => {
  const file_name = url.slice("/reference/".length);
  const text = readFileSync(`${REFERENCE_MODELS_DIRECTORY}/${file_name}`, "utf8");
  return { ok: true, status: 200, text: async () => text } as Response;
}) as typeof fetch;

const [source_name, target_name] = process.argv.slice(2);
if (source_name === undefined || target_name === undefined) throw new Error("usage: <source document> <target document>");
const document_file = JSON.parse(readFileSync(`${import.meta.dirname}/../documents/${source_name}.json`, "utf8"));
const tablet_document = document_file.document;

const page = find_drawing_page("skin-draw")!;
const body_skin = (await page.load_body_mesh!("make-test-document", tablet_document.imported_meshes ?? [], tablet_document.landmark_fits ?? []))!;
const grid = mesh_search_grid_of(body_skin);
const triangle_count = body_skin.triangle_colors.length;

const LIFT_MM = 2;
const HALF_SIDE_MM = 30;

type Seed = { name: string; centre: V3; normal: V3 };

// The triangle that scores lowest among those that pass.
function find_seed(name: string, passes: (centre: V3, normal: V3) => boolean, score: (centre: V3, normal: V3) => number): Seed {
  let best: Seed | null = null;
  let best_score = Infinity;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const a = body_skin.triangle_positions[3 * triangle];
    const b = body_skin.triangle_positions[3 * triangle + 1];
    const c = body_skin.triangle_positions[3 * triangle + 2];
    const centre = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3, z: (a.z + b.z + c.z) / 3 };
    const normal = { x: grid.face_normals[3 * triangle], y: grid.face_normals[3 * triangle + 1], z: grid.face_normals[3 * triangle + 2] };
    if (!passes(centre, normal)) continue;
    const triangle_score = score(centre, normal);
    if (triangle_score < best_score) {
      best_score = triangle_score;
      best = { name, centre, normal };
    }
  }
  if (best === null) throw new Error(`no skin triangle for ${name}`);
  return best;
}

const ARM_HEIGHT = -0.33; // between the shoulder joint (-0.20) and the elbow (-0.50)
const THIGH_HEIGHT = -0.82; // 80 mm under the crotch (-0.74)
const near_height = (centre: V3, height: number) => Math.abs(centre.y - height) < 0.01;
const seeds: Seed[] = [
  // Inner upper arm: faces the midline, as far out as the arm is.
  find_seed("inner upper arm", (centre, normal) => near_height(centre, ARM_HEIGHT) && centre.x > 0.17 && normal.x < -0.8, (centre) => centre.x),
  // Flank under the armpit: faces out, on the trunk.
  find_seed("flank under the armpit", (centre, normal) => near_height(centre, ARM_HEIGHT) && centre.x > 0.05 && centre.x < 0.17 && normal.x > 0.8, (centre) => -centre.x),
  // Inner thigh: faces the midline, close to it.
  find_seed("inner thigh", (centre, normal) => near_height(centre, THIGH_HEIGHT) && centre.x > 0.005 && normal.x < -0.8, (centre) => centre.x),
  // Front of the thigh, for a plain place with nothing else near.
  find_seed("front of the thigh", (centre, normal) => near_height(centre, THIGH_HEIGHT) && centre.x > 0.05 && normal.z > 0.9, (centre, normal) => -normal.z),
];

const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const scaled = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const sum = (...vectors: V3[]): V3 => vectors.reduce((total, v) => ({ x: total.x + v.x, y: total.y + v.y, z: total.z + v.z }), { x: 0, y: 0, z: 0 });
const unit = (a: V3): V3 => scaled(a, 1 / Math.hypot(a.x, a.y, a.z));

const ZERO: V3 = { x: 0, y: 0, z: 0 };
for (const seed of seeds) {
  const up: V3 = { x: 0, y: 1, z: 0 };
  const side = unit(cross(up, seed.normal));
  const along = unit(cross(seed.normal, side));
  const centre = sum(seed.centre, scaled(seed.normal, LIFT_MM * WORLD_PER_MM));
  const half = HALF_SIDE_MM * WORLD_PER_MM;
  const corners = [
    sum(centre, scaled(side, -half), scaled(along, -half)),
    sum(centre, scaled(side, half), scaled(along, -half)),
    sum(centre, scaled(side, half), scaled(along, half)),
    sum(centre, scaled(side, -half), scaled(along, half)),
  ];
  const vertex_ids = corners.map((position) => {
    const id = tablet_document.next_vertex_id++;
    tablet_document.vertices.push({ id, position, bone_id: "skull" });
    return id;
  });
  const stroke_ids = vertex_ids.map((vertex_id, index) => {
    const id = tablet_document.next_stroke_id++;
    tablet_document.strokes.push({ id, layer: "skin", p0_vertex: vertex_id, p3_vertex: vertex_ids[(index + 1) % 4], d0: ZERO, d3: ZERO });
    return id;
  });
  const patch_id = tablet_document.next_patch_id++;
  tablet_document.patches.push({ id: patch_id, strokes: stroke_ids });
  const f = (n: number) => n.toFixed(3);
  console.log(`${seed.name}: patch ${patch_id}, centre (${f(centre.x)}, ${f(centre.y)}, ${f(centre.z)}), skin normal (${f(seed.normal.x)}, ${f(seed.normal.y)}, ${f(seed.normal.z)})`);
}

writeFileSync(`${import.meta.dirname}/../documents/${target_name}.json`, JSON.stringify(document_file));
console.log(`wrote documents/${target_name}.json`);
