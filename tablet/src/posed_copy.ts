// The posed copy: what the page draws while a loop turns the head. A new document with both
// halves stored, in which every point and every handle of the head is turned by its own weight.
// The stored document is only read.
import {
  Bone, EYEBALL_BONE_ID, Layer, MIRRORED_EYEBALL_BONE_ID, Patch, PatchId, SKULL_BONE_ID, Stroke, StrokeHandleOffsets, StrokeId, TabletDocument, Vertex, VertexId,
  mirrored_across_midline, patch_has_mirrored_picture, stroke_has_mirrored_picture, vertex_by_id, vertex_position,
} from "./document";
import { V3, v3, v3_add, v3_scale, v3_sub } from "./math";
import { nearest_point_on_patch, patch_by_id } from "./patch";

// In turns, as the eye values are. Yaw turns the face to the side, nod tips it, roll tilts it
// to a shoulder; applied in the order roll, nod, yaw.
export type HeadPose = { yaw_turns: number; nod_turns: number; roll_turns: number };

export function head_poses_equal(a: HeadPose | null, b: HeadPose | null): boolean {
  if (a === null || b === null) return a === b;
  return a.yaw_turns === b.yaw_turns && a.nod_turns === b.nod_turns && a.roll_turns === b.roll_turns;
}

export function head_pose_key(head_pose: HeadPose): string {
  return `${head_pose.yaw_turns},${head_pose.nod_turns},${head_pose.roll_turns}`;
}

// The bone the eyeballs hang on in the posed copy: it has the head's whole turn.
const TURNED_HEAD_BONE_ID = "turned_head";

const HEAD_TURN_CENTER = v3(0, -0.075, 0);
// The weight is 0 from the pit of the neck down and 1 from the chin up. Below the chin it also
// fades out sideways, toward the shoulders.
const WEIGHT_0_BELOW_Y = -0.18;
const WEIGHT_1_ABOVE_Y = -0.118;
const SIDEWAYS_FADE_START_X = 0.05;
const SIDEWAYS_FADE_LENGTH = 0.03;
const ON_MIDLINE_EPSILON = 1e-7;

