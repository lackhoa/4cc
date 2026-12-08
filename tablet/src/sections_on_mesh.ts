// The sections prototype (plan-first-block-on-a-mesh, step 9, in
// ~/notes/tasks/autodraw_draw_as_data/): cut a mesh into many flat sections along the three
// directions of its start box, run the 2D rule (curves_by_rules_2d, unchanged, at its default
// numbers) on each section's outline, map its joins back to 3D, and link each join to the nearest
// join in the next section. The question: do the joins stay steady from one section to the next,
// so that linked joins form lines on the surface? For the page test-sections-on-mesh; no DOM here,
// so a node script can print the same numbers. Units: world (mesh) units unless named _mm.
import { V2, V3, v3_add, v3_cross, v3_dot, v3_normalize, v3_rotate_about_axis, v3_scale, v3_sub, v3_length } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { StartBox } from "./first_block_on_mesh";
import { CURVE_VERTICES_2D, RULE_SMALLEST_STROKE_MM, RuleBreak, curves_by_rules_2d, loop_area, loop_length, loop_resampled, mesh_section_walks } from "./outer_bound_in_2d";

export type JoinRule = RuleBreak["rule"];
export const JOIN_RULES: JoinRule[] = ["corner", "S split", "distance split", "fallback"];

// A section's outline shorter than this many smallest strokes is skipped: the rule could put at
// most two joins on it, which says little (task from the coordinator, step 9).
export const SECTION_SHORTEST_IN_STROKES = 3;

// Why a section was not used.
export type SectionSkip = "no loop" | "not closed" | "too short";

// One join in 3D: where, by which rule, in which section (its number among the direction's
// sections, used or not).
export type SectionJoin = { position: V3; rule: JoinRule; section: number };

// One flat section: the plane normal·p = offset.
// - `outline`: its largest loop in 3D (for drawing), null when there is none.
// - `loop_count`: how many loops the plane cut; only the largest is used.
// - `skip`: why it is not used, or null.
// - `joins`: the rule's joins on the largest loop, in 3D (empty when skipped).
// - `loops`: every loop the plane cut, in 3D, whether its walk closed and its length (plan Q30:
//   where the sections alone would split the bone). Only drawn and counted; the rule never runs
//   on them.
export type MeshSection = {
  number: number;
  offset: number;
  outline: V3[] | null;
  loop_count: number;
  loops: SectionLoop[];
  outline_length_mm: number;
  skip: SectionSkip | null;
  joins: SectionJoin[];
};

// The sections along one direction of the start box. `axis`: which own direction is the planes'
// normal (0 longest ... 2 shortest, as start_box.own_directions); `axis_x`, `axis_y`: the plane's
// own axes, with axis_x × axis_y = normal so "counter-clockwise" means the same in every section.
// `spacing_mm`: the distance between two neighbouring planes. `turn`: null for the box's own
// stack; for a turned stack (plan Q26), the own direction it was turned about and by how much.
export type SectionsOfDirection = {
  axis: number;
  turn: { about_axis: number; degrees: number } | null;
  normal: V3;
  axis_x: V3;
  axis_y: V3;
  side_mm: number;
  spacing_mm: number;
  sections: MeshSection[];
};

