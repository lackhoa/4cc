// Adds the body landmarks of plan-body-landmarks.md (step 1, list of Q3) to a copy of a
// document: one named vertex per landmark, each computed from the shapes of the Z-Anatomy
// bone meshes (z-anatomy-body-skeleton.obj), in the frame the draw page draws the bones in
// (the skull's Frankfurt frame, mm * WORLD_PER_MM = world meters; x = side, y = up,
// z = front). Only the stored side (+x, the `.l` objects) gets one-side points; the six
// midline points get x = 0 exactly and `midline: true` (enforce_midline keeps them there).
// Bones that are not imported meshes of the document (vertebrae, hand and foot bones) are
// read from the same file by object name; the document's `imported_meshes` is not changed.
// The positions are the unfitted man's: a document with landmark fits is refused (its
// vertices and imported meshes are moved by the fits, these points would not be).
// Refuses to run twice: a landmark name that is already a vertex name is an error, nothing
// is written.
// Prints a table of name, position in mm, mesh and rule, then checks: no vertex at x < 0,
// midline points at x = 0, the output minus the new vertices (and the advanced
// `next_vertex_id`) equals the input, the output reads back through the app's own reader.
// Any failed check throws and nothing is written. Run from tablet/:
//   npx --no-install tsx tmp/add_body_landmark_points.ts <input document path> <output document path>
import { readFileSync, writeFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { TabletDocument, Vertex, empty_document } from "../src/document";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { FrankfurtFrame, RawObjMesh, frankfurt_coordinates, frankfurt_frame_from_landmarks, parse_landmarks_file, parse_obj_mesh_raw } from "../src/reference";
import { WORLD_PER_MM } from "../src/reference_skull_view";
import { V3, mat4_identity, v3, v3_add, v3_length, v3_scale, v3_sub } from "../src/math";

const REFERENCE_MODELS_DIRECTORY = `${import.meta.dirname}/../../data/reference-models`;
const SKELETON_FILE_PATH = `${REFERENCE_MODELS_DIRECTORY}/z-anatomy-body-skeleton.obj`;
const SKULL_LANDMARKS_FILE_PATH = `${REFERENCE_MODELS_DIRECTORY}/z-anatomy-head-skull.landmarks.txt`;

// The bone every head landmark of the main model is on (the document's only bone).
const LANDMARK_BONE_ID = "skull";

// One computed landmark, positions in Frankfurt mm.
type BodyLandmark = {
  name: string;
  is_midline: boolean;
  position_mm: V3;
  object_names: string[]; // the meshes the rule read
  rule: string;
};

// ---------------------------------------------------------------------------------------
// Reading the bones

// Each object's vertices of the skeleton file (each file vertex once), in Frankfurt mm.
type SkeletonObjects = Map<string, V3[]>;

function skeleton_objects_in_frankfurt_mm(raw: RawObjMesh, frame: FrankfurtFrame): SkeletonObjects {
  const file_indices_by_object_name = new Map<string, Set<number>>();
  raw.triangle_object_names.forEach((object_name, triangle) => {
    let file_indices = file_indices_by_object_name.get(object_name);
    if (file_indices === undefined) {
      file_indices = new Set();
      file_indices_by_object_name.set(object_name, file_indices);
    }
    for (let corner = 0; corner < 3; corner++) file_indices.add(raw.triangle_indices[3 * triangle + corner]);
  });
  const objects: SkeletonObjects = new Map();
  for (const [object_name, file_indices] of file_indices_by_object_name) {
    objects.set(object_name, [...file_indices].map((file_index) => frankfurt_coordinates(frame, raw.positions[file_index])));
  }
  return objects;
}

// The vertices of the named objects, together. A name the file does not have is an error:
// the caller decides beforehand which landmarks are left out for missing bones.
function vertices_of_objects(objects: SkeletonObjects, object_names: readonly string[]): V3[] {
  const vertices: V3[] = [];
  for (const object_name of object_names) {
    const object_vertices = objects.get(object_name);
    if (object_vertices === undefined) throw new Error(`the skeleton file has no object "${object_name}"`);
    vertices.push(...object_vertices);
  }
  return vertices;
}

// ---------------------------------------------------------------------------------------
// Geometry on vertex sets

function centroid(points: readonly V3[]): V3 {
  let sum = v3(0, 0, 0);
  for (const p of points) sum = v3_add(sum, p);
  return v3_scale(sum, 1 / points.length);
}

// The point of `points` farthest along `direction` (not normalized: only the order counts).
function extreme_point_along(points: readonly V3[], direction: V3): V3 {
  let best_point = points[0];
  let best_value = -Infinity;
  for (const p of points) {
    const value = p.x * direction.x + p.y * direction.y + p.z * direction.z;
    if (value > best_value) {
      best_value = value;
      best_point = p;
    }
  }
  return best_point;
}

function farthest_point_from(points: readonly V3[], from: V3): V3 {
  let best_point = points[0];
  let best_distance = -Infinity;
  for (const p of points) {
    const distance = v3_length(v3_sub(p, from));
    if (distance > best_distance) {
      best_distance = distance;
      best_point = p;
    }
  }
  return best_point;
}

// For each point of `points`, the distance to the nearest point of `others`. Brute force,
// but only the points within `search_radius_mm` of the others' bounding box are measured;
// the rest get Infinity.
function distances_to_nearest(points: readonly V3[], others: readonly V3[], search_radius_mm: number): number[] {
  const low = v3(Math.min(...others.map((p) => p.x)), Math.min(...others.map((p) => p.y)), Math.min(...others.map((p) => p.z)));
  const high = v3(Math.max(...others.map((p) => p.x)), Math.max(...others.map((p) => p.y)), Math.max(...others.map((p) => p.z)));
  return points.map((p) => {
    const is_near_box = p.x > low.x - search_radius_mm && p.x < high.x + search_radius_mm && p.y > low.y - search_radius_mm && p.y < high.y + search_radius_mm && p.z > low.z - search_radius_mm && p.z < high.z + search_radius_mm;
    if (!is_near_box) return Infinity;
    let nearest_squared = Infinity;
    for (const q of others) {
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      const dz = p.z - q.z;
      const distance_squared = dx * dx + dy * dy + dz * dz;
      if (distance_squared < nearest_squared) nearest_squared = distance_squared;
    }
    return Math.sqrt(nearest_squared);
  });
}

// Where two bones face each other across a joint: the vertices of each bone that are
// within (the smallest gap between the bones + `margin_mm`) of the other bone.
type JointFacingEnds = {
  vertices_of_first: V3[];
  vertices_of_second: V3[];
  smallest_gap_mm: number;
  midpoint: V3; // halfway between the centroids of the two vertex sets
};

function joint_facing_ends(first_bone: readonly V3[], second_bone: readonly V3[], margin_mm: number): JointFacingEnds {
  const SEARCH_RADIUS_MM = 40;
  const distances_of_first = distances_to_nearest(first_bone, second_bone, SEARCH_RADIUS_MM);
  const distances_of_second = distances_to_nearest(second_bone, first_bone, SEARCH_RADIUS_MM);
  const smallest_gap_mm = Math.min(...distances_of_first, ...distances_of_second);
  if (!Number.isFinite(smallest_gap_mm)) throw new Error("joint_facing_ends: the two bones are more than the search radius apart");
  const limit_mm = smallest_gap_mm + margin_mm;
  const vertices_of_first = first_bone.filter((_, i) => distances_of_first[i] <= limit_mm);
  const vertices_of_second = second_bone.filter((_, i) => distances_of_second[i] <= limit_mm);
  const midpoint = v3_scale(v3_add(centroid(vertices_of_first), centroid(vertices_of_second)), 0.5);
  return { vertices_of_first, vertices_of_second, smallest_gap_mm, midpoint };
}

// Solves the n x n system `matrix * x = right_side` by Gaussian elimination with partial
// pivoting. null when the matrix is (nearly) singular.
function solve_linear_system(matrix: number[][], right_side: number[]): number[] | null {
  const n = right_side.length;
  const rows = matrix.map((row, i) => [...row, right_side[i]]);
  for (let column = 0; column < n; column++) {
    let pivot_row = column;
    for (let row = column + 1; row < n; row++) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot_row][column])) pivot_row = row;
    }
    if (Math.abs(rows[pivot_row][column]) < 1e-12) return null;
    [rows[column], rows[pivot_row]] = [rows[pivot_row], rows[column]];
    for (let row = column + 1; row < n; row++) {
      const factor = rows[row][column] / rows[column][column];
      for (let k = column; k <= n; k++) rows[row][k] -= factor * rows[column][k];
    }
  }
  const solution = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = rows[row][n];
    for (let k = row + 1; k < n; k++) sum -= rows[row][k] * solution[k];
    solution[row] = sum / rows[row][row];
  }
  return solution;
}

