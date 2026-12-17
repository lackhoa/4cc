// Page `test-sections-on-mesh` (pages/test-sections-on-mesh/): the sections prototype, step 9 of
// plan-first-block-on-a-mesh (in ~/notes/tasks/autodraw_draw_as_data/). Rough on purpose: a feel
// for whether the 2D rule's joins stay steady from one flat section of the phalanx to the next,
// no editing, no saving. This file only draws and handles input; the sections, joins, links and
// readout are in sections_on_mesh.ts.
//
// The 3D view is the one of test-first-block-on-mesh (mesh_view_3d.ts): the mesh shaded, far to
// near, a drag turns the camera. The section outlines, links and join dots are sorted in among the
// mesh triangles, each a little towards the eye (SECTION_ITEM_TOWARD_EYE_EDGES of a mean mesh
// edge) so a dot on the bone is not covered by the triangle it lies on, while the ones on the far
// side are still covered by the near side.
//
// Computed per number of sections when first shown, then kept; the link slider only relinks.
import { StartBox, start_box_half_diagonal, start_box_of_mesh } from "./first_block_on_mesh";
import { attach_right_drag_pan } from "./gestures";
import { V2, V3, v3_add, v3_dot, v3_length, v3_scale, v3_sub } from "./math";
import { MeshPictureTriangle, mesh_picture_triangles } from "./mesh_picture";
import { PictureItem, body_skeleton_object_mesh, mesh_triangle_item, turn_view_by_drag } from "./mesh_view_3d";
import { MeshTriangles, SideView, picture_point_mm, side_view_turned, side_view_where_mesh_is_thinnest } from "./outline_of_mesh";
import { WORLD_PER_MM } from "./reference_skull_view";
import {
  FOUND_AGAIN_FAR_MM,
  EDGE_LIMIT_DEGREES,
  FoundAgain,
  JOIN_ON_EDGE_MM,
  LINK_SIDEWAYS_MM,
  JOIN_RULES,
  JoinRule,
  MeshEdge,
  SECTION_SHORTEST_IN_STROKES,
  SectionLinks,
  SectionsOfDirection,
  SectionsReadout,
  SharpAgainstSections,
  SharpEdgesReadout,
  TURN_DEGREES,
  found_again,
  is_counted_loop,
  is_sharp,
  link_distance_mm,
  LoopsReadout,
  loops_readout,
  mesh_edges,
  section_links,
  sections_of_direction,
  sections_readout,
  sharp_against_sections,
  sharp_edges_readout,
  start_box_longest_first,
  turned_sections_of_direction,
} from "./sections_on_mesh";
import { RULE_SMALLEST_STROKE_MM } from "./outer_bound_in_2d";

