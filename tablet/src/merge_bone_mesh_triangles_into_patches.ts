// Merges a bone mesh's triangles into patch-sized regions. A mesh is already patches, one per
// triangle: neighbouring regions are merged, flattest pair first, as long as each region stays
// a disc with 2 to 4 corners whose patch fill (the real one, patch.ts patch_surface_grid)
// stays within `limit_mm` of every vertex and centroid of the region's own mesh triangles.
// Rule options add more refusals: the distance checked both ways, sharp lines kept as
// borders, and two shape rules on the region's border (A: straight sides, D: no inward bend).
//
// Works in the browser and in Node: the caller passes the parsed OBJ (welded_bone_mesh) and
// gets a plain, structured-clonable result (it crosses a Web Worker's postMessage). The fill
// shown is the fill of the region's zigzag border of mesh edges, smoothed a little; it is not
// a fill of curve-fitted borders.
//
// Every final pair of neighbouring regions carries the rule that refused their merge in the
// last pass (merged_region_refusal_reason): run_merging repeats passes over every pair until a
// pass merges nothing, so that pass tested every final pair.
import { Layer, SKULL_BONE_ID, StrokeId, VertexId, add_patch, add_stroke, add_vertex, empty_document } from "./document";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_scale, v3_sub } from "./math";
import { SurfaceGrid, patch_surface_grid } from "./patch";
import { RawObjMesh } from "./reference";

// The mesh is in mm; the document the fill is built in is in world units (meters).
const WORLD_PER_MM = 0.001;
// The layer the throwaway fill documents put their strokes on; it changes nothing in the fill.
const FILL_LAYER: Layer = "leg";
// Border smoothing: Laplacian steps on each junction-to-junction chain, junctions held.
const SMOOTHING_ITERATIONS = 2;
const SMOOTHING_WEIGHT = 0.5;
// How far along the smoothed loop (in loop vertices) the turn at a junction looks each way.
const TURN_LOOK_STEPS = 2;
const MAXIMUM_CORNER_COUNT = 4;
const MINIMUM_CORNER_COUNT = 2;
// Laplacian steps of the shape-only smoothing (corners held), for rules A and D.
const SHAPE_SMOOTHING_ITERATIONS = 8;
const SHAPE_SMOOTHING_WEIGHT = 0.5;
// How many merges pass between two progress lines in the log.
const MERGES_PER_PROGRESS_LOG = 200;

function length_of(vector: V3): number {
  return Math.sqrt(v3_dot(vector, vector));
}

// ---- mesh ----------------------------------------------------------------------------------

// The bone's mesh in mm with vertices welded by exact position.
export type WeldedMesh = {
  vertices: V3[];
  triangles: number[][]; // three vertex indices each, in the file's winding
  raw_vertex_count: number; // distinct OBJ vertex indices the bone's triangles use
};

type MeshReport = {
  raw_vertex_count: number;
  welded_vertex_count: number;
  triangle_count: number;
  connected_component_count: number;
  boundary_edge_count: number;
  edges_with_more_than_two_faces_count: number;
  degenerate_triangle_count: number;
  edges_with_inconsistent_winding_count: number;
  euler_characteristic: number;
  is_closed_manifold_surface: boolean;
};

// The triangles of `raw` (the OBJ as stored, mm) whose object name is `bone_name`, with
// vertices welded by exact position. Raises when the bone has no triangles.
export function welded_bone_mesh(raw: RawObjMesh, bone_name: string): WeldedMesh {
  const welded_index_by_key = new Map<string, number>();
  const welded_index_by_raw_index = new Map<number, number>();
  const vertices: V3[] = [];
  const triangles: number[][] = [];
  for (let triangle = 0; triangle < raw.triangle_object_names.length; triangle++) {
    if (raw.triangle_object_names[triangle] !== bone_name) continue;
    const corners: number[] = [];
    for (let corner = 0; corner < 3; corner++) {
      const raw_index = raw.triangle_indices[3 * triangle + corner];
      const position = raw.positions[raw_index];
      const key = `${position.x},${position.y},${position.z}`;
      let welded_index = welded_index_by_key.get(key);
      if (welded_index === undefined) {
        welded_index = vertices.length;
        vertices.push({ x: position.x, y: position.y, z: position.z });
        welded_index_by_key.set(key, welded_index);
      }
      welded_index_by_raw_index.set(raw_index, welded_index);
      corners.push(welded_index);
    }
    triangles.push(corners);
  }
  if (triangles.length === 0) throw new Error(`no triangles named ${bone_name}`);
  return { vertices, triangles, raw_vertex_count: welded_index_by_raw_index.size };
}

function edge_key(vertex_a: number, vertex_b: number): number {
  const low = Math.min(vertex_a, vertex_b);
  const high = Math.max(vertex_a, vertex_b);
  return low * 1_000_000 + high;
}

function report_mesh(mesh: WeldedMesh): MeshReport {
  const faces_by_edge = new Map<number, number[]>();
  const forward_count_by_edge = new Map<number, number>();
  let degenerate_triangle_count = 0;
  mesh.triangles.forEach((corners, triangle) => {
    const a = mesh.vertices[corners[0]];
    const b = mesh.vertices[corners[1]];
    const c = mesh.vertices[corners[2]];
    const normal = v3_cross(v3_sub(b, a), v3_sub(c, a));
    const has_repeated_corner = corners[0] === corners[1] || corners[1] === corners[2] || corners[0] === corners[2];
    const twice_area = length_of(normal);
    if (has_repeated_corner || twice_area < 1e-9) degenerate_triangle_count++;
    for (let corner = 0; corner < 3; corner++) {
      const from = corners[corner];
      const to = corners[(corner + 1) % 3];
      const key = edge_key(from, to);
      if (!faces_by_edge.has(key)) faces_by_edge.set(key, []);
      faces_by_edge.get(key)!.push(triangle);
      // "Forward" = the edge runs from the lower index to the higher in this triangle.
      if (from < to) forward_count_by_edge.set(key, (forward_count_by_edge.get(key) ?? 0) + 1);
    }
  });
  let boundary_edge_count = 0;
  let edges_with_more_than_two_faces_count = 0;
  let edges_with_inconsistent_winding_count = 0;
  for (const [key, faces] of faces_by_edge) {
    if (faces.length === 1) boundary_edge_count++;
    if (faces.length > 2) edges_with_more_than_two_faces_count++;
    // Two faces wound consistently traverse the shared edge in opposite directions.
    if (faces.length === 2 && (forward_count_by_edge.get(key) ?? 0) !== 1) edges_with_inconsistent_winding_count++;
  }
  // Connected components through shared edges (union-find over triangles).
  const parent = mesh.triangles.map((_, index) => index);
  const find_root = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  for (const faces of faces_by_edge.values()) {
    for (let i = 1; i < faces.length; i++) parent[find_root(faces[i])] = find_root(faces[0]);
  }
  const roots = new Set(mesh.triangles.map((_, index) => find_root(index)));
  const used_vertices = new Set(mesh.triangles.flat());
  const euler_characteristic = used_vertices.size - faces_by_edge.size + mesh.triangles.length;
  const is_closed_manifold_surface =
    roots.size === 1 && boundary_edge_count === 0 && edges_with_more_than_two_faces_count === 0 && degenerate_triangle_count === 0 && edges_with_inconsistent_winding_count === 0;
  return {
    raw_vertex_count: mesh.raw_vertex_count,
    welded_vertex_count: mesh.vertices.length,
    triangle_count: mesh.triangles.length,
    connected_component_count: roots.size,
    boundary_edge_count,
    edges_with_more_than_two_faces_count,
    degenerate_triangle_count,
    edges_with_inconsistent_winding_count,
    euler_characteristic,
    is_closed_manifold_surface,
  };
}

// Per-triangle data and the triangle across each edge. Only built for a closed manifold
// surface (every edge has exactly two faces).
type MeshTopology = {
  vertex_triangles: number[][];
  // For triangle t, corner k: the triangle across the edge corners[k] -> corners[k + 1].
  twin_triangle: Int32Array;
  triangle_area: number[];
  triangle_area_weighted_normal: V3[]; // normal * area
  triangle_centroid: V3[];
};

