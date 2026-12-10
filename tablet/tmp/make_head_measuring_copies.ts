// plan-difference-shading.md step 8 (Q7 A, afterwards): measuring copies of the head skin,
// the skull and the mandible with the inner walls taken out. Difference shading measures
// against a copy; the page still draws the original mesh.
//
// Why not straight from the mesh: the head skin file is a whole 3 mm thickened shell (outer
// wall, inner wall, rims between region slabs), and the skull and mandible are MRI solids
// whose inner walls (the endocranial surface, sinuses, canals) face a cavity, not the
// outside. A triangle belongs to the outer wall when the space in front of it is the
// outside; "the outside" is worked out on a voxel grid:
//   1. Every triangle of the mesh (and of its blockers, see below) marks the voxels it
//      passes through; a distance transform gives each voxel its distance to the surface.
//   2. A ball of radius r rolled in from the top of the box: the voxels further than r
//      from the surface that a flood from the top face reaches (U_r), grown back by r
//      (E_r: within r of U_r). This is a morphological closing: openings narrower than
//      2 r are sealed, so the flood does not get into the head or the cranial cavity.
//   3. A small radius keeps the creases and folds; a large one seals the big openings
//      (foramen magnum, nostrils). The large ball is rolled twice: from the top face (the
//      outside) and from known inside points (the cavity: cranial cavity, under the skin);
//      the two must not meet. Both grown back by the large radius, they are shared out to
//      the voxels the small ball reaches by a flood from both at once (each voxel goes to
//      the nearer), so the outside cannot get into the cavity through an opening the small
//      ball fits through (the foramen magnum) before the cavity's own flood gets there.
//      What the outside's share holds that the large ball's outside does not falls into
//      pieces (recesses: orbits, nasal cavity, ear folds), printed with volume / opening
//      area; a piece holding an inside point, or bigger for its opening than the ratio
//      threshold, would be a cavity and is dropped (none were, step 8).
//   4. A triangle is kept when the outside lies on one side of it (points 1, 1.5 and 2 mm
//      off its centre, two of three), and turned so that its front faces the outside. A
//      piece of consistently wound triangles goes by the vote of its area.
// The copies keep the original vertex lines as they are (so they sit exactly on the drawn
// mesh) and the region `o` lines, and drop the vertices no kept triangle uses.
//
// Blockers: the head skin is open at the neck (where the body skin goes on) and at the
// eyes (the eyeballs fill them); the body skin and the eyeballs are put into the voxel
// grid so the flood stays out of the head, but no triangle of theirs is written. The skull
// and the mandible have no blockers: each other's contact surfaces (the jaw joint, the
// teeth) are what skull-draw measures the drawn patches against, so they must stay.
// The box's bottom face is a wall for the head skin: the body skin is cut there, and a
// flood from that face would go up the neck.
//
// Run from tablet/ (the head skin takes about 10 s to make, the sweep longer: run it in the
// background):
//   npx --no-install tsx tmp/make_head_measuring_copies.ts sweep <mesh>   radii vs inside points
//   npx --no-install tsx tmp/make_head_measuring_copies.ts make <mesh>    write the copy
// <mesh>: head_skin | skull | mandible
import { readFileSync, writeFileSync } from "node:fs";
import { pieces_of_triangles } from "../src/mesh_outward_winding";

const REFERENCE_MODELS_DIRECTORY = `${import.meta.dirname}/../../data/reference-models`;

// ---- the obj files --------------------------------------------------------------------

type ObjFile = {
  name: string;
  comment_lines: string[]; // the header lines (#), copied into the copy
  vertex_lines: string[]; // as written, so the copy's vertices are the very same numbers
  positions: Float64Array; // x y z per vertex, file mm
  triangle_vertices: Int32Array; // 3 per triangle, 0-based, fan-triangulated faces
  object_of_triangle: Int32Array;
  object_names: string[];
};

