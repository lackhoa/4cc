// How much of the world each face of each triangle sees (plan-difference-shading.md, the
// outer wall step): from just in front of the face, a fixed fan of rays over the half of the
// sphere the face looks at; the share that leaves the mesh's box without hitting a triangle.
// The face of the outer wall that looks out sees much of the world; a face that looks into
// the mesh (the inner wall of the head skin's shell, the inside of the skull vault, the
// marrow side of a bone) sees almost none, through an opening at most.

import { TriangleCells, build_triangle_cells, first_ray_hit_triangle_cells, ray_escapes_triangle_cells } from "./triangle_cells";
import { pieces_of_triangles } from "./mesh_outward_winding";

export type OuterWall = {
  // Per triangle, 1 when it is to be turned round (b and c swapped) to face out.
  is_turned: Uint8Array;
  // Per triangle, 1 when it is an inner wall: left out of the measured surface.
  is_dropped: Uint8Array;
  turned_triangle_count: number;
  dropped_triangle_count: number;
  // Pieces whose faces see nothing either way: not turned, and every triangle of them is
  // dropped by the blind rule (BLIND_LARGEST_VISIBILITY).
  undecided_piece_count: number;
  visibility: TriangleFaceVisibility;
};

// An inner wall sees out less than this share of its rays...
// NOTE: three rounds of tuning against tmp/outer_wall_depth_walk_check.ts, then stopped:
// 1. this at 0.15, no blind rule: the head skin's inner wall sees out through the neck
//    opening, and a step 6 mm under the scalp still read outside for most samples;
// 2. this at 0.6: better, still not enough;
// 3. plus the blind rule below: best so far, still failing (head skin 20 mm in reads inside
//    for 117/201 samples), and it drops real folds (toes, armpit on the body skin).
const INNER_WALL_LARGEST_VISIBILITY = 0.6;
// A triangle whose better face sees out less than this is dropped without the test below
// (the coordinator's rule as given: neither face sees out, inner wall). Round 3.
const BLIND_LARGEST_VISIBILITY = 0.1;
// ...and has, no deeper than this behind it, a wall that sees out at least this much more.
const INNER_WALL_LARGEST_DEPTH_MM = 12;
const INNER_WALL_SMALLEST_VISIBILITY_GAIN = 0.25;