// The rule on one plane: the largest loop, projected onto the plane's fixed axes (never turned
// into its own frame as on the 2D page, so that neighbouring sections share one frame and a join
// that moves really moved), made counter-clockwise, started at its point furthest along
// `start_direction` (in the plane: angle in radians from axis_x), resampled as on the 2D page
// (dense first, then CURVE_VERTICES_2D), and the joins mapped back to 3D.
// Why the start matters: on an outline with no corner the rule puts its 2 fallback ends at vertex
// 0 and opposite it, so where the loop starts decides where those joins are. Starting every
// section the same way makes the fallback joins line up; that line comes from this choice, not
// from the bone.
export function section_on_plane(
  mesh: MeshTriangles,
  normal: V3,
  offset: number,
  axis_x: V3,
  axis_y: V3,
  world_per_mm: number,
  start_direction_radians = 0,
): Omit<MeshSection, "number"> {
  const walks = mesh_section_walks(mesh, normal, offset);
  const in_mm = (point: V3): V2 => ({ x: v3_dot(axis_x, point) / world_per_mm, y: v3_dot(axis_y, point) / world_per_mm });
  const loops = walks.map((walk) => walk.points.map(in_mm));
  const section_loops = walks.map((walk, k) => ({ points: walk.points, closed: walk.closed, length_mm: loop_length(loops[k]) }));
  const empty = { offset, outline: null, loop_count: walks.length, loops: section_loops, outline_length_mm: 0, joins: [] };
  if (walks.length === 0) return { ...empty, skip: "no loop" };
  let largest = 0;
  loops.forEach((loop, k) => {
    if (loop_length(loop) > loop_length(loops[largest])) largest = k;
  });
  const outline = walks[largest].points;
  let loop = loops[largest];
  const outline_length_mm = loop_length(loop);
  const with_outline = { ...empty, outline, outline_length_mm };
  if (!walks[largest].closed) return { ...with_outline, skip: "not closed" };
  if (outline_length_mm < SECTION_SHORTEST_IN_STROKES * RULE_SMALLEST_STROKE_MM) return { ...with_outline, skip: "too short" };
  if (loop_area(loop) < 0) loop = [...loop].reverse();
  const along = { x: Math.cos(start_direction_radians), y: Math.sin(start_direction_radians) };
  let start = 0;
  loop.forEach((point, k) => {
    if (point.x * along.x + point.y * along.y > loop[start].x * along.x + loop[start].y * along.y) start = k;
  });
  loop = [...loop.slice(start), ...loop.slice(0, start)];
  // As curve_of_loop on the 2D page, without the turn into the own frame.
  const vertices = loop_resampled(loop_resampled(loop, 4 * CURVE_VERTICES_2D), CURVE_VERTICES_2D);
  const rules = curves_by_rules_2d(vertices);
  const on_plane = v3_scale(normal, offset);
  const joins = rules.breaks.map((join) => ({
    position: v3_add(on_plane, v3_add(v3_scale(axis_x, join.point.x * world_per_mm), v3_scale(axis_y, join.point.y * world_per_mm))),
    rule: join.rule,
    section: -1,
  }));
  return { ...with_outline, skip: null, joins };
}

// (Whether a loop closed used to be guessed here from its points: the gap from its last point to
// its first no longer than its longest step. That skipped real closed loops whose closing step
// was their longest one, 1 to 2 sections per stack on the phalanx; mesh_section_walks now says
// whether its walk got back to its start.)

// `section_count` sections across the start box along own direction `axis`, evenly spaced, not at
// the box's very ends (there the plane only grazes the bone): plane i at
// -half + (i + 1) * side / (section_count + 1) from the centre.
export function sections_of_direction(
  mesh: MeshTriangles,
  start_box: StartBox,
  axis: number,
  section_count: number,
  world_per_mm: number,
  start_direction_radians = 0,
): SectionsOfDirection {
  const normal = start_box.own_directions[axis];
  const axis_x = start_box.own_directions[(axis + 1) % 3];
  const half = start_box.half_sizes[axis];
  const middle = v3_dot(normal, start_box.centre);
  return sections_of_frame(mesh, axis, null, normal, axis_x, middle - half, middle + half, section_count, world_per_mm, start_direction_radians);
}

// The stack in any frame: planes with this normal from `lowest` to `highest` (offsets along the
// normal), placed as in sections_of_direction. axis_y is made from normal × axis_x. Exported for
// the report script's control (the same stack moved by half a spacing).
export function sections_of_frame(
  mesh: MeshTriangles,
  axis: number,
  turn: SectionsOfDirection["turn"],
  normal: V3,
  axis_x: V3,
  lowest: number,
  highest: number,
  section_count: number,
  world_per_mm: number,
  start_direction_radians: number,
): SectionsOfDirection {
  const axis_y = v3_normalize(v3_cross(normal, axis_x));
  const spacing = (highest - lowest) / (section_count + 1);
  const sections: MeshSection[] = [];
  for (let number = 0; number < section_count; number++) {
    const offset = lowest + (number + 1) * spacing;
    const section = section_on_plane(mesh, normal, offset, axis_x, axis_y, world_per_mm, start_direction_radians);
    sections.push({ ...section, number, joins: section.joins.map((join) => ({ ...join, section: number })) });
  }
  return { axis, turn, normal, axis_x, axis_y, side_mm: (highest - lowest) / world_per_mm, spacing_mm: spacing / world_per_mm, sections };
}