function build_mesh_topology(mesh: WeldedMesh): MeshTopology {
  const vertex_triangles: number[][] = mesh.vertices.map(() => []);
  const faces_by_edge = new Map<number, number[]>();
  const triangle_area: number[] = [];
  const triangle_area_weighted_normal: V3[] = [];
  const triangle_centroid: V3[] = [];
  mesh.triangles.forEach((corners, triangle) => {
    const a = mesh.vertices[corners[0]];
    const b = mesh.vertices[corners[1]];
    const c = mesh.vertices[corners[2]];
    const cross = v3_cross(v3_sub(b, a), v3_sub(c, a));
    triangle_area.push(length_of(cross) / 2);
    triangle_area_weighted_normal.push(v3_scale(cross, 0.5));
    triangle_centroid.push(v3_scale(v3_add(a, v3_add(b, c)), 1 / 3));
    for (let corner = 0; corner < 3; corner++) {
      vertex_triangles[corners[corner]].push(triangle);
      const key = edge_key(corners[corner], corners[(corner + 1) % 3]);
      if (!faces_by_edge.has(key)) faces_by_edge.set(key, []);
      faces_by_edge.get(key)!.push(triangle);
    }
  });
  const twin_triangle = new Int32Array(3 * mesh.triangles.length);
  mesh.triangles.forEach((corners, triangle) => {
    for (let corner = 0; corner < 3; corner++) {
      const faces = faces_by_edge.get(edge_key(corners[corner], corners[(corner + 1) % 3]))!;
      const other = faces[0] === triangle ? faces[1] : faces[0];
      twin_triangle[3 * triangle + corner] = other;
    }
  });
  return { vertex_triangles, twin_triangle, triangle_area, triangle_area_weighted_normal, triangle_centroid };
}

// Every edge with the angle between its two face normals, in degrees.
type EdgeAngle = { vertex_a: number; vertex_b: number; angle_degrees: number };

function edge_angles_of_mesh(mesh: WeldedMesh, topology: MeshTopology): EdgeAngle[] {
  const angles: EdgeAngle[] = [];
  mesh.triangles.forEach((corners, triangle) => {
    for (let corner = 0; corner < 3; corner++) {
      const other = topology.twin_triangle[3 * triangle + corner];
      if (other < triangle) continue; // each edge once
      const normal_a = topology.triangle_area_weighted_normal[triangle];
      const normal_b = topology.triangle_area_weighted_normal[other];
      const cosine = v3_dot(normal_a, normal_b) / (length_of(normal_a) * length_of(normal_b));
      const clamped = Math.max(-1, Math.min(1, cosine));
      const angle_degrees = (Math.acos(clamped) * 180) / Math.PI;
      angles.push({ vertex_a: corners[corner], vertex_b: corners[(corner + 1) % 3], angle_degrees });
    }
  });
  return angles;
}

// ---- sharp lines ---------------------------------------------------------------------------

// Sharp edges grouped into chains, cut at junctions (a vertex with 3+ sharp edges), so each
// chain is a simple path or a closed loop. An end is free when its vertex has exactly one
// sharp edge.
type SharpChain = {
  vertices: number[]; // in order; a closed loop does not repeat its first vertex
  edge_keys: number[];
  is_closed_loop: boolean; // no ends at all (every vertex has two sharp edges)
  free_end_count: number; // 0, 1 or 2
};

function sharp_chains_of_mesh(mesh: WeldedMesh, sharp_edges: EdgeAngle[]): SharpChain[] {
  const sharp_neighbours: number[][] = mesh.vertices.map(() => []);
  for (const edge of sharp_edges) {
    sharp_neighbours[edge.vertex_a].push(edge.vertex_b);
    sharp_neighbours[edge.vertex_b].push(edge.vertex_a);
  }
  const degree = (vertex: number): number => sharp_neighbours[vertex].length;
  const used = new Set<number>();
  const chains: SharpChain[] = [];
  const make_chain = (vertices: number[], is_closed_loop: boolean): void => {
    const edge_keys: number[] = [];
    let step_count = vertices.length - 1;
    if (is_closed_loop) step_count = vertices.length;
    for (let step = 0; step < step_count; step++) {
      const a = vertices[step];
      const b = vertices[(step + 1) % vertices.length];
      edge_keys.push(edge_key(a, b));
    }
    let free_end_count = 0;
    if (!is_closed_loop) {
      if (degree(vertices[0]) === 1) free_end_count++;
      if (degree(vertices[vertices.length - 1]) === 1) free_end_count++;
    }
    chains.push({ vertices, edge_keys, is_closed_loop, free_end_count });
  };
  // Paths: start at every vertex that is not a pass-through (degree 1 or 3+), walk along
  // degree-2 vertices until the next such vertex.
  for (let start = 0; start < mesh.vertices.length; start++) {
    if (degree(start) === 0 || degree(start) === 2) continue;
    for (const first_step of sharp_neighbours[start]) {
      if (used.has(edge_key(start, first_step))) continue;
      const vertices = [start];
      let previous = start;
      let current = first_step;
      used.add(edge_key(previous, current));
      while (true) {
        vertices.push(current);
        if (degree(current) !== 2) break;
        const next = sharp_neighbours[current][0] === previous ? sharp_neighbours[current][1] : sharp_neighbours[current][0];
        if (used.has(edge_key(current, next))) break; // only on a loop back to `start`, which is not degree 2
        used.add(edge_key(current, next));
        previous = current;
        current = next;
      }
      make_chain(vertices, false);
    }
  }
  // What is left is closed loops of degree-2 vertices.
  for (const edge of sharp_edges) {
    const key = edge_key(edge.vertex_a, edge.vertex_b);
    if (used.has(key)) continue;
    const vertices = [edge.vertex_a];
    let previous = edge.vertex_a;
    let current = edge.vertex_b;
    used.add(key);
    while (current !== edge.vertex_a) {
      vertices.push(current);
      const next = sharp_neighbours[current][0] === previous ? sharp_neighbours[current][1] : sharp_neighbours[current][0];
      used.add(edge_key(current, next));
      previous = current;
      current = next;
    }
    make_chain(vertices, true);
  }
  return chains;
}

// ---- rule options --------------------------------------------------------------------------

export type BoneMergeRuleOptions = {
  // Also refuse a merge when a fill grid point is farther than the limit from the joined
  // region's own mesh triangles.
  both_ways: boolean;
  // Never merge two regions whose common border has a sharp edge.
  sharp_forbidden: boolean;
  // With sharp_forbidden: sharp chains with both ends free (a line in the middle of a
  // surface) do not count.
  ignore_mid_surface_sharp: boolean;
  // Dihedral angle above which an edge is sharp.
  sharp_degrees: number;
  // Shape rule A: |net turn| of every side <= side_turn_degrees.
  straight_sides: boolean;
  side_turn_degrees: number;
  // Shape rule D: largest inward stretch of the border <= inward_bend_degrees.
  no_inward_bend: boolean;
  inward_bend_degrees: number;
};

// The rule that refused the merge of two neighbouring regions, in test_merge's order.
export type MergedRegionRefusalReason =
  | "sharp_edge" // their common border has a forbidden sharp edge
  | "not_a_disc" // the joined region would not be a disc with one border loop
  | "too_few_corners" // the joined region would have fewer than 2 corners
  | "no_fill" // patch.ts gives no fill for the joined region's border
  | "side_turn" // shape rule A: a side of the joined region would turn too much
  | "inward_bend" // shape rule D: the joined region's border would bend inward too much
  | "over_limit" // a vertex or centroid of the joined region would be too far from its fill
  | "both_ways" // a fill point of the joined region would be too far from its own mesh
  | "neighbour_fails"; // a third region whose corners the merge changes would break a rule

// ---- regions -------------------------------------------------------------------------------

type Region = {
  id: number;
  triangles: number[];
  is_alive: boolean;
  version: number; // bumped whenever the region or its corners may have changed
  area_weighted_normal_sum: V3;
  area: number;
};

