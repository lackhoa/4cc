// The outer bound of a mesh by flat cuts (plan-first-block-on-a-mesh, step 5; terms accepted by
// Khoa):
//
// - "flat cut": a plane that rests on the bone (touches it, the bone entirely on one side) and
//   removes what is beyond it.
// - "outer bound": the start box after the flat cuts so far, a convex polyhedron that holds the
//   whole bone.
//
// The cuts are chosen greedily from a fixed set of candidate directions: each next cut is the
// one that lowers the mean distance from the bone's measured points to the outer bound the most.
// Pure functions; the page test-first-block-on-mesh draws the result.
import { V3, v3_add, v3_cross, v3_dot, v3_length, v3_scale, v3_sub } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { StartBox, mesh_sample_points, start_box_half_diagonal } from "./first_block_on_mesh";
import { convex_hull_of_mesh } from "./convex_hull_of_mesh";

// Candidate cut directions spread evenly over the sphere (a Fibonacci sphere), besides the
// hull's face normals. Fixed, so the cuts are the same on every load. The plan's sketch used
// random directions; about 4000 was its number.
export const FLAT_CUT_SPHERE_DIRECTIONS = 4000;
// Cuts computed once; the page's slider runs from 0 to this.
export const FLAT_CUTS_COMPUTED = 40;

// A plane: the points x with normal · x = offset. `normal` unit length, pointing out of the
// outer bound (what is beyond, normal · x > offset, is removed).
export type FlatPlane = { normal: V3; offset: number };

// The distance from the measured points to the outer bound after some number of cuts.
// `furthest_point`: the measured point furthest from it; `nearest_bound_point`: its nearest
// point on the outer bound.
export type OuterBoundDistance = { mean: number; largest: number; furthest_point: V3; nearest_bound_point: V3 };

// `flat_cuts`: the chosen cuts in order (FLAT_CUTS_COMPUTED, fewer only if no candidate lowers the
// mean any more). `distance_after_cuts[n]`: the distance with the first n cuts, n = 0 being the
// start box alone, so it has one more entry than `flat_cuts`. `measured_points`: the points
// measured (mesh_sample_points, the same 227 on the phalanx as the block's distance).
// `start_box_planes`: the start box's 6 faces as planes, numbered as start_box_face_planes says.
export type OuterBoundByFlatCuts = {
  flat_cuts: FlatPlane[];
  distance_after_cuts: OuterBoundDistance[];
  measured_points: V3[];
  start_box_planes: FlatPlane[];
};

// `count` unit directions spread evenly over the sphere (Fibonacci sphere: evenly spaced
// heights, turned by the golden angle each). Step 6's curved cuts use it too.
export function fibonacci_sphere_directions(count: number): V3[] {
  const golden_angle = Math.PI * (3 - Math.sqrt(5));
  const directions: V3[] = [];
  for (let i = 0; i < count; i++) {
    const height = 1 - (2 * (i + 0.5)) / count;
    const radius = Math.sqrt(1 - height * height);
    const angle = i * golden_angle;
    directions.push({ x: radius * Math.cos(angle), y: height, z: radius * Math.sin(angle) });
  }
  return directions;
}

// The outward unit normals of the faces of the mesh's convex hull (convex_hull_of_mesh winds
// them so (b - a) × (c - a) points out).
export function convex_hull_face_normals(mesh: MeshTriangles): V3[] {
  const hull = convex_hull_of_mesh(mesh);
  const normals: V3[] = [];
  for (let corner = 0; corner < hull.triangle_indices.length; corner += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => hull.positions[hull.triangle_indices[corner + k]]);
    const normal = v3_cross(v3_sub(b, a), v3_sub(c, a));
    const length = v3_length(normal);
    if (length > 0) normals.push(v3_scale(normal, 1 / length));
  }
  return normals;
}