function read_obj(name: string): ObjFile {
  const text = readFileSync(`${REFERENCE_MODELS_DIRECTORY}/${name}.obj`, "utf8");
  const comment_lines: string[] = [];
  const vertex_lines: string[] = [];
  const coordinates: number[] = [];
  const triangle_vertices: number[] = [];
  const object_of_triangle: number[] = [];
  const object_names: string[] = [];
  let seen_non_comment = false;
  for (const raw_line of text.split(/\r?\n/)) {
    const line = raw_line.trim();
    if (line.startsWith("#")) {
      if (!seen_non_comment) comment_lines.push(line);
      continue;
    }
    if (line === "") continue;
    seen_non_comment = true;
    const parts = line.split(/\s+/);
    if (parts[0] === "v") {
      vertex_lines.push(line);
      coordinates.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (parts[0] === "o") {
      object_names.push(line.slice(2));
    } else if (parts[0] === "f") {
      const corners = parts.slice(1).map((part) => Number(part.split("/")[0]) - 1);
      if (object_names.length === 0) object_names.push("(no object)");
      for (let corner = 1; corner + 1 < corners.length; corner++) {
        triangle_vertices.push(corners[0], corners[corner], corners[corner + 1]);
        object_of_triangle.push(object_names.length - 1);
      }
    }
  }
  return {
    name,
    comment_lines,
    vertex_lines,
    positions: Float64Array.from(coordinates),
    triangle_vertices: Int32Array.from(triangle_vertices),
    object_of_triangle: Int32Array.from(object_of_triangle),
    object_names,
  };
}

function triangle_count_of(obj: ObjFile): number {
  return obj.triangle_vertices.length / 3;
}

// Corner positions, normal (unit, from the winding), centre and area of one triangle.
type TriangleShape = { a: number[]; b: number[]; c: number[]; normal: number[]; centre: number[]; area: number };
function triangle_shape(obj: ObjFile, triangle: number): TriangleShape {
  const corner = (k: number) => {
    const vertex = obj.triangle_vertices[3 * triangle + k];
    return [obj.positions[3 * vertex], obj.positions[3 * vertex + 1], obj.positions[3 * vertex + 2]];
  };
  const a = corner(0), b = corner(1), c = corner(2);
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
  const length = Math.hypot(cross[0], cross[1], cross[2]);
  const normal = length > 1e-12 ? cross.map((value) => value / length) : [0, 0, 0];
  const centre = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
  return { a, b, c, normal, centre, area: length / 2 };
}

// ---- the voxel grid -------------------------------------------------------------------

type VoxelGrid = { origin: number[]; voxel_mm: number; size: number[]; voxel_count: number };

function voxel_grid_around(low: number[], high: number[], voxel_mm: number): VoxelGrid {
  const size = [0, 1, 2].map((axis) => Math.ceil((high[axis] - low[axis]) / voxel_mm) + 1);
  return { origin: low, voxel_mm, size, voxel_count: size[0] * size[1] * size[2] };
}

// The voxel holding a point, or -1 outside the grid.
function voxel_of_point(grid: VoxelGrid, point: number[]): number {
  const x = Math.floor((point[0] - grid.origin[0]) / grid.voxel_mm);
  const y = Math.floor((point[1] - grid.origin[1]) / grid.voxel_mm);
  const z = Math.floor((point[2] - grid.origin[2]) / grid.voxel_mm);
  if (x < 0 || y < 0 || z < 0 || x >= grid.size[0] || y >= grid.size[1] || z >= grid.size[2]) return -1;
  return x + grid.size[0] * (y + grid.size[1] * z);
}

// Marks every voxel a triangle passes through, by points spread over it closer than half
// a voxel apart (a triangle thinner than that still marks a connected run of voxels).
function mark_triangles(grid: VoxelGrid, obj: ObjFile, marked: Uint8Array): void {
  for (let triangle = 0; triangle < triangle_count_of(obj); triangle++) {
    const { a, b, c } = triangle_shape(obj, triangle);
    const longest_edge = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]));
    const steps = Math.max(1, Math.ceil(longest_edge / (0.4 * grid.voxel_mm)));
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; i + j <= steps; j++) {
        const u = i / steps, v = j / steps, w = 1 - u - v;
        const point = [w * a[0] + u * b[0] + v * c[0], w * a[1] + u * b[1] + v * c[1], w * a[2] + u * b[2] + v * c[2]];
        const voxel = voxel_of_point(grid, point);
        if (voxel >= 0) marked[voxel] = 1;
      }
    }
  }
}