type Sphere = { center: V3; radius_mm: number };

// The sphere through `points` by linear least squares: |p|^2 = 2 c.p + (r^2 - |c|^2).
function least_squares_sphere(points: readonly V3[]): Sphere {
  const normal_matrix = [0, 1, 2, 3].map(() => [0, 0, 0, 0]);
  const normal_right_side = [0, 0, 0, 0];
  for (const p of points) {
    const row = [2 * p.x, 2 * p.y, 2 * p.z, 1];
    const value = p.x * p.x + p.y * p.y + p.z * p.z;
    for (let i = 0; i < 4; i++) {
      normal_right_side[i] += row[i] * value;
      for (let j = 0; j < 4; j++) normal_matrix[i][j] += row[i] * row[j];
    }
  }
  const solution = solve_linear_system(normal_matrix, normal_right_side);
  if (solution === null) throw new Error(`least_squares_sphere: singular system for ${points.length} points`);
  const center = v3(solution[0], solution[1], solution[2]);
  const radius_mm = Math.sqrt(solution[3] + center.x * center.x + center.y * center.y + center.z * center.z);
  return { center, radius_mm };
}

type BallFit = { sphere: Sphere; inlier_count: number; root_mean_square_mm: number };

// The ball of a bone's head (femur, humerus): a sphere fitted to `seed_points` (the head's
// vertices that face the socket), then refitted a few times to every vertex of the bone
// that lies within `shell_mm` of the sphere, so the whole round part of the head counts and
// the neck and tubercles drop out. Throws when the radius is not a joint ball's.
function fit_ball_of_bone_head(bone_vertices: readonly V3[], seed_points: readonly V3[], label: string): BallFit {
  const SHELL_MM = 1.5;
  const REFIT_COUNT = 6;
  const SMALLEST_BALL_RADIUS_MM = 18;
  const LARGEST_BALL_RADIUS_MM = 30;
  let sphere = least_squares_sphere(seed_points);
  console.log(`  ${label}: seed sphere from ${seed_points.length} vertices: radius ${sphere.radius_mm.toFixed(1)} mm`);
  let inliers: V3[] = [...seed_points];
  for (let refit = 0; refit < REFIT_COUNT; refit++) {
    const current_sphere = sphere;
    inliers = bone_vertices.filter((p) => Math.abs(v3_length(v3_sub(p, current_sphere.center)) - current_sphere.radius_mm) <= SHELL_MM);
    sphere = least_squares_sphere(inliers);
  }
  const final_sphere = sphere;
  const squared_residual_sum = inliers.reduce((sum, p) => sum + (v3_length(v3_sub(p, final_sphere.center)) - final_sphere.radius_mm) ** 2, 0);
  const root_mean_square_mm = Math.sqrt(squared_residual_sum / inliers.length);
  console.log(`  ${label}: final sphere radius ${final_sphere.radius_mm.toFixed(1)} mm, ${inliers.length} vertices within ${SHELL_MM} mm of it, rms ${root_mean_square_mm.toFixed(2)} mm`);
  if (final_sphere.radius_mm < SMALLEST_BALL_RADIUS_MM || final_sphere.radius_mm > LARGEST_BALL_RADIUS_MM) throw new Error(`${label}: ball radius ${final_sphere.radius_mm.toFixed(1)} mm is not between ${SMALLEST_BALL_RADIUS_MM} and ${LARGEST_BALL_RADIUS_MM} mm: the fit locked onto something else`);
  return { sphere: final_sphere, inlier_count: inliers.length, root_mean_square_mm };
}

