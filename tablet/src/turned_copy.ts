// The turned copy: a posed copy (posed_copy.ts) whose surfaces and lines are not made again from the
// turned points of the drawing. They are finished once, at rest, and a pose turns their points, each by
// the weights of its place at rest. No pin is put back: a pinned point turns like the line it is on.
// The page makes every posed copy this way, unless a check switches it off (sketchpad.ts debug_set_poses_turn_finished_surfaces).
// The blink and the moved shape change her at rest (rest_in_shape), and that is turned. The eyeballs turn with their bone.
import {
  EYEBALL_BONE_ID, Layer, MIRRORED_EYEBALL_BONE_ID, Patch, PatchId, SKULL_BONE_ID, Stroke, StrokeId, TabletDocument, VertexId,
  bezier_point, bezier_tangent, mirrored_across_midline, patch_has_mirrored_picture, patch_layer, set_blink_weight, set_moved_shape_mix, set_stroke_world_handle_offsets,
  set_vertex_world_position, stroke_by_id, stroke_control_points, stroke_has_mirrored_picture, stroke_world_handle_offsets, vertex_by_id, vertex_world_position,
} from "./document";
import { V3, v3_add, v3_cross, v3_length, v3_normalize, v3_scale, v3_sub } from "./math";
import {
  PatchFill, Side, SurfaceGrid, begin_patch_geometry_check_pass, cached_patch_geometry, document_patch_geometry_cache, on_surface_stroke_samples, set_on_surface_samples_trusted, set_shared_strokes,
  set_turned_line_samples, set_turned_line_tangents, take_built_patch_geometries, take_turned_patch_grids, update_pinned_vertex_positions,
} from "./patch";
import {
  ArmJoints, ArmTurnWeights, BodyPose, HeadTurnWeights, TURNED_HEAD_BONE_ID, arm_joints_if_named, arm_turn_weights, build_all_patches, smooth_neck_head_turn_weights,
  third_of_the_way, turned_at_arm_joints, turned_head_bone, turned_with_head,
} from "./posed_copy";
import { StiffTurn, StrokeAtRest, SurfaceTurn, set_strokes_at_rest_of_copy, set_surface_from_rest } from "./turned_from_rest";

// How much a point takes of the joints of its part, from 0 to 1.
type PointWeights = { part: "head"; weights: HeadTurnWeights } | { part: "arm"; weights: ArmTurnWeights };
// Which way a line or a surface goes in a pose: it stays, it moves as one stiff piece, or it bends.
type Motion = { kind: "stays" } | { kind: "moves"; weights: PointWeights } | { kind: "bends"; weights: PointWeights[] };
// `ahead`: for a line that bends, a point a little way along the line from each sample.
// `rest`, here and of a surface: the document it was finished in; rest_in_shape shares what it leaves as it is.
type LineAtRest = { stroke: Stroke; rest: TabletDocument; samples: V3[]; motion: Motion; ahead: { point: V3; weights: PointWeights }[] };
// At a border point of a surface that bends: two directions square to its normal, as points a little way along them.
type BorderNormalAtRest = { point_a: V3; weights_a: PointWeights; point_b: V3; weights_b: PointWeights };
type SurfaceAtRest = { rest: TabletDocument; patch: Patch; fill: PatchFill; grid: SurfaceGrid; motion: Motion; bending_normals: (BorderNormalAtRest | null)[] };
// `joints`: null = no arm with named joints, so nothing takes a turn of them.
type FinishedAtRest = { joints: ArmJoints | null; lines: Map<StrokeId, LineAtRest>; surfaces: Map<PatchId, SurfaceAtRest>; layer_by_vertex: Map<VertexId, Layer>; stroke_at_rest_by_id: Map<StrokeId, StrokeAtRest> };

const LINE_PIECES = 24; // as a ribbon has (ribbon.ts RIBBON_SAMPLES)
const NORMAL_STEP = 1e-5; // meters, also along a line