// A merge being tested: `absorbed_region` reads as `kept_region`.
type PendingMerge = { kept_region: number; absorbed_region: number };

export type BoneMergeStatistics = {
  tests: number;
  merges: number;
  rejected_not_a_disc: number;
  rejected_too_few_corners: number;
  rejected_no_fill: number;
  rejected_over_limit: number;
  rejected_neighbour_fails: number;
  milliseconds_in_fill: number;
  milliseconds_in_distance: number;
  // These stay 0 when their rule option is off.
  rejected_sharp_edge: number;
  rejected_both_ways: number;
  rejected_side_turn: number;
  rejected_inward_bend: number;
};

type MergeState = {
  mesh: WeldedMesh;
  topology: MeshTopology;
  limit_mm: number;
  options: BoneMergeRuleOptions;
  // Edge keys of the sharp edges that forbid a merge (empty unless sharp_forbidden).
  forbidden_edge_keys: Set<number>;
  regions: Region[];
  region_of_triangle: Int32Array;
  // Scratch marks for counting distinct vertices without allocating a set.
  vertex_mark: Int32Array;
  mark_counter: number;
  statistics: BoneMergeStatistics;
  // The refusal of every pair tested in the current pass, by pair_key; the last pass's map
  // holds every final pair.
  refusal_reason_by_pair: Map<string, MergedRegionRefusalReason>;
  // performance.now() at the start of the merge, for the log's seconds.
  start_milliseconds: number;
};

function log_step(state_start_milliseconds: number, message: string): void {
  const seconds = (performance.now() - state_start_milliseconds) / 1000;
  console.log(`[merge ${seconds.toFixed(2)} s] ${message}`);
}

function create_merge_state(mesh: WeldedMesh, topology: MeshTopology, limit_mm: number, options: BoneMergeRuleOptions, forbidden_edge_keys: Set<number>, start_milliseconds: number): MergeState {
  const regions: Region[] = mesh.triangles.map((_, triangle) => ({
    id: triangle,
    triangles: [triangle],
    is_alive: true,
    version: 0,
    area_weighted_normal_sum: topology.triangle_area_weighted_normal[triangle],
    area: topology.triangle_area[triangle],
  }));
  const region_of_triangle = new Int32Array(mesh.triangles.length);
  for (let triangle = 0; triangle < mesh.triangles.length; triangle++) region_of_triangle[triangle] = triangle;
  const statistics: BoneMergeStatistics = {
    tests: 0,
    merges: 0,
    rejected_not_a_disc: 0,
    rejected_too_few_corners: 0,
    rejected_no_fill: 0,
    rejected_over_limit: 0,
    rejected_neighbour_fails: 0,
    milliseconds_in_fill: 0,
    milliseconds_in_distance: 0,
    rejected_sharp_edge: 0,
    rejected_both_ways: 0,
    rejected_side_turn: 0,
    rejected_inward_bend: 0,
  };
  return {
    mesh,
    topology,
    limit_mm,
    options,
    forbidden_edge_keys,
    regions,
    region_of_triangle,
    vertex_mark: new Int32Array(mesh.vertices.length),
    mark_counter: 0,
    statistics,
    refusal_reason_by_pair: new Map(),
    start_milliseconds,
  };
}

function region_id_of_triangle(state: MergeState, triangle: number, pending: PendingMerge | null): number {
  const region = state.region_of_triangle[triangle];
  if (pending !== null && region === pending.absorbed_region) return pending.kept_region;
  return region;
}

// How many distinct regions the triangles around `vertex` belong to.
function region_count_at_vertex(state: MergeState, vertex: number, pending: PendingMerge | null): number {
  const seen: number[] = [];
  for (const triangle of state.topology.vertex_triangles[vertex]) {
    const region = region_id_of_triangle(state, triangle, pending);
    if (!seen.includes(region)) seen.push(region);
  }
  return seen.length;
}

function regions_at_vertex(state: MergeState, vertex: number, pending: PendingMerge | null): number[] {
  const seen: number[] = [];
  for (const triangle of state.topology.vertex_triangles[vertex]) {
    const region = region_id_of_triangle(state, triangle, pending);
    if (!seen.includes(region)) seen.push(region);
  }
  return seen;
}

// 0 = every face normal the same; up to 1 for normals cancelling out.
function normal_spread(area_weighted_normal_sum: V3, area: number): number {
  return 1 - length_of(area_weighted_normal_sum) / area;
}

type BoundaryResult = { is_disc: true; loop: number[] } | { is_disc: false; reason: string };

// The region's border as one loop of vertex indices in the mesh's winding, if the region is
// a topological disc: one boundary loop that touches no vertex twice, and V - E + F = 1.
// The region is connected by construction (two connected regions sharing an edge).
function region_boundary_loop(state: MergeState, triangles: number[], region_id: number, pending: PendingMerge | null): BoundaryResult {
  const next_by_vertex = new Map<number, number>();
  let first_vertex = -1;
  for (const triangle of triangles) {
    const corners = state.mesh.triangles[triangle];
    for (let corner = 0; corner < 3; corner++) {
      const twin = state.topology.twin_triangle[3 * triangle + corner];
      if (region_id_of_triangle(state, twin, pending) === region_id) continue;
      const from = corners[corner];
      const to = corners[(corner + 1) % 3];
      if (next_by_vertex.has(from)) return { is_disc: false, reason: "border touches itself at a vertex" };
      next_by_vertex.set(from, to);
      if (first_vertex === -1) first_vertex = from;
    }
  }
  const boundary_edge_count = next_by_vertex.size;
  if (boundary_edge_count < 3) return { is_disc: false, reason: "no border (closed surface)" };
  const loop: number[] = [];
  let vertex = first_vertex;
  do {
    loop.push(vertex);
    const next = next_by_vertex.get(vertex);
    if (next === undefined) return { is_disc: false, reason: "border does not close" };
    vertex = next;
  } while (vertex !== first_vertex && loop.length <= boundary_edge_count);
  if (loop.length !== boundary_edge_count) return { is_disc: false, reason: "more than one border loop" };
  // Euler count: E = (3F + B) / 2, since every inner edge has two of the region's faces.
  state.mark_counter++;
  let vertex_count = 0;
  for (const triangle of triangles) {
    for (const corner_vertex of state.mesh.triangles[triangle]) {
      if (state.vertex_mark[corner_vertex] === state.mark_counter) continue;
      state.vertex_mark[corner_vertex] = state.mark_counter;
      vertex_count++;
    }
  }
  const face_count = triangles.length;
  const edge_count = (3 * face_count + boundary_edge_count) / 2;
  const euler_characteristic = vertex_count - edge_count + face_count;
  if (euler_characteristic !== 1) return { is_disc: false, reason: `Euler count ${euler_characteristic}` };
  return { is_disc: true, loop };
}

// ---- border, corners, fill -----------------------------------------------------------------

// Each chain between two consecutive junctions smoothed on its own with both ends held, so
// two regions sharing a chain smooth it the same way (the step is symmetric under reversal).
function smoothed_loop_positions(state: MergeState, loop: number[], junction_loop_indices: number[]): V3[] {
  const positions = loop.map((vertex) => state.mesh.vertices[vertex]);
  const smoothed = positions.slice();
  const loop_length = loop.length;
  for (let junction = 0; junction < junction_loop_indices.length; junction++) {
    const chain_start = junction_loop_indices[junction];
    const chain_end = junction_loop_indices[(junction + 1) % junction_loop_indices.length];
    const chain_indices: number[] = [];
    let index = chain_start;
    chain_indices.push(index);
    do {
      index = (index + 1) % loop_length;
      chain_indices.push(index);
    } while (index !== chain_end);
    let chain_positions = chain_indices.map((loop_index) => positions[loop_index]);
    for (let iteration = 0; iteration < SMOOTHING_ITERATIONS; iteration++) {
      const next_positions = chain_positions.slice();
      for (let i = 1; i < chain_positions.length - 1; i++) {
        const neighbour_middle = v3_scale(v3_add(chain_positions[i - 1], chain_positions[i + 1]), 0.5);
        const pull = v3_sub(neighbour_middle, chain_positions[i]);
        next_positions[i] = v3_add(chain_positions[i], v3_scale(pull, SMOOTHING_WEIGHT));
      }
      chain_positions = next_positions;
    }
    for (let i = 1; i < chain_indices.length - 1; i++) smoothed[chain_indices[i]] = chain_positions[i];
  }
  return smoothed;
}

