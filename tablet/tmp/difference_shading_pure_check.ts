// Checks of the pure parts of the difference shading (plan-difference-shading.md step 3):
// the sign on a cube at its faces, edges and corners (wound outward and wound inside-out),
// the mm-to-colour map, the layer-to-reference choice, the nearest of several meshes, and
// the colour cache.
// Run: npx --no-install tsx tmp/difference_shading_pure_check.ts
import { V3, v3 } from "../src/math";
import { ReferenceMesh, reference_mesh_from_positions, reference_mesh_with_untrusted_inside_sign } from "../src/reference";
import { build_mesh_search_grid, signed_distance_to_mesh } from "../src/mesh_search_grid";
import { WORLD_PER_MM } from "../src/reference_skull_view";
import {
  DifferenceShadingReferences, cached_surface_grid_difference_colors, difference_shading_meshes_of_layer,
  mesh_search_grid_of, new_difference_shading_budget, surface_difference_color, surface_difference_mm, surface_grid_difference_colors, trusted_surface_difference_mm,
} from "../src/difference_shading";
import type { Layer } from "../src/document";

let failures = 0;
function check(is_right: boolean, what: string): void {
  if (is_right) return;
  failures++;
  console.log(`FAIL ${what}`);
}
const near = (a: number, b: number, tolerance = 1e-9): boolean => Math.abs(a - b) <= tolerance;

// A cube from -half to +half mm on each axis, in world units, wound outward (or inward).
function cube_mesh(half_mm: number, center_mm: V3, is_wound_inward: boolean): ReferenceMesh {
  const positions: V3[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    positions.push(v3((center_mm.x + x * half_mm) * WORLD_PER_MM, (center_mm.y + y * half_mm) * WORLD_PER_MM, (center_mm.z + z * half_mm) * WORLD_PER_MM));
  }
  // vertex index = 4*(x>0) + 2*(y>0) + (z>0); each face as two triangles, outward
  const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  const triangle_indices: number[] = [];
  for (const [a, b, c, d] of faces) {
    if (is_wound_inward) triangle_indices.push(a, c, b, a, d, c);
    else triangle_indices.push(a, b, c, a, c, d);
  }
  return reference_mesh_from_positions(positions, triangle_indices);
}

// 1. Sign on a 20 mm cube: faces, edges, corners, inside and out; both windings.
const mm = (x: number, y: number, z: number): V3 => v3(x * WORLD_PER_MM, y * WORLD_PER_MM, z * WORLD_PER_MM);
const sign_cases: { point: V3; expected_mm: number; what: string }[] = [
  { point: mm(13, 0, 0), expected_mm: 3, what: "outside a face" },
  { point: mm(7, 0, 0), expected_mm: -3, what: "inside a face" },
  { point: mm(13, 14, 0), expected_mm: 5, what: "outside an edge" },
  { point: mm(9, 9, 0), expected_mm: -1, what: "inside along an edge" },
  { point: mm(12, 12, 12), expected_mm: Math.sqrt(12), what: "outside a corner" },
  { point: mm(9.5, 9.5, 9.5), expected_mm: -0.5, what: "inside at a corner" },
  { point: mm(0, 0, 0), expected_mm: -10, what: "at the centre" },
  { point: mm(10, 3, 3), expected_mm: 0, what: "on a face" },
];
for (const is_wound_inward of [false, true]) {
  const cube = cube_mesh(10, v3(0, 0, 0), is_wound_inward);
  const grid = build_mesh_search_grid(cube);
  check(grid.turned_triangle_count === (is_wound_inward ? 12 : 0), `cube wound ${is_wound_inward ? "inward" : "outward"}: ${grid.turned_triangle_count} triangles turned`);
  for (const { point, expected_mm, what } of sign_cases) {
    const signed_mm = signed_distance_to_mesh(grid, point) / WORLD_PER_MM;
    check(near(signed_mm, expected_mm, 1e-9), `cube wound ${is_wound_inward ? "inward" : "outward"}, ${what}: ${signed_mm} mm, expected ${expected_mm}`);
  }
}

