// Node check for the end drag that keeps a line's shape (move_vertex_continuing_lines,
// ~/notes/tasks/autodraw_keep_line_shape/plan-keep-line-shape.md step 4). Run from tablet/:
//   node_modules/.bin/esbuild checks/check_keep_line_shape.ts --bundle --platform=node --format=esm --outfile=tmp/check_keep_line_shape.mjs && node tmp/check_keep_line_shape.mjs
// Works on copies of skull-zanatomy in memory (read-only). Each drag frame runs the passes the
// page runs after a pen move (enforce_midline, then update_pinned_vertex_positions).
// The ends are in two groups. Where a line's far end is pinned, that end moves after the line
// is shaped, so the line is right only once the pen lifts (lift_pen): that is where it is compared.

import { readFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import {
  StartLine, StrokeControlPoints, TabletDocument, VertexId, bezier_point, bezier_tangent, empty_document, enforce_midline,
  move_vertex_continuing_lines, pin_by_vertex, start_lines_at_vertex, stroke_by_id, stroke_control_points,
  stroke_world_handle_offsets, vertex_is_on_midline, vertex_is_pinned, vertex_position,
} from "../src/document";
import { settle_lines_after_vertex_drag, update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state } from "../src/persistence";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_lerp, v3_normalize, v3_scale, v3_sub } from "../src/math";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
}

const source = empty_document();
if (!apply_document_state(readFileSync("documents/skull-zanatomy.json", "utf8"), source, default_camera())) throw new Error("load failed");
// The passes have run by the time the pen lands in the page.
enforce_midline(source);
update_pinned_vertex_positions(source);

// One drag frame as the page runs it: the move, then the passes of request_render.
function drag_frame(doc: TabletDocument, vertex: VertexId, position: V3, start_lines: StartLine[], leading: number | null): void {
  move_vertex_continuing_lines(doc, vertex, position, start_lines, leading);
  enforce_midline(doc);
  update_pinned_vertex_positions(doc);
}
// What the page does when the pen lifts. It changes nothing on a vertex without a pinned far end.
let pen_lifts_not_settled = 0;
function lift_pen(doc: TabletDocument, vertex: VertexId, start_lines: StartLine[], leading: number | null): void {
  if (!settle_lines_after_vertex_drag(doc, vertex, start_lines, leading)) pen_lifts_not_settled++;
}

// The vertices an end drag can grab: stroke ends that are not pinned.
const drag_vertices = [...new Set(source.strokes.flatMap((stroke) => [stroke.p0_vertex, stroke.p3_vertex]))]
  .filter((vertex) => !vertex_is_pinned(source, vertex));
const vertices_with_a_pinned_far_end = new Set(drag_vertices.filter((vertex) =>
  start_lines_at_vertex(source, vertex).some((line) => vertex_is_pinned(source, line.staying_vertex))));
console.log(`skull-zanatomy: ${source.strokes.length} strokes, ${drag_vertices.length} draggable stroke ends, ${vertices_with_a_pinned_far_end.size} with a pinned far end`);

const reach = (curve: StrokeControlPoints, t: number): number => v3_length(v3_sub(bezier_point(curve, t), curve.p0));
const going_out = (curve: StrokeControlPoints, t: number): number => v3_dot(v3_sub(bezier_point(curve, t), curve.p0), bezier_tangent(curve, t));
// The limit by plain sampling (independent of the code under test): first t from 1 on where the
// curve stops getting further from its p0, or Infinity before `up_to`.
function sampled_limit(curve: StrokeControlPoints, up_to: number): number {
  for (let t = 1; t <= up_to; t += 1 / 4096) if (going_out(curve, t) <= 0) return t;
  return Infinity;
}
function blossom_piece(curve: StrokeControlPoints, t: number): StrokeControlPoints {
  const at = (a: number, b: number, c: number): V3 => {
    const q0 = v3_lerp(curve.p0, curve.p1, a), q1 = v3_lerp(curve.p1, curve.p2, a), q2 = v3_lerp(curve.p2, curve.p3, a);
    return v3_lerp(v3_lerp(q0, q1, b), v3_lerp(q1, q2, b), c);
  };
  return { p0: curve.p0, p1: at(0, 0, t), p2: at(0, t, t), p3: at(t, t, t) };
}
const bulge_over_chord = (points: StrokeControlPoints): number => {
  const chord = v3_length(v3_sub(points.p3, points.p0));
  const d0 = v3_sub(points.p1, v3_lerp(points.p0, points.p3, 1 / 3));
  const d3 = v3_sub(points.p2, v3_lerp(points.p0, points.p3, 2 / 3));
  return Math.max(v3_length(d0), v3_length(d3)) / chord;
};
// A stroke's points read from the end that stays (as StartLine.curve).
function points_from_staying_end(doc: TabletDocument, line: StartLine): StrokeControlPoints {
  const points = stroke_control_points(stroke_by_id(doc, line.stroke_id), doc);
  return line.dragged_end === "p3" ? points : { p0: points.p3, p1: points.p2, p2: points.p1, p3: points.p0 };
}
const pin_t_of = (doc: TabletDocument, vertex: VertexId): number => pin_by_vertex(doc, vertex)!.t;
// A direction across the chord in the midline plane for a midline vertex, else any.
function sideways(chord: V3, on_midline: boolean): V3 {
  const across = on_midline ? v3_cross(chord, v3(1, 0, 0)) : v3_cross(chord, v3(0.3, 1, 0.2));
  return v3_normalize(across);
}