function weights_at(layer: Layer, point: V3, joints: ArmJoints | null): PointWeights {
  if (layer !== "arm") return { part: "head", weights: smooth_neck_head_turn_weights(layer, point) };
  if (joints === null) return { part: "arm", weights: { elbow: 0, forearm_twist: 0, wrist: 0 } };
  return { part: "arm", weights: arm_turn_weights(mirrored_across_midline(point), joints) };
}

function weights_equal(a: PointWeights, b: PointWeights): boolean {
  if (a.part === "head" && b.part === "head") return a.weights.skull_joint === b.weights.skull_joint && a.weights.base_joint === b.weights.base_joint;
  if (a.part === "arm" && b.part === "arm") {
    return a.weights.elbow === b.weights.elbow && a.weights.forearm_twist === b.weights.forearm_twist && a.weights.wrist === b.weights.wrist;
  }
  return false;
}

function weights_are_zero(weights: PointWeights): boolean {
  return Object.values(weights.weights).every((weight) => weight === 0);
}

function motion_of(weights: PointWeights[]): Motion {
  if (!weights.every((candidate) => weights_equal(candidate, weights[0]))) return { kind: "bends", weights };
  if (weights_are_zero(weights[0])) return { kind: "stays" };
  return { kind: "moves", weights: weights[0] };
}

// The joints of both parts in one list, so that a point of the head can be compared with one of the arm.
function weight_of_every_joint(weights: PointWeights): number[] {
  if (weights.part === "head") return [weights.weights.skull_joint, weights.weights.base_joint, 0, 0, 0];
  return [0, 0, weights.weights.elbow, weights.weights.forearm_twist, weights.weights.wrist];
}

// Points whose weights differ by less than this stay together in every pose: about 0.1 mm apart at most.
const SAME_WEIGHT_TOLERANCE = 1e-3;

// What comes apart when a pose turns her, since a turned copy puts no pin back: the points that two layers share
// or that are pinned onto another layer, and the surfaces with a line of another layer, where the two layers do
// not turn alike. As texts with the ids of the selection readout. `stored`: the drawing at rest.
export function parts_that_come_off_in_poses(stored: TabletDocument): string[] {
  const joints = arm_joints_if_named(stored);
  // Only her right arm turns, so a point with a mirrored picture is asked on both sides.
  const layers_turn_alike = (layer_a: Layer, layer_b: Layer, points: V3[], has_mirrored_picture: boolean): boolean => {
    if (layer_a === layer_b) return true;
    const drawn_points = has_mirrored_picture ? [...points, ...points.map(mirrored_across_midline)] : points;
    return drawn_points.every((point) => {
      const weights_a = weight_of_every_joint(weights_at(layer_a, point, joints));
      const weights_b = weight_of_every_joint(weights_at(layer_b, point, joints));
      return weights_a.every((weight, i) => Math.abs(weight - weights_b[i]) < SAME_WEIGHT_TOLERANCE);
    });
  };

  type HeldBy = { layer: Layer; has_mirrored_picture: boolean };
  const lines_by_vertex = new Map<VertexId, HeldBy[]>();
  for (const stroke of stored.strokes) {
    for (const id of [stroke.p0_vertex, stroke.p3_vertex]) {
      const lines = lines_by_vertex.get(id) ?? [];
      lines.push({ layer: stroke.layer, has_mirrored_picture: stroke_has_mirrored_picture(stroke, stored) });
      lines_by_vertex.set(id, lines);
    }
  }
  const parts: string[] = [];
  const add_vertex_if_it_comes_off = (id: VertexId, from: HeldBy[]): void => {
    const vertex = vertex_by_id(stored, id);
    const point = vertex_world_position(stored, vertex);
    for (const line of lines_by_vertex.get(id) ?? []) {
      const other = from.find((candidate) => (
        !layers_turn_alike(line.layer, candidate.layer, [point], line.has_mirrored_picture && candidate.has_mirrored_picture)
      ));
      if (other === undefined) continue;
      const name = vertex.name === undefined ? "" : ` "${vertex.name}"`;
      parts.push(`vertex ${id}${name} (${line.layer} on ${other.layer})`);
      return;
    }
  };
  for (const [id, lines] of lines_by_vertex) add_vertex_if_it_comes_off(id, lines);
  for (const pin of stored.vertex_pins) {
    const host = stroke_by_id(stored, pin.host_stroke);
    add_vertex_if_it_comes_off(pin.vertex, [{ layer: host.layer, has_mirrored_picture: stroke_has_mirrored_picture(host, stored) }]);
  }
  for (const pin of stored.vertex_surface_pins) {
    const host = stored.patches.find((patch) => patch.id === pin.patch)!;
    add_vertex_if_it_comes_off(pin.vertex, [{ layer: patch_layer(host, stored), has_mirrored_picture: patch_has_mirrored_picture(host, stored) }]);
  }
  for (const patch of stored.patches) {
    const layer = patch_layer(patch, stored);
    for (const id of patch.strokes) {
      const stroke = stroke_by_id(stored, id);
      if (stroke.layer === layer) continue;
      const control_points = stroke_control_points(stroke, stored);
      const samples = Array.from({ length: LINE_PIECES + 1 }, (_, i) => bezier_point(control_points, i / LINE_PIECES));
      if (layers_turn_alike(layer, stroke.layer, samples, patch_has_mirrored_picture(patch, stored))) continue;
      parts.push(`patch ${patch.id} at line ${id} (${layer} on ${stroke.layer})`);
    }
  }
  return parts;
}

