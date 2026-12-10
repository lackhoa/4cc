// Which triangles of a reference mesh face inward, so the difference shading
// (plan-difference-shading.md step 2) can turn them round before it reads a sign from them.
//
// The head-scan meshes (head skin, skull, mandible, upper teeth) have one side's pieces
// wound inside-out: each region of the head skin, for one, is a closed 3 mm slab, and on one
// side its signed volume is negative (the side's copy was mirrored without turning its
// triangles round). Lit from both sides the drawing does not show it; a sign does.
//
// The mesh is cut into pieces: triangles joined across edges that exactly two triangles
// share, walked the opposite way by each (so a piece is wound the same way throughout).
// A closed piece (no edge of it used by only one of its triangles) with a positive signed
// volume faces out and is kept: the common case, every bone of the body skeleton. Any other
// piece is turned round when most of a few of its triangles, seen from just in front along
// their normal, are inside the mesh: a ray from there crosses the mesh an odd number of
// times, a count that does not hang on how any triangle is wound. That covers
// - a closed piece wound inside-out (negative volume, the head skin's slabs on one side);
// - a closed piece that is a hollow in the solid, rightly with negative volume, and kept: the
//   skull's tooth sockets, whose front is the empty socket (kept only when at most 1 sample
//   in 5 reads inside, see inward_facing_triangles);
// - an open piece (with a hole, or meeting another piece at an edge of three or more
//   triangles), which has no volume to go by.
// The ray count is fooled where a ray leaves through a hole or runs along a seam between
// two pieces (on the head skin about 1 sample in 5): hence the vote.
//
// Corners at exactly the same coordinates are one vertex (vertex_of_corner).

// For each triangle: true when it faces inward and is to be turned round.
export function inward_facing_triangles(corners: Float64Array, vertex_of_corner: Int32Array, triangle_count: number): boolean[] {
  const piece_of_triangle = pieces_of_triangles(vertex_of_corner, triangle_count);
  const triangles_of_piece = new Map<number, number[]>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const piece = piece_of_triangle.piece[triangle];
    let triangles = triangles_of_piece.get(piece);
    if (triangles === undefined) {
      triangles = [];
      triangles_of_piece.set(piece, triangles);
    }
    triangles.push(triangle);
  }
  const is_inward = new Array<boolean>(triangle_count).fill(false);
  for (const [piece, triangles] of triangles_of_piece) {
    const is_closed = piece_of_triangle.closed_pieces.has(piece);
    const is_closed_and_outward = is_closed && signed_volume_of_triangles(corners, triangles) > 0;
    if (is_closed_and_outward) continue;
    const inside_share = share_of_samples_inside(corners, triangles, triangle_count);
    // NOTE: a closed piece with negative volume is far more often an inside-out slab than a
    // hollow, and the ray vote is fooled about 1 time in 5, so it is kept only on a clear
    // "the front is empty" (the skull's tooth sockets read 0 or 1 in 10 inside; inside-out
    // head skin slabs read 3 or 4 in 10). An open piece goes by the majority.
    let is_turned: boolean;
    if (is_closed) is_turned = inside_share > 0.2;
    else is_turned = inside_share > 0.5;
    if (!is_turned) continue;
    for (const triangle of triangles) is_inward[triangle] = true;
  }
  return is_inward;
}

export type TrianglePieces = { piece: Int32Array; closed_pieces: Set<number> };