const PAGE_NAME = "test-sections-on-mesh";
// The bones to choose from (plan Q30), by their URL name (?bone=...). The phalanx is the default,
// so steps 9 and 10 keep their numbers; Vertebra L3 is the one picked for the first look at
// splitting (the fork survey). One side only where there are two. Not Vertebra T8: its mesh does
// not close.
const BONES: Record<string, { label: string; object_name: string }> = {
  phalanx: { label: "proximal phalanx (finger)", object_name: "Proximal phalanx of second finger of hand.l" },
  l3: { label: "vertebra L3", object_name: "Vertebra L3" },
  c4: { label: "vertebra C4", object_name: "Vertebra C4" },
  sacrum: { label: "sacrum", object_name: "Sacrum" },
  scapula: { label: "scapula (left)", object_name: "Scapula.l" },
  hip: { label: "hip bone (left)", object_name: "Hip bone.l" },
  femur: { label: "femur (left)", object_name: "Femur.l" },
  humerus: { label: "humerus (left)", object_name: "Humerus.l" },
  first_rib: { label: "first rib (left)", object_name: "First rib.l" },
  sternum: { label: "body of sternum", object_name: "Body of sternum" },
};
const DEFAULT_BONE = "phalanx";
const bone_in_url = new URLSearchParams(window.location.search).get("bone");
const BONE_KEY = bone_in_url !== null && bone_in_url in BONES ? bone_in_url : DEFAULT_BONE;
const TEST_SHAPE = BONES[BONE_KEY];
// Every loop of a section (plan Q30), coloured by how many counted loops (closed, at least the
// shortest outline) its section has: 1 the outline colour of its direction, then 2, 3, 4 or more.
// Chosen by Claude: yellow, orange, white, apart from the direction colours (not red: that is the
// ridge colour of the sharp edges). The rest thin and grey.
const LOOP_COUNT_COLORS = ["255, 212, 59", "255, 146, 43", "255, 255, 255"];
// A section with 1 counted loop: as wide as the others, a calm green that stands apart from
// yellow, orange and white on the grey bone (the faint direction colour could not be seen).
const ONE_LOOP_COLOR = "81, 207, 102";
// The longest run's first and last section number, written next to those sections.
const RUN_LABEL_FONT = "12px sans-serif";
const RUN_LABEL_COLOR = "#ffffff";
const LOOP_ALPHA = 0.9;
const LOOP_WIDTH_PIXELS = 2;
const UNCOUNTED_LOOP_COLOR = "rgba(160, 160, 160, 0.6)";
// As on test-first-block-on-mesh.
const MARGIN_PIXELS = 30;
const FIRST_VIEW_ACROSS_DEGREES = 35;
const FIRST_VIEW_UP_DOWN_DEGREES = 25;
// Per direction (across the longest, middle, shortest side): the outlines and links. Chosen by
// Claude: blue, green, pink, apart from the rule colours of the dots.
const DIRECTION_COLORS = ["116, 192, 252", "140, 233, 154", "250, 162, 193"];
const DIRECTION_WORDS = ["across the longest side", "across the middle side", "across the shortest side"];
// The start box's own directions (the bone's principal axes), for the turned stacks.
const AXIS_WORDS = ["the long axis", "the middle axis", "the short axis"];
const OUTLINE_ALPHA = 0.35;
const LINK_ALPHA = 0.95;
// The dots, by rule. Chosen by Claude.
const RULE_COLORS: Record<JoinRule, string> = { corner: "#ffa94d", "S split": "#cc5de8", "distance split": "#22b8cf", fallback: "#ff3b5c" };
const JOIN_DOT_RADIUS_PIXELS = 3.5;
// Small and see-through: at 7 px solid white the rings hid the whole bone.
const OPEN_RING_RADIUS_PIXELS = 5;
const OPEN_RING_COLOR = "rgba(255, 255, 255, 0.6)";
// The turned stacks' joins (plan Q26): small squares, one colour per turn (about the first /
// second of the two other own directions). Chosen by Claude: white and yellow, apart from the
// rule and direction colours.
const TURNED_COLORS = ["#f8f9fa", "#fcc419"];
const TURNED_SQUARE_HALF_PIXELS = 2.5;
// The sharp mesh edges (plan Q28). Chosen by Claude: red for a ridge, deep blue for a valley,
// thicker than the links so the two can be told apart where they run together.
const RIDGE_COLOR = "#f03e3e";
const VALLEY_COLOR = "#4c6ef5";
const SHARP_EDGE_WIDTH_PIXELS = 4;
// How far towards the eye the section items are sorted, in mean mesh edges.
const SECTION_ITEM_TOWARD_EYE_EDGES = 0.5;

const canvas = document.getElementById("sections_canvas") as HTMLCanvasElement;
const status_line = document.getElementById("sections_status") as HTMLParagraphElement;
const direction_switches = [0, 1, 2].map((axis) => document.getElementById(`direction_${axis}`) as HTMLInputElement);
const section_count_slider = document.getElementById("section_count") as HTMLInputElement;
const section_count_shown = document.getElementById("section_count_shown") as HTMLSpanElement;
const link_sideways_slider = document.getElementById("link_sideways") as HTMLInputElement;
const link_sideways_shown = document.getElementById("link_sideways_shown") as HTMLSpanElement;
const show_outlines_switch = document.getElementById("show_outlines") as HTMLInputElement;
const show_turned_switch = document.getElementById("show_turned") as HTMLInputElement;
const edge_limit_slider = document.getElementById("edge_limit") as HTMLInputElement;
const edge_limit_shown = document.getElementById("edge_limit_shown") as HTMLSpanElement;
const show_sharp_switch = document.getElementById("show_sharp") as HTMLInputElement;
const sharp_readout_line = document.getElementById("sharp_readout") as HTMLParagraphElement;
const rule_key = document.getElementById("rule_key") as HTMLParagraphElement;
const readout_line = document.getElementById("sections_readout") as HTMLParagraphElement;
const bone_picker = document.getElementById("bone") as HTMLSelectElement;
const show_loops_switch = document.getElementById("show_loops") as HTMLInputElement;
const show_joins_switch = document.getElementById("show_joins") as HTMLInputElement;
const intro_bone = document.getElementById("intro_bone") as HTMLSpanElement;
const loops_key = document.getElementById("loops_key") as HTMLParagraphElement;

