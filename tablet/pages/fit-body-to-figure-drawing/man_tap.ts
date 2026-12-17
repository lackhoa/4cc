// What of the man a tap in the model pane (model_points_pane.ts) meets: the place on his skin
// or on a bone, and which part of the body it belongs to; and the part a mark belongs to after
// it was dragged on him.
import { ARM_BONE_NAMES_MOVED_BY_TRUNK_FIT } from "../../src/body_onto_head";
import { Ray } from "../../src/camera";
import { STORED_SIDE_OBJECT_SUFFIX } from "../../src/drawing_page_meshes";
import { FigureAddedMark } from "../../src/figure_drawing_frame";
import { LimbName, LimbPartName, limb_part_of_bone_name } from "../../src/limb_bone_names";
import { V3, v3_add, v3_length, v3_scale, v3_sub } from "../../src/math";
import { nearest_point_on_triangle } from "../../src/mesh_projection";
import { ray_triangle_distance } from "../../src/reference_skull_view";

// A limb's skin is "arm" or "leg"; a limb's bone has the part it turns with.
export type ManPart = "trunk" | "head" | LimbName | LimbPartName;
export type MarkedManPart = Exclude<ManPart, "head">; // the skull takes no marks
// corner_positions: three per triangle; triangle_parts: one per triangle.
export type ManSurface = { corner_positions: V3[]; triangle_parts: ManPart[] };
export type TappedManPoint = { position: V3; surface: "skin" | "bone"; part: ManPart };
type SurfaceHit = { distance: number; part: ManPart };

// The part of a bone of the body skeleton, by its object name. The shoulder blade is an arm
// bone by its name, but the trunk's fit moves it.
export function man_part_of_bone(object_name: string): ManPart {
  const stored_side_name = object_name.replace(/\.r$/, STORED_SIDE_OBJECT_SUFFIX);
  if (ARM_BONE_NAMES_MOVED_BY_TRUNK_FIT.includes(stored_side_name)) return "trunk";
  return limb_part_of_bone_name(stored_side_name) ?? "trunk";
}

function first_surface_hit(ray: Ray, surface: ManSurface): SurfaceHit | null {
  const corners = surface.corner_positions;
  let first: SurfaceHit | null = null;
  for (let triangle = 0; triangle < surface.triangle_parts.length; triangle++) {
    const distance = ray_triangle_distance(ray.origin, ray.direction, corners[3 * triangle], corners[3 * triangle + 1], corners[3 * triangle + 2]);
    if (distance === null) continue;
    if (first === null || distance < first.distance) first = { distance, part: surface.triangle_parts[triangle] };
  }
  return first;
}

function point_on_ray(ray: Ray, distance: number): V3 {
  return v3_add(ray.origin, v3_scale(ray.direction, distance));
}

// skin: null = not drawn. The skin goes before the bones.
export function tapped_man_point(ray: Ray, skin: ManSurface | null, bones: ManSurface): TappedManPoint | null {
  const skin_hit = skin === null ? null : first_surface_hit(ray, skin);
  if (skin_hit !== null) return { position: point_on_ray(ray, skin_hit.distance), surface: "skin", part: skin_hit.part };
  const bone_hit = first_surface_hit(ray, bones);
  if (bone_hit === null) return null;
  return { position: point_on_ray(ray, bone_hit.distance), surface: "bone", part: bone_hit.part };
}

export function marked_man_part_of_mark(mark: Pick<FigureAddedMark, "turns_with">): MarkedManPart {
  return mark.turns_with ?? "trunk";
}

export function set_man_part_of_mark(mark: Pick<FigureAddedMark, "turns_with">, part: MarkedManPart): void {
  if (part === "trunk") delete mark.turns_with;
  else mark.turns_with = part;
}

// Two parts this close to equally near are equally near: they share the edges of their seam.
const EQUALLY_NEAR_TOLERANCE_WORLD = 1e-6;

// The part whose surface is nearest to the position; current_part when no other is nearer.
// NOTE: not the part a ray through the pointer meets: a drag keeps the point's depth, and the
// arm can be in front of a mark on the trunk.
export function nearest_man_part(position: V3, surface: ManSurface, current_part: MarkedManPart): MarkedManPart {
  const corners = surface.corner_positions;
  let nearest_part = current_part;
  let nearest_distance = Infinity;
  let current_part_distance = Infinity;
  for (let triangle = 0; triangle < surface.triangle_parts.length; triangle++) {
    const part = surface.triangle_parts[triangle];
    if (part === "head") continue;
    const nearest_point = nearest_point_on_triangle(position, corners[3 * triangle], corners[3 * triangle + 1], corners[3 * triangle + 2]);
    // NOTE: NaN for a triangle without area (some cells of the skin end in one point), which both
    // comparisons leave out; the triangles beside it have its edges.
    const distance = v3_length(v3_sub(nearest_point, position));
    if (part === current_part && distance < current_part_distance) current_part_distance = distance;
    if (distance < nearest_distance) {
      nearest_distance = distance;
      nearest_part = part;
    }
  }
  if (current_part_distance <= nearest_distance + EQUALLY_NEAR_TOLERANCE_WORLD) return current_part;
  return nearest_part;
}