// The start box's 6 faces as outward planes: per own direction k, face 2k on its low side
// (normal -own_directions[k]) and face 2k + 1 on its high side.
export function start_box_face_planes(start_box: StartBox): FlatPlane[] {
  const planes: FlatPlane[] = [];
  start_box.own_directions.forEach((direction, axis) => {
    for (const sign of [-1, 1]) {
      const normal = v3_scale(direction, sign);
      planes.push({ normal, offset: v3_dot(normal, start_box.centre) + start_box.half_sizes[axis] });
    }
  });
  return planes;
}

// How far `point` is inside `plane` (negative = beyond it, outside).
function room_inside_plane(plane: FlatPlane, point: V3): number {
  return plane.offset - v3_dot(plane.normal, point);
}

// The flat cut along `normal` that rests on the mesh: the offset is the largest normal · v over
// the mesh's vertices.
function flat_cut_resting_on_vertices(vertices: V3[], normal: V3): FlatPlane {
  let offset = -Infinity;
  for (const vertex of vertices) offset = Math.max(offset, v3_dot(normal, vertex));
  return { normal, offset };
}

// The distance of each measured point to the outer bound made of `planes` (start box faces and
// cuts), with the nearest one. For a point inside a convex polyhedron the distance to its surface
// is the smallest room inside its planes, and the foot on that plane is on the surface, so this
// is exact (the measured points are all inside: the outer bound holds the bone).
function outer_bound_distance(measured_points: V3[], planes: FlatPlane[]): OuterBoundDistance {
  let sum = 0, largest = -1;
  let furthest_point = measured_points[0], nearest_bound_point = measured_points[0];
  for (const point of measured_points) {
    let room = Infinity, nearest_plane = planes[0];
    for (const plane of planes) {
      const plane_room = room_inside_plane(plane, point);
      if (plane_room < room) { room = plane_room; nearest_plane = plane; }
    }
    sum += room;
    if (room > largest) {
      largest = room;
      furthest_point = point;
      nearest_bound_point = v3_add(point, v3_scale(nearest_plane.normal, room));
    }
  }
  return { mean: sum / measured_points.length, largest, furthest_point, nearest_bound_point };
}

// The first `cut_count` flat cuts of `mesh` inside `start_box`, chosen greedily (see the top).
// Candidates: FLAT_CUT_SPHERE_DIRECTIONS directions of a Fibonacci sphere and the outward face
// normals of the mesh's convex hull, each as the flat cut that rests on the mesh. A candidate's
// worth: the mean over the measured points of min(their distance so far, their room inside it).
// On a tie the first candidate wins (sphere directions before hull normals).
export function outer_bound_by_flat_cuts(mesh: MeshTriangles, start_box: StartBox, cut_count: number = FLAT_CUTS_COMPUTED): OuterBoundByFlatCuts {
  const vertices = [...new Set(mesh.triangle_indices)].map((index) => mesh.positions[index]);
  const measured_points = mesh_sample_points(mesh);
  const start_box_planes = start_box_face_planes(start_box);
  const candidates = [...fibonacci_sphere_directions(FLAT_CUT_SPHERE_DIRECTIONS), ...convex_hull_face_normals(mesh)].map((normal) => flat_cut_resting_on_vertices(vertices, normal));

  // Room of every measured point inside every candidate, row per candidate.
  const point_count = measured_points.length;
  const room_of_candidate = new Float64Array(candidates.length * point_count);
  candidates.forEach((candidate, c) => {
    measured_points.forEach((point, p) => { room_of_candidate[c * point_count + p] = room_inside_plane(candidate, point); });
  });

  // Distance of each measured point to the outer bound so far: the start box alone first.
  const distance_so_far = measured_points.map((point) => Math.min(...start_box_planes.map((plane) => room_inside_plane(plane, point))));
  const flat_cuts: FlatPlane[] = [];
  const distance_after_cuts: OuterBoundDistance[] = [outer_bound_distance(measured_points, start_box_planes)];
  for (let n = 0; n < cut_count; n++) {
    let best = -1, best_sum = distance_so_far.reduce((sum, distance) => sum + distance, 0);
    for (let c = 0; c < candidates.length; c++) {
      let sum = 0;
      for (let p = 0; p < point_count; p++) sum += Math.min(distance_so_far[p], room_of_candidate[c * point_count + p]);
      if (sum < best_sum) { best_sum = sum; best = c; }
    }
    // No candidate lowers the mean any more: the cuts stop here.
    if (best < 0) break;
    flat_cuts.push(candidates[best]);
    for (let p = 0; p < point_count; p++) distance_so_far[p] = Math.min(distance_so_far[p], room_of_candidate[best * point_count + p]);
    distance_after_cuts.push(outer_bound_distance(measured_points, [...start_box_planes, ...flat_cuts]));
  }
  return { flat_cuts, distance_after_cuts, measured_points, start_box_planes };
}