// The start box with its own directions reordered longest side first. start_box_of_mesh orders
// them by how the points spread (variance), which is not always by box size: on the sacrum and
// several vertebrae own direction 1 is the longer side (plan Q30 survey). The sections' "across
// the longest side" must be the largest box size. The corners and edges are left as they were
// (the sections do not use them). A box already longest first comes back unchanged.
export function start_box_longest_first(start_box: StartBox): StartBox {
  const order = [0, 1, 2].sort((first, second) => start_box.half_sizes[second] - start_box.half_sizes[first]);
  if (order.every((axis, k) => axis === k)) return start_box;
  return { ...start_box, own_directions: order.map((axis) => start_box.own_directions[axis]), half_sizes: order.map((axis) => start_box.half_sizes[axis]) };
}

// ---- every loop of a section (plan Q30) ----

// One loop the plane cut, in 3D.
export type SectionLoop = { points: V3[]; closed: boolean; length_mm: number };

// A loop that counts for the split: closed and at least the shortest section outline (the same
// 12 mm a section needs to be used).
export function is_counted_loop(loop: SectionLoop): boolean {
  return loop.closed && loop.length_mm >= SECTION_SHORTEST_IN_STROKES * RULE_SMALLEST_STROKE_MM;
}

// Where a direction's sections fall into two or more counted loops. Only used sections count (as
// the survey). `run`: the longest run of neighbouring sections that each have 2 or more, by
// section number (first and last), null when there is none.
export type LoopsReadout = {
  split_sections: number;
  most_loops: number;
  run: { length: number; first: number; last: number } | null;
};

export function loops_readout(direction: SectionsOfDirection): LoopsReadout {
  let split_sections = 0;
  let most_loops = 0;
  let run: LoopsReadout["run"] = null;
  let run_start = -1;
  for (const section of direction.sections) {
    const counted = section.skip === null ? section.loops.filter(is_counted_loop).length : 0;
    most_loops = Math.max(most_loops, counted);
    if (counted < 2) {
      run_start = -1;
      continue;
    }
    split_sections++;
    if (run_start === -1) run_start = section.number;
    const length = section.number - run_start + 1;
    if (run === null || length > run.length) run = { length, first: run_start, last: section.number };
  }
  return { split_sections, most_loops, run };
}

// ---- the turned stack (plan Q26) ----

// How far the stack is turned to test whether the joins are the bone's or the cut's: a crease of
// the bone is found again by planes turned a little; a join that only comes from where the planes
// happen to cut the facets moves. 15 degrees: Khoa's number (Q26).
export const TURN_DEGREES = 15;

// The stack of own direction `axis`, turned by TURN_DEGREES about own direction `about_axis` (one
// of the other two). The plane's own axes turn with it (one rotation for the whole frame), so the
// loop starts at the same side as in the box's stack. The planes span the mesh's own extent along
// the turned normal, as the box's stack spans the mesh's extent along its normal (the start box
// just holds the mesh), so both stacks cut the whole bone with the same number of sections; the
// turned spacing is a little different, and is reported.
export function turned_sections_of_direction(
  mesh: MeshTriangles,
  start_box: StartBox,
  axis: number,
  about_axis: number,
  section_count: number,
  world_per_mm: number,
  start_direction_radians = 0,
): SectionsOfDirection {
  const about = start_box.own_directions[about_axis];
  const radians = (TURN_DEGREES * Math.PI) / 180;
  const normal = v3_normalize(v3_rotate_about_axis(start_box.own_directions[axis], about, radians));
  const axis_x = v3_normalize(v3_rotate_about_axis(start_box.own_directions[(axis + 1) % 3], about, radians));
  // Only the points the triangles use: a mesh may share its positions with others (the report
  // script's phalanx keeps the whole skeleton's positions).
  const along = [...new Set(mesh.triangle_indices)].map((index) => v3_dot(normal, mesh.positions[index]));
  const turn = { about_axis, degrees: TURN_DEGREES };
  return sections_of_frame(mesh, axis, turn, normal, axis_x, Math.min(...along), Math.max(...along), section_count, world_per_mm, start_direction_radians);
}