// 1. Out and back: five frames out (sideways and longer), five back to the start point. Every
// line on the vertex gets its offsets back, every pin on them its start t. Measured against
// a drag frame that does not move the vertex: a smooth knot that is not smooth as stored is
// made smooth by the first frame of any drag (as by move_vertex), so its follower cannot
// come back to the stored numbers. Those lines are counted apart.
{
  let changed_by_a_still_frame = 0;
  const no_pinned_far_end = { name: "no pinned far end", drags: 0, worst_offset: 0, worst_where: "", worst_pin_t: 0, offset_bound: 1e-6, pin_t_bound: 1e-9 };
  // The far end rides on a line that the drag reshapes too, so the lines settle on each other, and
  // where they come to rest depends a little on the way there: coming back does not give the last
  // digits back. Measured: offsets 3.18e-6 of the chord (stroke 2584 on vertex 1568, 2e-4 mm),
  // pin t 8.98e-6. The bounds are about 10 times that.
  const pinned_far_end = { name: "pinned far end", drags: 0, worst_offset: 0, worst_where: "", worst_pin_t: 0, offset_bound: 3e-5, pin_t_bound: 1e-4 };
  const unsmooth_knots = source.smooth_knots.filter((knot) => {
    const handle = (stroke_id: number): V3 => {
      const points = stroke_control_points(stroke_by_id(source, stroke_id), source);
      return stroke_by_id(source, stroke_id).p0_vertex === knot.vertex ? v3_sub(points.p1, points.p0) : v3_sub(points.p2, points.p3);
    };
    const a = handle(knot.stroke_a), b = handle(knot.stroke_b);
    return v3_length(a) > 0 && v3_length(b) > 0 && 1 + v3_dot(v3_normalize(a), v3_normalize(b)) > 1e-9;
  });
  console.log(`  ${unsmooth_knots.length} of ${source.smooth_knots.length} smooth knots are not smooth as stored: ${unsmooth_knots.map((knot) => `vertex ${knot.vertex}`).join(", ")}`);
  for (const vertex of drag_vertices) {
    const doc = structuredClone(source);
    const start_lines = start_lines_at_vertex(doc, vertex);
    const first = start_lines.find((line) => v3_length(v3_sub(line.curve.p3, line.curve.p0)) > 0);
    if (first === undefined) continue;
    const start = vertex_position(doc, vertex);
    const chord = v3_sub(first.curve.p3, first.curve.p0);
    const on_midline = vertex_is_on_midline(doc, vertex);
    const along = on_midline ? v3(0, chord.y, chord.z) : chord;
    const out = v3_add(start, v3_add(v3_scale(along, 0.6), v3_scale(sideways(chord, on_midline), 0.3 * v3_length(chord))));
    const stored_offsets = start_lines.map((line) => ({ ...stroke_world_handle_offsets(stroke_by_id(doc, line.stroke_id), doc) }));
    const start_pins = start_lines.flatMap((line) => line.pins.map((pin) => ({ vertex: pin.vertex, t: pin_t_of(doc, pin.vertex) })));
    drag_frame(doc, vertex, start, start_lines, first.stroke_id);
    lift_pen(doc, vertex, start_lines, first.stroke_id);
    const still_offsets = start_lines.map((line) => ({ ...stroke_world_handle_offsets(stroke_by_id(doc, line.stroke_id), doc) }));
    for (let k = 1; k <= 5; k++) drag_frame(doc, vertex, v3_lerp(start, out, k / 5), start_lines, first.stroke_id);
    for (let k = 4; k >= 0; k--) drag_frame(doc, vertex, v3_lerp(start, out, k / 5), start_lines, first.stroke_id);
    lift_pen(doc, vertex, start_lines, first.stroke_id);
    const group = vertices_with_a_pinned_far_end.has(vertex) ? pinned_far_end : no_pinned_far_end;
    group.drags++;
    start_lines.forEach((line, i) => {
      const now = stroke_world_handle_offsets(stroke_by_id(doc, line.stroke_id), doc);
      const length = Math.max(v3_length(v3_sub(line.curve.p3, line.curve.p0)), 1e-9);
      const difference = (a: { d0: V3; d3: V3 }, b: { d0: V3; d3: V3 }): number => Math.max(v3_length(v3_sub(a.d0, b.d0)), v3_length(v3_sub(a.d3, b.d3))) / length;
      if (difference(still_offsets[i], stored_offsets[i]) > 1e-9) changed_by_a_still_frame++;
      const error = difference(now, still_offsets[i]);
      if (error > group.worst_offset) {
        group.worst_offset = error;
        group.worst_where = `stroke ${line.stroke_id} on vertex ${vertex}`;
      }
    });
    for (const pin of start_pins) group.worst_pin_t = Math.max(group.worst_pin_t, Math.abs(pin_t_of(doc, pin.vertex) - pin.t));
  }
  console.log(`  ${changed_by_a_still_frame} lines are changed by a drag frame that does not move the vertex (the knots above)`);
  for (const group of [no_pinned_far_end, pinned_far_end]) {
    check(`out and back gives the offsets back, ${group.name} (${group.drags} drags, worst error ${group.worst_offset.toExponential(2)} of the chord, ${group.worst_where})`, group.worst_offset < group.offset_bound);
    check(`out and back gives the start pin t, ${group.name} (worst ${group.worst_pin_t.toExponential(2)})`, group.worst_pin_t < group.pin_t_bound);
  }
}

