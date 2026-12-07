// The 3D convex hull of a mesh's points, as a triangle mesh (plan-first-block-on-a-mesh, step 4:
// the block is wrapped onto the hull so that it bounds the bone from outside). The app's other
// hull (convert_reference_bone_meshes_to_patches.ts) is 2D only.
//
// Incremental hull, simple rather than fast: start from a tetrahedron of 4 far-apart points, add
// the other points one at a time; a point outside the hull so far removes the faces it sees and
// joins the edge round them (the horizon) to itself. O(points × faces), fine for the few
// thousand vertices of a bone.
//
// - Faces are wound so that (b - a) × (c - a) points outward, all the same way round: each new
//   face takes its horizon edge in the direction the removed face had it.
// - A point within `on_plane_tolerance` of a face's plane counts as not seeing it, so points on
//   the hull's surface (or nearly) are left out rather than making slivers.
// - Weak cases: all points (nearly) in one plane or on one line give no tetrahedron to start
//   from; this throws then. Many points nearly on one plane can still leave a face that some
//   point is outside by up to the tolerance.
import { V3, v3_cross, v3_dot, v3_length, v3_sub } from "./math";
import { MeshTriangles } from "./outline_of_mesh";

type HullFace = { a: number; b: number; c: number; normal: V3; offset: number };

// The face a, b, c of `points` with its outward normal (not unit length) and plane offset.
function hull_face(points: V3[], a: number, b: number, c: number): HullFace {
  const normal = v3_cross(v3_sub(points[b], points[a]), v3_sub(points[c], points[a]));
  return { a, b, c, normal, offset: v3_dot(normal, points[a]) };
}

// How far `point` is in front of `face` (outside), in length units (negative = behind).
function height_above_face(points: V3[], face: HullFace, point: V3): number {
  return (v3_dot(face.normal, point) - face.offset) / v3_length(face.normal);
}

export function convex_hull_of_mesh(mesh: MeshTriangles): MeshTriangles {
  const points = [...new Set(mesh.triangle_indices)].map((index) => mesh.positions[index]);
  if (points.length < 4) throw new Error("convex hull: fewer than 4 points");

  // Tolerance from the size of the point cloud, so it works in any unit.
  let lowest = points[0], highest = points[0];
  for (const point of points) {
    lowest = { x: Math.min(lowest.x, point.x), y: Math.min(lowest.y, point.y), z: Math.min(lowest.z, point.z) };
    highest = { x: Math.max(highest.x, point.x), y: Math.max(highest.y, point.y), z: Math.max(highest.z, point.z) };
  }
  const on_plane_tolerance = 1e-9 * v3_length(v3_sub(highest, lowest));

  // The starting tetrahedron: the point lowest in x, the point furthest from it, the point
  // furthest from the line through those two, the point furthest from their plane.
  const first = points.indexOf(points.reduce((best, point) => (point.x < best.x ? point : best)));
  const index_of_largest = (measure: (point: V3) => number) => {
    let best = -1, best_value = -Infinity;
    points.forEach((point, index) => {
      const value = measure(point);
      if (value > best_value) { best_value = value; best = index; }
    });
    return { index: best, value: best_value };
  };
  const second = index_of_largest((point) => v3_length(v3_sub(point, points[first]))).index;
  const line_direction = v3_sub(points[second], points[first]);
  const third_found = index_of_largest((point) => v3_length(v3_cross(v3_sub(point, points[first]), line_direction)) / v3_length(line_direction));
  if (third_found.value <= on_plane_tolerance) throw new Error("convex hull: points on one line");
  const third = third_found.index;
  const base = hull_face(points, first, second, third);
  const fourth_found = index_of_largest((point) => Math.abs(height_above_face(points, base, point)));
  if (fourth_found.value <= on_plane_tolerance) throw new Error("convex hull: points in one plane");
  const fourth = fourth_found.index;

  // Wind the base so the fourth point is behind it, then the three sides from the base's edges.
  const [p, q, r] = height_above_face(points, base, points[fourth]) > 0 ? [first, third, second] : [first, second, third];
  let faces: HullFace[] = [hull_face(points, p, q, r), hull_face(points, q, p, fourth), hull_face(points, r, q, fourth), hull_face(points, p, r, fourth)];

  points.forEach((point, point_index) => {
    if (point_index === p || point_index === q || point_index === r || point_index === fourth) return;
    const is_visible = faces.map((face) => height_above_face(points, face, point) > on_plane_tolerance);
    if (!is_visible.some((visible) => visible)) return;
    // Directed edges of the visible faces; one whose reverse is not among them is on the horizon.
    const visible_edges = new Set<string>();
    faces.forEach((face, k) => {
      if (!is_visible[k]) return;
      visible_edges.add(`${face.a},${face.b}`).add(`${face.b},${face.c}`).add(`${face.c},${face.a}`);
    });
    const new_faces: HullFace[] = [];
    faces.forEach((face, k) => {
      if (!is_visible[k]) return;
      for (const [from, to] of [[face.a, face.b], [face.b, face.c], [face.c, face.a]]) {
        if (!visible_edges.has(`${to},${from}`)) new_faces.push(hull_face(points, from, to, point_index));
      }
    });
    faces = faces.filter((_, k) => !is_visible[k]).concat(new_faces);
  });

  // Only the points the faces use, renumbered.
  const new_index_of_point = new Map<number, number>();
  const positions: V3[] = [];
  const triangle_indices: number[] = [];
  for (const face of faces) {
    for (const index of [face.a, face.b, face.c]) {
      if (!new_index_of_point.has(index)) {
        new_index_of_point.set(index, positions.length);
        positions.push(points[index]);
      }
      triangle_indices.push(new_index_of_point.get(index)!);
    }
  }
  return { positions, triangle_indices };
}