// A join "found again" by the other stack when one of its joins is within this: half the
// smallest stroke (Q26).
export const FOUND_AGAIN_FAR_MM = RULE_SMALLEST_STROKE_MM / 2;

// How well the joins of one stack (`from`) are found again by another (`to`), in mm.
// - `nearest`: for each `from` join, the 3D distance to the nearest `to` join.
// - `to_line`: the distance to the nearest of the `to` stack's lines (its link segments and its
//   lone joins). Fairer for a crease: a join on a crease can sit up to half a spacing from the
//   nearest turned section without having moved at all, but it still lies on the line the
//   turned stack traces along that crease. It depends on the link distance (the links used).
export type FoundAgain = {
  from_count: number;
  to_count: number;
  nearest: { median_mm: number; largest_mm: number; share_far: number };
  to_line: { median_mm: number; largest_mm: number; share_far: number };
};

function point_to_segment_distance(point: V3, a: V3, b: V3): number {
  const ab = v3_sub(b, a);
  const length_squared = v3_dot(ab, ab);
  const t = length_squared === 0 ? 0 : Math.max(0, Math.min(1, v3_dot(v3_sub(point, a), ab) / length_squared));
  return v3_length(v3_sub(point, v3_add(a, v3_scale(ab, t))));
}

export function found_again(from: SectionJoin[], to: SectionLinks, world_per_mm: number): FoundAgain {
  const segments: [V3, V3][] = [];
  to.joins.forEach((join, id) => {
    if (to.next[id] !== -1) segments.push([join.position, to.joins[to.next[id]].position]);
    else if (to.previous[id] === -1) segments.push([join.position, join.position]);
  });
  const nearest_mm = from.map((join) => Math.min(...to.joins.map((other) => v3_length(v3_sub(join.position, other.position)))) / world_per_mm);
  const to_line_mm = from.map((join) => Math.min(...segments.map(([a, b]) => point_to_segment_distance(join.position, a, b))) / world_per_mm);
  const summary = (distances: number[]) => ({
    median_mm: median_of(distances),
    largest_mm: distances.length === 0 ? NaN : Math.max(...distances),
    share_far: distances.length === 0 ? NaN : distances.filter((distance) => distance > FOUND_AGAIN_FAR_MM).length / distances.length,
  });
  return { from_count: from.length, to_count: to.joins.length, nearest: summary(nearest_mm), to_line: summary(to_line_mm) };
}

// ---- linking ----

// The link distance: the step to the next section (the spacing) plus a sideways allowance in mm,
// as hypot(spacing, sideways). One sideways allowance for all directions, so their ring shares
// can be compared (a multiple of the spacing gave 3 mm along the long side but 0.6 mm across the
// short one), and still a link when the spacing alone is larger than a fixed distance (plan Q28).
export const LINK_SIDEWAYS_MM = 2;

export function link_distance_mm(spacing_mm: number, sideways_mm: number): number {
  return Math.hypot(spacing_mm, sideways_mm);
}

// The links of one direction. `joins`: every join of its used sections, in section order.
// `next[j]` / `previous[j]`: the join linked to join j in the next / previous section, or -1.
// Two joins are linked when each is the other's nearest in the neighbouring section (mutual
// nearest, one partner each way) and they are at most `link_distance_mm` apart, in 3D. Only
// neighbouring sections that are both used are linked: a skipped section ends every line.
// `is_open[j]`: join j lacks a partner on a side where there is a used neighbouring section (the
// page's ring); a join in the first or last section, or next to a skipped one, is not open on
// that side. `nearest_mm[j]`: distance to the nearest join in the next used section, whatever the
// link distance (NaN when there is none), to tell unsteady joins from a tight link distance.
export type SectionLinks = {
  link_distance_mm: number;
  joins: SectionJoin[];
  next: number[];
  previous: number[];
  is_open: boolean[];
  nearest_mm: number[];
};