// 2. Pen on the continuation (t = 1.2 of the line's own curve, before its limit): the old part
// lies on the start curve, every pin on the line keeps its world position.
{
  let tested = 0, skipped_midline = 0, skipped_limit = 0, skipped_moving_stay = 0;
  let worst_sample = 0, worst_pin = 0;
  for (const vertex of drag_vertices) {
    if (vertex_is_on_midline(source, vertex)) {
      skipped_midline++;
      continue;
    }
    for (const line of start_lines_at_vertex(source, vertex)) {
      const length = v3_length(v3_sub(line.curve.p3, line.curve.p0));
      if (length === 0) continue;
      if (sampled_limit(line.curve, 1.2) !== Infinity) {
        skipped_limit++;
        continue;
      }
      const doc = structuredClone(source);
      const start_lines = start_lines_at_vertex(doc, vertex);
      const pins_before = line.pins.map((pin) => vertex_position(doc, pin.vertex));
      const pen = bezier_point(line.curve, 1.2);
      const start = vertex_position(doc, vertex);
      for (let k = 1; k <= 4; k++) drag_frame(doc, vertex, v3_lerp(start, pen, k / 4), start_lines, line.stroke_id);
      lift_pen(doc, vertex, start_lines, line.stroke_id);
      // The end that stays moved (pinned on a line the drag reshaped): the line is turned
      // about it by the pin pass, so it is off the start curve by design.
      if (v3_length(v3_sub(vertex_position(doc, line.staying_vertex), line.curve.p0)) > 1e-12) {
        skipped_moving_stay++;
        continue;
      }
      tested++;
      const now = points_from_staying_end(doc, line);
      // The new curve's t / 1.2 is the start curve's t, for t in [0, 1].
      for (let i = 0; i <= 20; i++) {
        const t = i / 20;
        worst_sample = Math.max(worst_sample, v3_length(v3_sub(bezier_point(now, t / 1.2), bezier_point(line.curve, t))) / length);
      }
      line.pins.forEach((pin, i) => {
        worst_pin = Math.max(worst_pin, v3_length(v3_sub(vertex_position(doc, pin.vertex), pins_before[i])) / length);
      });
    }
  }
  console.log(`  pen on the continuation: ${tested} lines tested; skipped ${skipped_midline} midline vertices, ${skipped_limit} lines with a limit before t = 1.2, ${skipped_moving_stay} whose end that stays moved in the drag`);
  check(`old part lies on the start curve (worst ${worst_sample.toExponential(2)} of the chord)`, worst_sample < 1e-6);
  check(`pins on the line keep their world position (worst ${worst_pin.toExponential(2)} of the chord)`, worst_pin < 1e-6);
}