// The angle (radians) the smoothed border turns through at loop index `index`.
function turning_angle_at(smoothed: V3[], index: number): number {
  const loop_length = smoothed.length;
  const look_steps = Math.max(1, Math.min(TURN_LOOK_STEPS, Math.floor((loop_length - 1) / 2)));
  const previous = smoothed[(index - look_steps + loop_length) % loop_length];
  const next = smoothed[(index + look_steps) % loop_length];
  const incoming = v3_sub(smoothed[index], previous);
  const outgoing = v3_sub(next, smoothed[index]);
  const cosine = v3_dot(incoming, outgoing) / (length_of(incoming) * length_of(outgoing));
  return Math.acos(Math.max(-1, Math.min(1, cosine)));
}

type RegionFill = {
  loop: number[];
  junction_loop_indices: number[];
  corner_loop_indices: number[]; // in loop order, starting where the stroke chain starts
  smoothed: V3[]; // mm, one per loop vertex
  grid: SurfaceGrid; // mm
};

type FillResult = { has_fill: true; fill: RegionFill } | { has_fill: false; reason: "too_few_corners" | "no_fill" };

// The real fill (patch.ts) of the smoothed border cut at the corners: a throwaway document
// with one straight stroke per border segment, a smooth knot at every non-corner border
// vertex (so a side is a chain of strokes), and one patch over all of them.
function fill_grid_of_border(smoothed: V3[], corner_loop_indices: number[]): SurfaceGrid | null {
  const fill_document = empty_document();
  const loop_length = smoothed.length;
  // The strokes start at the first corner listed.
  const start = corner_loop_indices[0];
  const vertex_ids: VertexId[] = [];
  for (let step = 0; step < loop_length; step++) {
    const position_mm = smoothed[(start + step) % loop_length];
    vertex_ids.push(add_vertex(fill_document, v3_scale(position_mm, WORLD_PER_MM), SKULL_BONE_ID));
  }
  const stroke_ids: StrokeId[] = [];
  for (let step = 0; step < loop_length; step++) {
    const from = vertex_ids[step];
    const to = vertex_ids[(step + 1) % loop_length];
    stroke_ids.push(add_stroke(fill_document, from, to, v3(0, 0, 0), v3(0, 0, 0), FILL_LAYER));
  }
  const corner_steps = new Set(corner_loop_indices.map((loop_index) => (loop_index - start + loop_length) % loop_length));
  for (let step = 0; step < loop_length; step++) {
    if (corner_steps.has(step)) continue;
    const incoming = stroke_ids[(step - 1 + loop_length) % loop_length];
    const outgoing = stroke_ids[step];
    fill_document.smooth_knots.push({ vertex: vertex_ids[step], stroke_a: incoming, stroke_b: outgoing });
  }
  add_patch(fill_document, stroke_ids);
  const grid_world = patch_surface_grid(fill_document.patches[0], fill_document);
  if (grid_world === null) return null;
  const positions = grid_world.positions.map((column) => column.map((position) => v3_scale(position, 1 / WORLD_PER_MM)));
  return { columns: grid_world.columns, rows: grid_world.rows, positions };
}

function region_fill(state: MergeState, loop: number[], pending: PendingMerge | null): FillResult {
  const fill_start_time = performance.now();
  const junction_loop_indices: number[] = [];
  loop.forEach((vertex, loop_index) => {
    if (region_count_at_vertex(state, vertex, pending) >= 3) junction_loop_indices.push(loop_index);
  });
  if (junction_loop_indices.length < MINIMUM_CORNER_COUNT) {
    state.statistics.milliseconds_in_fill += performance.now() - fill_start_time;
    return { has_fill: false, reason: "too_few_corners" };
  }
  const smoothed = smoothed_loop_positions(state, loop, junction_loop_indices);
  const turning_by_junction = junction_loop_indices.map((loop_index) => ({ loop_index, turning: turning_angle_at(smoothed, loop_index) }));
  let corners = turning_by_junction;
  if (corners.length > MAXIMUM_CORNER_COUNT) {
    const sharpest_first = [...corners].sort((first, second) => second.turning - first.turning || first.loop_index - second.loop_index);
    corners = sharpest_first.slice(0, MAXIMUM_CORNER_COUNT).sort((first, second) => first.loop_index - second.loop_index);
  }
  // patch.ts makes the corner at the end of the first side its (0, 0) corner, and a
  // 3-sided fill collapses its fourth side there; start the strokes one corner before the
  // sharpest, so a 3-sided fill fans out from its sharpest corner.
  let sharpest_position = 0;
  corners.forEach((corner, position) => {
    if (corner.turning > corners[sharpest_position].turning) sharpest_position = position;
  });
  const first_position = (sharpest_position - 1 + corners.length) % corners.length;
  const corner_loop_indices: number[] = [];
  for (let offset = 0; offset < corners.length; offset++) corner_loop_indices.push(corners[(first_position + offset) % corners.length].loop_index);
  const grid = fill_grid_of_border(smoothed, corner_loop_indices);
  state.statistics.milliseconds_in_fill += performance.now() - fill_start_time;
  if (grid === null) return { has_fill: false, reason: "no_fill" };
  return { has_fill: true, fill: { loop, junction_loop_indices, corner_loop_indices, smoothed, grid } };
}

// ---- distance to a filled grid -------------------------------------------------------------