// Which way each triangle faces out, and which triangles are inner walls, by what each face
// sees (triangle_face_visibility):
// - Winding, per piece wound the same way throughout (mesh_outward_winding.ts
//   pieces_of_triangles): the side that sees more, summed over the piece by area, is out.
//   This replaces the volume and ray-count vote, which hollows and holes fooled.
// - Inner wall, either:
//   - blind: neither face sees out more than BLIND_LARGEST_VISIBILITY; or
//   - a triangle that sees out under INNER_WALL_LARGEST_VISIBILITY, with a wall close behind
//     its blind side that sees out much more and faces the same way: the inner wall of the
//     head skin's 3 mm shell, the inner table of the skull vault around the cranial cavity.
//   Measuring against it would read a point that went through the outer wall as nearly on
//   the surface again (and past half the wall's thickness, as outside).
//   NOTE: the intent was to keep a surface that sees little only because it is in a deep
//   fold (between toes, carpal bones packed together). The blind rule does not: it drops
//   them (tmp/explore_outer_wall_blind.ts: toes and arm regions on the body skin, carpals),
//   and with the wall-behind rule about 250 triangles of each middle rib go too (1037 trunk
//   triangles whose better face sees out half its rays or more). Not used by the app.
// `world_per_mm`: the mesh's units, 1 for mm, WORLD_PER_MM for the app's metres.
export function outer_wall_of_triangles(corners: Float64Array, vertex_of_corner: Int32Array, triangle_count: number, world_per_mm: number): OuterWall {
  const cells = build_triangle_cells(corners, triangle_count);
  const visibility = triangle_face_visibility(corners, triangle_count, cells);
  const pieces = pieces_of_triangles(vertex_of_corner, triangle_count);
  const area_of = (triangle: number): number => {
    const at = triangle * 9;
    const ab_x = corners[at + 3] - corners[at], ab_y = corners[at + 4] - corners[at + 1], ab_z = corners[at + 5] - corners[at + 2];
    const ac_x = corners[at + 6] - corners[at], ac_y = corners[at + 7] - corners[at + 1], ac_z = corners[at + 8] - corners[at + 2];
    const normal_x = ab_y * ac_z - ab_z * ac_y, normal_y = ab_z * ac_x - ab_x * ac_z, normal_z = ab_x * ac_y - ab_y * ac_x;
    return Math.sqrt(normal_x * normal_x + normal_y * normal_y + normal_z * normal_z) / 2;
  };
  // Winding: per piece, the area-weighted (front - back) and how much it saw at all.
  type PieceVotes = { front_minus_back: number; seen: number };
  const votes_of_piece = new Map<number, PieceVotes>();
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const front = visibility.front[triangle];
    if (front < 0) continue;
    const back = visibility.back[triangle];
    const area = area_of(triangle);
    const piece = pieces.piece[triangle];
    let votes = votes_of_piece.get(piece);
    if (votes === undefined) {
      votes = { front_minus_back: 0, seen: 0 };
      votes_of_piece.set(piece, votes);
    }
    votes.front_minus_back += area * (front - back);
    votes.seen += area * Math.max(front, back);
  }
  let undecided_piece_count = 0;
  for (const votes of votes_of_piece.values()) {
    if (votes.seen === 0) undecided_piece_count++;
  }
  const is_turned = new Uint8Array(triangle_count);
  let turned_triangle_count = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const votes = votes_of_piece.get(pieces.piece[triangle]);
    if (votes === undefined) continue;
    if (votes.front_minus_back >= 0) continue;
    is_turned[triangle] = 1;
    turned_triangle_count++;
  }
  // Inner walls.
  const best_visibility = (triangle: number): number => Math.max(visibility.front[triangle], visibility.back[triangle]);
  const is_dropped = new Uint8Array(triangle_count);
  let dropped_triangle_count = 0;
  const offset = cells.cell_size * 0.003;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const seen = best_visibility(triangle);
    if (seen < 0) continue;
    if (seen >= INNER_WALL_LARGEST_VISIBILITY) continue;
    // The coordinator's rule as given: neither face sees out at all, inner wall.
    if (seen < BLIND_LARGEST_VISIBILITY) {
      is_dropped[triangle] = 1;
      dropped_triangle_count++;
      continue;
    }
    // Behind the blind side: against the normal of the face that sees more. When both faces
    // see the same (often nothing at all), look behind both.
    const normal = unit_normal_of_triangle(corners, triangle);
    const blind_sides: number[] = [];
    if (visibility.front[triangle] >= visibility.back[triangle]) blind_sides.push(-1);
    if (visibility.back[triangle] >= visibility.front[triangle]) blind_sides.push(1);
    let has_outer_wall_behind = false;
    for (const blind_side of blind_sides) {
      const direction_x = blind_side * normal[0] + 0.011, direction_y = blind_side * normal[1] - 0.007, direction_z = blind_side * normal[2] + 0.013;
      const at = triangle * 9;
      const origin_x = (corners[at] + corners[at + 3] + corners[at + 6]) / 3 + blind_side * normal[0] * offset;
      const origin_y = (corners[at + 1] + corners[at + 4] + corners[at + 7]) / 3 + blind_side * normal[1] * offset;
      const origin_z = (corners[at + 2] + corners[at + 5] + corners[at + 8]) / 3 + blind_side * normal[2] * offset;
      const hit = first_ray_hit_triangle_cells(cells, corners, origin_x, origin_y, origin_z, direction_x, direction_y, direction_z, triangle, INNER_WALL_LARGEST_DEPTH_MM * world_per_mm);
      if (hit === null) continue;
      const seen_behind = best_visibility(hit.triangle);
      if (seen_behind - seen < INNER_WALL_SMALLEST_VISIBILITY_GAIN) continue;
      // The wall behind faces the same way: its seeing face looks along the ray, away from this one.
      const behind_normal = unit_normal_of_triangle(corners, hit.triangle);
      let behind_seeing_side = 1;
      if (visibility.back[hit.triangle] > visibility.front[hit.triangle]) behind_seeing_side = -1;
      const facing = behind_seeing_side * (behind_normal[0] * direction_x + behind_normal[1] * direction_y + behind_normal[2] * direction_z);
      if (facing <= 0) continue;
      has_outer_wall_behind = true;
    }
    if (!has_outer_wall_behind) continue;
    is_dropped[triangle] = 1;
    dropped_triangle_count++;
  }
  return { is_turned, is_dropped, turned_triangle_count, dropped_triangle_count, undecided_piece_count, visibility };
}

