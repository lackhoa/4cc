// Test of plan-difference-shading.md step 8: the depth walk of step 2 on the measuring copies
// (the head skin, skull and mandible with the inner walls taken out, made by
// tmp/make_head_measuring_copies.ts). The copies are loaded as the skin-draw and skull-draw
// pages load them (drawing_pages.ts: Frankfurt frame, metres, the measuring_mesh of the drawn
// mesh), and measured through the grid the app builds (mesh_search_grid_of, with the copies'
// triangles kept as wound).
// Run from tablet/: npx --no-install tsx tmp/measuring_copy_depth_walk_check.ts
//
// Samples: every k-th triangle of each copy (about 300), at its centre. Which way is out does
// not come from the copy's winding (that would test the copy against itself): it is the face
// of the same triangle in the drawn mesh (the original file) that sees out more of its rays
// (mesh_outer_wall.ts triangle_face_visibility, against the original alone); both faces
// seeing less than 0.1, or the same, is "ambiguous" and is not walked. Ray parity against the
// original 0.5 mm to either side is reported next to it ("parity against"): it was the first
// choice, but the right ear's slabs give one crossing too many (an ear piece that is not
// closed or two that overlap: crossings 3 ahead / 2 behind on the outer face), so parity
// calls the ear's outer face inward-facing where what the faces see says the opposite
// (tmp/step8_head_skin_winding_probe.ts: 28 of 28 such samples). From the centre the walk
// steps 0.5, 3 and 6 mm in and out along the outward direction and reads the signed
// difference: in should read negative, out positive. A wrong reading is put down to the drawn
// mesh when the stepped point is on the other side of the original by parity (in: left the
// bone or slab through its far side; out: walked into another part of it); for the head skin
// "past" also counts the point under the 3 mm slab, where the copy has nothing to say but
// the skin's inside, so it reads right there.
//
// Coverage: the original's triangles whose better face sees out at least half its rays
// (mesh_outer_wall.ts) should all be on the copy; the ones more than 0.5 mm from it are
// counted and the farthest listed (Frankfurt mm: side, up, front).
//
// Teeth: the skull-draw measuring mesh is skull copy + mandible copy + upper teeth as they
// are; the teeth must be turned as they are turned on their own (the open copies welded next
// to them must not change their pieces' votes).
import { readFileSync } from "node:fs";
import { find_drawing_page } from "../src/drawing_pages";
import { load_eyeball_mesh_in_skull_frame } from "../src/drawing_page_meshes";
import { mesh_search_grid_of } from "../src/difference_shading";
import { ReferenceMesh, measuring_copy_name, parse_obj_mesh_raw, reference_mesh_from_positions } from "../src/reference";
import { MANDIBLE_NAME, SKIN_NAME, SKULL_NAME, WORLD_PER_MM, load_skull, load_teeth_upper } from "../src/reference_skull_view";
import { build_mesh_search_grid, nearest_point_on_mesh_search_grid, signed_distance_to_mesh } from "../src/mesh_search_grid";
import { triangle_face_visibility } from "../src/mesh_outer_wall";
import { build_triangle_cells } from "../src/triangle_cells";
import { ray_crossings } from "../src/mesh_outward_winding";
import { V3, v3, v3_cross, v3_dot, v3_normalize, v3_scale, v3_sub } from "../src/math";

const REFERENCE_MODELS_DIRECTORY = `${import.meta.dirname}/../../data/reference-models`;
globalThis.fetch = (async (url: string) => {
  const file_name = url.slice("/reference/".length);
  const text = readFileSync(`${REFERENCE_MODELS_DIRECTORY}/${file_name}`, "utf8");
  return { ok: true, status: 200, text: async () => text } as Response;
}) as typeof fetch;
const PAGE_NAME = "measuring-copy-depth-walk-check";
const SAMPLE_COUNT = 300;
const DEPTHS_MM = [0.5, 3, 6];
const SIDE_PROBE_MM = 0.5;
const COVERAGE_LIMIT_MM = 0.5;
const SEEING_SMALLEST = 0.5;

