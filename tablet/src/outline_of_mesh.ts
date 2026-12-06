// The outline of a mesh seen from one side: the closed 2D line around its silhouette, in mm.
// It is the input of the program that turns an outline into few curves (shown on the page
// test-outline-curves). Nothing here knows what the mesh is of: it reads triangles only.
//
// How: the triangles are projected along the view direction (orthographic) and drawn into a
// fine mask, a cell being 1/CELLS_ALONG_LARGER_SIDE of the silhouette's larger size; a cell is
// filled when its centre lies in some projected triangle. Marching squares then follow the
// border between filled and empty cells, from edge midpoint to edge midpoint.
import { V2, V3, symmetric_eigen_decomposition, v3, v3_add, v3_cross, v3_dot, v3_normalize, v3_scale, v3_sub, with_largest_component_positive } from "./math";

// Triangles as the mesh loaders give them: corner positions, three indices per triangle.
// Positions not named by any index are ignored, so a part of a larger mesh can be passed as
// the whole mesh's positions with that part's indices.
export type MeshTriangles = { positions: V3[]; triangle_indices: number[] };

// Where the mesh is seen from: the eye looks along `view_direction`. The picture's x runs
// along `picture_x` and its y along `picture_y` (x × y points back at the eye, so the picture
// is not mirrored); `centre` lands at the picture's origin. All unit length except `centre`,
// which is in the mesh's units.
export type SideView = { view_direction: V3; picture_x: V3; picture_y: V3; centre: V3 };

// The outline: `points_mm` run counterclockwise (x right, y up) round the outer border of the
// silhouette, closed (the last point joins the first, which is not repeated). The points sit
// on the border of the mask, so the outline has a staircase of up to `cell_size_mm`: steps of
// 0, 45 or 90 degrees between neighbouring points, which are 1 cell apart along a straight
// step and about 0.71 cell along a diagonal one. A test for corners must
// measure the turn over a span many cells long, or it finds a corner at every step.
// `left_out_line_count` counts the other closed lines of the silhouette, which are not in
// the outline: the border of each hole (a shape with a hole through it, seen through the
// hole) and of each separate piece.
export type Outline = { points_mm: V2[]; cell_size_mm: number; left_out_line_count: number };

// About 1/1000 of the outline's larger size: the staircase stays far below anything a curve
// should follow, and the mask (1000 by fewer cells) is filled in a few milliseconds.
const CELLS_ALONG_LARGER_SIDE = 1000;

// The positions named by the mesh's triangles, each once.
function used_positions(mesh: MeshTriangles): V3[] {
  const used_indices = [...new Set(mesh.triangle_indices)];
  return used_indices.map((index) => mesh.positions[index]);
}

// The view in which the mesh looks broadest: along the direction in which its vertices spread
// least (the smallest principal axis), the picture's x along the direction in which they
// spread most. Asks nothing about the shape. The signs are fixed by
// with_largest_component_positive, so the same mesh gives the same picture every run; the
// same mesh turned in space can come out seen from the other side (its mirror picture).
export function side_view_where_mesh_is_thinnest(mesh: MeshTriangles): SideView {
  const points = used_positions(mesh);
  let centre = v3(0, 0, 0);
  for (const point of points) centre = v3_add(centre, point);
  centre = v3_scale(centre, 1 / points.length);
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const point of points) {
    const offset = v3_sub(point, centre);
    const components = [offset.x, offset.y, offset.z];
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) covariance[row][column] += components[row] * components[column];
    }
  }
  const eigen = symmetric_eigen_decomposition(covariance);
  const picture_x = with_largest_component_positive(eigen[0].vector);
  const view_direction = with_largest_component_positive(eigen[2].vector);
  // NOTE: y = x × view, so that x × y = -view points from the mesh back at the eye: x right
  // and y up as the eye sees them.
  const picture_y = v3_normalize(v3_cross(picture_x, view_direction));
  return { view_direction, picture_x, picture_y, centre };
}

// Where `position` (mesh units) lands in the picture of `view`, in mm: the projection the
// outline is made with, so whatever is drawn with it lines up with the outline.
export function picture_point_mm(view: SideView, position: V3, millimetres_per_mesh_unit: number): V2 {
  const offset = v3_sub(position, view.centre);
  return { x: v3_dot(offset, view.picture_x) * millimetres_per_mesh_unit, y: v3_dot(offset, view.picture_y) * millimetres_per_mesh_unit };
}

