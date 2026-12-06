// The outline of a mesh seen from one side: the closed 2D line around its silhouette, in mm.
// It is the input of the program that turns an outline into few curves (shown on the page
// test-outline-curves). Nothing here knows what the mesh is of: it reads triangles only.
//
// How: the triangles are projected along the view direction (orthographic) and drawn into a
// fine mask, a cell being 1/CELLS_ALONG_LARGER_SIDE of the silhouette's larger size; a cell is
// filled when its centre lies in some projected triangle. Marching squares then follow the
// border between filled and empty cells, from edge midpoint to edge midpoint.
import { V2, V3, symmetric_eigen_decomposition, v3, v3_add, v3_cross, v3_dot, v3_normalize, v3_rotate_about_axis, v3_scale, v3_sub, with_largest_component_positive } from "./math";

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
// `hole_lines_mm` are the borders of the holes (a shape with a hole through it, seen through
// the hole), each closed the same way and with the same staircase, running clockwise (the
// filled side on the left). `left_out_line_count` counts the other closed lines of the
// silhouette, which are in neither: the border of each separate piece (and of its holes), and
// holes too short for the corner test (SHORTEST_KEPT_LINE_CELLS).
export type Outline = { points_mm: V2[]; hole_lines_mm: V2[][]; cell_size_mm: number; left_out_line_count: number };

// TOUR mesh-outline-to-curves/grid-of-cells
// About 1/1000 of the outline's larger size: the staircase stays far below anything a curve
// should follow, and the mask (1000 by fewer cells) is filled in a few milliseconds.
//
// - Chosen by Claude, not tested on its own.
// - The size is taken over all triangles, separate pieces included, not over the outer line
//   alone.
// - A cell is filled when its centre lies in some triangle. Why: it is the simplest test and
//   neighbouring triangles leave no gap.
// - Weakness: a part thinner than one cell can drop out, or break into separate pieces.
// - Weakness: the outline is a staircase of one cell. Everything after this that measures a
//   direction must look over many cells (the 1 % span), or it sees a corner at every step.
// - The marching squares that follow the border hold no chosen number.
const CELLS_ALONG_LARGER_SIDE = 1000;
// The shortest hole kept, as its length in mask cells. The corner test of curves_for_outline.ts
// measures the line's direction over 1 % of the line's own length, so on a short line that span
// is only a few cells and the staircase alone tilts it: a chord over s cells is off by up to
// atan(1 / s), the turn between two such chords by twice that, which stays under the corner
// angle (35 degrees) only from s = 3.2 cells. A span of at least 4 cells needs a line of at
// least 400 cells. Shorter lines would be all staircase corners, so they are left out (and
// counted); which holes are too small to matter for the curves is the curve side's question.
// TOUR mesh-outline-to-curves/kept-lines
// The shortest hole kept, as its length in mask cells. The corner test of curves_for_outline.ts
// measures the line's direction over 1 % of the line's own length, so on a short line that span
// is only a few cells and the staircase alone tilts it: a chord over s cells is off by up to
// atan(1 / s), the turn between two such chords by twice that, which stays under the corner
// angle (35 degrees) only from s = 3.2 cells. A span of at least 4 cells needs a line of at
// least 400 cells. Shorter lines would be all staircase corners, so they are left out (and
// counted); which holes are too small to matter for the curves is the curve side's question.
// On the four test meshes of the page test-outline-curves (2026-12-06) this leaves out one
// 4-point speck and keeps the one real hole, 502 cells long.
//
// - Chosen by Claude, not tested on its own. 4 cells is a round number just above 3.2.
// - Weakness: it hangs on the 1 % span and the 35°. If either changes, this number should too.
const SHORTEST_KEPT_LINE_CELLS = 400;

// The positions named by the mesh's triangles, each once.
function used_positions(mesh: MeshTriangles): V3[] {
  const used_indices = [...new Set(mesh.triangle_indices)];
  return used_indices.map((index) => mesh.positions[index]);
}

// TOUR mesh-outline-to-curves/side-shown-first
// The view in which the mesh looks broadest: along the direction in which its vertices spread
// least (the smallest principal axis), the picture's x along the direction in which they
// spread most. Asks nothing about the shape. The signs are fixed by
// with_largest_component_positive, so the same mesh gives the same picture every run; the
// same mesh turned in space can come out seen from the other side (its mirror picture).
//
// - Chosen by Claude, not tested on its own.
// - Why: a flat bone (scapula, pelvis) shows the most of itself from this side.
// - Weakness: it weighs vertices, not surface. A part with many small triangles pulls the
//   view towards itself.
// - Weakness: a shape about as thick one way as the other (the phalanx) has no clear
//   thinnest direction, so a small change to the mesh can change the side.
// - Since step 7 the page can turn the mesh, so this is only the side shown first.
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