export function section_links(direction: SectionsOfDirection, link_distance_mm: number, world_per_mm: number): SectionLinks {
  const joins = direction.sections.flatMap((section) => section.joins);
  const first_of_section = new Map<number, number>();
  let at = 0;
  for (const section of direction.sections) {
    first_of_section.set(section.number, at);
    at += section.joins.length;
  }
  const ids_of = (section: MeshSection): number[] => section.joins.map((_, k) => first_of_section.get(section.number)! + k);
  const next = joins.map(() => -1), previous = joins.map(() => -1), nearest_mm = joins.map(() => NaN);
  const distance_mm = (a: number, b: number): number => v3_length(v3_sub(joins[a].position, joins[b].position)) / world_per_mm;
  const nearest_in = (from: number, among: number[]): number => among.reduce((best, id) => (best === -1 || distance_mm(from, id) < distance_mm(from, best) ? id : best), -1);
  const is_used = (number: number): boolean => number >= 0 && number < direction.sections.length && direction.sections[number].skip === null;
  for (let number = 0; number + 1 < direction.sections.length; number++) {
    if (!is_used(number) || !is_used(number + 1)) continue;
    const here = ids_of(direction.sections[number]), there = ids_of(direction.sections[number + 1]);
    for (const id of here) {
      const forward = nearest_in(id, there);
      if (forward === -1) continue;
      nearest_mm[id] = distance_mm(id, forward);
      if (nearest_in(forward, here) !== id) continue;
      if (distance_mm(id, forward) > link_distance_mm) continue;
      next[id] = forward;
      previous[forward] = id;
    }
  }
  const is_open = joins.map((join, id) => (is_used(join.section + 1) && next[id] === -1) || (is_used(join.section - 1) && previous[id] === -1));
  return { link_distance_mm, joins, next, previous, is_open, nearest_mm };
}

// A line: joins linked one after the other, as their ids in section order.
export function section_lines(links: SectionLinks): number[][] {
  const lines: number[][] = [];
  links.joins.forEach((_, id) => {
    if (links.previous[id] !== -1) return;
    const line = [id];
    while (links.next[line[line.length - 1]] !== -1) line.push(links.next[line[line.length - 1]]);
    lines.push(line);
  });
  return lines;
}

// ---- the readout ----

export type SectionsReadout = {
  section_count: number;
  used: number;
  skipped: Record<SectionSkip, number>;
  // Used sections where the plane cut more than one loop (only the largest is used).
  with_more_loops: number;
  joins_per_section: { min: number; median: number; max: number };
  join_count: number;
  rule_counts: Record<JoinRule, number>;
  // Used sections whose joins came from the fallback (no corner on the outline).
  fallback_sections: number;
  // Lines of 2 or more joins; joins linked to nothing (lines of 1).
  lines: number;
  lone_joins: number;
  line_length_median: number;
  line_length_longest: number;
  // Lines whose joins are all fallback ends (they line up because every section starts alike).
  fallback_lines: number;
  // Share of joins with a ring (no partner where there could be one), and of all joins.
  open_share: number;
  // Distance to the nearest join in the next section, over the spacing: median and 90th
  // percentile, whatever the link distance.
  nearest_over_spacing: { median: number; p90: number };
};

const median_of = (values: number[]): number => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const quantile_of = (values: number[], share: number): number => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
};