function border_normal_at_rest(point: V3, grid_normal: V3, layer: Layer, joints: ArmJoints | null): BorderNormalAtRest {
  const normal = v3_normalize(grid_normal); // a grid's is not of length 1
  const least_along_normal = Math.abs(normal.x) < 0.6 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const direction_a = v3_normalize(v3_cross(normal, least_along_normal));
  const direction_b = v3_cross(normal, direction_a);
  const point_a = v3_add(point, v3_scale(direction_a, NORMAL_STEP));
  const point_b = v3_add(point, v3_scale(direction_b, NORMAL_STEP));
  return { point_a, weights_a: weights_at(layer, point_a, joints), point_b, weights_b: weights_at(layer, point_b, joints) };
}

const finished_at_rest_by_document = new WeakMap<TabletDocument, FinishedAtRest>();

function finished_at_rest(rest: TabletDocument): FinishedAtRest {
  let finished = finished_at_rest_by_document.get(rest);
  if (finished === undefined) {
    finished = finish_at_rest(rest, []);
    finished_at_rest_by_document.set(rest, finished);
  }
  return finished;
}

// Whether every surface of the layer is the same one in both.
function layer_surfaces_are_shared(a: TabletDocument, b: TabletDocument, layer: Layer): boolean {
  const cache_a = document_patch_geometry_cache(a);
  const cache_b = document_patch_geometry_cache(b);
  return a.patches.every((patch) => patch_layer(patch, a) !== layer || cached_patch_geometry(cache_a, patch, a) === cached_patch_geometry(cache_b, patch, b));
}