function format_mm(p: V3): string {
  return `${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}`;
}

// ---------------------------------------------------------------------------------------
// The landmarks

// The midline landmarks, x = 0. `mesh_midline_x_mm` is where the meshes' own midline is
// (mean x of the midline objects), printed beside each pick's raw x.
function compute_midline_landmarks(objects: SkeletonObjects): BodyLandmark[] {
  const landmarks: BodyLandmark[] = [];
  const DOWN = v3(0, -1, 0);
  const UP = v3(0, 1, 0);
  const BACK = v3(0, 0, -1);
  // The vertices within this distance of the meshes' midline count as on the midline.
  const MIDLINE_BAND_MM = 4;

  const midline_object_names = ["Manubrium of sternum", "Body of sternum", "Xiphoid process", "Sacrum", "Coccyx", "Vertebra C7", "Vertebra L3", "Vertebra L4"];
  for (const object_name of midline_object_names) {
    const object_vertices = vertices_of_objects(objects, [object_name]);
    console.log(`  midline object "${object_name}": mean x ${centroid(object_vertices).x.toFixed(2)} mm, x ${Math.min(...object_vertices.map((p) => p.x)).toFixed(1)}..${Math.max(...object_vertices.map((p) => p.x)).toFixed(1)}`);
  }
  const mesh_midline_x_mm = centroid(vertices_of_objects(objects, ["Manubrium of sternum", "Body of sternum", "Sacrum"])).x;
  const is_in_midline_band = (p: V3): boolean => Math.abs(p.x - mesh_midline_x_mm) <= MIDLINE_BAND_MM;

  function push_midline_landmark(name: string, raw_position: V3, object_names: string[], rule: string): void {
    console.log(`  ${name}: raw x ${raw_position.x.toFixed(2)} mm (meshes' midline ${mesh_midline_x_mm.toFixed(2)} mm), set to 0`);
    landmarks.push({ name, is_midline: true, position_mm: v3(0, raw_position.y, raw_position.z), object_names, rule });
  }

  const manubrium = vertices_of_objects(objects, ["Manubrium of sternum"]);
  push_midline_landmark("pit_of_neck", extreme_point_along(manubrium.filter(is_in_midline_band), UP), ["Manubrium of sternum"], `highest vertex within ${MIDLINE_BAND_MM} mm of the midline (jugular notch)`);

  const xiphoid = vertices_of_objects(objects, ["Xiphoid process"]);
  push_midline_landmark("breastbone_lower_end", extreme_point_along(xiphoid, DOWN), ["Xiphoid process"], "lowest vertex (tip of the xiphoid)");

  // Navel height: the level of the disc between the 3rd and 4th lumbar vertebral bodies.
  // A vertebra's body is its front part: the vertices within VERTEBRAL_BODY_DEPTH_MM of its
  // frontmost vertex and within the midline band widened to the body's half-width.
  const VERTEBRAL_BODY_DEPTH_MM = 25;
  const VERTEBRAL_BODY_HALF_WIDTH_MM = 15;
  function vertebral_body_vertices(object_name: string): V3[] {
    const vertebra = vertices_of_objects(objects, [object_name]);
    const front_z = extreme_point_along(vertebra, v3(0, 0, 1)).z;
    return vertebra.filter((p) => p.z >= front_z - VERTEBRAL_BODY_DEPTH_MM && Math.abs(p.x - mesh_midline_x_mm) <= VERTEBRAL_BODY_HALF_WIDTH_MM);
  }
  const third_lumbar_body = vertebral_body_vertices("Vertebra L3");
  const fourth_lumbar_body = vertebral_body_vertices("Vertebra L4");
  const third_lumbar_body_bottom = extreme_point_along(third_lumbar_body, DOWN);
  const fourth_lumbar_body_top = extreme_point_along(fourth_lumbar_body, UP);
  const disc_height_mm = (third_lumbar_body_bottom.y + fourth_lumbar_body_top.y) / 2;
  const disc_front_z_mm = (extreme_point_along(third_lumbar_body, v3(0, 0, 1)).z + extreme_point_along(fourth_lumbar_body, v3(0, 0, 1)).z) / 2;
  console.log(`  L3 body bottom y ${third_lumbar_body_bottom.y.toFixed(1)} mm, L4 body top y ${fourth_lumbar_body_top.y.toFixed(1)} mm, gap ${(third_lumbar_body_bottom.y - fourth_lumbar_body_top.y).toFixed(1)} mm`);
  push_midline_landmark("navel_height", v3(mesh_midline_x_mm, disc_height_mm, disc_front_z_mm), ["Vertebra L3", "Vertebra L4"], "height: halfway between the L3 body's lowest and the L4 body's highest vertex; z: front of the two bodies (a height only, the navel itself is skin)");

  // The pubic symphysis is the hip bone's surface nearest the midline.
  const SYMPHYSIS_BAND_MM = 3;
  const hip_bone = vertices_of_objects(objects, ["Hip bone.l"]);
  const hip_bone_innermost_x = Math.min(...hip_bone.map((p) => p.x));
  const symphysis_face = hip_bone.filter((p) => p.x <= hip_bone_innermost_x + SYMPHYSIS_BAND_MM);
  console.log(`  pubic symphysis face: hip bone innermost x ${hip_bone_innermost_x.toFixed(1)} mm, ${symphysis_face.length} vertices within ${SYMPHYSIS_BAND_MM} mm of it`);
  push_midline_landmark("crotch", extreme_point_along(symphysis_face, DOWN), ["Hip bone.l"], `lowest vertex of the symphysis face (hip bone vertices within ${SYMPHYSIS_BAND_MM} mm of its innermost x)`);

  const seventh_neck_vertebra = vertices_of_objects(objects, ["Vertebra C7"]);
  push_midline_landmark("neck_base_back", extreme_point_along(seventh_neck_vertebra, BACK), ["Vertebra C7"], "rearmost vertex (tip of the spinous process)");

  const coccyx = vertices_of_objects(objects, ["Coccyx"]);
  push_midline_landmark("coccyx_tip", extreme_point_along(coccyx, DOWN), ["Coccyx"], "lowest vertex");
  return landmarks;
}