let shown_shape: { mesh: MeshTriangles; start_box: StartBox; mean_edge: number; edges: MeshEdge[] } | null = null;
let shown_view: SideView | null = null;
// How far right drags have moved the picture, CSS pixels.
let pan_pixels: V2 = { x: 0, y: 0 };
let shown_mesh_triangles: MeshPictureTriangle[] = [];
// The three directions' sections per number of sections, computed when first shown.
const sections_by_count = new Map<number, SectionsOfDirection[]>();
// Per number of sections: for each direction, its two turned stacks, turned about own direction
// (axis + 1) % 3 and (axis + 2) % 3.
const turned_by_count = new Map<number, SectionsOfDirection[][]>();
// The links of the directions shown now (index = axis), and of their turned stacks ([axis][turn]).
let shown_links: SectionLinks[] = [];
let shown_turned_links: SectionLinks[][] = [];

const about_axes_of = (axis: number): number[] => [(axis + 1) % 3, (axis + 2) % 3];

function show_status(text: string, is_error: boolean): void {
  status_line.textContent = text;
  status_line.classList.toggle("is_error", is_error);
}

function section_count(): number {
  return Number(section_count_slider.value);
}

function link_sideways_mm(): number {
  return Number(link_sideways_slider.value);
}

function edge_limit_degrees(): number {
  return Number(edge_limit_slider.value);
}

function shown_directions(): SectionsOfDirection[] {
  const count = section_count();
  if (!sections_by_count.has(count)) {
    sections_by_count.set(count, [0, 1, 2].map((axis) => sections_of_direction(shown_shape!.mesh, shown_shape!.start_box, axis, count, WORLD_PER_MM)));
  }
  return sections_by_count.get(count)!;
}

function turned_directions(): SectionsOfDirection[][] {
  const count = section_count();
  if (!turned_by_count.has(count)) {
    turned_by_count.set(
      count,
      [0, 1, 2].map((axis) => about_axes_of(axis).map((about_axis) => turned_sections_of_direction(shown_shape!.mesh, shown_shape!.start_box, axis, about_axis, count, WORLD_PER_MM))),
    );
  }
  return turned_by_count.get(count)!;
}

// Relink at the link distance shown and write the readout.
function relink(): void {
  if (shown_shape === null) return;
  section_count_shown.textContent = String(section_count());
  link_sideways_shown.textContent = link_sideways_mm().toFixed(1);
  edge_limit_shown.textContent = String(edge_limit_degrees());
  const link_mm_of = (stack: SectionsOfDirection): number => link_distance_mm(stack.spacing_mm, link_sideways_mm());
  const directions = shown_directions();
  shown_links = directions.map((direction) => section_links(direction, link_mm_of(direction), WORLD_PER_MM));
  const turned = turned_directions();
  shown_turned_links = turned.map((stacks) => stacks.map((stack) => section_links(stack, link_mm_of(stack), WORLD_PER_MM)));
  sharp_readout_line.textContent = sharp_text(sharp_edges_readout(shown_shape.edges, edge_limit_degrees()));
  readout_line.textContent = directions
    .map(
      (direction, axis) =>
        readout_text(direction, shown_links[axis], sections_readout(direction, shown_links[axis])) +
        "\n" +
        loops_text(loops_readout(direction)) +
        "\n" +
        against_text(sharp_against_sections(shown_shape!.mesh, shown_shape!.edges, edge_limit_degrees(), direction, WORLD_PER_MM)) +
        turned[axis].map((stack, turn) => "\n" + turned_text(direction, shown_links[axis], stack, shown_turned_links[axis][turn])).join(""),
    )
    .join("\n\n");
}

const percent = (share: number): string => (Number.isNaN(share) ? "-" : `${Math.round(100 * share)} %`);