// How far d3 is out of the plane of the chord and d0, over the chord's length; 0 when d0 is
// on the chord (no plane).
function out_of_plane(chord: V3, d0: V3, d3: V3): number {
  const normal = v3_cross(chord, d0);
  if (v3_length(normal) < 1e-12 * v3_length(chord) * v3_length(chord)) return 0;
  return Math.abs(v3_dot(v3_normalize(normal), d3)) / v3_length(chord);
}

// 3. A sideways, longer drag of every vertex: one-handle lines keep equal offsets; offsets
// and chord stay coplanar on the lines that were coplanar as stored (a piece of a line that
// is not planar is not planar either).
{
  let one_handle_lines = 0, unequal = 0, worst_coplanar = 0, not_planar_as_stored = 0;
  for (const stroke of source.strokes) {
    const points = stroke_control_points(stroke, source);
    const offsets = stroke_world_handle_offsets(stroke, source);
    if (out_of_plane(v3_sub(points.p3, points.p0), offsets.d0, offsets.d3) > 1e-9) not_planar_as_stored++;
  }
  console.log(`  ${not_planar_as_stored} lines are not planar as stored`);
  for (const vertex of drag_vertices) {
    const doc = structuredClone(source);
    const start_lines = start_lines_at_vertex(doc, vertex);
    const first = start_lines.find((line) => v3_length(v3_sub(line.curve.p3, line.curve.p0)) > 0);
    if (first === undefined) continue;
    const chord = v3_sub(first.curve.p3, first.curve.p0);
    const on_midline = vertex_is_on_midline(doc, vertex);
    const along = on_midline ? v3(0, chord.y, chord.z) : chord;
    const start = vertex_position(doc, vertex);
    const pen = v3_add(start, v3_add(v3_scale(along, 0.8), v3_scale(sideways(chord, on_midline), 0.5 * v3_length(chord))));
    const was_planar = new Map(start_lines.map((line) => {
      const offsets = stroke_world_handle_offsets(stroke_by_id(doc, line.stroke_id), doc);
      return [line.stroke_id, out_of_plane(v3_sub(line.curve.p3, line.curve.p0), offsets.d0, offsets.d3) <= 1e-9] as const;
    }));
    for (let k = 1; k <= 3; k++) drag_frame(doc, vertex, v3_lerp(start, pen, k / 3), start_lines, first.stroke_id);
    lift_pen(doc, vertex, start_lines, first.stroke_id);
    for (const line of start_lines) {
      const stroke = stroke_by_id(doc, line.stroke_id);
      const offsets = stroke_world_handle_offsets(stroke, doc);
      if (stroke.has_one_handle === true) {
        one_handle_lines++;
        if (v3_length(v3_sub(offsets.d0, offsets.d3)) !== 0) unequal++;
      }
      if (was_planar.get(line.stroke_id) !== true) continue;
      const points = stroke_control_points(stroke, doc);
      worst_coplanar = Math.max(worst_coplanar, out_of_plane(v3_sub(points.p3, points.p0), offsets.d0, offsets.d3));
    }
  }
  check(`one-handle lines keep equal offsets (${one_handle_lines} lines dragged, ${unequal} unequal)`, unequal === 0);
  check(`offsets and chord stay coplanar (worst d3 out of plane ${worst_coplanar.toExponential(2)} of the chord)`, worst_coplanar < 1e-9);
}