function unit_normal_of_triangle(corners: Float64Array, triangle: number): [number, number, number] {
  const at = triangle * 9;
  const ab_x = corners[at + 3] - corners[at], ab_y = corners[at + 4] - corners[at + 1], ab_z = corners[at + 5] - corners[at + 2];
  const ac_x = corners[at + 6] - corners[at], ac_y = corners[at + 7] - corners[at + 1], ac_z = corners[at + 8] - corners[at + 2];
  const normal_x = ab_y * ac_z - ab_z * ac_y, normal_y = ab_z * ac_x - ab_x * ac_z, normal_z = ab_x * ac_y - ab_y * ac_x;
  const length = Math.sqrt(normal_x * normal_x + normal_y * normal_y + normal_z * normal_z);
  return [normal_x / length, normal_y / length, normal_z / length];
}

export type TriangleFaceVisibility = {
  // Per triangle, the share of its rays that escape, 0..1: `front` on the side of
  // cross(b - a, c - a), `back` on the other. -1 for a degenerate triangle.
  front: Float32Array;
  back: Float32Array;
};

// The ray directions: a Fibonacci sphere, turned a little so no ray runs along an axis.
const VISIBILITY_DIRECTION_COUNT = 64;
// A ray within this cosine of the face's plane is not cast: it grazes the neighbours.
const VISIBILITY_SMALLEST_COSINE = 0.2;
const visibility_directions: Float64Array = (() => {
  const directions = new Float64Array(VISIBILITY_DIRECTION_COUNT * 3);
  const golden_angle = Math.PI * (3 - Math.sqrt(5));
  const tilt = 0.37;
  for (let index = 0; index < VISIBILITY_DIRECTION_COUNT; index++) {
    const z = 1 - (2 * index + 1) / VISIBILITY_DIRECTION_COUNT;
    const radius = Math.sqrt(1 - z * z);
    const angle = golden_angle * index + 0.1;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    // turned by `tilt` about the x axis
    directions[index * 3] = x;
    directions[index * 3 + 1] = y * Math.cos(tilt) - z * Math.sin(tilt);
    directions[index * 3 + 2] = y * Math.sin(tilt) + z * Math.cos(tilt);
  }
  return directions;
})();

export function triangle_face_visibility(corners: Float64Array, triangle_count: number, cells: TriangleCells): TriangleFaceVisibility {
  const front = new Float32Array(triangle_count);
  const back = new Float32Array(triangle_count);
  // Just off the face: a small part of a cell, so the same in any units.
  const offset = cells.cell_size * 0.003;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const at = triangle * 9;
    const ab_x = corners[at + 3] - corners[at], ab_y = corners[at + 4] - corners[at + 1], ab_z = corners[at + 5] - corners[at + 2];
    const ac_x = corners[at + 6] - corners[at], ac_y = corners[at + 7] - corners[at + 1], ac_z = corners[at + 8] - corners[at + 2];
    let normal_x = ab_y * ac_z - ab_z * ac_y;
    let normal_y = ab_z * ac_x - ab_x * ac_z;
    let normal_z = ab_x * ac_y - ab_y * ac_x;
    const length = Math.sqrt(normal_x * normal_x + normal_y * normal_y + normal_z * normal_z);
    if (length < 1e-300) {
      front[triangle] = -1;
      back[triangle] = -1;
      continue;
    }
    normal_x /= length; normal_y /= length; normal_z /= length;
    const center_x = (corners[at] + corners[at + 3] + corners[at + 6]) / 3;
    const center_y = (corners[at + 1] + corners[at + 4] + corners[at + 7]) / 3;
    const center_z = (corners[at + 2] + corners[at + 5] + corners[at + 8]) / 3;
    let front_rays = 0, front_escapes = 0, back_rays = 0, back_escapes = 0;
    for (let index = 0; index < VISIBILITY_DIRECTION_COUNT; index++) {
      const direction_x = visibility_directions[index * 3];
      const direction_y = visibility_directions[index * 3 + 1];
      const direction_z = visibility_directions[index * 3 + 2];
      const cosine = direction_x * normal_x + direction_y * normal_y + direction_z * normal_z;
      if (Math.abs(cosine) < VISIBILITY_SMALLEST_COSINE) continue;
      const side = cosine > 0 ? 1 : -1;
      const origin_x = center_x + side * normal_x * offset;
      const origin_y = center_y + side * normal_y * offset;
      const origin_z = center_z + side * normal_z * offset;
      const escapes = ray_escapes_triangle_cells(cells, corners, origin_x, origin_y, origin_z, direction_x, direction_y, direction_z, triangle);
      if (side > 0) {
        front_rays++;
        if (escapes) front_escapes++;
      } else {
        back_rays++;
        if (escapes) back_escapes++;
      }
    }
    front[triangle] = front_escapes / Math.max(1, front_rays);
    back[triangle] = back_escapes / Math.max(1, back_rays);
  }
  return { front, back };
}