function sharp_text(readout: SharpEdgesReadout): string {
  const { min, q1, median, q3, max, per_10_degrees } = readout.angles;
  const { one, two, three_or_more } = readout.vertices_by_sharp_edges;
  return (
    `Sharp mesh edges at ${edge_limit_degrees()}°: ${readout.sharp} of ${readout.edge_count} edges (${readout.ridges} ridges, ${readout.valleys} valleys), ${readout.sharp_length_mm.toFixed(0)} mm in all` +
    (readout.not_two_triangles > 0 ? `; ${readout.not_two_triangles} edges do not have two triangles` : "") +
    `.\nAngle between the two triangles of an edge: least ${min.toFixed(1)}°, a quarter below ${q1.toFixed(1)}°, half below ${median.toFixed(1)}°, three quarters below ${q3.toFixed(1)}°, most ${max.toFixed(1)}°. ` +
    `Edges per 10°: ${per_10_degrees.map((count, k) => `${10 * k}-${10 * (k + 1)}: ${count}`).join(", ")}.\n` +
    `They make ${readout.groups} connected group${readout.groups === 1 ? "" : "s"}:median ${readout.group_edges.median} edges (${readout.group_length_mm.median.toFixed(1)} mm), largest ${readout.group_edges.largest} edges (${readout.group_length_mm.largest.toFixed(1)} mm). ` +
    `Mesh points with 1 sharp edge (a loose end): ${one}; with 2 (on a line): ${two}; with 3 or more (a fork): ${three_or_more}.`
  );
}

// Where the sections alone would split the bone (plan Q30). Section numbers from 1.
function loops_text(readout: LoopsReadout): string {
  return (
    `Split: ${readout.split_sections} used sections cut 2 or more closed loops of at least ${SECTION_SHORTEST_IN_STROKES * RULE_SMALLEST_STROKE_MM} mm; most loops in one section ${readout.most_loops}; ` +
    (readout.run === null ? "no run." : `longest run ${readout.run.length} sections in a row, section ${readout.run.first + 1} to ${readout.run.last + 1}.`)
  );
}

function against_text(against: SharpAgainstSections): string {
  return (
    `Against the sharp edges: ${percent(against.corners_on_sharp)} of the ${against.corner_joins} corner joins are within ${JOIN_ON_EDGE_MM} mm of a sharp edge. ` +
    `${percent(against.sharp_length_covered)} of the sharp edges' length has a corner join on it within a section spacing. ` +
    `The planes cross a sharp edge on the outline ${against.crossings} times; ${percent(against.crossings_found)} of those have a corner join there (${percent(against.crossings_found_any_join)} any join).`
  );
}

// What the stack turned by TURN_DEGREES finds again, both ways.
function turned_text(direction: SectionsOfDirection, links: SectionLinks, stack: SectionsOfDirection, stack_links: SectionLinks): string {
  const there = found_again(links.joins, stack_links, WORLD_PER_MM);
  const back = found_again(stack_links.joins, links, WORLD_PER_MM);
  const both =(found: FoundAgain): string =>
    `nearest join median ${found.nearest.median_mm.toFixed(2)} mm, largest ${found.nearest.largest_mm.toFixed(2)} mm, ${percent(found.nearest.share_far)} further than ${FOUND_AGAIN_FAR_MM} mm; ` +
    `nearest line median ${found.to_line.median_mm.toFixed(2)} mm, largest ${found.to_line.largest_mm.toFixed(2)} mm, ${percent(found.to_line.share_far)} further than ${FOUND_AGAIN_FAR_MM} mm`;
  return (
    `Turned ${TURN_DEGREES}° about ${AXIS_WORDS[stack.turn!.about_axis]}: ${stack_links.joins.length} joins (here ${links.joins.length}), a section every ${stack.spacing_mm.toFixed(2)} mm (here ${direction.spacing_mm.toFixed(2)}). ` +
    `Each join here to the turned ones: ${both(there)}. Each turned join to the ones here: ${both(back)}.`
  );
}