// 2. mm to colour: grey at 0, full red at +5 and beyond, full blue at -5 and beyond, half way between.
const grey = surface_difference_color(0);
const red = surface_difference_color(5);
const blue = surface_difference_color(-5);
check(grey.r === grey.g && grey.g === grey.b, "0 mm is grey");
check(red.r > red.g && red.r > red.b, "+5 mm is red");
check(blue.b > blue.r && blue.b > blue.g, "-5 mm is blue");
check(JSON.stringify(surface_difference_color(12)) === JSON.stringify(red), "+12 mm is the same full red");
check(JSON.stringify(surface_difference_color(-30)) === JSON.stringify(blue), "-30 mm is the same full blue");
const half = surface_difference_color(2.5);
check(near(half.r, (grey.r + red.r) / 2) && near(half.b, (grey.b + red.b) / 2), "+2.5 mm is half way from grey to red");
const tint = surface_difference_color(1);
check(tint.r - tint.b > 0.1, `1 mm is already a visible tint (r ${tint.r.toFixed(2)}, b ${tint.b.toFixed(2)})`);

// 3. Which meshes each layer is measured against (Q6's table).
const head_skin = cube_mesh(10, v3(0, 0, 0), false);
const body_skin = cube_mesh(10, v3(0, -40, 0), false);
const trunk_stored = cube_mesh(5, v3(10, -40, 0), false);
const trunk_mirrored = cube_mesh(5, v3(-10, -40, 0), false);
const arm_stored = cube_mesh(5, v3(40, -40, 0), false);
const arm_mirrored = cube_mesh(5, v3(-40, -40, 0), false);
const empty_mesh = reference_mesh_from_positions([], []);
const no_layer_meshes = new Map<Layer, ReferenceMesh>();
const skin_draw: DifferenceShadingReferences = {
  page_meshes_layer: "skin", layers_measured_against_page_meshes_only: [], reference_mesh: head_skin, body_mesh: body_skin,
  layer_meshes_of_stored_side: no_layer_meshes, layer_meshes_of_mirrored_side: no_layer_meshes,
  layer_imported_meshes_of_stored_side: no_layer_meshes, layer_imported_meshes_of_mirrored_side: no_layer_meshes,
  layer_measuring_only_meshes: no_layer_meshes,
};
const same_meshes = (a: ReferenceMesh[], b: ReferenceMesh[]): boolean => a.length === b.length && a.every((mesh, index) => mesh === b[index]);
check(same_meshes(difference_shading_meshes_of_layer(skin_draw, "skin").stored_side, [head_skin, body_skin]), "skin-draw: skin against head and body skin");
check(difference_shading_meshes_of_layer(skin_draw, "skull").stored_side.length === 0, "skin-draw: skull against nothing");
check(difference_shading_meshes_of_layer(skin_draw, "arm").stored_side.length === 0, "skin-draw: arm against nothing");
const skull_draw_mirrored: DifferenceShadingReferences = {
  page_meshes_layer: "skull", layers_measured_against_page_meshes_only: [], reference_mesh: head_skin, body_mesh: body_skin,
  layer_imported_meshes_of_stored_side: no_layer_meshes, layer_imported_meshes_of_mirrored_side: no_layer_meshes,
  layer_meshes_of_stored_side: new Map<Layer, ReferenceMesh>([["skull", trunk_stored], ["arm", arm_stored], ["leg", empty_mesh]]),
  layer_meshes_of_mirrored_side: new Map<Layer, ReferenceMesh>([["skull", trunk_mirrored], ["arm", arm_mirrored]]),
  layer_measuring_only_meshes: no_layer_meshes,
};
// Each side against both sides' layer meshes (skin-draw's skull layer keeps the trunk's
// reference bones of both sides in its stored-side mesh).
const skull_layer = difference_shading_meshes_of_layer(skull_draw_mirrored, "skull");
check(same_meshes(skull_layer.stored_side, [head_skin, body_skin, trunk_stored, trunk_mirrored]), "skull-draw: skull's stored side");
check(same_meshes(skull_layer.mirrored_side, [head_skin, body_skin, trunk_stored, trunk_mirrored]), "skull-draw: skull's mirrored side");
const arm_layer = difference_shading_meshes_of_layer(skull_draw_mirrored, "arm");
check(same_meshes(arm_layer.stored_side, [arm_stored, arm_mirrored]) && same_meshes(arm_layer.mirrored_side, [arm_stored, arm_mirrored]), "skull-draw: each arm side against both arms");
check(difference_shading_meshes_of_layer(skull_draw_mirrored, "leg").stored_side.length === 0, "a mesh with no triangles is left out");
check(difference_shading_meshes_of_layer(skull_draw_mirrored, "skin").stored_side.length === 0, "skull-draw: skin against nothing");
// A measuring-only mesh (skin-draw's skull layer against the skull + mandible): last in the
// list, on both sides, and only for its own layer.
const skull_mandible = cube_mesh(5, v3(0, 30, 0), false);
const skin_draw_with_measuring_only_skull: DifferenceShadingReferences = {
  ...skin_draw,
  layer_meshes_of_stored_side: new Map<Layer, ReferenceMesh>([["skull", trunk_stored]]),
  layer_meshes_of_mirrored_side: new Map<Layer, ReferenceMesh>([["skull", trunk_mirrored]]),
  layer_measuring_only_meshes: new Map<Layer, ReferenceMesh>([["skull", skull_mandible], ["leg", empty_mesh]]),
};
const measured_skull_layer = difference_shading_meshes_of_layer(skin_draw_with_measuring_only_skull, "skull");
check(same_meshes(measured_skull_layer.stored_side, [trunk_stored, trunk_mirrored, skull_mandible]) && same_meshes(measured_skull_layer.mirrored_side, [trunk_stored, trunk_mirrored, skull_mandible]), "skin-draw: skull layer against the trunk bones and the measuring-only skull, both sides");
check(same_meshes(difference_shading_meshes_of_layer(skin_draw_with_measuring_only_skull, "skin").stored_side, [head_skin, body_skin]), "skin-draw: the measuring-only skull is not the skin layer's");
check(difference_shading_meshes_of_layer(skin_draw_with_measuring_only_skull, "leg").stored_side.length === 0, "a measuring-only mesh with no triangles is left out");
// Imported meshes count beside the page's reference for the layer, and not without one.
const imported_arm = cube_mesh(5, v3(50, -40, 0), false);
const imported_of_stored_side = new Map<Layer, ReferenceMesh>([["skull", imported_arm], ["arm", imported_arm], ["skin", imported_arm]]);
const skull_draw_with_imported: DifferenceShadingReferences = { ...skull_draw_mirrored, layer_imported_meshes_of_stored_side: imported_of_stored_side };
check(same_meshes(difference_shading_meshes_of_layer(skull_draw_with_imported, "skull").stored_side, [head_skin, body_skin, trunk_stored, trunk_mirrored, imported_arm]), "skull-draw: skull against its imported bones too");
check(same_meshes(difference_shading_meshes_of_layer(skull_draw_with_imported, "arm").stored_side, [arm_stored, arm_mirrored, imported_arm]), "skull-draw: arm against its imported bones too");
check(difference_shading_meshes_of_layer(skull_draw_with_imported, "skin").stored_side.length === 0, "imported bones alone are no reference");
// Skin-draw's whole-skin layers: the page's meshes alone (the body mesh's measuring mesh in
// its place), never the layer's bones.
const trunk_skin = { ...cube_mesh(5, v3(0, -40, 0), false), measuring_mesh: body_skin };
const skin_draw_whole_skin: DifferenceShadingReferences = {
  ...skull_draw_with_imported, page_meshes_layer: null, layers_measured_against_page_meshes_only: ["skin", "arm", "leg"], body_mesh: trunk_skin,
};
for (const layer of ["skin", "arm", "leg"] as Layer[]) {
  check(same_meshes(difference_shading_meshes_of_layer(skin_draw_whole_skin, layer).stored_side, [head_skin, body_skin]), `skin-draw: ${layer} against the whole skin alone`);
}
check(same_meshes(difference_shading_meshes_of_layer(skin_draw_whole_skin, "skull").stored_side, [trunk_stored, trunk_mirrored, imported_arm]), "skin-draw: skull against its bones, not the skin");