// `other_shapes`: finished already; the lines and surfaces that `rest` shares with one of them are taken from it.
function finish_at_rest(rest: TabletDocument, other_shapes: readonly TabletDocument[]): FinishedAtRest {
  const finished_shapes = other_shapes.map((shape) => ({ shape, finished: finished_at_rest(shape) }));
  const joints = arm_joints_if_named(rest);
  const lines = new Map<StrokeId, LineAtRest>();
  // The eyeballs and the ball are moved by their bone.
  const is_on_skull_bone = (stroke: Stroke): boolean => (
    vertex_by_id(rest, stroke.p0_vertex).bone_id === SKULL_BONE_ID && vertex_by_id(rest, stroke.p3_vertex).bone_id === SKULL_BONE_ID
  );
  const layer_by_vertex = new Map<VertexId, Layer>();
  for (const stroke of rest.strokes) {
    for (const id of [stroke.p0_vertex, stroke.p3_vertex]) {
      const known_layer = layer_by_vertex.get(id);
      if (known_layer === undefined || known_layer === "hair") layer_by_vertex.set(id, stroke.layer);
    }
    if (!is_on_skull_bone(stroke)) continue;
    const is_on_surface = stroke.on_surface === true;
    // An on-surface line is the same only on the same surfaces.
    const with_same_line = finished_shapes.find(({ shape, finished }) => (
      finished.lines.get(stroke.id)?.stroke === stroke && (!is_on_surface || layer_surfaces_are_shared(rest, shape, stroke.layer))
    ));
    if (with_same_line !== undefined) {
      lines.set(stroke.id, with_same_line.finished.lines.get(stroke.id)!);
      continue;
    }
    const points = stroke_control_points(stroke, rest);
    let samples: V3[];
    if (is_on_surface) samples = on_surface_stroke_samples(stroke, rest);
    else samples = Array.from({ length: LINE_PIECES + 1 }, (_, i) => bezier_point(points, i / LINE_PIECES));
    const motion = motion_of(samples.map((point) => weights_at(stroke.layer, point, joints)));
    let ahead: LineAtRest["ahead"] = [];
    if (motion.kind === "bends" && !is_on_surface) {
      ahead = samples.map((sample, i) => {
        const direction = v3_normalize(bezier_tangent(points, i / LINE_PIECES));
        const point = v3_add(sample, v3_scale(direction, NORMAL_STEP));
        return { point, weights: weights_at(stroke.layer, point, joints) };
      });
    }
    lines.set(stroke.id, { stroke, rest, samples, motion, ahead });
  }
  const surfaces = new Map<PatchId, SurfaceAtRest>();
  const geometry_cache = document_patch_geometry_cache(rest);
  for (const patch of rest.patches) {
    if (!patch.strokes.every((id) => lines.has(id))) continue;
    const geometry = cached_patch_geometry(geometry_cache, patch, rest);
    if (geometry === null) continue;
    const { grid, fill } = geometry;
    const with_same_surface = finished_shapes.find(({ finished }) => finished.surfaces.get(patch.id)?.grid === grid);
    if (with_same_surface !== undefined) {
      surfaces.set(patch.id, with_same_surface.finished.surfaces.get(patch.id)!);
      continue;
    }
    const layer = patch_layer(patch, rest);
    const motion = motion_of(grid.positions.flat().map((point) => weights_at(layer, point, joints)));
    let bending_normals: (BorderNormalAtRest | null)[] = [];
    if (motion.kind === "bends" && grid.border_normals !== undefined) {
      const points = grid.positions.flat();
      bending_normals = grid.border_normals.flat().map((normal, i) => (normal === null ? null : border_normal_at_rest(points[i], normal, layer, joints)));
    }
    surfaces.set(patch.id, { rest, patch, fill, grid, motion, bending_normals });
  }
  const stroke_at_rest_by_id = new Map<StrokeId, StrokeAtRest>();
  for (const stroke of rest.strokes) stroke_at_rest_by_id.set(stroke.id, { stroke, rest: lines.get(stroke.id)?.rest ?? rest });
  return { joints, lines, surfaces, layer_by_vertex, stroke_at_rest_by_id };
}

// `blinking`: the document `shaped` got its points from. It blinks beside its stored numbers, as the drawing does.
type RestInShape = { blink_weight: number; moved_shape_mix: number; blinking: TabletDocument; shaped: TabletDocument };
const rests_in_shape = new WeakMap<TabletDocument, RestInShape[]>();

function line_is_drawn_the_same(stroke: Stroke, a: TabletDocument, b: TabletDocument): boolean {
  const points_a = stroke_control_points(stroke, a);
  const points_b = stroke_control_points(stroke, b);
  return points_equal(points_a.p0, points_b.p0) && points_equal(points_a.p1, points_b.p1) && points_equal(points_a.p2, points_b.p2) && points_equal(points_a.p3, points_b.p3);
}