// `view` with the mesh turned about its centre: by `across_radians` about the picture's y (up)
// axis, then by `up_down_radians` about the picture's x axis, both as the eye sees them; positive
// moves the mesh's near side right and down, so a drag right and down on the picture turns
// the mesh that way. Done by turning the eye the other way: the axes turn, the mesh stays.
// Each turn is about the current picture's own axes (a trackball, not a turntable with a fixed
// up), so a turn feels the same from any side and no direction is a dead end.
export function side_view_turned(view: SideView, across_radians: number, up_down_radians: number): SideView {
  const turn = (direction: V3, axis: V3, radians: number): V3 => v3_rotate_about_axis(direction, axis, -radians);
  // About picture y: x and the view direction turn, y stays.
  const across_x = turn(view.picture_x, view.picture_y, across_radians);
  const across_view = turn(view.view_direction, view.picture_y, across_radians);
  // About the new picture x: y and the view direction turn, x stays.
  const picture_y = turn(view.picture_y, across_x, up_down_radians);
  const view_direction = v3_normalize(turn(across_view, across_x, up_down_radians));
  // Made square again from the turned axes, so rounding does not add up over a long drag; the
  // same handedness as side_view_where_mesh_is_thinnest (y = x × view, so x = view × y).
  const picture_x = v3_normalize(v3_cross(view_direction, picture_y));
  return { view_direction, picture_x, picture_y: v3_normalize(v3_cross(picture_x, view_direction)), centre: view.centre };
}

// Where `position` (mesh units) lands in the picture of `view`, in mm: the projection the
// outline is made with, so whatever is drawn with it lines up with the outline.
export function picture_point_mm(view: SideView, position: V3, millimetres_per_mesh_unit: number): V2 {
  const offset = v3_sub(position, view.centre);
  return { x: v3_dot(offset, view.picture_x) * millimetres_per_mesh_unit, y: v3_dot(offset, view.picture_y) * millimetres_per_mesh_unit };
}

// The outline of `mesh` seen along `view.view_direction` (orthographic). The mesh is in its
// own units; `millimetres_per_mesh_unit` turns them into mm (1 for a mesh in mm). The outer
// border and the border of each hole are returned; separate pieces are only counted.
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
  // TOUR mesh-outline-to-curves/grid-of-cells
  const cell_size_mm = Math.max(max_x - min_x, max_y - min_y) / CELLS_ALONG_LARGER_SIDE;

  // Sample (column, row) is the centre of a mask cell, at
  // (min_x + (column - 0.5) * cell, min_y + (row - 0.5) * cell). Column 0, row 0 and the last
  // column and row lie outside the silhouette, so every border line closes inside the mask.
  const columns = Math.ceil((max_x - min_x) / cell_size_mm) + 2;
  const rows = Math.ceil((max_y - min_y) / cell_size_mm) + 2;
  const is_filled = new Uint8Array(columns * rows);
  const sample_x = (column: number): number => min_x + (column - 0.5) * cell_size_mm;
  const sample_y = (row: number): number => min_y + (row - 0.5) * cell_size_mm;

  // TOUR mesh-outline-to-curves/grid-of-cells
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
  const lines: { points: V2[]; area: number }[] = [];
  for (let start = 0; start < next_edge_id.length; start++) {
    if (next_edge_id[start] === -1 || is_visited[start] === 1) continue;
    const line_points: V2[] = [];
    let edge_id = start;
    while (is_visited[edge_id] === 0) {
      is_visited[edge_id] = 1;
      line_points.push(edge_midpoint_mm(edge_id));
      edge_id = next_edge_id[edge_id];
    }
    lines.push({ points: line_points, area: signed_area_of_closed_line(line_points) });
  }
  let outline_position = 0;
  // TOUR mesh-outline-to-curves/kept-lines
  // The outline is the closed line with the largest area. Chosen by Claude: the outer border
  // of the main piece encloses the most.
  lines.forEach((line, position) => {
    if (line.area > lines[outline_position].area) outline_position = position;
  });
  const outline_points = lines.length === 0 ? [] : lines[outline_position].points;
  // The holes of the outline: lines running clockwise (negative area) with a point inside the
  // outer line. A clockwise line outside it is the hole of a separate piece, left out with
  // that piece. Lines too short for the corner test are left out too (SHORTEST_KEPT_LINE_CELLS).
  const shortest_kept_mm = SHORTEST_KEPT_LINE_CELLS * cell_size_mm;
  const hole_lines_mm: V2[][] = [];
  // TOUR mesh-outline-to-curves/kept-lines
  // A hole is a clockwise line with a point inside the outline, at least 400 cells long.
  // Separate pieces, and their holes, get no curves at all: they are only counted ("left out"
  // on the page). Chosen by Claude, not tested on its own.
  //
  // - Weakness: from some sides a real part of the shape comes out as a separate piece (the
  //   mandible shows 1 to 10 lines left out at some angles) and gets no curves.
  lines.forEach((line, position) => {
    if (position === outline_position || line.area >= 0) return;
    if (!is_point_inside_closed_line(line.points[0], outline_points)) return;
    if (length_of_closed_line(line.points) < shortest_kept_mm) return;
    hole_lines_mm.push(line.points);
  });
  return { points_mm: outline_points, hole_lines_mm, cell_size_mm, left_out_line_count: Math.max(0, lines.length - 1 - hole_lines_mm.length) };
}

function length_of_closed_line(points: V2[]): number {
  let length = 0;
  for (let i = 0; i < points.length; i++) {
    const next = points[(i + 1) % points.length];
    length += Math.hypot(next.x - points[i].x, next.y - points[i].y);
  }
  return length;
}

// Even-odd rule: a ray from `point` towards +x crosses the line an odd number of times when the
// point is inside. Border points sit on mask edge midpoints, so a hole's point is never on the
// outer line itself.
function is_point_inside_closed_line(point: V2, line: V2[]): boolean {
  let is_inside = false;
  for (let i = 0, previous = line.length - 1; i < line.length; previous = i++) {
    const a = line[i], b = line[previous];
    if (a.y > point.y !== b.y > point.y && point.x < a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y)) is_inside = !is_inside;
  }
  return is_inside;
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