export function pieces_of_triangles(vertex_of_corner: Int32Array, triangle_count: number): TrianglePieces {
  let vertex_count = 0;
  for (const vertex of vertex_of_corner) vertex_count = Math.max(vertex_count, vertex + 1);
  // The triangles that use each undirected edge, and which way each walks it.
  type EdgeUse = { triangle: number; is_lower_vertex_first: boolean };
  const uses_of_edge = new Map<number, EdgeUse[]>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    for (let corner = 0; corner < 3; corner++) {
      const from = vertex_of_corner[triangle * 3 + corner];
      const to = vertex_of_corner[triangle * 3 + (corner + 1) % 3];
      if (from === to) continue;
      const key = Math.min(from, to) * vertex_count + Math.max(from, to);
      let uses = uses_of_edge.get(key);
      if (uses === undefined) {
        uses = [];
        uses_of_edge.set(key, uses);
      }
      uses.push({ triangle, is_lower_vertex_first: from < to });
    }
  }
  const parent = new Int32Array(triangle_count);
  for (let triangle = 0; triangle < triangle_count; triangle++) parent[triangle] = triangle;
  const root_of = (triangle: number): number => {
    let root = triangle;
    while (parent[root] !== root) root = parent[root];
    while (parent[triangle] !== root) {
      const next = parent[triangle];
      parent[triangle] = root;
      triangle = next;
    }
    return root;
  };
  for (const uses of uses_of_edge.values()) {
    if (uses.length !== 2) continue;
    if (uses[0].is_lower_vertex_first === uses[1].is_lower_vertex_first) continue; // wound against each other
    parent[root_of(uses[0].triangle)] = root_of(uses[1].triangle);
  }
  const piece = new Int32Array(triangle_count);
  for (let triangle = 0; triangle < triangle_count; triangle++) piece[triangle] = root_of(triangle);
  // A piece is open when one of its edges has no other triangle of the same piece.
  const open_pieces = new Set<number>();
  for (const uses of uses_of_edge.values()) {
    for (const use of uses) {
      const has_partner_in_piece = uses.some((other) => other.triangle !== use.triangle && piece[other.triangle] === piece[use.triangle]);
      if (!has_partner_in_piece) open_pieces.add(piece[use.triangle]);
    }
  }
  const closed_pieces = new Set<number>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    if (!open_pieces.has(piece[triangle])) closed_pieces.add(piece[triangle]);
  }
  return { piece, closed_pieces };
}

// About the piece's own corner mean, so the number does not depend on where the origin is
// (it does not for a closed piece, but the sum is better conditioned).
function signed_volume_of_triangles(corners: Float64Array, triangles: number[]): number {
  let center_x = 0, center_y = 0, center_z = 0;
  for (const triangle of triangles) {
    center_x += corners[triangle * 9];
    center_y += corners[triangle * 9 + 1];
    center_z += corners[triangle * 9 + 2];
  }
  center_x /= triangles.length;
  center_y /= triangles.length;
  center_z /= triangles.length;
  let volume = 0;
  for (const triangle of triangles) {
    const at = triangle * 9;
    const a_x = corners[at] - center_x, a_y = corners[at + 1] - center_y, a_z = corners[at + 2] - center_z;
    const b_x = corners[at + 3] - center_x, b_y = corners[at + 4] - center_y, b_z = corners[at + 5] - center_z;
    const c_x = corners[at + 6] - center_x, c_y = corners[at + 7] - center_y, c_z = corners[at + 8] - center_z;
    volume += a_x * (b_y * c_z - b_z * c_y) - a_y * (b_x * c_z - b_z * c_x) + a_z * (b_x * c_y - b_y * c_x);
  }
  return volume / 6;
}