// 4. A line that curls (its limit before t = 2): pulled to 3 chords along its own end
// direction, it reaches the pen, as the piece at its limit magnified.
{
  let curling = 0, worst_reach = 0, worst_shape = 0;
  for (const vertex of drag_vertices) {
    if (vertex_is_on_midline(source, vertex)) continue;
    for (const line of start_lines_at_vertex(source, vertex)) {
      const length = v3_length(v3_sub(line.curve.p3, line.curve.p0));
      if (length === 0) continue;
      const limit = sampled_limit(line.curve, 2);
      if (limit === Infinity) continue;
      const staying_pin = pin_by_vertex(source, line.staying_vertex);
      if (staying_pin !== null) continue;
      const pen = v3_add(line.curve.p0, v3_scale(v3_sub(line.curve.p3, line.curve.p0), 3 * Math.max(1, reach(line.curve, limit) / length)));
      const doc = structuredClone(source);
      const start_lines = start_lines_at_vertex(doc, vertex);
      const start = vertex_position(doc, vertex);
      for (let k = 1; k <= 4; k++) drag_frame(doc, vertex, v3_lerp(start, pen, k / 4), start_lines, line.stroke_id);
      lift_pen(doc, vertex, start_lines, line.stroke_id);
      curling++;
      const now = points_from_staying_end(doc, line);
      worst_reach = Math.max(worst_reach, v3_length(v3_sub(now.p3, pen)) / length);
      worst_shape = Math.max(worst_shape, Math.abs(bulge_over_chord(now) - bulge_over_chord(blossom_piece(line.curve, limit))));
    }
  }
  check(`a curling line reaches the pen past its limit (${curling} lines, worst miss ${worst_reach.toExponential(2)} of the chord)`, curling > 0 && worst_reach < 1e-9);
  check(`past the limit it is the piece at the limit magnified (worst bulge/chord difference ${worst_shape.toExponential(2)})`, worst_shape < 1e-3);
}

// 5. Trim past a pin: the pen at 0.2 of the chord from the end that stays. Every pin stays
// on its line, inside it, in order, and the outermost one is not trimmed off.
{
  let lines = 0, off_line = 0, out_of_order = 0, outside = 0;
  for (const vertex of drag_vertices) {
    if (vertex_is_on_midline(source, vertex)) continue;
    for (const line of start_lines_at_vertex(source, vertex)) {
      if (line.pins.length === 0) continue;
      const doc = structuredClone(source);
      const start_lines = start_lines_at_vertex(doc, vertex);
      const start = vertex_position(doc, vertex);
      const pen = v3_lerp(line.curve.p0, line.curve.p3, 0.2);
      for (let k = 1; k <= 4; k++) drag_frame(doc, vertex, v3_lerp(start, pen, k / 4), start_lines, line.stroke_id);
      lift_pen(doc, vertex, start_lines, line.stroke_id);
      lines++;
      const stroke = stroke_by_id(doc, line.stroke_id);
      const points = stroke_control_points(stroke, doc);
      const length = v3_length(v3_sub(points.p3, points.p0));
      const ordered = [...line.pins].sort((a, b) => a.t_from_staying_end - b.t_from_staying_end);
      let previous = -Infinity;
      for (const start_pin of ordered) {
        const pin = pin_by_vertex(doc, start_pin.vertex)!;
        if (pin.t < 0 || pin.t > 1) outside++;
        const from_staying = line.dragged_end === "p3" ? pin.t : 1 - pin.t;
        if (from_staying < previous) out_of_order++;
        previous = from_staying;
        if (v3_length(v3_sub(vertex_position(doc, pin.vertex), bezier_point(points, pin.t))) > 1e-9 * Math.max(1, length)) off_line++;
      }
    }
  }
  check(`a trim past a pin leaves every pin on its line, inside it and in order (${lines} lines: ${off_line} off, ${outside} outside, ${out_of_order} out of order)`, lines > 0 && off_line + outside + out_of_order === 0);
}