// ---- the outer bound's surface, for drawing ----

// Points this close to a plane count as on it when clipping, against rounding (a fraction of the
// start box's size, set by outer_bound_faces).
const CLIP_TOLERANCE_SHARE = 1e-9;

// `polygon` (corners in order) with the part beyond `plane` removed (Sutherland-Hodgman, one
// plane). Empty when all of it is beyond.
function polygon_clipped_by_plane(polygon: V3[], plane: FlatPlane, tolerance: number): V3[] {
  const clipped: V3[] = [];
  for (let k = 0; k < polygon.length; k++) {
    const current = polygon[k], next = polygon[(k + 1) % polygon.length];
    const current_room = room_inside_plane(plane, current), next_room = room_inside_plane(plane, next);
    const is_current_kept = current_room >= -tolerance, is_next_kept = next_room >= -tolerance;
    if (is_current_kept) clipped.push(current);
    if (is_current_kept !== is_next_kept) {
      const t = current_room / (current_room - next_room);
      clipped.push(v3_add(current, v3_scale(v3_sub(next, current), t)));
    }
  }
  return clipped;
}

// One face of the outer bound: its corners in order, its plane, and which plane made it:
// `flat_cut_number` 1 .. n for a cut, null for a face of the start box.
export type OuterBoundFace = { corners: V3[]; plane: FlatPlane; flat_cut_number: number | null };

// The faces of the outer bound after the first `cut_count` cuts of `outer_bound`: each start box
// face clipped by the cuts, and each cut's plane (a square larger than the box) clipped by the box
// and the other cuts. A cut that ends up with no face (it rests where other cuts already removed
// everything) gives none.
export function outer_bound_faces(outer_bound: OuterBoundByFlatCuts, start_box: StartBox, cut_count: number): OuterBoundFace[] {
  const tolerance = CLIP_TOLERANCE_SHARE * start_box_half_diagonal(start_box);
  const cuts = outer_bound.flat_cuts.slice(0, cut_count);
  const planes: { plane: FlatPlane; flat_cut_number: number | null }[] = [
    ...outer_bound.start_box_planes.map((plane) => ({ plane, flat_cut_number: null })),
    ...cuts.map((plane, k) => ({ plane, flat_cut_number: k + 1 })),
  ];
  const faces: OuterBoundFace[] = [];
  planes.forEach(({ plane, flat_cut_number }, plane_number) => {
    // A square in the plane, round the foot of the box's centre, larger than the box.
    const size = 2 * start_box_half_diagonal(start_box);
    const foot = v3_add(start_box.centre, v3_scale(plane.normal, room_inside_plane(plane, start_box.centre)));
    const helper = Math.abs(plane.normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const across_1 = v3_scale(v3_cross(plane.normal, helper), size / v3_length(v3_cross(plane.normal, helper)));
    const across_2 = v3_cross(plane.normal, across_1);
    let corners = [
      v3_add(foot, v3_add(across_1, across_2)),
      v3_sub(v3_add(foot, across_1), across_2),
      v3_sub(v3_sub(foot, across_1), across_2),
      v3_add(v3_sub(foot, across_1), across_2),
    ];
    planes.forEach((other, other_number) => {
      if (other_number !== plane_number && corners.length > 0) corners = polygon_clipped_by_plane(corners, other.plane, tolerance);
    });
    if (corners.length >= 3) faces.push({ corners, plane, flat_cut_number });
  });
  return faces;
}
