// The sections prototype (plan-first-block-on-a-mesh, step 9, in
// ~/notes/tasks/autodraw_draw_as_data/): cut a mesh into many flat sections along the three
// directions of its start box, run the 2D rule (curves_by_rules_2d, unchanged, at its default
// numbers) on each section's outline, map its joins back to 3D, and link each join to the nearest
// join in the next section. The question: do the joins stay steady from one section to the next,
// so that linked joins form lines on the surface? For the page test-sections-on-mesh; no DOM here,
// so a node script can print the same numbers. Units: world (mesh) units unless named _mm.
import { V2, V3, v3_add, v3_cross, v3_dot, v3_normalize, v3_scale, v3_sub, v3_length } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { StartBox } from "./first_block_on_mesh";
import { CURVE_VERTICES_2D, RULE_SMALLEST_STROKE_MM, RuleBreak, curves_by_rules_2d, loop_area, loop_length, loop_resampled, mesh_section_loops } from "./outer_bound_in_2d";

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
export type MeshSection = {
  number: number;
  offset: number;
  outline: V3[] | null;
  loop_count: number;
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
  const loops_3d = mesh_section_loops(mesh, normal, offset);
  const empty = { offset, outline: null, loop_count: loops_3d.length, outline_length_mm: 0, joins: [] };
  if (loops_3d.length === 0) return { ...empty, skip: "no loop" };
  const in_mm = (point: V3): V2 => ({ x: v3_dot(axis_x, point) / world_per_mm, y: v3_dot(axis_y, point) / world_per_mm });
  const loops = loops_3d.map((loop) => loop.map(in_mm));
  let largest = 0;
  loops.forEach((loop, k) => {
    if (loop_length(loop) > loop_length(loops[largest])) largest = k;
  });
  const outline = loops_3d[largest];
  let loop = loops[largest];
  const outline_length_mm = loop_length(loop);
  const with_outline = { ...empty, outline, outline_length_mm };
  if (!loop_is_closed(loop)) return { ...with_outline, skip: "not closed" };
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

// A rough test that mesh_section_loops closed the loop rather than stopping early (at a hole, or
// an edge used by more than two triangles): the step from its last point back to its first is no
// longer than its longest step. Not "a few median steps": the phalanx's shaft has triangles up to
// about 13 mm long, so one real step of a closed loop can be 20 times its median step. On a
// closed mesh (the phalanx is) every loop closes, so this should never skip a section there.
function loop_is_closed(loop: V2[]): boolean {
  if (loop.length < 3) return false;
  const longest_step = Math.max(...loop.slice(1).map((point, k) => Math.hypot(point.x - loop[k].x, point.y - loop[k].y)));
  const gap = Math.hypot(loop[0].x - loop[loop.length - 1].x, loop[0].y - loop[loop.length - 1].y);
  return gap <= longest_step * 1.000001;
}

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

// ---- the turned stack (plan Q26) ----

// How far the stack is turned to test whether the joins are the bone's or the cut's: a crease of
// the bone is found again by planes turned a little; a join that only comes from where the planes
// happen to cut the facets moves. 15 degrees: Khoa's number (Q26).
export const TURN_DEGREES = 15;

// v turned by `radians` about the unit axis k (Rodrigues).
function v3_turned_about(v: V3, k: V3, radians: number): V3 {
  const cos = Math.cos(radians), sin = Math.sin(radians);
  return v3_add(v3_add(v3_scale(v, cos), v3_scale(v3_cross(k, v), sin)), v3_scale(k, v3_dot(k, v) * (1 - cos)));
}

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
  const normal = v3_normalize(v3_turned_about(start_box.own_directions[axis], about, radians));
  const axis_x = v3_normalize(v3_turned_about(start_box.own_directions[(axis + 1) % 3], about, radians));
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