function readout_text(direction: SectionsOfDirection, links: SectionLinks, readout: SectionsReadout): string {
  const skipped = Object.entries(readout.skipped)
    .filter(([, count]) => count > 0)
    .map(([why, count]) => `${count} ${why}`)
    .join(", ");
  const { min, median, max } = readout.joins_per_section;
  return (
    `${DIRECTION_WORDS[direction.axis]} (side ${direction.side_mm.toFixed(1)} mm, a section every ${direction.spacing_mm.toFixed(2)} mm, link distance ${links.link_distance_mm.toFixed(2)} mm):\n` +
    `${readout.used} of ${readout.section_count} sections used` +
    (skipped === "" ? "" : `, skipped: ${skipped}`) +
    `. ${readout.with_more_loops} used sections cut more than one loop (only the largest is used).\n` +
    `Joins per section: least ${min}, median ${median}, most ${max}; ${readout.join_count} joins: ` +
    JOIN_RULES.map((rule) => `${readout.rule_counts[rule]} ${rule}`).join(", ") +
    `. ${readout.fallback_sections} sections had no corner and used the fallback ends.\n` +
    `${readout.lines} lines of 2 or more joins: median ${Number.isNaN(readout.line_length_median) ? "-" : readout.line_length_median} sections long, longest ${readout.line_length_longest}` +
    (readout.fallback_lines > 0 ? ` (${readout.fallback_lines} of them only fallback ends: they line up because every section starts at the same side, not because of the bone)` : "") +
    `. ${readout.lone_joins} joins are linked to nothing. ${percent(readout.open_share)} of the joins have a ring.\n` +
    `The nearest join in the next section is, over the spacing: median ${readout.nearest_over_spacing.median.toFixed(2)}, 90 % below ${readout.nearest_over_spacing.p90.toFixed(2)} (1 would be straight across).`
  );
}