// 4. Several meshes: the nearest one decides, with its sign.
const two_grids = [mesh_search_grid_of(head_skin), mesh_search_grid_of(body_skin)];
check(near(surface_difference_mm(two_grids, mm(0, -27, 0)), 3, 1e-9), `3 mm above the body cube: ${surface_difference_mm(two_grids, mm(0, -27, 0))}`);
check(near(surface_difference_mm(two_grids, mm(0, -38, 0)), -8, 1e-9), `inside the body cube: ${surface_difference_mm(two_grids, mm(0, -38, 0))}`);
check(near(surface_difference_mm(two_grids, mm(0, 12, 0)), 2, 1e-9), `2 mm above the head cube: ${surface_difference_mm(two_grids, mm(0, 12, 0))}`);
check(near(surface_difference_mm(two_grids, mm(0, -20, 0)), 10, 1e-9), `half way between: ${surface_difference_mm(two_grids, mm(0, -20, 0))}`);

// 5. The colours of a grid are kept until the grid or the meshes change.
const surface_grid = { columns: 1, rows: 1, positions: [[mm(13, 0, 0), mm(13, 1, 0)], [mm(7, 0, 0), mm(10, 0, 0)]] };
const first_colors = cached_surface_grid_difference_colors(surface_grid, [head_skin], new_difference_shading_budget());
check(cached_surface_grid_difference_colors(surface_grid, [head_skin], new_difference_shading_budget()) === first_colors, "same grid and meshes: the kept colours");
check(first_colors![0][0]!.r > first_colors![0][0]!.b && first_colors![1][0]!.b > first_colors![1][0]!.r, "outside point reddish, inside point bluish");
check(JSON.stringify(first_colors![1][1]) === JSON.stringify(grey), "a point on the surface is grey");
// A frame whose measuring time is spent: the grid's old colours stay up, and the frame says
// work was left.
const spent_budget = { started_ms: performance.now() - 1000, work_was_left: false };
check(cached_surface_grid_difference_colors(surface_grid, [head_skin, body_skin], spent_budget) === first_colors && spent_budget.work_was_left, "budget spent: the old colours, work left");
const new_grid = { columns: 1, rows: 1, positions: surface_grid.positions };
check(cached_surface_grid_difference_colors(new_grid, [head_skin], spent_budget) === undefined, "budget spent, a grid never measured: not yet");
const after_load = cached_surface_grid_difference_colors(surface_grid, [head_skin, body_skin], new_difference_shading_budget());
check(after_load !== first_colors, "a mesh more: the colours are worked out again");