// Closest point of triangle (a, b, c) to p (Ericson, Real-Time Collision Detection 5.1.5;
// the short names are the book's).
function closest_point_on_triangle(p: V3, a: V3, b: V3, c: V3): V3 {
  const ab = v3_sub(b, a);
  const ac = v3_sub(c, a);
  const ap = v3_sub(p, a);
  const d1 = v3_dot(ab, ap);
  const d2 = v3_dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = v3_sub(p, b);
  const d3 = v3_dot(ab, bp);
  const d4 = v3_dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return v3_add(a, v3_scale(ab, d1 / (d1 - d3)));
  const cp = v3_sub(p, c);
  const d5 = v3_dot(ab, cp);
  const d6 = v3_dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return v3_add(a, v3_scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return v3_add(b, v3_scale(v3_sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
  const denominator = 1 / (va + vb + vc);
  return v3_add(a, v3_add(v3_scale(ab, vb * denominator), v3_scale(ac, vc * denominator)));
}

// Triangles with a bounding sphere each: the fill grid cut into two triangles per cell, or a
// region's own mesh triangles.
type BoundedTriangles = { corners: V3[]; centers: V3[]; radii: number[] };

function grid_triangles(grid: SurfaceGrid): BoundedTriangles {
  const corners: V3[] = [];
  for (let column = 0; column < grid.columns; column++) {
    for (let row = 0; row < grid.rows; row++) {
      const p00 = grid.positions[column][row];
      const p01 = grid.positions[column][row + 1];
      const p10 = grid.positions[column + 1][row];
      const p11 = grid.positions[column + 1][row + 1];
      for (const triangle of [[p00, p01, p11], [p00, p11, p10]]) {
        // A 3-sided fill collapses a whole grid side to a point: its zero-area triangles are
        // segments that the neighbouring triangle's edge covers, and would divide by zero.
        const cross = v3_cross(v3_sub(triangle[1], triangle[0]), v3_sub(triangle[2], triangle[0]));
        if (length_of(cross) < 1e-12) continue;
        corners.push(triangle[0], triangle[1], triangle[2]);
      }
    }
  }
  const centers: V3[] = [];
  const radii: number[] = [];
  for (let i = 0; i < corners.length; i += 3) {
    const center = v3_scale(v3_add(corners[i], v3_add(corners[i + 1], corners[i + 2])), 1 / 3);
    centers.push(center);
    radii.push(Math.max(length_of(v3_sub(corners[i], center)), length_of(v3_sub(corners[i + 1], center)), length_of(v3_sub(corners[i + 2], center))));
  }
  return { corners, centers, radii };
}

// Whether `point` is within `limit` of some triangle: stops at the first one that is.
function point_is_within_limit(point: V3, triangles: BoundedTriangles, limit: number): boolean {
  for (let triangle = 0; triangle < triangles.centers.length; triangle++) {
    if (length_of(v3_sub(point, triangles.centers[triangle])) - triangles.radii[triangle] > limit) continue;
    const closest = closest_point_on_triangle(point, triangles.corners[3 * triangle], triangles.corners[3 * triangle + 1], triangles.corners[3 * triangle + 2]);
    if (length_of(v3_sub(point, closest)) <= limit) return true;
  }
  return false;
}

// The exact distance from `point` to the nearest of `triangles`.
function distance_to_bounded_triangles(point: V3, triangles: BoundedTriangles): number {
  let best = Infinity;
  for (let triangle = 0; triangle < triangles.centers.length; triangle++) {
    if (length_of(v3_sub(point, triangles.centers[triangle])) - triangles.radii[triangle] >= best) continue;
    const closest = closest_point_on_triangle(point, triangles.corners[3 * triangle], triangles.corners[3 * triangle + 1], triangles.corners[3 * triangle + 2]);
    best = Math.min(best, length_of(v3_sub(point, closest)));
  }
  return best;
}

// Every vertex of the region's own mesh triangles, then every centroid.
function region_test_points(state: MergeState, triangles: number[]): V3[] {
  const points: V3[] = [];
  state.mark_counter++;
  for (const triangle of triangles) {
    for (const vertex of state.mesh.triangles[triangle]) {
      if (state.vertex_mark[vertex] === state.mark_counter) continue;
      state.vertex_mark[vertex] = state.mark_counter;
      points.push(state.mesh.vertices[vertex]);
    }
  }
  for (const triangle of triangles) points.push(state.topology.triangle_centroid[triangle]);
  return points;
}

function region_fill_is_within_limit(state: MergeState, triangles: number[], fill: RegionFill): boolean {
  const distance_start_time = performance.now();
  const grid_triangle_list = grid_triangles(fill.grid);
  const points = region_test_points(state, triangles);
  let is_within = true;
  for (const point of points) {
    if (point_is_within_limit(point, grid_triangle_list, state.limit_mm)) continue;
    is_within = false;
    break;
  }
  state.statistics.milliseconds_in_distance += performance.now() - distance_start_time;
  return is_within;
}

// The region's own mesh triangles with bounding spheres, for distances from the fill back to
// the region's own surface.
function region_mesh_triangles(state: MergeState, triangles: number[]): BoundedTriangles {
  const corners: V3[] = [];
  const centers: V3[] = [];
  const radii: number[] = [];
  for (const triangle of triangles) {
    const points = state.mesh.triangles[triangle].map((vertex) => state.mesh.vertices[vertex]);
    corners.push(points[0], points[1], points[2]);
    const center = state.topology.triangle_centroid[triangle];
    centers.push(center);
    radii.push(Math.max(...points.map((point) => length_of(v3_sub(point, center)))));
  }
  return { corners, centers, radii };
}

// Every fill grid point, in column-major order.
function grid_points(grid: SurfaceGrid): V3[] {
  return grid.positions.flat();
}

// both_ways: every fill grid point within the limit of the region's OWN mesh triangles
// (not the whole bone: a fill that drifts to the opposite face of a thin blade must fail).
function region_fill_is_within_limit_of_own_mesh(state: MergeState, triangles: number[], fill: RegionFill): boolean {
  const distance_start_time = performance.now();
  const own = region_mesh_triangles(state, triangles);
  let is_within = true;
  for (const point of grid_points(fill.grid)) {
    if (point_is_within_limit(point, own, state.limit_mm)) continue;
    is_within = false;
    break;
  }
  state.statistics.milliseconds_in_distance += performance.now() - distance_start_time;
  return is_within;
}

// ---- shape measures (rules A and D) --------------------------------------------------------
//
// Conventions: the loop runs in the mesh's winding, so with the surface normal pointing at
// the viewer the region lies to the LEFT of the direction of travel. A turn to the left
// (toward the region's inside, convex) is positive; going once around a flat disc sums to
// +360 degrees.
//
// The zigzag problem: a border made of triangle edges turns +-60 degrees or more at almost
// every vertex. The merge's own border smoothing holds every junction (vertex where 3+
// regions meet), and early in merging every border vertex is a junction, so that smoothed
// border is still the raw zigzag. The shape measures therefore smooth the RAW loop again on
// their own, holding only the picked corners (shape_measure_positions), and measure there.

// The raw loop smoothed on each corner-to-corner stretch, corners held. Each vertex is pulled
// halfway to the middle of its two neighbours, SHAPE_SMOOTHING_ITERATIONS times.
function shape_measure_positions(raw: V3[], corner_loop_indices: number[]): V3[] {
  const loop_length = raw.length;
  const is_held = new Array<boolean>(loop_length).fill(false);
  for (const index of corner_loop_indices) is_held[index] = true;
  let positions = raw.slice();
  for (let iteration = 0; iteration < SHAPE_SMOOTHING_ITERATIONS; iteration++) {
    const next = positions.slice();
    for (let index = 0; index < loop_length; index++) {
      if (is_held[index]) continue;
      const previous = positions[(index - 1 + loop_length) % loop_length];
      const following = positions[(index + 1) % loop_length];
      const pull = v3_sub(v3_scale(v3_add(previous, following), 0.5), positions[index]);
      next[index] = v3_add(positions[index], v3_scale(pull, SHAPE_SMOOTHING_WEIGHT));
    }
    positions = next;
  }
  return positions;
}

// The signed turn (radians) at every loop vertex, measured in the tangent plane of `normals`
// (one per loop vertex, any length): the incoming and outgoing segments are projected into
// the plane and the angle between them is signed by the normal.
function signed_turns(positions: V3[], normals: V3[]): number[] {
  const loop_length = positions.length;
  const turns: number[] = [];
  for (let index = 0; index < loop_length; index++) {
    const normal_length = length_of(normals[index]);
    let normal = normals[index];
    if (normal_length > 0) normal = v3_scale(normals[index], 1 / normal_length);
    const project = (vector: V3): V3 => v3_sub(vector, v3_scale(normal, v3_dot(vector, normal)));
    const incoming = project(v3_sub(positions[index], positions[(index - 1 + loop_length) % loop_length]));
    const outgoing = project(v3_sub(positions[(index + 1) % loop_length], positions[index]));
    if (length_of(incoming) < 1e-12 || length_of(outgoing) < 1e-12) {
      turns.push(0);
      continue;
    }
    turns.push(Math.atan2(v3_dot(normal, v3_cross(incoming, outgoing)), v3_dot(incoming, outgoing)));
  }
  return turns;
}

// Net turn of each side (corner to the next corner in loop order): the sum of the turns at
// the side's interior vertices (the corners themselves excluded). Radians, signed.
function side_net_turns(turns: number[], corner_loop_indices: number[]): number[] {
  const sorted = [...corner_loop_indices].sort((first, second) => first - second);
  const loop_length = turns.length;
  const nets: number[] = [];
  for (let side = 0; side < sorted.length; side++) {
    const start = sorted[side];
    const end = sorted[(side + 1) % sorted.length];
    let net = 0;
    let index = (start + 1) % loop_length;
    while (index !== end) {
      net += turns[index];
      index = (index + 1) % loop_length;
    }
    nets.push(net);
  }
  return nets;
}

// The largest inward turn accumulated over any contiguous stretch of the closed loop
// (corners included): the most negative sum of consecutive turns, as a positive number of
// radians (0 when no stretch turns inward overall). Circular maximum-subarray on -turn.
function largest_inward_stretch(turns: number[]): number {
  const inward = turns.map((turn) => -turn);
  // Best non-wrapping stretch (Kadane), and the smallest one, for the wrapping case.
  let best = 0;
  let running_best = 0;
  let worst = 0;
  let running_worst = 0;
  let total = 0;
  for (const value of inward) {
    running_best = Math.max(0, running_best + value);
    best = Math.max(best, running_best);
    running_worst = Math.min(0, running_worst + value);
    worst = Math.min(worst, running_worst);
    total += value;
  }
  // A wrapping stretch = everything minus a non-wrapping one; must leave at least one vertex out.
  let wrapping = 0;
  if (worst < 0) wrapping = total - worst;
  return Math.max(best, wrapping);
}

export type ShapeMeasure = {
  side_net_turns_degrees: number[];
  largest_side_turn_degrees: number; // rule A measures this
  largest_inward_stretch_degrees: number; // rule D measures this
  total_turn_degrees: number;
};

function to_degrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

// Everything rules A and D need, from the raw loop, its per-vertex normals and the corners.
function shape_measure(raw: V3[], normals: V3[], corner_loop_indices: number[]): ShapeMeasure {
  const positions = shape_measure_positions(raw, corner_loop_indices);
  const turns = signed_turns(positions, normals);
  const nets = side_net_turns(turns, corner_loop_indices);
  return {
    side_net_turns_degrees: nets.map(to_degrees),
    largest_side_turn_degrees: to_degrees(Math.max(...nets.map(Math.abs))),
    largest_inward_stretch_degrees: to_degrees(largest_inward_stretch(turns)),
    total_turn_degrees: to_degrees(turns.reduce((sum, turn) => sum + turn, 0)),
  };
}

// Rules A and D measured on the region's border: the RAW loop positions (smoothed again by
// shape_measure_positions holding only the corners) and, at each loop vertex, the
// area-weighted normal of the region's own triangles at that vertex.
function region_shape_measure(state: MergeState, region_id: number, pending: PendingMerge | null, fill: RegionFill): ShapeMeasure {
  const raw = fill.loop.map((vertex) => state.mesh.vertices[vertex]);
  const normals = fill.loop.map((vertex) => {
    let normal = v3(0, 0, 0);
    for (const triangle of state.topology.vertex_triangles[vertex]) {
      if (region_id_of_triangle(state, triangle, pending) !== region_id) continue;
      normal = v3_add(normal, state.topology.triangle_area_weighted_normal[triangle]);
    }
    return normal;
  });
  return shape_measure(raw, normals, fill.corner_loop_indices);
}

type RuleFailure = "over_limit" | "both_ways" | "side_turn" | "inward_bend";

// The per-region rules after the fill exists: each switched-on shape rule, then the limit
// test, then the both-ways test. Cheapest first: the shape measures do not need any distance.
function region_rule_failure(state: MergeState, triangles: number[], region_id: number, pending: PendingMerge | null, fill: RegionFill): RuleFailure | null {
  if (state.options.straight_sides || state.options.no_inward_bend) {
    const shape = region_shape_measure(state, region_id, pending, fill);
    if (state.options.straight_sides && shape.largest_side_turn_degrees > state.options.side_turn_degrees) return "side_turn";
    if (state.options.no_inward_bend && shape.largest_inward_stretch_degrees > state.options.inward_bend_degrees) return "inward_bend";
  }
  if (!region_fill_is_within_limit(state, triangles, fill)) return "over_limit";
  if (state.options.both_ways && !region_fill_is_within_limit_of_own_mesh(state, triangles, fill)) return "both_ways";
  return null;
}

// sharp_forbidden: whether the common border of the two regions has a forbidden sharp edge.
function regions_share_forbidden_edge(state: MergeState, region_a: Region, region_b: Region): boolean {
  if (state.forbidden_edge_keys.size === 0) return false;
  const smaller = region_a.triangles.length <= region_b.triangles.length ? region_a : region_b;
  const other = smaller === region_a ? region_b : region_a;
  for (const triangle of smaller.triangles) {
    const corners = state.mesh.triangles[triangle];
    for (let corner = 0; corner < 3; corner++) {
      if (state.region_of_triangle[state.topology.twin_triangle[3 * triangle + corner]] !== other.id) continue;
      if (state.forbidden_edge_keys.has(edge_key(corners[corner], corners[(corner + 1) % 3]))) return true;
    }
  }
  return false;
}

// ---- merging -------------------------------------------------------------------------------

type QueueEntry = { priority: number; region_a: number; region_b: number; version_a: number; version_b: number };

// A binary min-heap on priority.
type PriorityQueue = { entries: QueueEntry[] };

function queue_push(queue: PriorityQueue, entry: QueueEntry): void {
  const entries = queue.entries;
  entries.push(entry);
  let index = entries.length - 1;
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (entries[parent].priority <= entries[index].priority) break;
    const swap = entries[parent];
    entries[parent] = entries[index];
    entries[index] = swap;
    index = parent;
  }
}

function queue_pop(queue: PriorityQueue): QueueEntry | null {
  const entries = queue.entries;
  if (entries.length === 0) return null;
  const top = entries[0];
  const last = entries.pop()!;
  if (entries.length === 0) return top;
  entries[0] = last;
  let index = 0;
  while (true) {
    const left = 2 * index + 1;
    const right = left + 1;
    let smallest = index;
    if (left < entries.length && entries[left].priority < entries[smallest].priority) smallest = left;
    if (right < entries.length && entries[right].priority < entries[smallest].priority) smallest = right;
    if (smallest === index) break;
    const swap = entries[smallest];
    entries[smallest] = entries[index];
    entries[index] = swap;
    index = smallest;
  }
  return top;
}

function neighbour_regions(state: MergeState, region: Region): number[] {
  const neighbours: number[] = [];
  for (const triangle of region.triangles) {
    for (let corner = 0; corner < 3; corner++) {
      const other_region = state.region_of_triangle[state.topology.twin_triangle[3 * triangle + corner]];
      if (other_region === region.id) continue;
      if (!neighbours.includes(other_region)) neighbours.push(other_region);
    }
  }
  return neighbours;
}

function push_pair(queue: PriorityQueue, region_a: Region, region_b: Region): void {
  const joined_normal_sum = v3_add(region_a.area_weighted_normal_sum, region_b.area_weighted_normal_sum);
  const priority = normal_spread(joined_normal_sum, region_a.area + region_b.area);
  queue_push(queue, { priority, region_a: region_a.id, region_b: region_b.id, version_a: region_a.version, version_b: region_b.version });
}

function push_pairs_of_region(state: MergeState, queue: PriorityQueue, region: Region): void {
  for (const neighbour of neighbour_regions(state, region)) push_pair(queue, region, state.regions[neighbour]);
}

// The key of a pair of regions by their ids, lower id first.
function pair_key(region_a: number, region_b: number): string {
  const low = Math.min(region_a, region_b);
  const high = Math.max(region_a, region_b);
  return `${low}:${high}`;
}

type MergeTestResult = { is_accepted: true; affected_regions: number[] } | { is_accepted: false; reason: MergedRegionRefusalReason };

// All the rule's checks on the joined region, then on every neighbour whose corners the merge
// would change (it loses a junction where only it and the two merged regions met).
function test_merge(state: MergeState, region_a: Region, region_b: Region): MergeTestResult {
  state.statistics.tests++;
  if (regions_share_forbidden_edge(state, region_a, region_b)) {
    state.statistics.rejected_sharp_edge++;
    return { is_accepted: false, reason: "sharp_edge" };
  }
  const kept = region_a.triangles.length >= region_b.triangles.length ? region_a : region_b;
  const absorbed = kept === region_a ? region_b : region_a;
  const pending: PendingMerge = { kept_region: kept.id, absorbed_region: absorbed.id };
  const joined_triangles = kept.triangles.concat(absorbed.triangles);
  const boundary = region_boundary_loop(state, joined_triangles, kept.id, pending);
  if (!boundary.is_disc) {
    state.statistics.rejected_not_a_disc++;
    return { is_accepted: false, reason: "not_a_disc" };
  }
  const fill_result = region_fill(state, boundary.loop, pending);
  if (!fill_result.has_fill) {
    if (fill_result.reason === "too_few_corners") state.statistics.rejected_too_few_corners++;
    else state.statistics.rejected_no_fill++;
    return { is_accepted: false, reason: fill_result.reason };
  }
  const failure = region_rule_failure(state, joined_triangles, kept.id, pending, fill_result.fill);
  if (failure !== null) {
    if (failure === "over_limit") state.statistics.rejected_over_limit++;
    else if (failure === "both_ways") state.statistics.rejected_both_ways++;
    else if (failure === "side_turn") state.statistics.rejected_side_turn++;
    else state.statistics.rejected_inward_bend++;
    return { is_accepted: false, reason: failure };
  }
  const affected_regions: number[] = [];
  for (const vertex of boundary.loop) {
    const regions_before = regions_at_vertex(state, vertex, null);
    if (regions_before.length !== 3) continue;
    if (!regions_before.includes(kept.id) || !regions_before.includes(absorbed.id)) continue;
    const other = regions_before.find((region) => region !== kept.id && region !== absorbed.id)!;
    if (!affected_regions.includes(other)) affected_regions.push(other);
  }
  for (const affected of affected_regions) {
    const region = state.regions[affected];
    const affected_boundary = region_boundary_loop(state, region.triangles, region.id, pending);
    // The merge does not change which triangles are in `region`, so it stays a disc.
    if (!affected_boundary.is_disc) throw new Error(`region ${affected} stopped being a disc`);
    const affected_fill = region_fill(state, affected_boundary.loop, pending);
    // Every switched-on per-region rule, as for the joined region.
    const is_fine = affected_fill.has_fill && region_rule_failure(state, region.triangles, region.id, pending, affected_fill.fill) === null;
    if (!is_fine) {
      state.statistics.rejected_neighbour_fails++;
      return { is_accepted: false, reason: "neighbour_fails" };
    }
  }
  return { is_accepted: true, affected_regions };
}

function commit_merge(state: MergeState, region_a: Region, region_b: Region): Region {
  const kept = region_a.triangles.length >= region_b.triangles.length ? region_a : region_b;
  const absorbed = kept === region_a ? region_b : region_a;
  for (const triangle of absorbed.triangles) state.region_of_triangle[triangle] = kept.id;
  kept.triangles = kept.triangles.concat(absorbed.triangles);
  kept.area_weighted_normal_sum = v3_add(kept.area_weighted_normal_sum, absorbed.area_weighted_normal_sum);
  kept.area += absorbed.area;
  kept.version++;
  absorbed.is_alive = false;
  absorbed.triangles = [];
  state.statistics.merges++;
  return kept;
}

function alive_region_count(state: MergeState): number {
  return state.regions.filter((region) => region.is_alive).length;
}

// Pops pairs flattest first until the queue is empty. Returns how many merges it made.
// Records the refusal of every pair it tests in state.refusal_reason_by_pair, which it
// starts empty.
function drain_queue(state: MergeState, queue: PriorityQueue): number {
  let merges = 0;
  // A pair already tested at these versions is not tested again within one drain.
  const tested = new Set<string>();
  state.refusal_reason_by_pair = new Map();
  while (true) {
    const entry = queue_pop(queue);
    if (entry === null) break;
    const region_a = state.regions[entry.region_a];
    const region_b = state.regions[entry.region_b];
    if (!region_a.is_alive || !region_b.is_alive) continue;
    if (region_a.version !== entry.version_a || region_b.version !== entry.version_b) continue;
    const low = Math.min(region_a.id, region_b.id);
    const high = Math.max(region_a.id, region_b.id);
    const key = `${low}:${high}:${state.regions[low].version}:${state.regions[high].version}`;
    if (tested.has(key)) continue;
    tested.add(key);
    const result = test_merge(state, region_a, region_b);
    if (!result.is_accepted) {
      state.refusal_reason_by_pair.set(pair_key(low, high), result.reason);
      continue;
    }
    const kept = commit_merge(state, region_a, region_b);
    merges++;
    push_pairs_of_region(state, queue, kept);
    for (const affected of result.affected_regions) {
      const region = state.regions[affected];
      region.version++;
      push_pairs_of_region(state, queue, region);
    }
    if (state.statistics.merges % MERGES_PER_PROGRESS_LOG === 0) {
      log_step(state.start_milliseconds, `  ${state.statistics.merges} merges, ${alive_region_count(state)} regions, ${state.statistics.tests} tests, queue ${queue.entries.length}`);
    }
  }
  return merges;
}

function run_merging(state: MergeState): void {
  const queue: PriorityQueue = { entries: [] };
  for (const region of state.regions) push_pairs_of_region(state, queue, region);
  log_step(state.start_milliseconds, `queued ${queue.entries.length} pairs`);
  let merges = drain_queue(state, queue);
  log_step(state.start_milliseconds, `first pass: ${merges} merges, ${alive_region_count(state)} regions`);
  // A rejected pair can pass later when a merge elsewhere changes the junctions on its
  // border without touching either region: sweep every pair again until none passes.
  let sweep = 0;
  while (merges > 0) {
    sweep++;
    for (const region of state.regions) {
      if (region.is_alive) push_pairs_of_region(state, queue, region);
    }
    merges = drain_queue(state, queue);
    log_step(state.start_milliseconds, `sweep ${sweep}: ${merges} merges, ${alive_region_count(state)} regions`);
  }
}

// ---- result --------------------------------------------------------------------------------

// One final region. Distances are exact (distance_to_bounded_triangles), in mm:
// bone-to-patch from every vertex and centroid of the region's own mesh triangles to the
// region's own fill; patch-to-bone from every fill grid point to the region's own mesh
// triangles.
export type MergedRegion = {
  merged_region_id: number; // the lowest triangle index in the region
  triangles: number[];
  border_loop: number[]; // mesh vertex indices, in the mesh's winding
  smoothed_border_mm: V3[]; // one per border_loop vertex: the border the fill was built on
  corner_loop_indices: number[]; // indices into border_loop
  side_count: number;
  grid_mm: SurfaceGrid; // the patch_surface_grid fill
  bone_to_patch_mean_mm: number;
  bone_to_patch_largest_mm: number;
  bone_to_patch_point_count: number;
  patch_to_bone_mean_mm: number;
  patch_to_bone_largest_mm: number;
  patch_to_bone_point_count: number;
  // bone_to_patch_largest_mm > limit, or with both_ways patch_to_bone_largest_mm > limit.
  is_over_limit: boolean;
  shape: ShapeMeasure; // rules A and D, measured whether or not they are switched on
};

// Two final regions that share at least one mesh edge, lower merged_region_id first.
export type MergedRegionNeighbourPair = {
  merged_region_id_low: number;
  merged_region_id_high: number;
  merged_region_refusal_reason: MergedRegionRefusalReason;
  border_edges: number[][]; // the shared mesh edges, two vertex indices each
};

export type BoneMergeResult = {
  limit_mm: number;
  options: BoneMergeRuleOptions;
  vertex_count: number;
  triangle_count: number;
  forbidden_edge_count: number;
  regions: MergedRegion[]; // by merged_region_id, ascending
  neighbour_pairs: MergedRegionNeighbourPair[];
  merged_region_id_of_triangle: number[];
  statistics: BoneMergeStatistics;
  merge_milliseconds: number; // the merging alone
  total_milliseconds: number; // the whole call, readouts included
  // Over every point of every region, pooled (a region with more points weighs more).
  bone_to_patch_mean_mm: number;
  bone_to_patch_largest_mm: number;
  patch_to_bone_mean_mm: number;
  patch_to_bone_largest_mm: number;
  over_limit_region_count: number;
};

type DistanceSummary = { sum: number; largest: number; count: number };

function distance_summary(points: V3[], triangles: BoundedTriangles): DistanceSummary {
  let sum = 0;
  let largest = 0;
  for (const point of points) {
    const distance = distance_to_bounded_triangles(point, triangles);
    sum += distance;
    largest = Math.max(largest, distance);
  }
  return { sum, largest, count: points.length };
}

function merged_region_of(state: MergeState, region: Region): MergedRegion {
  const boundary = region_boundary_loop(state, region.triangles, region.id, null);
  if (!boundary.is_disc) throw new Error(`final region ${region.id} is not a disc: ${boundary.reason}`);
  const fill_result = region_fill(state, boundary.loop, null);
  if (!fill_result.has_fill) throw new Error(`final region ${region.id} has no fill: ${fill_result.reason}`);
  const fill = fill_result.fill;
  const bone_to_patch = distance_summary(region_test_points(state, region.triangles), grid_triangles(fill.grid));
  const patch_to_bone = distance_summary(grid_points(fill.grid), region_mesh_triangles(state, region.triangles));
  let is_over_limit = bone_to_patch.largest > state.limit_mm;
  if (state.options.both_ways && patch_to_bone.largest > state.limit_mm) is_over_limit = true;
  return {
    merged_region_id: Math.min(...region.triangles),
    triangles: region.triangles,
    border_loop: fill.loop,
    smoothed_border_mm: fill.smoothed,
    corner_loop_indices: fill.corner_loop_indices,
    side_count: fill.corner_loop_indices.length,
    grid_mm: fill.grid,
    bone_to_patch_mean_mm: bone_to_patch.sum / bone_to_patch.count,
    bone_to_patch_largest_mm: bone_to_patch.largest,
    bone_to_patch_point_count: bone_to_patch.count,
    patch_to_bone_mean_mm: patch_to_bone.sum / patch_to_bone.count,
    patch_to_bone_largest_mm: patch_to_bone.largest,
    patch_to_bone_point_count: patch_to_bone.count,
    is_over_limit,
    shape: region_shape_measure(state, region.id, null, fill),
  };
}

// Every pair of final regions sharing a mesh edge, with the refusal the last pass recorded.
// Raises when a pair has none: the last pass must have tested every final pair.
function neighbour_pairs_of(state: MergeState, merged_region_id_of_region: Map<number, number>): MergedRegionNeighbourPair[] {
  const border_edges_by_pair = new Map<string, number[][]>();
  state.mesh.triangles.forEach((corners, triangle) => {
    for (let corner = 0; corner < 3; corner++) {
      const twin = state.topology.twin_triangle[3 * triangle + corner];
      if (twin < triangle) continue; // each edge once
      const region = state.region_of_triangle[triangle];
      const twin_region = state.region_of_triangle[twin];
      if (region === twin_region) continue;
      const key = pair_key(region, twin_region);
      if (!border_edges_by_pair.has(key)) border_edges_by_pair.set(key, []);
      border_edges_by_pair.get(key)!.push([corners[corner], corners[(corner + 1) % 3]]);
    }
  });
  const pairs: MergedRegionNeighbourPair[] = [];
  for (const [key, border_edges] of border_edges_by_pair) {
    const reason = state.refusal_reason_by_pair.get(key);
    if (reason === undefined) throw new Error(`neighbouring regions ${key} have no refusal reason from the last pass`);
    const [region_a, region_b] = key.split(":").map(Number);
    const merged_a = merged_region_id_of_region.get(region_a)!;
    const merged_b = merged_region_id_of_region.get(region_b)!;
    pairs.push({
      merged_region_id_low: Math.min(merged_a, merged_b),
      merged_region_id_high: Math.max(merged_a, merged_b),
      merged_region_refusal_reason: reason,
      border_edges,
    });
  }
  pairs.sort((first, second) => first.merged_region_id_low - second.merged_region_id_low || first.merged_region_id_high - second.merged_region_id_high);
  return pairs;
}

// The merge of one bone's welded mesh (mm). Raises when the mesh is not a single closed
// surface with two consistently wound faces on every edge.
export function merge_bone_mesh_triangles_into_patches(mesh: WeldedMesh, limit_mm: number, options: BoneMergeRuleOptions): BoneMergeResult {
  const start_milliseconds = performance.now();
  log_step(start_milliseconds, `limit ${limit_mm} mm, options ${JSON.stringify(options)}`);
  const mesh_report = report_mesh(mesh);
  log_step(start_milliseconds, `mesh report ${JSON.stringify(mesh_report)}`);
  if (!mesh_report.is_closed_manifold_surface) {
    throw new Error(`the welded mesh is not a single closed surface with two faces on every edge; not merging (${mesh_report.connected_component_count} pieces, ${mesh_report.boundary_edge_count} open edges, ${mesh_report.edges_with_more_than_two_faces_count} edges with 3+ faces, ${mesh_report.degenerate_triangle_count} degenerate triangles, ${mesh_report.edges_with_inconsistent_winding_count} edges wound inconsistently)`);
  }
  const topology = build_mesh_topology(mesh);
  const edge_angles = edge_angles_of_mesh(mesh, topology);
  const rule_sharp_edges = edge_angles.filter((edge) => edge.angle_degrees > options.sharp_degrees);
  const chains = sharp_chains_of_mesh(mesh, rule_sharp_edges);
  const forbidden_edge_keys = new Set<number>();
  if (options.sharp_forbidden) {
    for (const chain of chains) {
      if (options.ignore_mid_surface_sharp && chain.free_end_count === 2) continue;
      for (const key of chain.edge_keys) forbidden_edge_keys.add(key);
    }
  }
  log_step(start_milliseconds, `topology built; ${edge_angles.length} edges, ${chains.length} sharp chains at ${options.sharp_degrees} degrees; ${forbidden_edge_keys.size} edges forbid a merge`);

  const state = create_merge_state(mesh, topology, limit_mm, options, forbidden_edge_keys, start_milliseconds);
  const merge_start_milliseconds = performance.now();
  run_merging(state);
  const merge_milliseconds = performance.now() - merge_start_milliseconds;
  log_step(start_milliseconds, `merging done in ${(merge_milliseconds / 1000).toFixed(1)} s: ${alive_region_count(state)} regions; ${JSON.stringify(state.statistics)}`);

  const regions: MergedRegion[] = [];
  const merged_region_id_of_region = new Map<number, number>();
  for (const region of state.regions) {
    if (!region.is_alive) continue;
    const merged_region = merged_region_of(state, region);
    regions.push(merged_region);
    merged_region_id_of_region.set(region.id, merged_region.merged_region_id);
  }
  regions.sort((first, second) => first.merged_region_id - second.merged_region_id);
  const merged_region_id_of_triangle = Array.from(state.region_of_triangle, (region) => merged_region_id_of_region.get(region)!);
  const neighbour_pairs = neighbour_pairs_of(state, merged_region_id_of_region);

  let bone_to_patch_sum = 0;
  let bone_to_patch_count = 0;
  let bone_to_patch_largest_mm = 0;
  let patch_to_bone_sum = 0;
  let patch_to_bone_count = 0;
  let patch_to_bone_largest_mm = 0;
  let over_limit_region_count = 0;
  for (const region of regions) {
    bone_to_patch_sum += region.bone_to_patch_mean_mm * region.bone_to_patch_point_count;
    bone_to_patch_count += region.bone_to_patch_point_count;
    bone_to_patch_largest_mm = Math.max(bone_to_patch_largest_mm, region.bone_to_patch_largest_mm);
    patch_to_bone_sum += region.patch_to_bone_mean_mm * region.patch_to_bone_point_count;
    patch_to_bone_count += region.patch_to_bone_point_count;
    patch_to_bone_largest_mm = Math.max(patch_to_bone_largest_mm, region.patch_to_bone_largest_mm);
    if (region.is_over_limit) over_limit_region_count++;
  }
  const total_milliseconds = performance.now() - start_milliseconds;
  log_step(start_milliseconds, `${regions.length} regions, ${neighbour_pairs.length} neighbour pairs, ${over_limit_region_count} over the limit`);
  return {
    limit_mm,
    options,
    vertex_count: mesh.vertices.length,
    triangle_count: mesh.triangles.length,
    forbidden_edge_count: forbidden_edge_keys.size,
    regions,
    neighbour_pairs,
    merged_region_id_of_triangle,
    statistics: state.statistics,
    merge_milliseconds,
    total_milliseconds,
    bone_to_patch_mean_mm: bone_to_patch_sum / bone_to_patch_count,
    bone_to_patch_largest_mm,
    patch_to_bone_mean_mm: patch_to_bone_sum / patch_to_bone_count,
    patch_to_bone_largest_mm,
    over_limit_region_count,
  };
}