// Felzenszwalb and Huttenlocher's distance transform of sampled functions, one line.
const FAR = 1e20;
function squared_distance_transform_of_line(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

// Each voxel's Euclidean distance (mm, voxel centre to voxel centre) to the nearest marked voxel.
function distance_to_marked(grid: VoxelGrid, marked: Uint8Array): Float32Array {
  const [nx, ny, nz] = grid.size;
  const squared = new Float32Array(grid.voxel_count);
  for (let voxel = 0; voxel < grid.voxel_count; voxel++) squared[voxel] = marked[voxel] ? 0 : FAR;
  const longest = Math.max(nx, ny, nz);
  const f = new Float64Array(longest), d = new Float64Array(longest), v = new Int32Array(longest), z = new Float64Array(longest + 1);
  const strides = [1, nx, nx * ny];
  for (let axis = 0; axis < 3; axis++) {
    const n = grid.size[axis];
    const stride = strides[axis];
    const other_axes = [0, 1, 2].filter((other) => other !== axis);
    for (let p = 0; p < grid.size[other_axes[0]]; p++) {
      for (let q = 0; q < grid.size[other_axes[1]]; q++) {
        const start = p * strides[other_axes[0]] + q * strides[other_axes[1]];
        for (let i = 0; i < n; i++) f[i] = squared[start + i * stride];
        squared_distance_transform_of_line(f, n, d, v, z);
        for (let i = 0; i < n; i++) squared[start + i * stride] = d[i];
      }
    }
  }
  for (let voxel = 0; voxel < grid.voxel_count; voxel++) squared[voxel] = Math.sqrt(squared[voxel]) * grid.voxel_mm;
  return squared;
}

// The 6-neighbours of a voxel inside the grid, written to `out`; returns their count.
function neighbours_of(grid: VoxelGrid, voxel: number, out: Int32Array): number {
  const [nx, ny, nz] = grid.size;
  const x = voxel % nx, y = Math.floor(voxel / nx) % ny, z = Math.floor(voxel / (nx * ny));
  let count = 0;
  if (x > 0) out[count++] = voxel - 1;
  if (x < nx - 1) out[count++] = voxel + 1;
  if (y > 0) out[count++] = voxel - nx;
  if (y < ny - 1) out[count++] = voxel + nx;
  if (z > 0) out[count++] = voxel - nx * ny;
  if (z < nz - 1) out[count++] = voxel + nx * ny;
  return count;
}

// The voxels of the top face of the box: above the head, outside for all three meshes.
function top_face_voxels(grid: VoxelGrid): number[] {
  const [nx, ny, nz] = grid.size;
  const voxels: number[] = [];
  for (let voxel = nx * ny * (nz - 1); voxel < grid.voxel_count; voxel++) voxels.push(voxel);
  return voxels;
}

// The voxels further than `radius_mm` from the surface that a flood from the top face of
// the box reaches (U_r).
function flood_from_top(grid: VoxelGrid, distance_mm: Float32Array, radius_mm: number): Uint8Array {
  return flood_from(grid, distance_mm, radius_mm, top_face_voxels(grid));
}

// The same from other seed voxels (the inside points).
function flood_from(grid: VoxelGrid, distance_mm: Float32Array, radius_mm: number, seeds: number[]): Uint8Array {
  const reached = new Uint8Array(grid.voxel_count);
  const queue = new Int32Array(grid.voxel_count);
  let head = 0, tail = 0;
  for (const voxel of seeds) {
    if (voxel >= 0 && !reached[voxel] && distance_mm[voxel] > radius_mm) {
      reached[voxel] = 1;
      queue[tail++] = voxel;
    }
  }
  const neighbours = new Int32Array(6);
  while (head < tail) {
    const voxel = queue[head++];
    const count = neighbours_of(grid, voxel, neighbours);
    for (let k = 0; k < count; k++) {
      const next = neighbours[k];
      if (reached[next] || distance_mm[next] <= radius_mm) continue;
      reached[next] = 1;
      queue[tail++] = next;
    }
  }
  return reached;
}

// The voxels within `radius_mm` of a set (grown back after a flood at that radius).
function grown_by(grid: VoxelGrid, voxels: Uint8Array, radius_mm: number): Uint8Array {
  const distance_to_voxels = distance_to_marked(grid, voxels);
  const grown = new Uint8Array(grid.voxel_count);
  for (let voxel = 0; voxel < grid.voxel_count; voxel++) grown[voxel] = distance_to_voxels[voxel] <= radius_mm ? 1 : 0;
  return grown;
}

// ---- the three meshes -----------------------------------------------------------------

type MeshSetup = {
  obj_name: string;
  blocker_obj_names: string[];
  // Points known to be inside (file mm): the head's inside for the skin, the cranial cavity
  // for the skull. A cavity piece holding one is inside whatever its size.
  inside_points: number[][];
  bottom_is_wall: boolean;
  small_radius_mm: number;
  large_radius_mm: number;
  // A piece of what the small ball reaches and the large one does not is a cavity when its
  // volume over its opening onto the large ball's outside is above this (mm).
  cavity_volume_per_opening_area_mm: number;
};

const MESH_SETUPS: Record<string, MeshSetup> = {
  head_skin: {
    obj_name: "z-anatomy-head-skin_head",
    blocker_obj_names: ["z-anatomy-body-skin", "z-anatomy-head-eyeball"],
    inside_points: [[0, 0, 30], [0, 20, -90], [40, 0, 0], [0, -40, -40]],
    bottom_is_wall: true,
    // `sweep head_skin`: the flood from the top reaches the inside points up to 3 mm, not from 4.
    small_radius_mm: 2,
    large_radius_mm: 6,
    cavity_volume_per_opening_area_mm: 100,
  },
  skull: {
    obj_name: "z-anatomy-head-skull",
    blocker_obj_names: [],
    inside_points: [[0, 0, 40], [0, 30, 20], [-40, 10, 10], [40, 10, 10]],
    bottom_is_wall: false,
    // `sweep skull`: the flood from the top reaches the cranial cavity up to 14 mm (through
    // the foramen magnum), not from 16.
    small_radius_mm: 2,
    large_radius_mm: 18,
    cavity_volume_per_opening_area_mm: 100,
  },
  mandible: {
    obj_name: "z-anatomy-head-mandible",
    blocker_obj_names: [],
    inside_points: [],
    bottom_is_wall: false,
    small_radius_mm: 2,
    large_radius_mm: 8,
    cavity_volume_per_opening_area_mm: 100,
  },
};

const VOXEL_MM = 1;
const MARGIN_MM = 25;

type MeshVoxels = { obj: ObjFile; grid: VoxelGrid; distance_mm: Float32Array; inside_voxels: number[] };

function voxels_of_mesh(setup: MeshSetup): MeshVoxels {
  const obj = read_obj(setup.obj_name);
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < obj.positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], obj.positions[i + axis]);
      high[axis] = Math.max(high[axis], obj.positions[i + axis]);
    }
  }
  for (let axis = 0; axis < 3; axis++) {
    low[axis] -= MARGIN_MM;
    high[axis] += MARGIN_MM;
  }
  // The bottom face as a wall: the box starts at the mesh's lowest point (the neck's end).
  if (setup.bottom_is_wall) low[2] += MARGIN_MM;
  const grid = voxel_grid_around(low, high, VOXEL_MM);
  const marked = new Uint8Array(grid.voxel_count);
  mark_triangles(grid, obj, marked);
  for (const blocker_name of setup.blocker_obj_names) mark_triangles(grid, read_obj(blocker_name), marked);
  if (setup.bottom_is_wall) for (let voxel = 0; voxel < grid.size[0] * grid.size[1]; voxel++) marked[voxel] = 1;
  const distance_mm = distance_to_marked(grid, marked);
  const inside_voxels = setup.inside_points.map((point) => voxel_of_point(grid, point));
  console.log(`${setup.obj_name}: ${triangle_count_of(obj)} triangles, grid ${grid.size.join("x")} voxels of ${VOXEL_MM} mm`);
  return { obj, grid, distance_mm, inside_voxels };
}