// The one-side landmarks, on the stored side (+x, the `.l` objects).
function compute_one_side_landmarks(objects: SkeletonObjects): BodyLandmark[] {
  const landmarks: BodyLandmark[] = [];
  const DOWN = v3(0, -1, 0);
  const UP = v3(0, 1, 0);
  const OUTWARD = v3(1, 0, 0);
  // Margin over the smallest gap for the vertices that face the other bone of a joint.
  const JOINT_MARGIN_MM = 4;
  // The middle of the range of `values` (one axis of a bounding box).
  const box_middle = (values: number[]): number => (Math.min(...values) + Math.max(...values)) / 2;

  function push_landmark(name: string, position_mm: V3, object_names: string[], rule: string): void {
    landmarks.push({ name, is_midline: false, position_mm, object_names, rule });
  }

  function push_joint_landmark(name: string, first_object_names: string[], second_object_names: string[]): void {
    const facing_ends = joint_facing_ends(vertices_of_objects(objects, first_object_names), vertices_of_objects(objects, second_object_names), JOINT_MARGIN_MM);
    // Printed beside the point: the middle of the box around the first bone's lower end (its
    // vertices within 15 mm of its lowest vertex), to see whether the point is off to one side.
    const first_bone = vertices_of_objects(objects, first_object_names);
    const first_bone_lowest_y = extreme_point_along(first_bone, DOWN).y;
    const first_bone_lower_end = first_bone.filter((p) => p.y <= first_bone_lowest_y + 15);
    console.log(`  ${name}: smallest gap ${facing_ends.smallest_gap_mm.toFixed(1)} mm, facing vertices ${facing_ends.vertices_of_first.length} + ${facing_ends.vertices_of_second.length}; point x ${facing_ends.midpoint.x.toFixed(1)} z ${facing_ends.midpoint.z.toFixed(1)}, box middle of the ${first_object_names.join(" + ")} lower end x ${box_middle(first_bone_lower_end.map((p) => p.x)).toFixed(1)} z ${box_middle(first_bone_lower_end.map((p) => p.z)).toFixed(1)}`);
    const rule = `midpoint of the centroids of the facing ends (vertices within smallest gap + ${JOINT_MARGIN_MM} mm of the other bone)`;
    push_landmark(name, facing_ends.midpoint, [...first_object_names, ...second_object_names], rule);
  }

  // The ball of a joint: seeded by the head's vertices that face the socket.
  function push_ball_landmark(name: string, head_object_name: string, socket_object_name: string): void {
    const BALL_SEED_MARGIN_MM = 6;
    const head_bone = vertices_of_objects(objects, [head_object_name]);
    const facing_ends = joint_facing_ends(head_bone, vertices_of_objects(objects, [socket_object_name]), BALL_SEED_MARGIN_MM);
    const ball_fit = fit_ball_of_bone_head(head_bone, facing_ends.vertices_of_first, name);
    const rule = `centre of the sphere fitted by least squares to the head (seed: the vertices facing the ${socket_object_name}; radius ${ball_fit.sphere.radius_mm.toFixed(1)} mm, ${ball_fit.inlier_count} vertices, rms ${ball_fit.root_mean_square_mm.toFixed(2)} mm)`;
    push_landmark(name, ball_fit.sphere.center, [head_object_name], rule);
  }

  push_ball_landmark("shoulder_joint", "Humerus.l", "Scapula.l");
  push_joint_landmark("elbow", ["Humerus.l"], ["Radius.l", "Ulna.l"]);
  // Wrist: the radius meets the scaphoid and lunate, so the facing-ends midpoint sat on the
  // thumb side (9.6 mm off the middle of the forearm's lower end in the first run). Only its
  // height is kept; x and z are the middle of the box around the lower ends of the radius and
  // the ulna (each bone's vertices within WRIST_END_DEPTH_MM of its own lowest vertex).
  const WRIST_END_DEPTH_MM = 15;
  const wrist_facing_ends = joint_facing_ends(vertices_of_objects(objects, ["Radius.l"]), vertices_of_objects(objects, ["Scaphoid bone.l", "Lunate bone.l"]), JOINT_MARGIN_MM);
  const lower_end_of_bone = (object_name: string): V3[] => {
    const bone = vertices_of_objects(objects, [object_name]);
    const lowest_y = extreme_point_along(bone, DOWN).y;
    return bone.filter((p) => p.y <= lowest_y + WRIST_END_DEPTH_MM);
  };
  const forearm_lower_ends = [...lower_end_of_bone("Radius.l"), ...lower_end_of_bone("Ulna.l")];
  const wrist_position = v3(box_middle(forearm_lower_ends.map((p) => p.x)), wrist_facing_ends.midpoint.y, box_middle(forearm_lower_ends.map((p) => p.z)));
  console.log(`  wrist: smallest gap ${wrist_facing_ends.smallest_gap_mm.toFixed(1)} mm, facing-ends midpoint ${format_mm(wrist_facing_ends.midpoint)}, forearm lower ends box middle x ${wrist_position.x.toFixed(1)} z ${wrist_position.z.toFixed(1)} (${forearm_lower_ends.length} vertices)`);
  push_landmark("wrist", wrist_position, ["Radius.l", "Ulna.l", "Scaphoid bone.l", "Lunate bone.l"], `height: facing-ends midpoint of the radius and the scaphoid + lunate; x, z: middle of the box around the radius's and ulna's vertices within ${WRIST_END_DEPTH_MM} mm of each one's lowest vertex`);

  const middle_finger_tip_bone = vertices_of_objects(objects, ["Distal phalanx of third finger of hand.l"]);
  const middle_finger_middle_bone_centroid = centroid(vertices_of_objects(objects, ["Middle phalanx of third finger of hand.l"]));
  push_landmark("middle_finger_tip", farthest_point_from(middle_finger_tip_bone, middle_finger_middle_bone_centroid), ["Distal phalanx of third finger of hand.l"], "vertex farthest from the centroid of the middle phalanx");

  // The collarbone's outer end: the centroid of its outermost few mm, inside the bone's end.
  const COLLARBONE_END_DEPTH_MM = 5;
  const collarbone = vertices_of_objects(objects, ["Clavicle.l"]);
  const collarbone_outermost_x = extreme_point_along(collarbone, OUTWARD).x;
  const collarbone_end = collarbone.filter((p) => p.x >= collarbone_outermost_x - COLLARBONE_END_DEPTH_MM);
  push_landmark("collarbone_outer_end", centroid(collarbone_end), ["Clavicle.l"], `centroid of the vertices within ${COLLARBONE_END_DEPTH_MM} mm of its outermost x`);

  // Lowest rib at the side: the lowest vertex of all ribs and costal cartilages within a
  // band at the side of the rib cage (outer RIB_SIDE_BAND_MM of the cage's widest x).
  const RIB_SIDE_BAND_MM = 25;
  const rib_object_names = [...objects.keys()].filter((object_name) => object_name.endsWith(" rib.l"));
  const rib_cage_outermost_x = Math.max(...vertices_of_objects(objects, rib_object_names).map((p) => p.x));
  let lowest_side_rib_point: V3 | null = null;
  let lowest_side_rib_object_name = "";
  for (const object_name of rib_object_names) {
    const side_vertices = vertices_of_objects(objects, [object_name]).filter((p) => p.x >= rib_cage_outermost_x - RIB_SIDE_BAND_MM);
    if (side_vertices.length === 0) continue;
    const lowest = extreme_point_along(side_vertices, DOWN);
    if (lowest_side_rib_point === null || lowest.y < lowest_side_rib_point.y) {
      lowest_side_rib_point = lowest;
      lowest_side_rib_object_name = object_name;
    }
  }
  if (lowest_side_rib_point === null) throw new Error("no rib has vertices in the side band");
  // Printed only, for the choice between the floating ribs' tip and the costal margin: the
  // same rule without the eleventh and twelfth ribs.
  {
    const costal_margin_object_names = rib_object_names.filter((object_name) => !object_name.startsWith("Eleventh") && !object_name.startsWith("Twelfth"));
    const costal_margin_side = vertices_of_objects(objects, costal_margin_object_names).filter((p) => p.x >= rib_cage_outermost_x - RIB_SIDE_BAND_MM);
    const costal_margin_lowest = extreme_point_along(costal_margin_side, DOWN);
    console.log(`  lowest_rib_side without the 11th and 12th ribs (${costal_margin_object_names.length} objects): ${format_mm(costal_margin_lowest)} mm, ${(costal_margin_lowest.y - lowest_side_rib_point.y).toFixed(1)} mm higher`);
  }
  console.log(`  lowest_rib_side: ${rib_object_names.length} rib and cartilage objects, cage outermost x ${rib_cage_outermost_x.toFixed(1)} mm, lowest in the side band: ${lowest_side_rib_object_name}`);
  push_landmark("lowest_rib_side", lowest_side_rib_point, [lowest_side_rib_object_name], `lowest vertex of all ribs and costal cartilages with x within ${RIB_SIDE_BAND_MM} mm of the cage's outermost x`);

  const hip_bone = vertices_of_objects(objects, ["Hip bone.l"]);
  push_landmark("iliac_crest_top", extreme_point_along(hip_bone, UP), ["Hip bone.l"], "highest vertex");

  push_ball_landmark("hip_joint", "Femur.l", "Hip bone.l");
  // Knee: the facing-ends midpoint sat on the medial condyle (it reaches lowest, so the
  // vertices nearest the tibia are mostly its own; about 11 mm inward of the joint's middle
  // in the first pictures). So only its height is kept; x and z are the middle of the box
  // around both femoral condyles (the femur's vertices within KNEE_CONDYLE_DEPTH_MM of its
  // lowest vertex).
  const KNEE_CONDYLE_DEPTH_MM = 15;
  const femur = vertices_of_objects(objects, ["Femur.l"]);
  const knee_facing_ends = joint_facing_ends(femur, vertices_of_objects(objects, ["Tibia.l"]), JOINT_MARGIN_MM);
  const femur_lowest_y = extreme_point_along(femur, DOWN).y;
  const femoral_condyles = femur.filter((p) => p.y <= femur_lowest_y + KNEE_CONDYLE_DEPTH_MM);
  const knee_position = v3(box_middle(femoral_condyles.map((p) => p.x)), knee_facing_ends.midpoint.y, box_middle(femoral_condyles.map((p) => p.z)));
  console.log(`  knee: smallest gap ${knee_facing_ends.smallest_gap_mm.toFixed(1)} mm, facing-ends midpoint ${format_mm(knee_facing_ends.midpoint)}, condyle box middle x ${knee_position.x.toFixed(1)} z ${knee_position.z.toFixed(1)} (${femoral_condyles.length} vertices)`);
  push_landmark("knee", knee_position, ["Femur.l", "Tibia.l"], `height: facing-ends midpoint of femur and tibia; x, z: middle of the box around the femur's vertices within ${KNEE_CONDYLE_DEPTH_MM} mm of its lowest vertex (both condyles)`);
  push_joint_landmark("ankle", ["Tibia.l", "Fibula.l"], ["Talus.l"]);

  // Heel: the calcaneus's extreme vertex down and back at 45 degrees.
  const calcaneus = vertices_of_objects(objects, ["Calcaneus.l"]);
  push_landmark("heel", extreme_point_along(calcaneus, v3(0, -1, -1)), ["Calcaneus.l"], "extreme vertex toward down-and-back (45 degrees)");

  const big_toe_tip_bone = vertices_of_objects(objects, ["Distal phalanx of first finger of foot.l"]);
  const big_toe_first_bone_centroid = centroid(vertices_of_objects(objects, ["Proximal phalanx of first finger of foot.l"]));
  push_landmark("big_toe_tip", farthest_point_from(big_toe_tip_bone, big_toe_first_bone_centroid), ["Distal phalanx of first finger of foot.l"], "vertex farthest from the centroid of the proximal phalanx");
  return landmarks;
}