function draw(): void {
  const device_pixel_ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * device_pixel_ratio);
  canvas.height = Math.round(canvas.clientHeight * device_pixel_ratio);
  const context = canvas.getContext("2d")!;
  context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
  context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (shown_shape === null || shown_view === null) return;
  // As test-first-block-on-mesh: one scale, the start box's half diagonal fits the canvas.
  const room = Math.min(canvas.clientWidth, canvas.clientHeight) - 2 * MARGIN_PIXELS;
  if (room <= 0) return;
  const pixels_per_mm = room / (2 * (start_box_half_diagonal(shown_shape.start_box) / WORLD_PER_MM));
  const canvas_point = (point_mm: V2): V2 => ({ x: canvas.clientWidth / 2 + pan_pixels.x + point_mm.x * pixels_per_mm, y: canvas.clientHeight / 2 + pan_pixels.y - point_mm.y * pixels_per_mm });
  const view = shown_view;
  const canvas_point_of_world = (position: V3): V2 => canvas_point(picture_point_mm(view, position, 1 / WORLD_PER_MM));
  const toward_eye = SECTION_ITEM_TOWARD_EYE_EDGES * shown_shape.mean_edge;
  const depth_of = (position: V3): number => v3_dot(position, view.view_direction) - toward_eye;

  const items: PictureItem[] = shown_mesh_triangles.map((triangle) => mesh_triangle_item(triangle, canvas_point));
  // The sharp mesh edges (plan Q28), thick, sorted like the links so the near side hides the far.
  if (show_sharp_switch.checked) {
    const positions = shown_shape.mesh.positions;
    for (const edge of shown_shape.edges) {
      if (!is_sharp(edge, edge_limit_degrees())) continue;
      const a = positions[edge.a], b = positions[edge.b];
      const color = edge.is_ridge ? RIDGE_COLOR : VALLEY_COLOR;
      items.push({ depth: depth_of(v3_scale(v3_add(a, b), 0.5)), draw_item: (item_context) => draw_segment(item_context, canvas_point_of_world(a), canvas_point_of_world(b), color, SHARP_EDGE_WIDTH_PIXELS) });
    }
  }
  const directions = shown_directions();
  const run_labels: { point: V2; text: string }[] = [];
  for (const axis of [0, 1, 2]) {
    if (!direction_switches[axis].checked) continue;
    const direction = directions[axis];
    const links = shown_links[axis];
    const color = DIRECTION_COLORS[axis];
    // Every loop of each section (plan Q30), instead of the largest only: the counted ones coloured
    // by how many of them their section has, the rest thin and grey. An open walk has no closing
    // side.
    if (show_loops_switch.checked) {
      for (const section of direction.sections) {
        const counted = section.loops.filter(is_counted_loop).length;
        const counted_color = `rgba(${counted >= 2 ? LOOP_COUNT_COLORS[Math.min(counted, 4) - 2] : ONE_LOOP_COLOR}, ${LOOP_ALPHA})`;
        for (const loop of section.loops) {
          const is_counted = is_counted_loop(loop);
          const loop_color = is_counted ? counted_color : UNCOUNTED_LOOP_COLOR;
          const width = is_counted ? LOOP_WIDTH_PIXELS : 1;
          const points = loop.points;
          const side_count = loop.closed ? points.length : points.length - 1;
          for (let k = 0; k < side_count; k++) {
            const from = points[k], to = points[(k + 1) % points.length];
            items.push({ depth: depth_of(v3_scale(v3_add(from, to), 0.5)), draw_item: (item_context) => draw_segment(item_context, canvas_point_of_world(from), canvas_point_of_world(to), loop_color, width) });
          }
        }
      }
    }
    // The outlines, faint, one item per side so they sort with the triangles.
    else if (show_outlines_switch.checked) {
      for (const section of direction.sections) {
        if (section.outline === null) continue;
        const outline = section.outline;
        const alpha = section.skip === null ? OUTLINE_ALPHA : OUTLINE_ALPHA / 3;
        outline.forEach((from, k) => {
          const to = outline[(k + 1) % outline.length];
          items.push({ depth: depth_of(v3_scale(v3_add(from, to), 0.5)), draw_item: (item_context) => draw_segment(item_context, canvas_point_of_world(from), canvas_point_of_world(to), `rgba(${color}, ${alpha})`, 1) });
        });
      }
    }
    // The longest split run's first and last section number, next to the section's largest loop
    // (at its rightmost point on the picture), drawn last so nothing covers them.
    const run = show_loops_switch.checked ? loops_readout(direction).run : null;
    if (run !== null) {
      for (const number of new Set([run.first, run.last])) {
        const outline = direction.sections[number].outline!;
        const point = outline.map(canvas_point_of_world).reduce((best, next) => (next.x > best.x ? next : best));
        run_labels.push({ point, text: String(number + 1) });
      }
    }
    if (show_joins_switch.checked) {
      // The links.
      links.next.forEach((to, from) => {
        if (to === -1) return;
        const a = links.joins[from].position, b = links.joins[to].position;
        items.push({ depth: depth_of(v3_scale(v3_add(a, b), 0.5)), draw_item: (item_context) => draw_segment(item_context, canvas_point_of_world(a), canvas_point_of_world(b), `rgba(${color}, ${LINK_ALPHA})`, 2.5) });
      });
      // The joins, a little nearer than the links so a dot sits on its line.
      links.joins.forEach((join, id) => {
        const is_open = links.is_open[id];
        items.push({ depth: depth_of(join.position) - toward_eye / 10, draw_item: (item_context) => draw_join(item_context, canvas_point_of_world(join.position), join.rule, is_open, color) });
      });
    }
    // The turned stacks' joins, small squares, nearer still so they show on top of a dot at the
    // same place (a join found again).
    if (show_turned_switch.checked) {
      shown_turned_links[axis].forEach((turned_links, turn) => {
        for (const join of turned_links.joins) {
          items.push({ depth: depth_of(join.position) - toward_eye / 5, draw_item: (item_context) => draw_turned_join(item_context, canvas_point_of_world(join.position), TURNED_COLORS[turn]) });
        }
      });
    }
  }
  items.sort((first, second) => second.depth - first.depth);
  for (const item of items) item.draw_item(context);
  context.font = RUN_LABEL_FONT;
  context.fillStyle = RUN_LABEL_COLOR;
  context.textBaseline = "middle";
  for (const label of run_labels) context.fillText(label.text, label.point.x + 4, label.point.y);
}

function draw_segment(context: CanvasRenderingContext2D, from: V2, to: V2, color: string, width: number): void {
  context.beginPath();
  context.moveTo(from.x, from.y);
  context.lineTo(to.x, to.y);
  context.strokeStyle = color;
  context.lineWidth = width;
  context.lineCap = "round";
  context.stroke();
}