// ---- sweep: which radius keeps the flood out --------------------------------------------

function sweep(setup: MeshSetup): void {
  const { grid, distance_mm, inside_voxels } = voxels_of_mesh(setup);
  console.log(`inside points: ${setup.inside_points.map((point, k) => `(${point.join(", ")}) ${distance_mm[inside_voxels[k]].toFixed(1)} mm from the surface`).join("; ")}`);
  console.log("radius mm  flooded voxels  inside points reached");
  for (const radius_mm of [0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 24]) {
    const reached = flood_from_top(grid, distance_mm, radius_mm);
    let flooded = 0;
    for (let voxel = 0; voxel < grid.voxel_count; voxel++) flooded += reached[voxel];
    const inside_reached = inside_voxels.filter((voxel) => voxel >= 0 && reached[voxel]).length;
    console.log(`${radius_mm.toString().padStart(9)}  ${flooded.toString().padStart(14)}  ${inside_reached}/${inside_voxels.length}`);
  }
}

// ---- make: the outside, the kept triangles, the copy ------------------------------------

// The outside, in steps:
//  1. The large ball flooded from the top (U_L) and, from the inside points, flooded inside
//     the cavity (the large radius seals the cavity, so the two floods never meet).
//  2. Both flooded on at the small radius at once, each voxel going to whichever flood
//     reaches it first. A narrow opening between the cavity and the outside (the foramen
//     magnum, a nostril, the gap round an eyeball) is shared out between them instead of
//     making them one space; a first try that flooded the outside alone at the small radius
//     went through the foramen magnum and made the orbits, the nasal cavity and the skull
//     base one piece with the cranial cavity (1.8 litres, 34% of the skull's area kept).
//  3. What the outside's small flood got and its large flood did not falls into pieces: a
//     recess (an orbit, a fold) stays outside; a piece big for its opening onto U_L, or
//     holding an inside point, is a cavity of its own.
//  4. Grown back by the small radius, up to the surface.
function outside_of_mesh(setup: MeshSetup, voxels: MeshVoxels): Uint8Array {
  const { grid, distance_mm, inside_voxels } = voxels;
  const small_radius_mm = setup.small_radius_mm;
  const outside_large = flood_from_top(grid, distance_mm, setup.large_radius_mm);
  const cavity_large = flood_from(grid, distance_mm, setup.large_radius_mm, inside_voxels);
  let cavity_large_count = 0, shared = 0;
  for (let voxel = 0; voxel < grid.voxel_count; voxel++) {
    cavity_large_count += cavity_large[voxel];
    if (cavity_large[voxel] && outside_large[voxel]) shared++;
  }
  const seeding_inside_points = inside_voxels.filter((voxel) => voxel >= 0 && distance_mm[voxel] > setup.large_radius_mm).length;
  console.log(`large ball (${setup.large_radius_mm} mm): cavity flood ${cavity_large_count} voxels from ${seeding_inside_points}/${inside_voxels.length} inside points (the others are nearer the surface than the radius); voxels of both floods: ${shared}`);
  if (shared > 0) throw new Error("the large ball does not seal the cavity: raise large_radius_mm");
  // Both grown back by the large radius first (a ball never crosses the surface, so neither
  // goes through a wall), so that step 2 shares out only what neither large ball reaches;
  // flooding on from the balls' centres instead let the outside in through the foramen
  // magnum before the cavity's own flood got to the back of the cranial cavity.
  const outside_large_grown = grown_by(grid, outside_large, setup.large_radius_mm);
  const cavity_large_grown = grown_by(grid, cavity_large, setup.large_radius_mm);
  let grown_shared = 0;
  for (let voxel = 0; voxel < grid.voxel_count; voxel++) if (outside_large_grown[voxel] && cavity_large_grown[voxel]) grown_shared++;
  console.log(`  grown back: voxels in both: ${grown_shared} (given to the cavity)`);
  // Step 2: label 1 = outside, 2 = cavity.
  const label = new Uint8Array(grid.voxel_count);
  const queue = new Int32Array(grid.voxel_count);
  const neighbours = new Int32Array(6);
  {
    let head = 0, tail = 0;
    for (let voxel = 0; voxel < grid.voxel_count; voxel++) {
      if (distance_mm[voxel] <= small_radius_mm) continue;
      if (cavity_large_grown[voxel]) label[voxel] = 2;
      else if (outside_large_grown[voxel]) label[voxel] = 1;
      if (label[voxel] !== 0) queue[tail++] = voxel;
    }
    while (head < tail) {
      const voxel = queue[head++];
      const count = neighbours_of(grid, voxel, neighbours);
      for (let k = 0; k < count; k++) {
        const next = neighbours[k];
        if (label[next] !== 0 || distance_mm[next] <= small_radius_mm) continue;
        label[next] = label[voxel];
        queue[tail++] = next;
      }
    }
  }
  const outside_small = new Uint8Array(grid.voxel_count);
  for (let voxel = 0; voxel < grid.voxel_count; voxel++) outside_small[voxel] = label[voxel] === 1 ? 1 : 0;
  // Step 3: the pieces of (small and not large), each a cavity or a recess.
  const piece_of_voxel = new Int32Array(grid.voxel_count).fill(-1);
  type Piece = { volume_mm3: number; opening_mm2: number; holds_inside_point: boolean; voxels_start: number; voxels_end: number };
  const pieces: Piece[] = [];
  const voxels_of_pieces: number[] = [];
  for (let seed = 0; seed < grid.voxel_count; seed++) {
    if (!outside_small[seed] || outside_large_grown[seed] || piece_of_voxel[seed] >= 0) continue;
    const index = pieces.length;
    let head = 0, tail = 0;
    queue[tail++] = seed;
    piece_of_voxel[seed] = index;
    let opening_faces = 0;
    const voxels_start = voxels_of_pieces.length;
    while (head < tail) {
      const voxel = queue[head++];
      voxels_of_pieces.push(voxel);
      const count = neighbours_of(grid, voxel, neighbours);
      for (let k = 0; k < count; k++) {
        const next = neighbours[k];
        if (outside_large_grown[next]) {
          opening_faces++;
          continue;
        }
        if (!outside_small[next] || piece_of_voxel[next] >= 0) continue;
        piece_of_voxel[next] = index;
        queue[tail++] = next;
      }
    }
    const holds_inside_point = inside_voxels.some((voxel) => voxel >= 0 && piece_of_voxel[voxel] === index);
    pieces.push({ volume_mm3: tail * grid.voxel_mm ** 3, opening_mm2: opening_faces * grid.voxel_mm ** 2, holds_inside_point, voxels_start, voxels_end: voxels_of_pieces.length });
  }
  const sorted = pieces.map((piece, index) => ({ piece, index })).sort((p, q) => q.piece.volume_mm3 - p.piece.volume_mm3);
  console.log(`pieces reached by the ${setup.small_radius_mm} mm ball and not the ${setup.large_radius_mm} mm one: ${pieces.length}; the largest (volume / opening, mm):`);
  let recess_count = 0, cavity_count = 0, recess_volume = 0, cavity_volume = 0;
  for (const [rank, { piece }] of sorted.entries()) {
    const ratio = piece.volume_mm3 / Math.max(piece.opening_mm2, grid.voxel_mm ** 2);
    const is_cavity = piece.holds_inside_point || ratio > setup.cavity_volume_per_opening_area_mm;
    if (is_cavity) {
      cavity_count++;
      cavity_volume += piece.volume_mm3;
      for (let k = piece.voxels_start; k < piece.voxels_end; k++) outside_small[voxels_of_pieces[k]] = 0;
    } else {
      recess_count++;
      recess_volume += piece.volume_mm3;
    }
    if (rank < 15) {
      // the voxel nearest the piece's middle, so a piece can be found in the file frame
      let sum = [0, 0, 0];
      for (let k = piece.voxels_start; k < piece.voxels_end; k++) {
        const voxel = voxels_of_pieces[k];
        const [nx, ny] = grid.size;
        sum = [sum[0] + voxel % nx, sum[1] + Math.floor(voxel / nx) % ny, sum[2] + Math.floor(voxel / (nx * ny))];
      }
      const count = piece.voxels_end - piece.voxels_start;
      const middle = sum.map((value, axis) => (grid.origin[axis] + (value / count + 0.5) * grid.voxel_mm).toFixed(0));
      console.log(`  volume ${piece.volume_mm3.toFixed(0).padStart(8)} mm3  opening ${piece.opening_mm2.toFixed(0).padStart(6)} mm2  ratio ${ratio.toFixed(1).padStart(7)}  ${piece.holds_inside_point ? "holds an inside point" : "".padEnd(21)}  -> ${is_cavity ? "cavity (inside)" : "recess (outside)"}  middle (${middle.join(", ")})`);
    }
  }
  console.log(`  ${cavity_count} cavities (${cavity_volume.toFixed(0)} mm3), ${recess_count} recesses (${recess_volume.toFixed(0)} mm3)`);
  // Step 4.
  const outside = grown_by(grid, outside_small, small_radius_mm);
  const inside_in_outside = inside_voxels.filter((voxel) => voxel >= 0 && outside[voxel]).length;
  console.log(`inside points in the outside: ${inside_in_outside}/${inside_voxels.length}`);
  return outside;
}