export function sections_readout(direction: SectionsOfDirection, links: SectionLinks): SectionsReadout {
  const used_sections = direction.sections.filter((section) => section.skip === null);
  const skipped: Record<SectionSkip, number> = { "no loop": 0, "not closed": 0, "too short": 0 };
  for (const section of direction.sections) if (section.skip !== null) skipped[section.skip]++;
  const per_section = used_sections.map((section) => section.joins.length);
  const rule_counts: Record<JoinRule, number> = { corner: 0, "S split": 0, "distance split": 0, fallback: 0 };
  for (const join of links.joins) rule_counts[join.rule]++;
  const all_lines = section_lines(links);
  const lines = all_lines.filter((line) => line.length >= 2);
  const nearest = links.nearest_mm.filter((distance) => !Number.isNaN(distance)).map((distance) => distance / direction.spacing_mm);
  return {
    section_count: direction.sections.length,
    used: used_sections.length,
    skipped,
    with_more_loops: used_sections.filter((section) => section.loop_count > 1).length,
    joins_per_section: { min: Math.min(...per_section), median: median_of(per_section), max: Math.max(...per_section) },
    join_count: links.joins.length,
    rule_counts,
    fallback_sections: used_sections.filter((section) => section.joins.some((join) => join.rule === "fallback")).length,
    lines: lines.length,
    lone_joins: all_lines.length - lines.length,
    line_length_median: median_of(lines.map((line) => line.length)),
    line_length_longest: lines.length === 0 ? 0 : Math.max(...lines.map((line) => line.length)),
    fallback_lines: lines.filter((line) => line.every((id) => links.joins[id].rule === "fallback")).length,
    open_share: links.joins.length === 0 ? 0 : links.is_open.filter((is_open) => is_open).length / links.joins.length,
    nearest_over_spacing: { median: median_of(nearest), p90: quantile_of(nearest, 0.9) },
  };
}

// ---- sharp mesh edges (plan step 10, Q28) ----
// Khoa's decision: the coarse mesh is the truth, so a corner of the bone is a mesh edge where its
// two triangles meet sharply. Do the sharp edges form lines, and are they the lines the sections'
// joins found?

// The 2D rule's corner limit, as the default (task, Q28).
export const EDGE_LIMIT_DEGREES = 24;

// One mesh edge between vertices a < b. `angle_degrees`: between the normals of its two triangles
// (0 = flat); NaN when the edge does not have exactly two triangles. `is_ridge`: the two triangles
// bend away from the inside (convex); false = a valley (concave).
export type MeshEdge = { a: number; b: number; angle_degrees: number; is_ridge: boolean; length_mm: number };

function triangle_normal(mesh: MeshTriangles, triangle: number): V3 {
  const [a, b, c] = [0, 1, 2].map((k) => mesh.positions[mesh.triangle_indices[3 * triangle + k]]);
  return v3_normalize(v3_cross(v3_sub(b, a), v3_sub(c, a)));
}

export function mesh_edges(mesh: MeshTriangles, world_per_mm: number): MeshEdge[] {
  const triangle_count = mesh.triangle_indices.length / 3;
  // Whether the triangles wind with their normals outwards: the signed volume is positive then.
  // The ridge test below needs outward normals.
  let volume = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const [a, b, c] = [0, 1, 2].map((k) => mesh.positions[mesh.triangle_indices[3 * triangle + k]]);
    volume += v3_dot(a, v3_cross(b, c));
  }
  const outward = volume >= 0 ? 1 : -1;
  const triangles_of_edge = new Map<string, number[]>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    for (let k = 0; k < 3; k++) {
      const a = mesh.triangle_indices[3 * triangle + k], b = mesh.triangle_indices[3 * triangle + ((k + 1) % 3)];
      const key = a < b ? `${a} ${b}` : `${b} ${a}`;
      triangles_of_edge.set(key, [...(triangles_of_edge.get(key) ?? []), triangle]);
    }
  }
  const edges: MeshEdge[] = [];
  for (const [key, triangles] of triangles_of_edge) {
    const [a, b] = key.split(" ").map(Number);
    const length_mm = v3_length(v3_sub(mesh.positions[a], mesh.positions[b])) / world_per_mm;
    if (triangles.length !== 2) {
      edges.push({ a, b, angle_degrees: NaN, is_ridge: false, length_mm });
      continue;
    }
    const first = v3_scale(triangle_normal(mesh, triangles[0]), outward), second = v3_scale(triangle_normal(mesh, triangles[1]), outward);
    const angle_degrees = (Math.acos(Math.max(-1, Math.min(1, v3_dot(first, second)))) * 180) / Math.PI;
    // The second triangle's third corner below the first triangle's plane: the surface bends
    // away from outside there, a ridge.
    const third = [0, 1, 2].map((k) => mesh.triangle_indices[3 * triangles[1] + k]).find((index) => index !== a && index !== b)!;
    const is_ridge = v3_dot(v3_sub(mesh.positions[third], mesh.positions[a]), first) < 0;
    edges.push({ a, b, angle_degrees, is_ridge, length_mm });
  }
  return edges;
}