// The outline of `mesh` seen along `view.view_direction` (orthographic). The mesh is in its
// own units; `millimetres_per_mesh_unit` turns them into mm (1 for a mesh in mm). Only the
// outer border is returned: a silhouette with a hole has more closed lines, counted in
// `left_out_line_count` and not followed further here.
export function outline_of_mesh_seen_along(mesh: MeshTriangles, view: SideView, millimetres_per_mesh_unit: number): Outline {
  const projected_mm = mesh.positions.map((position) => picture_point_mm(view, position, millimetres_per_mesh_unit));

  let min_x = Infinity, max_x = -Infinity, min_y = Infinity, max_y = -Infinity;
  for (const index of mesh.triangle_indices) {
    const point = projected_mm[index];
    min_x = Math.min(min_x, point.x);
    max_x = Math.max(max_x, point.x);
    min_y = Math.min(min_y, point.y);
    max_y = Math.max(max_y, point.y);
  }
  const cell_size_mm = Math.max(max_x - min_x, max_y - min_y) / CELLS_ALONG_LARGER_SIDE;

  // Sample (column, row) is the centre of a mask cell, at
  // (min_x + (column - 0.5) * cell, min_y + (row - 0.5) * cell). Column 0, row 0 and the last
  // column and row lie outside the silhouette, so every border line closes inside the mask.
  const columns = Math.ceil((max_x - min_x) / cell_size_mm) + 2;
  const rows = Math.ceil((max_y - min_y) / cell_size_mm) + 2;
  const is_filled = new Uint8Array(columns * rows);
  const sample_x = (column: number): number => min_x + (column - 0.5) * cell_size_mm;
  const sample_y = (row: number): number => min_y + (row - 0.5) * cell_size_mm;

  for (let corner = 0; corner < mesh.triangle_indices.length; corner += 3) {
    const a = projected_mm[mesh.triangle_indices[corner]];
    const b = projected_mm[mesh.triangle_indices[corner + 1]];
    const c = projected_mm[mesh.triangle_indices[corner + 2]];
    const twice_area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    // A triangle seen edge-on covers no area; the triangles beside it cover its line.
    if (twice_area === 0) continue;
    // Triangles facing away project clockwise: the sign makes the inside test the same for both.
    const winding = Math.sign(twice_area);
    const first_column = Math.max(0, Math.ceil((Math.min(a.x, b.x, c.x) - min_x) / cell_size_mm + 0.5));
    const last_column = Math.min(columns - 1, Math.floor((Math.max(a.x, b.x, c.x) - min_x) / cell_size_mm + 0.5));
    const first_row = Math.max(0, Math.ceil((Math.min(a.y, b.y, c.y) - min_y) / cell_size_mm + 0.5));
    const last_row = Math.min(rows - 1, Math.floor((Math.max(a.y, b.y, c.y) - min_y) / cell_size_mm + 0.5));
    for (let row = first_row; row <= last_row; row++) {
      const y = sample_y(row);
      for (let column = first_column; column <= last_column; column++) {
        const x = sample_x(column);
        // Inclusive (>= 0), so a centre on the edge two triangles share is filled by both.
        const side_of_ab = winding * ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
        const side_of_bc = winding * ((c.x - b.x) * (y - b.y) - (c.y - b.y) * (x - b.x));
        const side_of_ca = winding * ((a.x - c.x) * (y - c.y) - (a.y - c.y) * (x - c.x));
        if (side_of_ab >= 0 && side_of_bc >= 0 && side_of_ca >= 0) is_filled[row * columns + column] = 1;
      }
    }
  }

  // Marching squares. A border point sits at the midpoint of a mask edge between a filled and
  // an empty sample: edge id 2 * sample for the edge to the next column, 2 * sample + 1 for
  // the edge to the next row. Each square (four samples, gone round counterclockwise) gives
  // a step from each edge where the walk leaves the filled samples to the next edge where it
  // enters them again, which keeps the filled side on the left: outer borders run
  // counterclockwise, holes clockwise. Where two filled samples touch only diagonally, the
  // step cuts off the empty corner, so the two are joined and no line crosses itself.
  const next_edge_id = new Int32Array(2 * columns * rows).fill(-1);
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const sample = row * columns + column;
      const square_samples = [sample, sample + 1, sample + columns + 1, sample + columns];
      // The edge from square_samples[k] to square_samples[k + 1].
      const square_edge_ids = [2 * sample, 2 * (sample + 1) + 1, 2 * (sample + columns), 2 * sample + 1];
      for (let k = 0; k < 4; k++) {
        const is_leaving = is_filled[square_samples[k]] === 1 && is_filled[square_samples[(k + 1) % 4]] === 0;
        if (!is_leaving) continue;
        for (let step = 1; step < 4; step++) {
          const later = (k + step) % 4;
          const is_entering = is_filled[square_samples[later]] === 0 && is_filled[square_samples[(later + 1) % 4]] === 1;
          if (is_entering) {
            next_edge_id[square_edge_ids[k]] = square_edge_ids[later];
            break;
          }
        }
      }
    }
  }

  const edge_midpoint_mm = (edge_id: number): V2 => {
    const sample = edge_id >> 1;
    const column = sample % columns;
    const row = (sample - column) / columns;
    const is_edge_to_next_column = (edge_id & 1) === 0;
    if (is_edge_to_next_column) return { x: sample_x(column + 0.5), y: sample_y(row) };
    return { x: sample_x(column), y: sample_y(row + 0.5) };
  };

  // Every closed border line; the outline is the one enclosing the largest area.
  const is_visited = new Uint8Array(next_edge_id.length);
  let outline_points: V2[] = [];
  let outline_area = -Infinity;
  let line_count = 0;
  for (let start = 0; start < next_edge_id.length; start++) {
    if (next_edge_id[start] === -1 || is_visited[start] === 1) continue;
    const line_points: V2[] = [];
    let edge_id = start;
    while (is_visited[edge_id] === 0) {
      is_visited[edge_id] = 1;
      line_points.push(edge_midpoint_mm(edge_id));
      edge_id = next_edge_id[edge_id];
    }
    line_count++;
    const area = signed_area_of_closed_line(line_points);
    if (area > outline_area) {
      outline_area = area;
      outline_points = line_points;
    }
  }
  return { points_mm: outline_points, cell_size_mm, left_out_line_count: line_count - 1 };
}

// Shoelace formula: positive for a line running counterclockwise (x right, y up).
export function signed_area_of_closed_line(points: V2[]): number {
  let twice_area = 0;
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const next = points[(i + 1) % points.length];
    twice_area += point.x * next.y - next.x * point.y;
  }
  return twice_area / 2;
}