function triangle_count_of_file(name: string): number {
  return parse_obj_mesh_raw(readFileSync(`${REFERENCE_MODELS_DIRECTORY}/${name}.obj`, "utf8"))!.triangle_indices.length / 3;
}
function corners_of(mesh: ReferenceMesh, first_triangle: number, triangle_count: number): Float64Array {
  const corners = new Float64Array(triangle_count * 9);
  for (let corner = 0; corner < triangle_count * 3; corner++) {
    const position = mesh.triangle_positions[first_triangle * 3 + corner];
    corners.set([position.x, position.y, position.z], corner * 3);
  }
  return corners;
}
const PARITY_TIPS = [[0.0123, 0.0071, -0.0097], [-0.031, 0.022, 0.017], [0.019, -0.027, 0.029]];
function is_inside_by_parity(corners: Float64Array, triangle_count: number, point: V3): boolean {
  let inside_votes = 0;
  for (const [tip_x, tip_y, tip_z] of PARITY_TIPS) {
    // A direction off every axis, so it does not run along an edge of the mesh's grid.
    if (ray_crossings(corners, triangle_count, point.x, point.y, point.z, 0.577 + tip_x, 0.577 + tip_y, 0.577 + tip_z) % 2 === 1) inside_votes++;
  }
  return inside_votes >= 2;
}
const along = (point: V3, direction: V3, distance: number): V3 => v3(point.x + direction.x * distance, point.y + direction.y * distance, point.z + direction.z * distance);

// The original (drawn) triangles of one source, and its copy's triangles in the measuring mesh.
// `drawn_object_names`: the original file's `o` name of each of its triangles (the skin's
// regions). `is_slab_shell`: the head skin, a 3 mm slab, under which the copy must still
// read inside.
type Source = { name: string; drawn: ReferenceMesh; drawn_first: number; drawn_count: number; measuring: ReferenceMesh; copy_first: number; copy_count: number; drawn_object_names: string[]; is_slab_shell: boolean };
function object_names_of_file(name: string): string[] {
  return parse_obj_mesh_raw(readFileSync(`${REFERENCE_MODELS_DIRECTORY}/${name}.obj`, "utf8"))!.triangle_object_names;
}

const skin_drawn = (await find_drawing_page("skin-draw")!.load_reference_mesh!(PAGE_NAME))!;
const bones_drawn = (await find_drawing_page("skull-draw")!.load_reference_mesh!(PAGE_NAME))!;
if (skin_drawn.measuring_mesh === undefined || bones_drawn.measuring_mesh === undefined) throw new Error("a page loaded no measuring copy");
const skull_count = triangle_count_of_file(SKULL_NAME);
const mandible_count = triangle_count_of_file(MANDIBLE_NAME);
const skull_copy_count = triangle_count_of_file(measuring_copy_name(SKULL_NAME));
const mandible_copy_count = triangle_count_of_file(measuring_copy_name(MANDIBLE_NAME));
const sources: Source[] = [
  { name: "head skin", drawn: skin_drawn, drawn_first: 0, drawn_count: skin_drawn.triangle_colors.length, measuring: skin_drawn.measuring_mesh, copy_first: 0, copy_count: skin_drawn.measuring_mesh.triangle_colors.length, drawn_object_names: object_names_of_file(SKIN_NAME), is_slab_shell: true },
  { name: "skull", drawn: bones_drawn, drawn_first: 0, drawn_count: skull_count, measuring: bones_drawn.measuring_mesh, copy_first: 0, copy_count: skull_copy_count, drawn_object_names: object_names_of_file(SKULL_NAME), is_slab_shell: false },
  { name: "mandible", drawn: bones_drawn, drawn_first: skull_count, drawn_count: mandible_count, measuring: bones_drawn.measuring_mesh, copy_first: skull_copy_count, copy_count: mandible_copy_count, drawn_object_names: object_names_of_file(MANDIBLE_NAME), is_slab_shell: false },
];
console.log(`skin-draw: drawn ${skin_drawn.triangle_colors.length} triangles, measuring copy ${skin_drawn.measuring_mesh.triangle_colors.length}, untrusted ranges in the copy: ${JSON.stringify(skin_drawn.measuring_mesh.triangle_ranges_with_untrusted_inside_sign ?? [])}`);
console.log(`skull-draw: drawn ${bones_drawn.triangle_colors.length} triangles, measuring mesh ${bones_drawn.measuring_mesh.triangle_colors.length} (skull copy ${skull_copy_count} + mandible copy ${mandible_copy_count} + upper teeth), untrusted ranges: ${JSON.stringify(bones_drawn.measuring_mesh.triangle_ranges_with_untrusted_inside_sign)}, facing out: ${JSON.stringify(bones_drawn.measuring_mesh.triangle_ranges_facing_out)}`);