// `rest` with this blink and moved shape worked into its points and handles, finished for turned_copy_of: the
// copy made from it must not blink again. The lines and surfaces that they leave as they are, are those of `rest`,
// and what only the blink or only the moved shape changes is taken from a shape made before with the same one.
export function rest_in_shape(rest: TabletDocument, blink_weight: number, moved_shape_mix: number): TabletDocument {
  if (blink_weight === 0 && moved_shape_mix === 0) return rest;
  let kept_shapes = rests_in_shape.get(rest);
  if (kept_shapes === undefined) {
    kept_shapes = [{ blink_weight: 0, moved_shape_mix: 0, blinking: rest, shaped: rest }];
    rests_in_shape.set(rest, kept_shapes);
  }
  const with_same_blink = kept_shapes.filter((shape) => shape.blink_weight === blink_weight);
  const kept = with_same_blink.find((shape) => shape.moved_shape_mix === moved_shape_mix);
  if (kept !== undefined) return kept.shaped;
  const sources = [kept_shapes[0]];
  if (with_same_blink.length > 0) sources.push(with_same_blink[0]);
  const with_same_moved_shape = kept_shapes.find((shape) => shape.moved_shape_mix === moved_shape_mix);
  if (with_same_moved_shape !== undefined) sources.push(with_same_moved_shape);

  const blinking: TabletDocument = { ...rest };
  set_blink_weight(blinking, blink_weight);
  set_moved_shape_mix(blinking, moved_shape_mix);
  take_built_patch_geometries(blinking, () => rest);
  update_pinned_vertex_positions(blinking);

  const shaped: TabletDocument = { ...rest, vertices: [...rest.vertices], strokes: [...rest.strokes] };
  rest.vertices.forEach((vertex, i) => {
    const point = vertex_world_position(blinking, vertex);
    if (points_equal(point, vertex_world_position(rest, vertex))) return;
    shaped.vertices[i] = { ...vertex };
    set_vertex_world_position(shaped, vertex.id, point);
  });
  const unchanged_strokes = new Set<Stroke>();
  const source_by_stroke = new Map<StrokeId, RestInShape>();
  rest.strokes.forEach((stroke, i) => {
    const source = sources.find((candidate) => line_is_drawn_the_same(stroke, blinking, candidate.blinking));
    if (source !== undefined) {
      source_by_stroke.set(stroke.id, source);
      shaped.strokes[i] = source.shaped.strokes[i];
      if (source.shaped === rest) unchanged_strokes.add(stroke);
      return;
    }
    const changed: Stroke = { ...stroke };
    delete changed.has_one_handle;
    set_stroke_world_handle_offsets(changed, shaped, stroke_world_handle_offsets(stroke, blinking));
    shaped.strokes[i] = changed;
  });
  // Of the shape that a changed line of the patch comes from; the patch is compared with it before it is used.
  take_built_patch_geometries(shaped, (patch) => {
    const patch_sources = patch.strokes.map((id) => source_by_stroke.get(id)?.shaped ?? rest);
    return patch_sources.find((source) => source !== rest) ?? rest;
  });
  begin_patch_geometry_check_pass(document_patch_geometry_cache(shaped), shaped);
  build_all_patches(shaped);
  set_shared_strokes(shaped, rest, unchanged_strokes);
  set_on_surface_samples_trusted(shaped, true); // it does not change any more
  finished_at_rest_by_document.set(shaped, finish_at_rest(shaped, sources.map((source) => source.shaped)));
  kept_shapes.push({ blink_weight, moved_shape_mix, blinking, shaped });
  return shaped;
}