function smoothstep(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

// How much of the head's turn a point at rest takes, from 0 to 1.
function head_turn_weight(layer: Layer, position: V3): number {
  if (layer === "hair") return 1;
  if (layer === "arm" || layer === "leg") return 0;
  const weight_of_height = smoothstep((position.y - WEIGHT_0_BELOW_Y) / (WEIGHT_1_ABOVE_Y - WEIGHT_0_BELOW_Y));
  if (position.y >= WEIGHT_1_ABOVE_Y) return weight_of_height;
  const sideways_fade = smoothstep((Math.abs(position.x) - SIDEWAYS_FADE_START_X) / SIDEWAYS_FADE_LENGTH);
  return weight_of_height * (1 - sideways_fade);
}

// The weight multiplies the angles, so the rotation is interpolated and not the position.
function turned_with_head(point: V3, head_pose: HeadPose, weight: number): V3 {
  if (weight === 0) return point;
  let { x, y, z } = v3_sub(point, HEAD_TURN_CENTER);
  const roll = head_pose.roll_turns * 2 * Math.PI * weight;
  const nod = head_pose.nod_turns * 2 * Math.PI * weight;
  const yaw = head_pose.yaw_turns * 2 * Math.PI * weight;
  [x, y] = [x * Math.cos(roll) - y * Math.sin(roll), x * Math.sin(roll) + y * Math.cos(roll)];
  [y, z] = [y * Math.cos(nod) - z * Math.sin(nod), y * Math.sin(nod) + z * Math.cos(nod)];
  [x, z] = [x * Math.cos(yaw) + z * Math.sin(yaw), -x * Math.sin(yaw) + z * Math.cos(yaw)];
  return v3_add(v3(x, y, z), HEAD_TURN_CENTER);
}

// The turn of weight 1 as a bone.
function turned_head_bone(head_pose: HeadPose): Bone {
  const origin = turned_with_head(v3(0, 0, 0), head_pose, 1);
  const x_axis = v3_sub(turned_with_head(v3(1, 0, 0), head_pose, 1), origin);
  const y_axis = v3_sub(turned_with_head(v3(0, 1, 0), head_pose, 1), origin);
  const z_axis = v3_sub(turned_with_head(v3(0, 0, 1), head_pose, 1), origin);
  const parent_from_bone = [
    x_axis.x, x_axis.y, x_axis.z, 0,
    y_axis.x, y_axis.y, y_axis.z, 0,
    z_axis.x, z_axis.y, z_axis.z, 0,
    origin.x, origin.y, origin.z, 1,
  ];
  return { id: TURNED_HEAD_BONE_ID, parent_id: "", parent_from_bone };
}

function mirrored_eyeball_bone(eyeball: Bone): Bone {
  const parent_from_bone = [...eyeball.parent_from_bone];
  // Mirroring across x = 0 on both sides of the matrix: the entries with x in only one of
  // row and column change sign (column-major).
  for (const index of [1, 2, 4, 8, 12]) parent_from_bone[index] = -parent_from_bone[index];
  return { id: MIRRORED_EYEBALL_BONE_ID, parent_id: eyeball.parent_id, parent_from_bone };
}

// A copy of the document at rest with the mirrored half stored as its own points, lines and
// patches. The stored items keep their ids and their places in the lists; the second half
// comes after them.
export function document_with_both_halves_stored(stored: TabletDocument): TabletDocument {
  // The bone meshes stay the page's: they do not turn with the head.
  const { imported_meshes: _imported_meshes, landmark_fits: _landmark_fits, ...drawn_parts } = stored;
  const copy: TabletDocument = structuredClone(drawn_parts);
  copy.animations = [];
  if (stored.is_mirrored_across_midline === true) store_mirrored_half(copy, stored);
  // The midline of a turned head is not at x = 0.
  for (const vertex of copy.vertices) delete vertex.midline;
  for (const stroke of copy.strokes) delete stroke.midline;
  return copy;
}

function store_mirrored_half(copy: TabletDocument, stored: TabletDocument): void {
  delete copy.is_mirrored_across_midline;
  const eyeball = copy.bones.find((bone) => bone.id === EYEBALL_BONE_ID);
  if (eyeball !== undefined) copy.bones.push(mirrored_eyeball_bone(eyeball));

  const mirrored_vertex_ids = new Map<VertexId, VertexId>();
  const mirrored_vertex_of = (id: VertexId): VertexId => {
    const known_id = mirrored_vertex_ids.get(id);
    if (known_id !== undefined) return known_id;
    const vertex = vertex_by_id(copy, id);
    if (vertex.bone_id === SKULL_BONE_ID && Math.abs(vertex.position.x) < ON_MIDLINE_EPSILON) return id;
    const mirrored: Vertex = { ...vertex, id: copy.next_vertex_id++, position: mirrored_across_midline(vertex.position) };
    delete mirrored.name;
    if (vertex.bone_id === EYEBALL_BONE_ID) mirrored.bone_id = MIRRORED_EYEBALL_BONE_ID;
    if (vertex.moved_shape_offset !== undefined) mirrored.moved_shape_offset = mirrored_across_midline(vertex.moved_shape_offset);
    mirrored_vertex_ids.set(id, mirrored.id);
    copy.vertices.push(mirrored);
    return mirrored.id;
  };

  const mirrored_stroke_ids = new Map<StrokeId, StrokeId>();
  const mirrored_strokes: Stroke[] = [];
  for (const stroke of copy.strokes) {
    if (stroke.midline === true) mirrored_stroke_ids.set(stroke.id, stroke.id);
    if (!stroke_has_mirrored_picture(stroke, stored)) continue;
    const mirrored: Stroke = {
      ...stroke, id: copy.next_stroke_id++,
      p0_vertex: mirrored_vertex_of(stroke.p0_vertex), p3_vertex: mirrored_vertex_of(stroke.p3_vertex),
      d0: mirrored_across_midline(stroke.d0), d3: mirrored_across_midline(stroke.d3),
    };
    delete mirrored.name;
    const moved_offsets = stroke.moved_shape_handle_offsets;
    if (moved_offsets !== undefined) {
      mirrored.moved_shape_handle_offsets = { d0: mirrored_across_midline(moved_offsets.d0), d3: mirrored_across_midline(moved_offsets.d3) };
    }
    mirrored_stroke_ids.set(stroke.id, mirrored.id);
    mirrored_strokes.push(mirrored);
  }
  for (const mirrored of mirrored_strokes) {
    if (mirrored.closes_onto_stroke !== undefined) mirrored.closes_onto_stroke = mirrored_stroke_ids.get(mirrored.closes_onto_stroke);
  }
  copy.strokes.push(...mirrored_strokes);

  const mirrored_patch_ids = new Map<PatchId, PatchId>();
  const mirrored_patches: Patch[] = [];
  for (const patch of copy.patches) {
    if (!patch_has_mirrored_picture(patch, stored)) continue;
    const strokes = patch.strokes.map((id) => mirrored_stroke_ids.get(id)).filter((id) => id !== undefined);
    if (strokes.length !== patch.strokes.length) throw new Error(`patch ${patch.id} has a mirrored picture and a one-sided line`);
    // Read the other way round, so that the mirrored patch faces outward too.
    const mirrored: Patch = { ...patch, id: copy.next_patch_id++, strokes: strokes.reverse() };
    mirrored_patch_ids.set(patch.id, mirrored.id);
    mirrored_patches.push(mirrored);
  }
  copy.patches.push(...mirrored_patches);

  for (const pin of [...copy.vertex_pins]) {
    const vertex = mirrored_vertex_ids.get(pin.vertex);
    const host_stroke = mirrored_stroke_ids.get(pin.host_stroke);
    if (vertex !== undefined && host_stroke !== undefined) copy.vertex_pins.push({ vertex, host_stroke, t: pin.t });
  }
  for (const knot of [...copy.smooth_knots]) {
    const vertex = mirrored_vertex_ids.get(knot.vertex);
    const stroke_a = mirrored_stroke_ids.get(knot.stroke_a);
    const stroke_b = mirrored_stroke_ids.get(knot.stroke_b);
    if (vertex !== undefined && stroke_a !== undefined && stroke_b !== undefined) copy.smooth_knots.push({ vertex, stroke_a, stroke_b });
  }
  // After the pins and knots above, which decide where a patch's sides run. The mirrored patch
  // is read the other way round, so its (u, v) are other ones: looked up at the mirrored point.
  for (const pin of [...copy.vertex_surface_pins]) {
    const vertex = mirrored_vertex_ids.get(pin.vertex);
    const patch_id = mirrored_patch_ids.get(pin.patch);
    if (vertex === undefined || patch_id === undefined) continue;
    const patch = patch_by_id(copy, patch_id);
    if (patch === null) continue;
    const nearest = nearest_point_on_patch(copy, patch, vertex_position(copy, vertex));
    if (nearest !== null) copy.vertex_surface_pins.push({ vertex, patch: patch_id, u: nearest.u, v: nearest.v });
  }

  let next_sphere_id = Math.max(-1, ...copy.spheres.map((sphere) => sphere.id)) + 1;
  for (const sphere of [...copy.spheres]) {
    const center_vertex = mirrored_vertex_of(sphere.center_vertex);
    if (center_vertex === sphere.center_vertex) continue;
    copy.spheres.push({ ...sphere, id: next_sphere_id++, center_vertex });
  }
}

// The point a third of the way from `near` to `far`: a handle offset counts from there.
function third_of_the_way(near: V3, far: V3): V3 {
  return v3_scale(v3_add(v3_scale(near, 2), far), 1 / 3);
}

// The posed copy of a document made by document_with_both_halves_stored, which is only read.
export function posed_copy_of(both_halves_at_rest: TabletDocument, head_pose: HeadPose): TabletDocument {
  const rest = both_halves_at_rest;
  const copy = structuredClone(rest);
  // A vertex between hair and another layer goes with the other layer.
  const layer_by_vertex = new Map<VertexId, Layer>();
  for (const stroke of rest.strokes) {
    for (const id of [stroke.p0_vertex, stroke.p3_vertex]) {
      const known_layer = layer_by_vertex.get(id);
      if (known_layer === undefined || known_layer === "hair") layer_by_vertex.set(id, stroke.layer);
    }
  }
  const turned_point = (point: V3, layer: Layer): V3 => turned_with_head(point, head_pose, head_turn_weight(layer, point));
  const turned_vertex_point = (id: VertexId, point: V3): V3 => turned_point(point, layer_by_vertex.get(id) ?? "skin");
  const turned_handle_offsets = (stroke: Stroke, p0: V3, p3: V3, offsets: StrokeHandleOffsets): StrokeHandleOffsets => {
    const p1 = v3_add(third_of_the_way(p0, p3), offsets.d0);
    const p2 = v3_add(third_of_the_way(p3, p0), offsets.d3);
    const turned_p0 = turned_vertex_point(stroke.p0_vertex, p0);
    const turned_p3 = turned_vertex_point(stroke.p3_vertex, p3);
    return {
      d0: v3_sub(turned_point(p1, stroke.layer), third_of_the_way(turned_p0, turned_p3)),
      d3: v3_sub(turned_point(p2, stroke.layer), third_of_the_way(turned_p3, turned_p0)),
    };
  };
  const moved_shape_position = (vertex: Vertex): V3 => {
    if (vertex.moved_shape_offset === undefined) return vertex.position;
    return v3_add(vertex.position, vertex.moved_shape_offset);
  };

  for (const stroke of copy.strokes) {
    const p0_vertex = vertex_by_id(rest, stroke.p0_vertex);
    const p3_vertex = vertex_by_id(rest, stroke.p3_vertex);
    // The eyeballs' lines are turned by their bone.
    if (p0_vertex.bone_id !== SKULL_BONE_ID || p3_vertex.bone_id !== SKULL_BONE_ID) continue;
    const turned = turned_handle_offsets(stroke, p0_vertex.position, p3_vertex.position, { d0: stroke.d0, d3: stroke.d3 });
    const moved_offsets = stroke.moved_shape_handle_offsets;
    if (moved_offsets !== undefined) {
      const moved = { d0: v3_add(stroke.d0, moved_offsets.d0), d3: v3_add(stroke.d3, moved_offsets.d3) };
      const turned_moved = turned_handle_offsets(stroke, moved_shape_position(p0_vertex), moved_shape_position(p3_vertex), moved);
      stroke.moved_shape_handle_offsets = { d0: v3_sub(turned_moved.d0, turned.d0), d3: v3_sub(turned_moved.d3, turned.d3) };
    }
    stroke.d0 = turned.d0;
    stroke.d3 = turned.d3;
    // Two handles turned by different weights are no longer one.
    delete stroke.has_one_handle;
  }
  for (const vertex of copy.vertices) {
    if (vertex.bone_id !== SKULL_BONE_ID) continue;
    const rest_vertex = vertex_by_id(rest, vertex.id);
    vertex.position = turned_vertex_point(vertex.id, rest_vertex.position);
    if (rest_vertex.moved_shape_offset !== undefined) {
      vertex.moved_shape_offset = v3_sub(turned_vertex_point(vertex.id, moved_shape_position(rest_vertex)), vertex.position);
    }
  }
  copy.bones.push(turned_head_bone(head_pose));
  for (const bone of copy.bones) {
    if (bone.id === EYEBALL_BONE_ID || bone.id === MIRRORED_EYEBALL_BONE_ID) bone.parent_id = TURNED_HEAD_BONE_ID;
  }
  return copy;
}