// 6. Plan Q7 A: a point nearest to triangles with an untrusted inside sign is not measured
// (null), inside or outside; a point nearest to trusted triangles of the same mesh is.
const untrusted_head = reference_mesh_with_untrusted_inside_sign(cube_mesh(10, v3(0, 0, 0), false));
const untrusted_colors = surface_grid_difference_colors(surface_grid, [untrusted_head]);
check(untrusted_colors === null, "every point nearest to an untrusted mesh: no colours at all");
const mixed_grid = { columns: 1, rows: 1, positions: [[mm(13, 0, 0), mm(7, 0, 0)], [mm(0, -27, 0), mm(0, -38, 0)]] };
const mixed_colors = surface_grid_difference_colors(mixed_grid, [untrusted_head, body_skin])!;
check(mixed_colors[0][0] === null && mixed_colors[0][1] === null, "outside and inside the untrusted head cube: plain");
check(mixed_colors[1][0] !== null && mixed_colors[1][0].r > mixed_colors[1][0].b, "outside the trusted body cube: reddish");
check(mixed_colors[1][1] !== null && mixed_colors[1][1].b > mixed_colors[1][1].r, "inside the trusted body cube: bluish");
// Two cubes in one mesh, the second's triangles (12..23) untrusted.
const two_cubes = cube_mesh(10, v3(0, 0, 0), false);
const second_cube = cube_mesh(10, v3(0, -40, 0), false);
const joined_cubes: ReferenceMesh = {
  triangle_positions: [...two_cubes.triangle_positions, ...second_cube.triangle_positions],
  triangle_normals: [...two_cubes.triangle_normals, ...second_cube.triangle_normals],
  triangle_colors: [...two_cubes.triangle_colors, ...second_cube.triangle_colors],
  triangle_ranges_with_untrusted_inside_sign: [{ first_triangle: 12, triangle_count: 12 }],
};
const joined_grid = [mesh_search_grid_of(joined_cubes)];
check(near(trusted_surface_difference_mm(joined_grid, [joined_cubes], mm(0, 12, 0))!, 2, 1e-9), "joined mesh: the trusted cube is measured");
check(trusted_surface_difference_mm(joined_grid, [joined_cubes], mm(0, -38, 0)) === null, "joined mesh: the untrusted cube's range is plain");

console.log(failures === 0 ? "all checks pass" : `${failures} checks FAIL`);
process.exitCode = failures === 0 ? 0 : 1;