function points_equal(a: V3, b: V3): boolean {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

function turned_by(turn: StiffTurn, point: V3): V3 {
  const { origin, x_axis, y_axis, z_axis } = turn;
  return {
    x: origin.x + x_axis.x * point.x + y_axis.x * point.y + z_axis.x * point.z,
    y: origin.y + x_axis.y * point.x + y_axis.y * point.y + z_axis.y * point.z,
    z: origin.z + x_axis.z * point.x + y_axis.z * point.y + z_axis.z * point.z,
  };
}

function grid_of_points(grid: SurfaceGrid, turned: (point: V3, index: number) => V3, turned_normal: (normal: V3, point_index: number, turned_point: V3) => V3): SurfaceGrid {
  const row_length = grid.rows + 1;
  const positions = grid.positions.map((column, i) => column.map((point, j) => turned(point, i * row_length + j)));
  if (grid.border_normals === undefined) return { columns: grid.columns, rows: grid.rows, positions };
  const border_normals = grid.border_normals.map((column, i) => column.map((normal, j) => (normal === null ? null : turned_normal(normal, i * row_length + j, positions[i][j]))));
  return { columns: grid.columns, rows: grid.rows, positions, border_normals };
}

// `rest`: made ready by prepare_both_halves_at_rest, or that in another shape (rest_in_shape), only read. `turned_point_count`: the points of
// lines and surfaces that were turned, for the checks.
export type TurnedCopy = { copy: TabletDocument; turned_point_count: number };

export function turned_copy_of(rest: TabletDocument, body_pose: BodyPose): TurnedCopy {
  const { joints, lines, surfaces, layer_by_vertex, stroke_at_rest_by_id } = finished_at_rest(rest);
  let turned_point_count = 0;
  const turned = (point: V3, weights: PointWeights): V3 => {
    if (weights.part === "head") return turned_with_head(point, body_pose.head, weights.weights);
    if (joints === null) return point;
    return turned_at_arm_joints(mirrored_across_midline(point), body_pose.right_arm, joints, weights.weights);
  };
  // Nearly all stiff pieces have the same few weights: the whole head, the whole hand.
  const stiff_turns = new Map<string, StiffTurn>();
  const stiff_turn_of = (weights: PointWeights): StiffTurn => {
    const key = weights.part + Object.values(weights.weights).join();
    const known_turn = stiff_turns.get(key);
    if (known_turn !== undefined) return known_turn;
    const origin = turned({ x: 0, y: 0, z: 0 }, weights);
    const turn = {
      origin,
      x_axis: v3_sub(turned({ x: 1, y: 0, z: 0 }, weights), origin),
      y_axis: v3_sub(turned({ x: 0, y: 1, z: 0 }, weights), origin),
      z_axis: v3_sub(turned({ x: 0, y: 0, z: 1 }, weights), origin),
    };
    stiff_turns.set(key, turn);
    return turn;
  };

  const copy: TabletDocument = { ...rest, vertices: rest.vertices.map((vertex) => ({ ...vertex })), bones: structuredClone(rest.bones) };
  for (const vertex of copy.vertices) {
    if (vertex.bone_id !== SKULL_BONE_ID) continue;
    const weights = weights_at(layer_by_vertex.get(vertex.id) ?? "skin", vertex.position, joints);
    if (!weights_are_zero(weights)) vertex.position = turned(vertex.position, weights);
  }
  copy.bones.push(turned_head_bone(body_pose.head));
  for (const bone of copy.bones) {
    if (bone.id === EYEBALL_BONE_ID || bone.id === MIRRORED_EYEBALL_BONE_ID) bone.parent_id = TURNED_HEAD_BONE_ID;
  }

  const shared_strokes = new Set<Stroke>();
  const copy_stroke_by_id = new Map<StrokeId, Stroke>();
  const samples_by_stroke = new Map<StrokeId, V3[]>();
  copy.strokes = rest.strokes.map((stroke) => {
    const line = lines.get(stroke.id);
    const motion = line?.motion;
    if (motion?.kind === "stays") {
      if (stroke.on_surface === true) samples_by_stroke.set(stroke.id, line!.samples);
      shared_strokes.add(stroke);
      copy_stroke_by_id.set(stroke.id, stroke);
      return stroke;
    }
    const copied: Stroke = { ...stroke };
    copy_stroke_by_id.set(stroke.id, copied);
    if (line === undefined || motion === undefined) return copied;
    // A stiff line stays an exact cubic. One that bends has these handles only for whoever asks for some.
    const points = stroke_control_points(stroke, rest);
    const weights_of_handle = (point: V3): PointWeights => (motion.kind === "moves" ? motion.weights : weights_at(stroke.layer, point, joints));
    const p0 = vertex_by_id(copy, stroke.p0_vertex).position;
    const p3 = vertex_by_id(copy, stroke.p3_vertex).position;
    copied.d0 = v3_sub(turned(points.p1, weights_of_handle(points.p1)), third_of_the_way(p0, p3));
    copied.d3 = v3_sub(turned(points.p2, weights_of_handle(points.p2)), third_of_the_way(p3, p0));
    delete copied.has_one_handle;
    if (motion.kind === "bends" || stroke.on_surface === true) {
      const samples = line.samples.map((point, i) => turned(point, motion.kind === "bends" ? motion.weights[i] : motion.weights));
      if (stroke.on_surface !== true) set_turned_line_tangents(samples, line.ahead.map(({ point, weights }, i) => v3_sub(turned(point, weights), samples[i])));
      samples_by_stroke.set(stroke.id, samples);
      turned_point_count += line.samples.length;
    }
    return copied;
  });

  const side_of_copy = (side: Side): Side => side.map((piece) => ({ ...piece, stroke: copy_stroke_by_id.get(piece.stroke.id)! }));
  const fill_of_copy = (fill: PatchFill): PatchFill => {
    if (fill.kind === "loft") return { kind: "loft", side_a: side_of_copy(fill.side_a), side_b: side_of_copy(fill.side_b) };
    return { kind: "coons", sides: fill.sides.map(side_of_copy) };
  };
  const turned_grids = new Map<Patch, { fill: PatchFill; grid: SurfaceGrid }>();
  const add_turned_grid = (surface: SurfaceAtRest, grid: SurfaceGrid, surface_turn: SurfaceTurn): void => {
    const fill = fill_of_copy(surface.fill);
    turned_grids.set(surface.patch, { fill, grid });
    set_surface_from_rest(grid, fill, { rest: surface.rest, fill_at_rest: surface.fill, grid_at_rest: surface.grid, surface_turn, copy_stroke_by_id });
  };
  for (const surface of surfaces.values()) {
    const { patch, grid, motion, bending_normals } = surface;
    if (motion.kind === "stays") {
      // It still needs the copy's lines: the outlines find the surfaces along a line by the line itself.
      // Its points are the same, but what is kept per grid is of those lines, so the grid is a new one.
      const has_line_of_copy = patch.strokes.some((id) => !shared_strokes.has(copy_stroke_by_id.get(id)!));
      if (has_line_of_copy) add_turned_grid(surface, { ...grid }, { kind: "stays" });
      continue;
    }
    let turned_grid: SurfaceGrid;
    let surface_turn: SurfaceTurn = { kind: "bends" };
    if (motion.kind === "moves") {
      const turn = stiff_turn_of(motion.weights);
      surface_turn = { kind: "moves", turn };
      turned_grid = grid_of_points(grid, (point) => turned_by(turn, point), (normal) => v3_sub(turned_by(turn, normal), turn.origin));
    } else {
      turned_grid = grid_of_points(grid, (point, index) => turned(point, motion.weights[index]), (normal_at_rest, index, turned_point) => {
        const { point_a, weights_a, point_b, weights_b } = bending_normals[index]!;
        const along_a = v3_sub(turned(point_a, weights_a), turned_point);
        const along_b = v3_sub(turned(point_b, weights_b), turned_point);
        const normal = v3_cross(along_a, along_b);
        // As long as at rest: the shading takes a very short one for none.
        return v3_scale(normal, v3_length(normal_at_rest) / v3_length(normal));
      });
    }
    turned_point_count += (grid.columns + 1) * (grid.rows + 1);
    add_turned_grid(surface, turned_grid, surface_turn);
  }
  take_turned_patch_grids(copy, rest, turned_grids);
  set_shared_strokes(copy, rest, shared_strokes);
  set_turned_line_samples(copy, samples_by_stroke);
  set_strokes_at_rest_of_copy(copy, stroke_at_rest_by_id);
  return { copy, turned_point_count };
}