export const is_sharp = (edge: MeshEdge, limit_degrees: number): boolean => edge.angle_degrees > limit_degrees;

// The numbers of the sharp edges at one limit.
// - `angles`: the spread of all edge angles (min, quartiles, max), and a count per 10 degrees,
//   to see whether a gap separates sharp from flat.
// - `groups`: connected sets of sharp edges (sharing a vertex): count, size in edges and length
//   in mm (median, largest).
// - `vertices_by_sharp_edges`: vertices with 1, 2, 3 or more sharp edges. All 2 would be clean
//   lines; many 3+ a net; many 1 loose ends.
export type SharpEdgesReadout = {
  edge_count: number;
  not_two_triangles: number;
  sharp: number;
  ridges: number;
  valleys: number;
  sharp_length_mm: number;
  angles: { min: number; q1: number; median: number; q3: number; max: number; per_10_degrees: number[] };
  groups: number;
  group_edges: { median: number; largest: number };
  group_length_mm: { median: number; largest: number };
  vertices_by_sharp_edges: { one: number; two: number; three_or_more: number };
};

export function sharp_edges_readout(edges: MeshEdge[], limit_degrees: number): SharpEdgesReadout {
  const angles = edges.map((edge) => edge.angle_degrees).filter((angle) => !Number.isNaN(angle));
  const sharp = edges.filter((edge) => is_sharp(edge, limit_degrees));
  const per_10_degrees = Array.from({ length: Math.max(1, Math.ceil(Math.max(...angles, 0) / 10)) }, () => 0);
  for (const angle of angles) per_10_degrees[Math.min(per_10_degrees.length - 1, Math.floor(angle / 10))]++;
  // Groups: union-find over the vertices of the sharp edges.
  const parent = new Map<number, number>();
  const root = (vertex: number): number => {
    while (parent.get(vertex)! !== vertex) vertex = parent.get(vertex)!;
    return vertex;
  };
  const sharp_count_at = new Map<number, number>();
  for (const edge of sharp) {
    for (const vertex of [edge.a, edge.b]) {
      if (!parent.has(vertex)) parent.set(vertex, vertex);
      sharp_count_at.set(vertex, (sharp_count_at.get(vertex) ?? 0) + 1);
    }
    parent.set(root(edge.a), root(edge.b));
  }
  const group_of = new Map<number, { edges: number; length_mm: number }>();
  for (const edge of sharp) {
    const group = group_of.get(root(edge.a)) ?? { edges: 0, length_mm: 0 };
    group.edges++;
    group.length_mm += edge.length_mm;
    group_of.set(root(edge.a), group);
  }
  const groups = [...group_of.values()];
  const counts = [...sharp_count_at.values()];
  const largest = (values: number[]): number => (values.length === 0 ? 0 : Math.max(...values));
  return {
    edge_count: edges.length,
    not_two_triangles: edges.length - angles.length,
    sharp: sharp.length,
    ridges: sharp.filter((edge) => edge.is_ridge).length,
    valleys: sharp.filter((edge) => !edge.is_ridge).length,
    sharp_length_mm: sharp.reduce((sum, edge) => sum + edge.length_mm, 0),
    angles: {
      min: Math.min(...angles),
      q1: quantile_of(angles, 0.25),
      median: median_of(angles),
      q3: quantile_of(angles, 0.75),
      max: Math.max(...angles),
      per_10_degrees,
    },
    groups: groups.length,
    group_edges: { median: median_of(groups.map((group) => group.edges)), largest: largest(groups.map((group) => group.edges)) },
    group_length_mm: { median: median_of(groups.map((group) => group.length_mm)), largest: largest(groups.map((group) => group.length_mm)) },
    vertices_by_sharp_edges: {
      one: counts.filter((count) => count === 1).length,
      two: counts.filter((count) => count === 2).length,
      three_or_more: counts.filter((count) => count >= 3).length,
    },
  };
}