function draw_join(context: CanvasRenderingContext2D, point: V2, rule: JoinRule, is_open: boolean, direction_color: string): void {
  if (is_open) {
    context.beginPath();
    context.arc(point.x, point.y, OPEN_RING_RADIUS_PIXELS, 0, 2 * Math.PI);
    context.strokeStyle = OPEN_RING_COLOR;
    context.lineWidth = 1;
    context.stroke();
  }
  context.beginPath();
  context.arc(point.x, point.y, JOIN_DOT_RADIUS_PIXELS, 0, 2 * Math.PI);
  context.fillStyle = RULE_COLORS[rule];
  context.fill();
  // Its direction's shade round it, so crossing lines of two directions can be told apart.
  context.strokeStyle = `rgb(${direction_color})`;
  context.lineWidth = 1;
  context.stroke();
}

function draw_turned_join(context: CanvasRenderingContext2D, point: V2, color: string): void {
  context.fillStyle = color;
  context.fillRect(point.x - TURNED_SQUARE_HALF_PIXELS, point.y - TURNED_SQUARE_HALF_PIXELS, 2 * TURNED_SQUARE_HALF_PIXELS, 2 * TURNED_SQUARE_HALF_PIXELS);
}

function show_rule_key(): void {
  rule_key.innerHTML =
    "Dots by rule: " +
    JOIN_RULES.map((rule) => `<span class="key" style="background:${RULE_COLORS[rule]}"></span> ${rule}`).join(" &nbsp; ") +
    ". Outlines and lines by direction: " +
    [0, 1, 2].map((axis) => `<span class="key" style="background:rgb(${DIRECTION_COLORS[axis]})"></span> ${DIRECTION_WORDS[axis]}`).join(" &nbsp; ") +
    `. A white ring: a join with no partner. Sections shorter than ${SECTION_SHORTEST_IN_STROKES * RULE_SMALLEST_STROKE_MM} mm are skipped (outline fainter). ` +
    `Small squares: the joins of the same sections turned by ${TURN_DEGREES}° about one of the two other axes, ` +
    `<span class="key" style="background:${TURNED_COLORS[0]}"></span> about the first and ` +
    `<span class="key" style="background:${TURNED_COLORS[1]}"></span> about the second ` +
    `(across the longest side: first the middle axis, then the short axis; across the middle side: the short, then the long axis; across the shortest side: the long, then the middle axis). ` +
    `Thick lines: the sharp mesh edges, <span class="key" style="background:${RIDGE_COLOR}"></span> ridge (bulging out) and ` +
    `<span class="key" style="background:${VALLEY_COLOR}"></span> valley (dipping in).`;
  loops_key.innerHTML =
    `Every loop of a section, by how many closed loops of at least ${SECTION_SHORTEST_IN_STROKES * RULE_SMALLEST_STROKE_MM} mm the section has: <span class="key" style="background:rgb(${ONE_LOOP_COLOR})"></span> 1 &nbsp; ` +
    ["2", "3", "4 or more"].map((words, k) => `<span class="key" style="background:rgb(${LOOP_COUNT_COLORS[k]})"></span> ${words}`).join(" &nbsp; ") +
    `. Thin grey: a loop that is shorter or not closed. White numbers: the first and last section of the longest run with 2 or more.`;
}

for (const direction_switch of direction_switches) direction_switch.addEventListener("change", draw);
show_outlines_switch.addEventListener("change", draw);
show_loops_switch.addEventListener("change", draw);
show_joins_switch.addEventListener("change", draw);
// A new bone: reload the page with it in the URL, so a link can go straight to it.
bone_picker.addEventListener("change", () => {
  const url = new URL(window.location.href);
  url.searchParams.set("bone", bone_picker.value);
  window.location.href = url.toString();
});
show_turned_switch.addEventListener("change", draw);
// Only the number while dragging: a new count cuts 9 stacks (3 directions, each also turned 2
// ways), about 1 s at 20 sections, so recomputing on every step of a drag would freeze the page.
section_count_slider.addEventListener("input", () => {
  section_count_shown.textContent = String(section_count());
});
section_count_slider.addEventListener("change", () => {
  relink();
  draw();
});
link_sideways_slider.addEventListener("input", () => {
  relink();
  draw();
});
show_sharp_switch.addEventListener("change", draw);
// Cheap (the edge angles are kept; only the readout's crossings walk the sections again), so on
// every step of a drag.
edge_limit_slider.addEventListener("input", () => {
  relink();
  draw();
});