// ---------------------------------------------------------------------------------------
// The document

function landmark_vertices_added(tablet_document: TabletDocument, landmarks: readonly BodyLandmark[]): Vertex[] {
  const existing_names = new Set(tablet_document.vertices.flatMap((vertex) => (vertex.name === undefined ? [] : [vertex.name])));
  const names_already_present = landmarks.filter((landmark) => existing_names.has(landmark.name)).map((landmark) => landmark.name);
  if (names_already_present.length > 0) throw new Error(`the document already has vertices named ${names_already_present.join(", ")}: the landmarks were added before; nothing written`);
  const added_vertices: Vertex[] = [];
  for (const landmark of landmarks) {
    const vertex: Vertex = { id: tablet_document.next_vertex_id, bone_id: LANDMARK_BONE_ID, position: v3_scale(landmark.position_mm, WORLD_PER_MM), name: landmark.name };
    if (landmark.is_midline) vertex.midline = true;
    tablet_document.next_vertex_id++;
    tablet_document.vertices.push(vertex);
    added_vertices.push(vertex);
  }
  return added_vertices;
}

function main(): void {
  const [input_path, output_path] = process.argv.slice(2);
  if (input_path === undefined || output_path === undefined) throw new Error("usage: npx --no-install tsx tmp/add_body_landmark_points.ts <input document path> <output document path>");

  const input_text = readFileSync(input_path, "utf8");
  const tablet_document = empty_document();
  const camera = default_camera();
  if (!apply_document_state(input_text, tablet_document, camera)) throw new Error(`could not read ${input_path}`);
  console.log(`read ${input_path}: ${tablet_document.vertices.length} vertices, next_vertex_id ${tablet_document.next_vertex_id}, ${tablet_document.strokes.length} strokes, ${tablet_document.patches.length} patches, ${tablet_document.imported_meshes?.length ?? 0} imported meshes`);
  const landmark_fit_count = tablet_document.landmark_fits?.length ?? 0;
  if (landmark_fit_count > 0) throw new Error(`${input_path} has ${landmark_fit_count} landmark fits: its vertices are not the unfitted man's; nothing written`);
  if (!tablet_document.is_mirrored_across_midline) throw new Error(`${input_path} is not mirrored across the midline: one-side landmarks would have no other side`);
  const landmark_bone = tablet_document.bones.find((bone) => bone.id === LANDMARK_BONE_ID);
  if (landmark_bone === undefined) throw new Error(`${input_path} has no bone "${LANDMARK_BONE_ID}"`);
  const identity = mat4_identity();
  const bone_is_at_world = landmark_bone.parent_id === "" && landmark_bone.parent_from_bone.every((value, i) => value === identity[i]);
  if (!bone_is_at_world) throw new Error(`bone "${LANDMARK_BONE_ID}" is not the world frame: the points would need its transform`);

  const frame = frankfurt_frame_from_landmarks(parse_landmarks_file(readFileSync(SKULL_LANDMARKS_FILE_PATH, "utf8")));
  if (frame === null) throw new Error(`no Frankfurt frame from ${SKULL_LANDMARKS_FILE_PATH}`);
  const raw = parse_obj_mesh_raw(readFileSync(SKELETON_FILE_PATH, "utf8"));
  if (raw === null) throw new Error(`${SKELETON_FILE_PATH} unreadable`);
  const objects = skeleton_objects_in_frankfurt_mm(raw, frame);
  console.log(`read the skeleton: ${objects.size} objects, Frankfurt mm`);

  console.log("\nmidline landmarks:");
  const midline_landmarks = compute_midline_landmarks(objects);
  console.log("\none-side landmarks:");
  const one_side_landmarks = compute_one_side_landmarks(objects);
  const landmarks = [...midline_landmarks, ...one_side_landmarks];

  const imported_object_names = new Set((tablet_document.imported_meshes ?? []).map((imported_mesh) => imported_mesh.object_name));
  console.log("\nname                   x mm     y mm     z mm   mesh (* = not an imported mesh, read from the file) : rule");
  for (const landmark of landmarks) {
    const meshes = landmark.object_names.map((object_name) => (imported_object_names.has(object_name) ? object_name : `${object_name}*`)).join(" + ");
    const p = landmark.position_mm;
    console.log(`${landmark.name.padEnd(22)} ${p.x.toFixed(1).padStart(7)} ${p.y.toFixed(1).padStart(8)} ${p.z.toFixed(1).padStart(8)}   ${meshes} : ${landmark.rule}`);
  }

  // The checks, all before anything is written.
  const one_side_landmarks_at_negative_x = one_side_landmarks.filter((landmark) => landmark.position_mm.x < 0);
  if (one_side_landmarks_at_negative_x.length > 0) throw new Error(`one-side landmarks at x < 0: ${one_side_landmarks_at_negative_x.map((landmark) => `${landmark.name} (${format_mm(landmark.position_mm)})`).join(", ")}`);

  const input_next_vertex_id = tablet_document.next_vertex_id;
  const added_vertices = landmark_vertices_added(tablet_document, landmarks);
  const output_text = serialize_document_state(tablet_document, camera);

  const read_back_document = empty_document();
  if (!apply_document_state(output_text, read_back_document, default_camera())) throw new Error("the output does not read back through apply_document_state; nothing written");
  const vertices_at_negative_x = read_back_document.vertices.filter((vertex) => vertex.position.x < 0);
  if (vertices_at_negative_x.length > 0) throw new Error(`vertices at x < 0 in the output: ${vertices_at_negative_x.map((vertex) => vertex.id).join(", ")}`);
  for (const added_vertex of added_vertices) {
    const read_back_vertex = read_back_document.vertices.find((vertex) => vertex.id === added_vertex.id);
    if (read_back_vertex === undefined || read_back_vertex.name !== added_vertex.name) throw new Error(`vertex ${added_vertex.id} "${added_vertex.name}" not read back`);
    if (v3_length(v3_sub(read_back_vertex.position, added_vertex.position)) > 1e-12) throw new Error(`vertex "${added_vertex.name}" read back at another position`);
    if (added_vertex.midline === true && (read_back_vertex.position.x !== 0 || read_back_vertex.midline !== true)) throw new Error(`midline vertex "${added_vertex.name}" read back off x = 0 or without its midline flag`);
  }
  if (read_back_document.next_vertex_id !== input_next_vertex_id + landmarks.length) throw new Error(`next_vertex_id read back ${read_back_document.next_vertex_id}, expected ${input_next_vertex_id + landmarks.length}`);
  const ids_of_added_vertices = added_vertices.map((vertex) => vertex.id);
  const ids_are_fresh = ids_of_added_vertices.every((id, i) => id === input_next_vertex_id + i);
  if (!ids_are_fresh) throw new Error("the new vertex ids are not next_vertex_id onward");

  // The output minus the new vertices and with the input's next_vertex_id must be the input.
  const added_vertex_id_set = new Set(ids_of_added_vertices);
  const output_without_landmarks = JSON.parse(output_text);
  output_without_landmarks.document.vertices = output_without_landmarks.document.vertices.filter((vertex: Vertex) => !added_vertex_id_set.has(vertex.id));
  output_without_landmarks.document.next_vertex_id = input_next_vertex_id;
  const input_parsed = JSON.parse(input_text);
  if (JSON.stringify(output_without_landmarks) !== JSON.stringify(input_parsed)) throw new Error("the output without the new vertices differs from the input; nothing written");
  console.log(`\nchecks passed: no vertex at x < 0; ${midline_landmarks.length} midline vertices at x = 0 with the midline flag; the output minus the ${added_vertices.length} new vertices (ids ${ids_of_added_vertices[0]}..${ids_of_added_vertices[ids_of_added_vertices.length - 1]}) and with next_vertex_id ${input_next_vertex_id} equals the input; next_vertex_id ${input_next_vertex_id} -> ${read_back_document.next_vertex_id}; the output reads back through apply_document_state`);

  writeFileSync(output_path, output_text);
  console.log(`wrote ${output_path}: ${output_text.length} bytes, ${read_back_document.vertices.length} vertices`);
}

main();