// Up to PIECE_SAMPLES triangles spread over the piece vote: is the point just in front of the
// triangle inside the mesh? Three rays along the normal, each tipped a little off it so it
// does not run along an edge, count their crossings with every triangle of the mesh; two
// odd counts of three say inside. Gives the share of the samples that are inside.
function share_of_samples_inside(corners: Float64Array, triangles: number[], triangle_count: number): number {
  const PIECE_SAMPLES = 9;
  const tips = [[0.0123, 0.0071, -0.0097], [-0.031, 0.022, 0.017], [0.019, -0.027, 0.029]];
  const step = Math.max(1, Math.floor(triangles.length / PIECE_SAMPLES));
  let inside_votes = 0;
  let votes = 0;
  for (let at = 0; at < triangles.length && votes < PIECE_SAMPLES; at += step) {
    const triangle = triangles[at];
    const normal = unit_normal_of(corners, triangle);
    if (normal === null) continue;
    const corner_at = triangle * 9;
    // Just in front of the triangle: a small part of its own size.
    const size = Math.sqrt((corners[corner_at + 3] - corners[corner_at]) ** 2 + (corners[corner_at + 4] - corners[corner_at + 1]) ** 2 + (corners[corner_at + 5] - corners[corner_at + 2]) ** 2);
    const offset = size * 0.01;
    const origin_x = (corners[corner_at] + corners[corner_at + 3] + corners[corner_at + 6]) / 3 + normal[0] * offset;
    const origin_y = (corners[corner_at + 1] + corners[corner_at + 4] + corners[corner_at + 7]) / 3 + normal[1] * offset;
    const origin_z = (corners[corner_at + 2] + corners[corner_at + 5] + corners[corner_at + 8]) / 3 + normal[2] * offset;
    let odd_rays = 0;
    for (const tip of tips) {
      const crossings = ray_crossings(corners, triangle_count, origin_x, origin_y, origin_z, normal[0] + tip[0], normal[1] + tip[1], normal[2] + tip[2]);
      if (crossings % 2 === 1) odd_rays++;
    }
    votes++;
    if (odd_rays >= 2) inside_votes++;
  }
  if (votes === 0) return 0;
  return inside_votes / votes;
}

function unit_normal_of(corners: Float64Array, triangle: number): [number, number, number] | null {
  const at = triangle * 9;
  const ab_x = corners[at + 3] - corners[at], ab_y = corners[at + 4] - corners[at + 1], ab_z = corners[at + 5] - corners[at + 2];
  const ac_x = corners[at + 6] - corners[at], ac_y = corners[at + 7] - corners[at + 1], ac_z = corners[at + 8] - corners[at + 2];
  const normal_x = ab_y * ac_z - ab_z * ac_y;
  const normal_y = ab_z * ac_x - ab_x * ac_z;
  const normal_z = ab_x * ac_y - ab_y * ac_x;
  const length = Math.sqrt(normal_x * normal_x + normal_y * normal_y + normal_z * normal_z);
  if (length < 1e-300) return null;
  return [normal_x / length, normal_y / length, normal_z / length];
}

// How many triangles the ray from the origin along the direction passes through
// (Moller and Trumbore), at a distance greater than zero.
export function ray_crossings(corners: Float64Array, triangle_count: number, origin_x: number, origin_y: number, origin_z: number, direction_x: number, direction_y: number, direction_z: number): number {
  let crossings = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const at = triangle * 9;
    const edge1_x = corners[at + 3] - corners[at], edge1_y = corners[at + 4] - corners[at + 1], edge1_z = corners[at + 5] - corners[at + 2];
    const edge2_x = corners[at + 6] - corners[at], edge2_y = corners[at + 7] - corners[at + 1], edge2_z = corners[at + 8] - corners[at + 2];
    const p_x = direction_y * edge2_z - direction_z * edge2_y;
    const p_y = direction_z * edge2_x - direction_x * edge2_z;
    const p_z = direction_x * edge2_y - direction_y * edge2_x;
    const determinant = edge1_x * p_x + edge1_y * p_y + edge1_z * p_z;
    if (Math.abs(determinant) < 1e-300) continue;
    const inverse = 1 / determinant;
    const t_x = origin_x - corners[at], t_y = origin_y - corners[at + 1], t_z = origin_z - corners[at + 2];
    const u = (t_x * p_x + t_y * p_y + t_z * p_z) * inverse;
    if (u < 0 || u > 1) continue;
    const q_x = t_y * edge1_z - t_z * edge1_y;
    const q_y = t_z * edge1_x - t_x * edge1_z;
    const q_z = t_x * edge1_y - t_y * edge1_x;
    const v = (direction_x * q_x + direction_y * q_y + direction_z * q_z) * inverse;
    if (v < 0 || u + v > 1) continue;
    const distance = (edge2_x * q_x + edge2_y * q_y + edge2_z * q_z) * inverse;
    if (distance > 0) crossings++;
  }
  return crossings;
}
