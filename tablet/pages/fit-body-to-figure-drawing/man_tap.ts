// What of the man a tap in the model pane (model_points_pane.ts) meets: the place on his skin
// or on a bone, and which part of the body it belongs to. A mark can be added on the trunk only.
import { ARM_BONE_NAMES_MOVED_BY_TRUNK_FIT } from "../../src/body_onto_head";
import { Ray } from "../../src/camera";
import { STORED_SIDE_OBJECT_SUFFIX } from "../../src/drawing_page_meshes";
import { is_arm_bone_name, is_leg_bone_name } from "../../src/limb_bone_names";
import { V3, v3_add, v3_scale } from "../../src/math";
import { ray_triangle_distance } from "../../src/reference_skull_view";

export type ManPart = "trunk" | "limb" | "head";
// corner_positions: three per triangle; triangle_parts: one per triangle.
export type ManSurface = { corner_positions: V3[]; triangle_parts: ManPart[] };
export type TappedManPoint = { position: V3; surface: "skin" | "bone"; part: ManPart };
type SurfaceHit = { distance: number; part: ManPart };

// The part of a bone of the body skeleton, by its object name. The shoulder blade is an arm
// bone by its name, but the trunk's fit moves it.
export function man_part_of_bone(object_name: string): ManPart {
  const stored_side_name = object_name.replace(/\.r$/, STORED_SIDE_OBJECT_SUFFIX);
  if (ARM_BONE_NAMES_MOVED_BY_TRUNK_FIT.includes(stored_side_name)) return "trunk";
  if (is_arm_bone_name(object_name) || is_leg_bone_name(object_name)) return "limb";
  return "trunk";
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

// skin: null = not drawn. The skin goes before the bones, except that an arm or leg bone in
// front of it is met first: most of the limbs' skin is not drawn.
export function tapped_man_point(ray: Ray, skin: ManSurface | null, bones: ManSurface): TappedManPoint | null {
  const bone_hit = first_surface_hit(ray, bones);
  const skin_hit = skin === null ? null : first_surface_hit(ray, skin);
  if (skin_hit !== null) {
    const limb_bone_is_in_front = bone_hit !== null && bone_hit.part === "limb" && bone_hit.distance < skin_hit.distance;
    if (!limb_bone_is_in_front) return { position: point_on_ray(ray, skin_hit.distance), surface: "skin", part: skin_hit.part };
  }
  if (bone_hit === null) return null;
  return { position: point_on_ray(ray, bone_hit.distance), surface: "bone", part: bone_hit.part };
}