function turn_shown_view(across_radians: number, up_down_radians: number): void {
  shown_view = side_view_turned(shown_view!, across_radians, up_down_radians);
  shown_mesh_triangles = mesh_picture_triangles(shown_shape!.mesh, shown_view, 1 / WORLD_PER_MM);
  draw();
}

turn_view_by_drag(canvas, () => shown_shape !== null, turn_shown_view);
attach_right_drag_pan(canvas, (delta_x, delta_y) => {
  pan_pixels = { x: pan_pixels.x + delta_x, y: pan_pixels.y + delta_y };
  draw();
});
window.addEventListener("resize", draw);

// The mean length of the mesh's triangle sides, in world units (for the depth bias).
function mean_edge_of_mesh(mesh: MeshTriangles): number {
  let sum = 0;
  for (let corner = 0; corner < mesh.triangle_indices.length; corner++) {
    const next = corner % 3 === 2 ? corner - 2 : corner + 1;
    sum += v3_length(v3_sub(mesh.positions[mesh.triangle_indices[corner]], mesh.positions[mesh.triangle_indices[next]]));
  }
  return sum / Math.max(1, mesh.triangle_indices.length);
}

async function show_test_shape(): Promise<void> {
  // The defaults live in sections_on_mesh.ts (the report script uses them too), not in the HTML.
  edge_limit_slider.value = String(EDGE_LIMIT_DEGREES);
  link_sideways_slider.value = String(LINK_SIDEWAYS_MM);
  bone_picker.innerHTML = Object.entries(BONES)
    .map(([key, bone]) => `<option value="${key}"${key === BONE_KEY ? " selected" : ""}>${bone.label}</option>`)
    .join("");
  intro_bone.textContent = `The ${TEST_SHAPE.label}`;
  // Every bone but the phalanx opens on the split look (plan Q30): the longest side only, every
  // loop, no joins, lines or sharp edges. The phalanx keeps the look of steps 9 and 10 (the HTML's).
  // Set both ways: a browser may keep the switches' last state over a reload.
  const is_split_look = BONE_KEY !== DEFAULT_BONE;
  show_loops_switch.checked = is_split_look;
  show_joins_switch.checked = !is_split_look;
  show_sharp_switch.checked = !is_split_look;
  direction_switches[1].checked = !is_split_look;
  direction_switches[2].checked = !is_split_look;
  show_rule_key();
  show_status(`loading ${TEST_SHAPE.label} ...`, false);
  const mesh = await body_skeleton_object_mesh(PAGE_NAME, TEST_SHAPE.object_name);
  if (typeof mesh === "string") {
    console.error(`${PAGE_NAME}: ${mesh}`);
    show_status(mesh, true);
    return;
  }
  // Longest side first, so "across the longest side" is the largest box size on every bone (the
  // phalanx's box already is).
  const start_box = start_box_longest_first(start_box_of_mesh(mesh));
  shown_shape = { mesh, start_box, mean_edge: mean_edge_of_mesh(mesh), edges: mesh_edges(mesh, WORLD_PER_MM) };
  const degrees = Math.PI / 180;
  shown_view = side_view_turned({ ...side_view_where_mesh_is_thinnest(mesh), centre: start_box.centre }, FIRST_VIEW_ACROSS_DEGREES * degrees, FIRST_VIEW_UP_DOWN_DEGREES * degrees);
  pan_pixels = { x: 0, y: 0 };
  shown_mesh_triangles = mesh_picture_triangles(mesh, shown_view, 1 / WORLD_PER_MM);
  show_status(
    `${TEST_SHAPE.label}: start box ${start_box.half_sizes.map((half_size) => ((2 * half_size) / WORLD_PER_MM).toFixed(1)).join(" x ")} mm, ` +
      `${mesh.triangle_indices.length / 3} triangles, mean triangle side ${(shown_shape.mean_edge / WORLD_PER_MM).toFixed(2)} mm. ` +
      `Note: the mesh is coarse, so a section's outline is a polygon with a point every few mm (1.5 to 2.5 mm on the phalanx), and most corners the rule finds are corners of that polygon.`,
    false,
  );
  relink();
  draw();
}

show_test_shape().catch((error) => {
  console.error(`${PAGE_NAME}: failed`, error);
  show_status(`failed: ${error instanceof Error ? error.message : String(error)}`, true);
});