// 6. No jump: for every line and both ends, the pen is put at the distance of each bound of
// T (t_low, t = 1, t_high; found here by sampling), on either side of it, and then moved by
// 1e-6 of the chord along the start chord. The line's offsets must move by about that much,
// not by a part of the chord. The 1e-6 pull inward from the start is the case that jumped
// before on strokes 229 and 252.
{
  const epsilon = 1e-6;
  let pairs = 0, worst = 0;
  let worst_where = "";
  const coming_back: number[] = [];
  let skipped_midline = 0, square_root_steps = 0, jumps = 0, worst_step = 0;
  for (const vertex of drag_vertices) {
    // A pen along the chord leaves x = 0 there, and the midline pass then pulls the vertex
    // back with move_vertex (today's rule) and re-aims its knots: a step of its own at the
    // first move off the stored spot (stroke 18 on vertex 22: 6.5e-3 of the chord), not one
    // of T. Midline drags are left to the page.
    if (vertex_is_on_midline(source, vertex)) {
      skipped_midline++;
      continue;
    }
    for (const line of start_lines_at_vertex(source, vertex)) {
      const length = v3_length(v3_sub(line.curve.p3, line.curve.p0));
      if (length === 0) continue;
      const growing = going_out(line.curve, 1) > 0;
      if (!growing) coming_back.push(line.stroke_id);
      const distances = [length];
      if (growing) {
        let t_low = 1;
        while (t_low > 0 && going_out(line.curve, t_low) > 0) t_low -= 1 / 4096;
        distances.push(reach(line.curve, Math.max(t_low, 0)));
        const t_high = sampled_limit(line.curve, 50);
        if (t_high !== Infinity) distances.push(reach(line.curve, t_high));
      }
      const direction = v3_scale(v3_sub(line.curve.p3, line.curve.p0), 1 / length);
      for (const distance of distances) {
        for (const side of [-1e-4, 0, 1e-4]) {
          const doc = structuredClone(source);
          const start_lines = start_lines_at_vertex(doc, vertex);
          const pen_at = (d: number): V3 => v3_add(line.curve.p0, v3_scale(direction, d));
          const from = Math.max(distance + side * length, 1e-3 * length);
          drag_frame(doc, vertex, pen_at(from), start_lines, line.stroke_id);
          lift_pen(doc, vertex, start_lines, line.stroke_id);
          const before = { ...stroke_world_handle_offsets(stroke_by_id(doc, line.stroke_id), doc) };
          const change_for = (step: number): number => {
            drag_frame(doc, vertex, pen_at(from + step * length), start_lines, line.stroke_id);
            lift_pen(doc, vertex, start_lines, line.stroke_id);
            const now = stroke_world_handle_offsets(stroke_by_id(doc, line.stroke_id), doc);
            return Math.max(v3_length(v3_sub(now.d0, before.d0)), v3_length(v3_sub(now.d3, before.d3))) / length;
          };
          for (const step of [-epsilon, epsilon]) {
            const big = change_for(step);
            pairs++;
            worst_step = Math.max(worst_step, big);
            if (big < 1e-4) continue;
            // At the limit the distance has a maximum, so T moves with the square root of the
            // step there: steep, but it goes to 0 with the step. A jump does not: a step 10^4
            // times smaller still moves the line by 1e-4 of the chord.
            const tiny = change_for(step / 1e4);
            if (tiny < 1e-4) {
              square_root_steps++;
              continue;
            }
            jumps++;
            if (big > worst) {
              worst = big;
              worst_where = `stroke ${line.stroke_id} on vertex ${vertex} at ${(from / length).toFixed(4)} chords`;
            }
          }
        }
      }
    }
  }
  console.log(`  ${coming_back.length} line ends already coming back toward the end that stays (T = 1, magnified for the whole drag): strokes ${coming_back.join(", ")}`);
  console.log(`  ${square_root_steps} steps changed the line by more than 1e-4 of the chord (worst ${worst_step.toExponential(2)}) but go to 0 with the step (square root at the limit)`);
  check(`no jump across the bounds of T (${pairs} steps of 1e-6 of the chord, ${skipped_midline} midline vertices skipped, ${jumps} jumps${jumps > 0 ? `, worst ${worst.toExponential(2)} of the chord, ${worst_where}` : ""})`, jumps === 0);
}

// Cost: one frame of an end drag on the busiest vertex.
{
  const busiest = drag_vertices.reduce((best, vertex) => (start_lines_at_vertex(source, vertex).length > start_lines_at_vertex(source, best).length ? vertex : best));
  const doc = structuredClone(source);
  const start_lines = start_lines_at_vertex(doc, busiest);
  const start = vertex_position(doc, busiest);
  const began = performance.now();
  for (let k = 1; k <= 100; k++) move_vertex_continuing_lines(doc, busiest, v3_add(start, v3(0, 0.0001 * k, 0)), start_lines, null);
  console.log(`  cost: ${((performance.now() - began) / 100).toFixed(3)} ms a frame on vertex ${busiest} (${start_lines.length} lines)`);
}

check(`the lines settle at every pen lift (${pen_lifts_not_settled} did not)`, pen_lifts_not_settled === 0);
console.log(`  run time ${(performance.now() / 1000).toFixed(0)} s`);

console.log(failures === 0 ? "all checks pass" : `${failures} checks FAIL`);
if (failures > 0) process.exitCode = 1;