const PROBE_OFFSETS_MM = [1, 1.5, 2];

function make(setup: MeshSetup, mesh_key: string): void {
  const voxels = voxels_of_mesh(setup);
  const { obj, grid } = voxels;
  const outside = outside_of_mesh(setup, voxels);
  const triangle_count = triangle_count_of(obj);
  // Each triangle's side facing the outside: +1 its front, -1 its back, 0 neither, 2 both.
  const side_of_triangle = new Int8Array(triangle_count);
  let total_area = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const { normal, centre, area } = triangle_shape(obj, triangle);
    total_area += area;
    let front = 0, back = 0;
    for (const offset of PROBE_OFFSETS_MM) {
      const front_voxel = voxel_of_point(grid, centre.map((value, axis) => value + normal[axis] * offset));
      const back_voxel = voxel_of_point(grid, centre.map((value, axis) => value - normal[axis] * offset));
      if (front_voxel < 0 || outside[front_voxel]) front++;
      if (back_voxel < 0 || outside[back_voxel]) back++;
    }
    const front_is_outside = front >= 2, back_is_outside = back >= 2;
    side_of_triangle[triangle] = front_is_outside && back_is_outside ? 2 : front_is_outside ? 1 : back_is_outside ? -1 : 0;
  }
  const kept: number[] = [];
  for (let triangle = 0; triangle < triangle_count; triangle++) if (side_of_triangle[triangle] !== 0) kept.push(triangle);
  // Pieces of consistently wound kept triangles (by vertex index: the files share vertices
  // between regions), each turned by the area vote of its triangles.
  const vertex_of_corner = new Int32Array(kept.length * 3);
  kept.forEach((triangle, k) => {
    for (let corner = 0; corner < 3; corner++) vertex_of_corner[3 * k + corner] = obj.triangle_vertices[3 * triangle + corner];
  });
  const { piece } = pieces_of_triangles(vertex_of_corner, kept.length);
  const vote_of_piece = new Map<number, number>();
  kept.forEach((triangle, k) => {
    const side = side_of_triangle[triangle];
    if (side === 2) return;
    vote_of_piece.set(piece[k], (vote_of_piece.get(piece[k]) ?? 0) + side * triangle_shape(obj, triangle).area);
  });
  let kept_area = 0, turned = 0, against_own_side = 0, against_own_side_area = 0, both_sides = 0, undecided_pieces = 0;
  const is_turned = new Uint8Array(kept.length);
  kept.forEach((triangle, k) => {
    const area = triangle_shape(obj, triangle).area;
    kept_area += area;
    const side = side_of_triangle[triangle];
    const vote = vote_of_piece.get(piece[k]) ?? 0;
    if (side === 2) both_sides++;
    // A piece without a vote (all its triangles have the outside on both sides) keeps the file's winding.
    const piece_side = vote > 0 ? 1 : vote < 0 ? -1 : 1;
    if (side !== 2 && side !== piece_side) {
      against_own_side++;
      against_own_side_area += area;
    }
    if (piece_side < 0) {
      is_turned[k] = 1;
      turned++;
    }
  });
  for (const vote of vote_of_piece.values()) if (vote === 0) undecided_pieces++;
  const piece_count = new Set(piece).size;
  console.log(`kept ${kept.length}/${triangle_count} triangles, ${(100 * kept_area / total_area).toFixed(1)}% of the area; ${turned} turned to face the outside; ${piece_count} consistently wound pieces (${undecided_pieces} without a vote)`);
  console.log(`  outside on both sides (thin parts): ${both_sides}; turned against their own side by their piece's vote: ${against_own_side} (${(100 * against_own_side_area / kept_area).toFixed(2)}% of the kept area)`);
  // Dropped triangles per region, the ten regions losing the most (a check by eye of what went).
  const area_of_object = new Float64Array(obj.object_names.length), kept_area_of_object = new Float64Array(obj.object_names.length);
  for (let triangle = 0; triangle < triangle_count; triangle++) area_of_object[obj.object_of_triangle[triangle]] += triangle_shape(obj, triangle).area;
  for (const triangle of kept) kept_area_of_object[obj.object_of_triangle[triangle]] += triangle_shape(obj, triangle).area;
  const object_order = obj.object_names.map((_, index) => index).sort((p, q) => kept_area_of_object[p] / area_of_object[p] - kept_area_of_object[q] / area_of_object[q]);
  console.log("  regions keeping the least of their area:");
  for (const index of object_order.slice(0, 10)) console.log(`    ${obj.object_names[index].padEnd(40)} ${(100 * kept_area_of_object[index] / area_of_object[index]).toFixed(1)}% of ${area_of_object[index].toFixed(0)} mm2`);

  // The copy: the used vertices (lines as in the file), the region `o` lines, the faces.
  const new_index_of_vertex = new Int32Array(obj.vertex_lines.length).fill(-1);
  const lines: string[] = [...obj.comment_lines];
  lines.push(`# MEASURING COPY (plan-difference-shading.md step 8), made by tablet/tmp/make_head_measuring_copies.ts from ${obj.name}.obj:`);
  lines.push(`# outer wall only (inner walls, rims and cavity walls taken out), every triangle facing out; for difference shading, not for drawing`);
  lines.push(`# voxel ${VOXEL_MM} mm, closing radii ${setup.small_radius_mm} and ${setup.large_radius_mm} mm, blockers: ${setup.blocker_obj_names.join(", ") || "none"}`);
  const used_vertices: number[] = [];
  for (const triangle of kept) {
    for (let corner = 0; corner < 3; corner++) {
      const vertex = obj.triangle_vertices[3 * triangle + corner];
      if (new_index_of_vertex[vertex] >= 0) continue;
      new_index_of_vertex[vertex] = used_vertices.length;
      used_vertices.push(vertex);
    }
  }
  for (const vertex of used_vertices) lines.push(obj.vertex_lines[vertex]);
  let current_object = -1;
  kept.forEach((triangle, k) => {
    const object = obj.object_of_triangle[triangle];
    if (object !== current_object) lines.push(`o ${obj.object_names[object]}`);
    current_object = object;
    const corners = [0, 1, 2].map((corner) => new_index_of_vertex[obj.triangle_vertices[3 * triangle + corner]] + 1);
    lines.push(is_turned[k] ? `f ${corners[0]} ${corners[2]} ${corners[1]}` : `f ${corners[0]} ${corners[1]} ${corners[2]}`);
  });
  const out_name = `${obj.name}.measuring.obj`;
  writeFileSync(`${REFERENCE_MODELS_DIRECTORY}/${out_name}`, lines.join("\n") + "\n");
  console.log(`wrote ../data/reference-models/${out_name}: ${used_vertices.length} vertices, ${kept.length} triangles (${mesh_key})`);
}

const started = performance.now();
const [mode, mesh_key] = process.argv.slice(2);
const setup = MESH_SETUPS[mesh_key];
if (setup === undefined || (mode !== "sweep" && mode !== "make")) {
  console.error("usage: make_head_measuring_copies.ts sweep|make head_skin|skull|mandible");
  process.exit(1);
}
if (mode === "sweep") sweep(setup);
else make(setup, mesh_key);
console.log(`(took ${((performance.now() - started) / 1000).toFixed(1)} s)`);