// A corner join is "on" a sharp edge when it is within this of it (task, Q28).
export const JOIN_ON_EDGE_MM = 0.3;

// The sections of one direction against the sharp edges, three ways.
// - `corners_on_sharp`: share of corner joins within JOIN_ON_EDGE_MM of a sharp edge (does the
//   rule find only sharp edges?).
// - `sharp_length_covered`: share of the sharp edges' length that has a corner join on the edge
//   within one section spacing along it (does it find all of them?). Unfair to edges lying along
//   the planes: a stack cannot see an edge its planes do not cross.
// - `crossings_found`: the fairer one. Every place where a used section's plane crosses a sharp
//   edge is a corner the rule could have found; the share of them with a corner join within
//   JOIN_ON_EDGE_MM. `crossings_found_any_join`: the same with any join (an S split may sit there).
export type SharpAgainstSections = {
  corner_joins: number;
  corners_on_sharp: number;
  sharp_length_covered: number;
  crossings: number;
  crossings_found: number;
  crossings_found_any_join: number;
};

export function sharp_against_sections(
  mesh: MeshTriangles,
  edges: MeshEdge[],
  limit_degrees: number,
  direction: SectionsOfDirection,
  world_per_mm: number,
): SharpAgainstSections {
  const sharp = edges.filter((edge) => is_sharp(edge, limit_degrees));
  const ends = sharp.map((edge) => [mesh.positions[edge.a], mesh.positions[edge.b]]);
  const on_edge = JOIN_ON_EDGE_MM * world_per_mm;
  const used = direction.sections.filter((section) => section.skip === null);
  const corners = used.flatMap((section) => section.joins.filter((join) => join.rule === "corner"));
  const corners_on_sharp = corners.filter((join) => ends.some(([a, b]) => point_to_segment_distance(join.position, a, b) <= on_edge)).length;
  // Length covered: per sharp edge, the corner joins on it as positions along it, each covering
  // one spacing either way; the union of those stretches.
  const spacing = direction.spacing_mm * world_per_mm;
  let covered = 0, total = 0;
  ends.forEach(([a, b]) => {
    const length = v3_length(v3_sub(b, a));
    total += length;
    if (length === 0) return;
    const along = v3_scale(v3_sub(b, a), 1 / length);
    const stretches = corners
      .filter((join) => point_to_segment_distance(join.position, a, b) <= on_edge)
      .map((join) => v3_dot(v3_sub(join.position, a), along))
      .map((t): [number, number] => [Math.max(0, t - spacing), Math.min(length, t + spacing)])
      .sort((first, second) => first[0] - second[0]);
    let reached = 0;
    for (const [from, to] of stretches) {
      if (to > Math.max(from, reached)) covered += to - Math.max(from, reached);
      reached = Math.max(reached, to);
    }
  });
  // Crossings: as mesh_section_walks, a vertex on the plane counts as above it.
  let crossings = 0, found = 0, found_any = 0;
  for (const section of used) {
    for (const [a, b] of ends) {
      const height_a = v3_dot(direction.normal, a) - section.offset, height_b = v3_dot(direction.normal, b) - section.offset;
      if ((height_a >= 0) === (height_b >= 0)) continue;
      // Only crossings on the section's outline (its largest loop): the others are not seen.
      const point = v3_add(a, v3_scale(v3_sub(b, a), height_a / (height_a - height_b)));
      if (!section.outline!.some((outline_point) => v3_length(v3_sub(outline_point, point)) <= 1e-9 + 1e-6 * world_per_mm)) continue;
      crossings++;
      if (section.joins.some((join) => join.rule === "corner" && v3_length(v3_sub(join.position, point)) <= on_edge)) found++;
      if (section.joins.some((join) => v3_length(v3_sub(join.position, point)) <= on_edge)) found_any++;
    }
  }
  return {
    corner_joins: corners.length,
    corners_on_sharp: corners.length === 0 ? NaN : corners_on_sharp / corners.length,
    sharp_length_covered: total === 0 ? NaN : covered / total,
    crossings,
    crossings_found: crossings === 0 ? NaN : found / crossings,
    crossings_found_any_join: crossings === 0 ? NaN : found_any / crossings,
  };
}
