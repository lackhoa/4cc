// The first block on a mesh (plan-first-block-on-a-mesh, in ~/notes/tasks/autodraw_draw_as_data/):
// one block of 6 patches laid on a mesh. Shown on the page test-first-block-on-mesh. Nothing
// here knows what the mesh is of: it reads triangles only.
//
// Step 1 (this file so far): the start box, the box round the mesh along the mesh's own three
// directions (plan Q1, option A). Its corners are where the block's 8 block corners start; the
// later steps move them onto the mesh.
import { V3, v3_add, v3_dot, v3_scale, v3_sub } from "./math";
import { MeshTriangles, side_view_where_mesh_is_thinnest } from "./outline_of_mesh";

// The box round the mesh along its own three directions, in the mesh's units.
//
// - `own_directions`: unit length, the one the points spread most along first, then the two
//   across (spread most, then least). Square to each other.
//   NOTE: left-handed, [0] × [1] = -[2] (they come from a SideView, where picture_y =
//   picture_x × view_direction). Whatever decides which way a patch faces must allow for it.
// - `half_sizes`: half the box's side along each own direction, in the same order.
// - `start_box_corners`: the 8 corners of the box. Corner i is centre +- half_sizes along each
//   direction: bit 0 of i set = + along own_directions[0] (the long one), bit 1 along [1],
//   bit 2 along [2]. The same numbering as the plan's figure, so steps 2 to 5 can follow it.
// - `start_box_edges`: the 12 edges as pairs of corner numbers, from a corner whose bit `axis`
//   is 0 to the one where it is 1; `axis` says which own direction the edge runs along.
export type StartBox = {
  centre: V3;
  own_directions: V3[];
  half_sizes: number[];
  start_box_corners: V3[];
  start_box_edges: { from: number; to: number; axis: number }[];
};

// The positions named by the mesh's triangles, each once. The loaders pass a part of a larger
// mesh as the whole mesh's positions with that part's indices (MeshTriangles), so the
// positions alone would be the whole skeleton.
function used_positions_of_mesh(mesh: MeshTriangles): V3[] {
  return [...new Set(mesh.triangle_indices)].map((index) => mesh.positions[index]);
}

// The start box of `mesh` (plan Q1, A).
//
// The own directions are the principal directions of the mesh's points (eigenvectors of their
// covariance), taken from side_view_where_mesh_is_thinnest, which already computes them for the
// 2D page: its picture_x is the direction of most spread, its view_direction the one of least,
// and its picture_y (x × view) the one between. Same as the plan's figure: every vertex weighs
// the same, whatever the size of its triangles.
//
// - Why the box along these directions and not along x, y, z: it then fits the shape however
//   the shape lies in space, and asks nothing about what the shape is.
// - Weakness (from side_view_where_mesh_is_thinnest): when two spreads are about equal, the two
//   directions are not well defined, so a small change to the mesh can turn the box about the
//   third.
export function start_box_of_mesh(mesh: MeshTriangles): StartBox {
  const thinnest_view = side_view_where_mesh_is_thinnest(mesh);
  const own_directions = [thinnest_view.picture_x, thinnest_view.picture_y, thinnest_view.view_direction];
  const mean_of_points = thinnest_view.centre;

  // Lowest and highest along each own direction, measured from the mean of the points.
  const lowest = [Infinity, Infinity, Infinity];
  const highest = [-Infinity, -Infinity, -Infinity];
  for (const position of used_positions_of_mesh(mesh)) {
    const offset = v3_sub(position, mean_of_points);
    own_directions.forEach((direction, axis) => {
      const along = v3_dot(offset, direction);
      lowest[axis] = Math.min(lowest[axis], along);
      highest[axis] = Math.max(highest[axis], along);
    });
  }
  // The box's centre is the middle of the extents, not the mean of the points (a shape with
  // more points at one end has its mean off the middle).
  let centre = mean_of_points;
  own_directions.forEach((direction, axis) => {
    centre = v3_add(centre, v3_scale(direction, (lowest[axis] + highest[axis]) / 2));
  });
  const half_sizes = own_directions.map((_, axis) => (highest[axis] - lowest[axis]) / 2);

  const start_box_corners: V3[] = [];
  for (let start_box_corner_number = 0; start_box_corner_number < 8; start_box_corner_number++) {
    let start_box_corner = centre;
    own_directions.forEach((direction, axis) => {
      const sign = start_box_corner_number & (1 << axis) ? 1 : -1;
      start_box_corner = v3_add(start_box_corner, v3_scale(direction, sign * half_sizes[axis]));
    });
    start_box_corners.push(start_box_corner);
  }
  const start_box_edges: StartBox["start_box_edges"] = [];
  for (let from = 0; from < 8; from++) {
    for (let axis = 0; axis < 3; axis++) {
      if (from & (1 << axis)) continue;
      start_box_edges.push({ from, to: from | (1 << axis), axis });
    }
  }
  return { centre, own_directions, half_sizes, start_box_corners, start_box_edges };
}

// Half the box's space diagonal: no point of the box is further than this from its centre.
export function start_box_half_diagonal(start_box: StartBox): number {
  return Math.hypot(...start_box.half_sizes);
}