console.log(`\nsource     | samples  ambiguous  winding against: seeing / parity | depth mm | in: wrong (of them past the drawn mesh), median mm | out: wrong (of them inside the drawn mesh), median mm`);
const median_of = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
// A triangle's corners as a key: the copy and the drawn mesh share their vertices, read from
// the same numbers and moved by the same transform, so a kept triangle has the same corners;
// sorted, since a turned triangle has them in another order.
const center_key = (mesh: ReferenceMesh, triangle: number): string => {
  return [0, 1, 2].map((corner) => {
    const position = mesh.triangle_positions[triangle * 3 + corner];
    return `${position.x},${position.y},${position.z}`;
  }).sort().join(";");
};
const visibility_of_source = new Map<Source, ReturnType<typeof triangle_face_visibility>>();
const visibility_of = (source: Source, drawn_corners: Float64Array): ReturnType<typeof triangle_face_visibility> => {
  let visibility = visibility_of_source.get(source);
  if (visibility === undefined) {
    visibility = triangle_face_visibility(drawn_corners, source.drawn_count, build_triangle_cells(drawn_corners, source.drawn_count));
    visibility_of_source.set(source, visibility);
  }
  return visibility;
};
const SEEING_LEAST_FOR_A_SIDE = 0.1;
const unexplained_of_source = new Map<string, string[]>();
for (const source of sources) {
  const grid = mesh_search_grid_of(source.measuring);
  const drawn_corners = corners_of(source.drawn, source.drawn_first, source.drawn_count);
  const visibility = visibility_of(source, drawn_corners);
  const drawn_triangle_of_key = new Map<string, number>();
  for (let triangle = 0; triangle < source.drawn_count; triangle++) drawn_triangle_of_key.set(center_key(source.drawn, source.drawn_first + triangle), triangle);
  const step = Math.max(1, Math.floor(source.copy_count / SAMPLE_COUNT));
  let sample_count = 0, ambiguous_count = 0, winding_against_count = 0, parity_against_count = 0;
  type Walk = { in_readings: number[]; in_wrong: number; in_wrong_past: number; out_readings: number[]; out_wrong: number; out_wrong_inside: number; out_wrong_inside_other: number };
  const walks: Walk[] = DEPTHS_MM.map(() => ({ in_readings: [], in_wrong: 0, in_wrong_past: 0, out_readings: [], out_wrong: 0, out_wrong_inside: 0, out_wrong_inside_other: 0 }));
  const whole_drawn_count = source.drawn.triangle_colors.length;
  const whole_drawn_corners = corners_of(source.drawn, 0, whole_drawn_count);
  const unexplained: { text: string; tally: string }[] = [];
  // The copy's rim: the corners of edges that only one triangle has (an open sheet's border,
  // where the sign of a point beyond it comes from the rim's last triangle).
  const corner_key = (position: V3): string => `${position.x},${position.y},${position.z}`;
  const triangles_of_edge = new Map<string, number>();
  const edge_key = (first: V3, second: V3): string => [corner_key(first), corner_key(second)].sort().join(";");
  for (let triangle = source.copy_first; triangle < source.copy_first + source.copy_count; triangle++) {
    for (let corner = 0; corner < 3; corner++) {
      const key = edge_key(source.measuring.triangle_positions[triangle * 3 + corner], source.measuring.triangle_positions[triangle * 3 + ((corner + 1) % 3)]);
      triangles_of_edge.set(key, (triangles_of_edge.get(key) ?? 0) + 1);
    }
  }
  const rim_corners = new Set<string>();
  for (const [key, count] of triangles_of_edge) if (count === 1) for (const corner of key.split(";")) rim_corners.add(corner);
  // `out`: the sample's outward direction. On a face, whether that face points the same way
  // (a copy triangle kept or turned wrongly, a copy fault) or the opposite way (the other
  // outer wall of a bone thinner than the step, accepted), and how far it is from the
  // walked point.
  const nearest_kind = (point: V3, out: V3): string => {
    const nearest = nearest_point_on_mesh_search_grid(grid, point);
    const part = part_of_measuring_triangle(nearest.triangle);
    if (nearest.feature === "face") {
      const corner = (index: number): V3 => v3(grid.corners[nearest.triangle * 9 + index * 3], grid.corners[nearest.triangle * 9 + index * 3 + 1], grid.corners[nearest.triangle * 9 + index * 3 + 2]);
      const face_normal = v3_normalize(v3_cross(v3_sub(corner(1), corner(0)), v3_sub(corner(2), corner(0))));
      const facing = v3_dot(face_normal, out) > 0 ? "facing the same way" : "facing the other way";
      return `face of ${part} ${facing}${source.is_slab_shell ? "" : ` ${(nearest.distance / WORLD_PER_MM).toFixed(1)} mm away`}`;
    }
    // The search grid may have turned a teeth triangle (b and c swapped), so its corners are
    // read from the grid's own copy, in its order.
    const corner_of_letter = (letter: string): V3 => {
      const at = nearest.triangle * 9 + "abc".indexOf(letter) * 3;
      return v3(grid.corners[at], grid.corners[at + 1], grid.corners[at + 2]);
    };
    const letters = nearest.feature.split("_")[1];
    const on_rim = letters.length === 1 ? rim_corners.has(corner_key(corner_of_letter(letters))) : triangles_of_edge.get(edge_key(corner_of_letter(letters[0]), corner_of_letter(letters[1]))) === 1;
    return `${on_rim ? "rim" : "inner"} ${letters.length === 1 ? "corner" : "edge"} of ${part}`;
  };
  // Where, and what the nearest point is on: a face, or an edge or corner (where an open
  // sheet's rim gives its sign), of which part of the measuring mesh.
  const part_of_measuring_triangle = (triangle: number): string => {
    if (source.measuring !== bones_drawn.measuring_mesh) return "copy";
    if (triangle < skull_copy_count) return "skull copy";
    if (triangle < skull_copy_count + mandible_copy_count) return "mandible copy";
    return "upper teeth";
  };
  const where = (point: V3): string => {
    const nearest = nearest_point_on_mesh_search_grid(grid, point);
    return `side ${(point.x / WORLD_PER_MM).toFixed(0)}, up ${(point.y / WORLD_PER_MM).toFixed(0)}, front ${(point.z / WORLD_PER_MM).toFixed(0)}; nearest on ${nearest.feature} of ${part_of_measuring_triangle(nearest.triangle)}`;
  };
  for (let at = 0; at < source.copy_count; at += step) {
    const triangle = source.copy_first + at;
    const [a, b, c] = [0, 1, 2].map((corner) => source.measuring.triangle_positions[triangle * 3 + corner]);
    const center = v3((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3);
    const normal = source.measuring.triangle_normals[triangle];
    sample_count++;
    const drawn_triangle = drawn_triangle_of_key.get(center_key(source.measuring, triangle));
    if (drawn_triangle === undefined) throw new Error(`${source.name}: copy triangle ${triangle - source.copy_first} is not a triangle of the drawn mesh`);
    const drawn_normal = source.drawn.triangle_normals[source.drawn_first + drawn_triangle];
    const same_winding = drawn_normal.x * normal.x + drawn_normal.y * normal.y + drawn_normal.z * normal.z > 0;
    const copy_front_sees = same_winding ? visibility.front[drawn_triangle] : visibility.back[drawn_triangle];
    const copy_back_sees = same_winding ? visibility.back[drawn_triangle] : visibility.front[drawn_triangle];
    const inside_ahead = is_inside_by_parity(drawn_corners, source.drawn_count, along(center, normal, SIDE_PROBE_MM * WORLD_PER_MM));
    const inside_behind = is_inside_by_parity(drawn_corners, source.drawn_count, along(center, normal, -SIDE_PROBE_MM * WORLD_PER_MM));
    if (inside_ahead && !inside_behind) parity_against_count++;
    if (copy_front_sees === copy_back_sees || Math.max(copy_front_sees, copy_back_sees) < SEEING_LEAST_FOR_A_SIDE) {
      ambiguous_count++;
      continue;
    }
    const out = copy_front_sees > copy_back_sees ? normal : v3_scale(normal, -1);
    if (copy_front_sees < copy_back_sees) winding_against_count++;
    DEPTHS_MM.forEach((depth_mm, depth_at) => {
      const walk = walks[depth_at];
      const inner = along(center, out, -depth_mm * WORLD_PER_MM);
      const inner_reading = signed_distance_to_mesh(grid, inner) / WORLD_PER_MM;
      walk.in_readings.push(inner_reading);
      if (inner_reading >= 0) {
        walk.in_wrong++;
        if (!is_inside_by_parity(drawn_corners, source.drawn_count, inner)) walk.in_wrong_past++;
      }
      const outer = along(center, out, depth_mm * WORLD_PER_MM);
      const outer_reading = signed_distance_to_mesh(grid, outer) / WORLD_PER_MM;
      walk.out_readings.push(outer_reading);
      if (outer_reading <= 0) {
        walk.out_wrong++;
        if (is_inside_by_parity(drawn_corners, source.drawn_count, outer)) walk.out_wrong_inside++;
        // Into another bone of the page (lower teeth into the upper ones, say) reads inside,
        // rightly so for the page.
        else if (is_inside_by_parity(whole_drawn_corners, whole_drawn_count, outer)) walk.out_wrong_inside_other++;
        else unexplained.push({ text: `out ${depth_mm} mm reads ${outer_reading.toFixed(2)} at ${where(outer)}`, tally: `out ${depth_mm} mm, ${source.drawn_object_names[drawn_triangle]}, nearest on ${nearest_kind(outer, out)}` });
      }
      // For the head skin "past the drawn mesh" (under the 3 mm slab) explains nothing: the
      // copy must read the skin's inside there, so every wrong inward reading is listed.
      if (inner_reading >= 0 && (!source.is_slab_shell ? is_inside_by_parity(drawn_corners, source.drawn_count, inner) : true)) {
        unexplained.push({ text: `in ${depth_mm} mm reads ${inner_reading.toFixed(2)} at ${where(inner)}`, tally: `in ${depth_mm} mm, ${source.drawn_object_names[drawn_triangle]}, nearest on ${nearest_kind(inner, out)}` });
      }
    });
  }
  DEPTHS_MM.forEach((depth_mm, depth_at) => {
    const walk = walks[depth_at];
    const head = depth_at === 0 ? `${source.name.padEnd(10)} | ${String(sample_count).padStart(7)}  ${String(ambiguous_count).padStart(9)}  ${`${winding_against_count} / ${parity_against_count}`.padStart(32)}` : " ".repeat(10) + " | " + " ".repeat(52);
    console.log(`${head} | ${depth_mm.toFixed(1).padStart(8)} | ${String(walk.in_wrong).padStart(4)} (${walk.in_wrong_past}) of ${walk.in_readings.length}, ${median_of(walk.in_readings).toFixed(2).padStart(6)} | ${String(walk.out_wrong).padStart(4)} (${walk.out_wrong_inside} + ${walk.out_wrong_inside_other} in another bone) of ${walk.out_readings.length}, ${median_of(walk.out_readings).toFixed(2).padStart(6)}`);
  });
  unexplained_of_source.set(source.name, unexplained);
}
console.log(`\nwrong readings the drawn mesh does not explain (head skin: every wrong inward reading), tallied by step, region of the sample and what the nearest point is on:`);
for (const [name, unexplained] of unexplained_of_source) {
  console.log(`  ${name}: ${unexplained.length}`);
  const count_of_tally = new Map<string, number>();
  for (const { tally } of unexplained) count_of_tally.set(tally, (count_of_tally.get(tally) ?? 0) + 1);
  for (const [tally, count] of [...count_of_tally].sort()) console.log(`    ${String(count).padStart(3)}  ${tally}`);
}
console.log(`\nthe same, one by one:`);
for (const [name, unexplained] of unexplained_of_source) {
  console.log(`  ${name}:`);
  for (const { text } of unexplained) console.log(`    ${text}`);
}

const body_skin = (await find_drawing_page("skin-draw")!.load_body_mesh!(PAGE_NAME, [], []))!;
const eyeball = (await load_eyeball_mesh_in_skull_frame(PAGE_NAME))!;
const blocker_grids = [build_mesh_search_grid(body_skin), build_mesh_search_grid(eyeball)];
console.log(`\ncoverage: the original's triangles seeing out (better face sees >= ${SEEING_SMALLEST} of its rays) more than ${COVERAGE_LIMIT_MM} mm from the copy`);
for (const source of sources) {
  const grid = mesh_search_grid_of(source.measuring);
  const drawn_corners = corners_of(source.drawn, source.drawn_first, source.drawn_count);
  const visibility = visibility_of(source, drawn_corners);
  let seeing_count = 0;
  let seeing_area = 0, far_area = 0;
  const far: { distance_mm: number; center: V3; triangle: number; area_mm2: number }[] = [];
  for (let triangle = 0; triangle < source.drawn_count; triangle++) {
    if (Math.max(visibility.front[triangle], visibility.back[triangle]) < SEEING_SMALLEST) continue;
    seeing_count++;
    const base = triangle * 9;
    const center = v3((drawn_corners[base] + drawn_corners[base + 3] + drawn_corners[base + 6]) / 3, (drawn_corners[base + 1] + drawn_corners[base + 4] + drawn_corners[base + 7]) / 3, (drawn_corners[base + 2] + drawn_corners[base + 5] + drawn_corners[base + 8]) / 3);
    const ab = [0, 1, 2].map((axis) => drawn_corners[base + 3 + axis] - drawn_corners[base + axis]);
    const ac = [0, 1, 2].map((axis) => drawn_corners[base + 6 + axis] - drawn_corners[base + axis]);
    const area_mm2 = Math.hypot(ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]) / 2 / (WORLD_PER_MM * WORLD_PER_MM);
    seeing_area += area_mm2;
    const distance_mm = Math.abs(signed_distance_to_mesh(grid, center)) / WORLD_PER_MM;
    if (distance_mm > COVERAGE_LIMIT_MM) {
      far_area += area_mm2;
      far.push({ distance_mm, center: v3_scale(center, 1 / WORLD_PER_MM), triangle, area_mm2 });
    }
  }
  far.sort((first, second) => second.distance_mm - first.distance_mm);
  console.log(`  ${source.name}: ${far.length} of ${seeing_count} seeing triangles (${((100 * far_area) / seeing_area).toFixed(2)}% of their area)`);
  const blocker_distances_mm = (center: V3): string => {
    if (!source.is_slab_shell) return "";
    const point = v3_scale(center, WORLD_PER_MM);
    const [body_mm, eyeball_mm] = blocker_grids.map((blocker_grid) => signed_distance_to_mesh(blocker_grid, point) / WORLD_PER_MM);
    return `, body skin reads ${body_mm.toFixed(2)} mm, eyeball ${eyeball_mm.toFixed(2)} mm`;
  };
  for (const { distance_mm, center } of far.slice(0, 8)) console.log(`    ${distance_mm.toFixed(2).padStart(6)} mm at side ${center.x.toFixed(0)}, up ${center.y.toFixed(0)}, front ${center.z.toFixed(0)}${blocker_distances_mm(center)}`);
  // By region, with the distance to the blockers the copy was made with (the body skin and
  // the eyeball, head skin only): a far triangle under a blocker is covered by it on the
  // page (the body skin is measured on skin-draw too), one that is not is a hole.
  // "By a blocker": within 3 mm of it (a 1 mm voxel plus the 2 mm
  // small radius), where the copy-making could not tell the two apart. Also the lowest and
  // highest `up` of the region's far triangles, to see the neck cut (the slab's cut rim).
  type RegionTally = { count: number; area_mm2: number; largest_distance_mm: number; by_body_count: number; by_eyeball_count: number; lowest_up_mm: number; highest_up_mm: number };
  const tally_of_region = new Map<string, RegionTally>();
  for (const { distance_mm, center, triangle, area_mm2 } of far) {
    const region = source.drawn_object_names[triangle];
    const tally = tally_of_region.get(region) ?? { count: 0, area_mm2: 0, largest_distance_mm: 0, by_body_count: 0, by_eyeball_count: 0, lowest_up_mm: Infinity, highest_up_mm: -Infinity };
    tally.count++;
    tally.area_mm2 += area_mm2;
    tally.largest_distance_mm = Math.max(tally.largest_distance_mm, distance_mm);
    tally.lowest_up_mm = Math.min(tally.lowest_up_mm, center.y);
    tally.highest_up_mm = Math.max(tally.highest_up_mm, center.y);
    if (source.is_slab_shell) {
      const point = v3_scale(center, WORLD_PER_MM);
      const [body_mm, eyeball_mm] = blocker_grids.map((blocker_grid) => signed_distance_to_mesh(blocker_grid, point) / WORLD_PER_MM);
      // By size, not sign: the body skin is open at its top, so the whole head reads "inside"
      // it.
      if (Math.abs(body_mm) <= 3) tally.by_body_count++;
      else if (Math.abs(eyeball_mm) <= 3) tally.by_eyeball_count++;
    }
    tally_of_region.set(region, tally);
  }
  for (const [region, tally] of [...tally_of_region].sort((first, second) => second[1].area_mm2 - first[1].area_mm2)) {
    const blocker = source.is_slab_shell ? `, ${tally.by_body_count} within 3 mm of the body skin,${tally.by_eyeball_count} by the eyeball` : "";
    console.log(`    ${region.padEnd(36)} ${String(tally.count).padStart(4)} triangles ${tally.area_mm2.toFixed(0).padStart(5)} mm2, up to ${tally.largest_distance_mm.toFixed(2)} mm, up ${tally.lowest_up_mm.toFixed(0)}..${tally.highest_up_mm.toFixed(0)}${blocker}`);
  }
}

// The teeth turned as on their own: in the measuring mesh only the teeth may be turned.
const skull = (await load_skull(PAGE_NAME))!;
const teeth = (await load_teeth_upper(PAGE_NAME, skull.frame))!;
const teeth_alone = reference_mesh_from_positions(teeth.positions.map((p) => v3_scale(p, WORLD_PER_MM)), teeth.triangle_indices);
const teeth_alone_turned = build_mesh_search_grid(teeth_alone).turned_triangle_count;
const measuring_turned = mesh_search_grid_of(bones_drawn.measuring_mesh).turned_triangle_count;
const skin_measuring_turned = mesh_search_grid_of(skin_drawn.measuring_mesh).turned_triangle_count;
console.log(`\nteeth: ${teeth_alone_turned} turned on their own, ${measuring_turned} turned in the skull-draw measuring mesh (copies are never turned) -> ${teeth_alone_turned === measuring_turned ? "same" : "DIFFERENT"}; head skin copy: ${skin_measuring_turned} turned`);
