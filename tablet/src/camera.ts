// Orbit camera: eye position derived from (pivot, yaw, pitch, distance).
// yaw 0 / pitch 0 looks down -z toward the pivot; pitch > 0 looks from above.

import { Mat4, V3, mat4_look_at, mat4_multiply, mat4_orthographic, mat4_perspective, v3, v3_add, v3_cross, v3_normalize, v3_scale, v3_sub } from "./math";

export type OrbitCamera = {
  pivot: V3;
  yaw: number; // radians, around world y
  pitch: number; // radians, clamped to avoid pole flip
  distance: number;
  // Shown through camera_orthographic_view_projection: every view ray runs along the
  // camera forward instead of through the eye. Absent = perspective.
  is_orthographic?: boolean;
};

export const PITCH_LIMIT = Math.PI / 2 - 0.01;
const FOV_Y = Math.PI / 4;
// Lengths in meters.
const NEAR = 0.005;
const FAR = 10;

export function default_camera(): OrbitCamera {
  return { pivot: v3(0, 0, 0), yaw: 0, pitch: 0.5, distance: 0.8 };
}

export function camera_eye(camera: OrbitCamera): V3 {
  const cp = Math.cos(camera.pitch);
  const offset = v3(
    Math.sin(camera.yaw) * cp,
    Math.sin(camera.pitch),
    Math.cos(camera.yaw) * cp,
  );
  return v3_add(camera.pivot, v3_scale(offset, camera.distance));
}

export function camera_orbit(camera: OrbitCamera, delta_yaw: number, delta_pitch: number): void {
  camera.yaw += delta_yaw;
  camera.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, camera.pitch + delta_pitch));
}

// Move the pivot in the camera's screen plane; deltas are in "world units at pivot depth".
export function camera_pan(camera: OrbitCamera, delta_x: number, delta_y: number): void {
  const forward = v3_normalize(v3_sub(camera.pivot, camera_eye(camera)));
  const right = v3_normalize(v3_cross(forward, v3(0, 1, 0)));
  const up = v3_cross(right, forward);
  camera.pivot = v3_add(camera.pivot, v3_add(v3_scale(right, delta_x), v3_scale(up, delta_y)));
}

export function camera_zoom(camera: OrbitCamera, factor: number): void {
  camera.distance = Math.max(0.02, Math.min(6, camera.distance * factor));
}

// World units per screen pixel at the pivot's depth — converts pixel drags to pans.
export function camera_world_units_per_pixel(camera: OrbitCamera, viewport_height_pixels: number): number {
  return (2 * camera.distance * Math.tan(FOV_Y / 2)) / viewport_height_pixels;
}

// The distance that gives `world_units_per_pixel` at the pivot's depth: the inverse of
// camera_world_units_per_pixel, for a camera that has to show a known scale.
export function camera_distance_for_world_units_per_pixel(world_units_per_pixel: number, viewport_height_pixels: number): number {
  return (world_units_per_pixel * viewport_height_pixels) / (2 * Math.tan(FOV_Y / 2));
}

// Camera basis in world space: right, true up, and forward (eye -> pivot).
export function camera_basis(camera: OrbitCamera): { right: V3; up: V3; forward: V3 } {
  const forward = v3_normalize(v3_sub(camera.pivot, camera_eye(camera)));
  const right = v3_normalize(v3_cross(forward, v3(0, 1, 0)));
  return { right, up: v3_cross(right, forward), forward };
}

// One snap view: yaw a quarter turn in [0, 2pi), pitch 0 (level), PITCH_LIMIT (top-down)
// or -PITCH_LIMIT (bottom-up). Top and bottom are PITCH_LIMIT rather than pi/2 because
// the camera's look_at uses world up and would flip at the pole.
export type CameraSnapView = { yaw: number; pitch: number };

// Snap-to-axis-view state (desktop `snap_camera`, key A): the last two snap
// views, so snapping while already snapped toggles back to the previous view.
export type CameraSnapState = { previous_snap_view: CameraSnapView; current_snap_view: CameraSnapView };

const QUARTER_TURN = Math.PI / 2;
// Past this pitch (up or down) the nearest snap view is top-down / bottom-up.
const TOP_OR_BOTTOM_SNAP_PITCH = Math.PI / 4;

function wrap_yaw_to_full_turn(yaw: number): number {
  const full_turn = 2 * Math.PI;
  return ((yaw % full_turn) + full_turn) % full_turn;
}

// `yaw - from_yaw` the short way round, in [-pi, pi): yaw 6.2 is a small step
// below 0, not most of a turn above it.
function yaw_difference(yaw: number, from_yaw: number): number {
  return wrap_yaw_to_full_turn(yaw - from_yaw + Math.PI) - Math.PI;
}

// Snap yaw to the nearest quarter turn (frontal/profile/back) and pitch to the
// nearest of level, top-down and bottom-up. Already at a snap view -> jump to the
// previous snap view; nearest snap view is the one we're on (drifted but still
// rounds home) -> step one view in the direction of the larger drift: a quarter
// turn of yaw, or for pitch from top / bottom back to level (from level a larger
// pitch drift just re-levels). Ported from the desktop app's `snap_camera` (which snapped yaw only).
export function camera_snap_to_axis_view(camera: OrbitCamera, snap_state: CameraSnapState): void {
  const yaw = wrap_yaw_to_full_turn(camera.yaw);
  const current = snap_state.current_snap_view;
  const target_pitch = camera.pitch > TOP_OR_BOTTOM_SNAP_PITCH ? PITCH_LIMIT
    : camera.pitch < -TOP_OR_BOTTOM_SNAP_PITCH ? -PITCH_LIMIT : 0;
  let new_view: CameraSnapView = {
    yaw: wrap_yaw_to_full_turn(Math.round(yaw / QUARTER_TURN) * QUARTER_TURN),
    pitch: target_pitch,
  };
  if (yaw === current.yaw && camera.pitch === current.pitch) {
    new_view = { ...snap_state.previous_snap_view };
  } else if (new_view.yaw === current.yaw && new_view.pitch === current.pitch) {
    const yaw_drift = yaw_difference(yaw, current.yaw);
    const pitch_drift = camera.pitch - current.pitch;
    if (Math.abs(yaw_drift) >= Math.abs(pitch_drift)) {
      new_view = { yaw: wrap_yaw_to_full_turn(current.yaw + QUARTER_TURN * Math.sign(yaw_drift)), pitch: current.pitch };
    } else if (current.pitch === 0) {
      // From level a pitch drift only re-levels (new_view is the target): top and bottom
      // are reached from level only by pitching past TOP_OR_BOTTOM_SNAP_PITCH, so A from a
      // camera tilted a little (the default camera) gives the level view, as before.
    } else {
      // At top the pitch can only drift down (it is clamped at PITCH_LIMIT), at bottom
      // only up: either way the next view is level.
      new_view = { yaw: current.yaw, pitch: 0 };
    }
  }
  snap_state.previous_snap_view = current;
  snap_state.current_snap_view = new_view;
  camera.yaw = new_view.yaw;
  camera.pitch = new_view.pitch;
}

export type Ray = { origin: V3; direction: V3 };

// Ray through a screen point given in CSS pixels.
export function camera_pen_ray(camera: OrbitCamera, screen: { x: number; y: number }, viewport_width: number, viewport_height: number): Ray {
  const ndc_x = (screen.x / viewport_width) * 2 - 1;
  const ndc_y = 1 - (screen.y / viewport_height) * 2;
  const half_height = Math.tan(FOV_Y / 2);
  const half_width = half_height * (viewport_width / viewport_height);
  const basis = camera_basis(camera);
  const direction = v3_normalize(v3_add(
    basis.forward,
    v3_add(v3_scale(basis.right, ndc_x * half_width), v3_scale(basis.up, ndc_y * half_height)),
  ));
  return { origin: camera_eye(camera), direction };
}

// World point -> CSS-pixel screen position; null when behind the camera.
export function camera_world_to_screen(
  camera: OrbitCamera, world: V3, viewport_width: number, viewport_height: number,
): { x: number; y: number } | null {
  return camera_screen_projector(camera, viewport_width, viewport_height)(world);
}

// camera_world_to_screen for many points under one camera: the view-projection
// matrix is built once, not per point. Picking projects thousands of points per frame.
export function camera_screen_projector(
  camera: OrbitCamera, viewport_width: number, viewport_height: number,
): (world: V3) => { x: number; y: number } | null {
  const m = camera_view_projection(camera, viewport_width / viewport_height);
  return (world) => {
    const clip_w = m[3] * world.x + m[7] * world.y + m[11] * world.z + m[15];
    if (clip_w <= 0) return null;
    const clip_x = m[0] * world.x + m[4] * world.y + m[8] * world.z + m[12];
    const clip_y = m[1] * world.x + m[5] * world.y + m[9] * world.z + m[13];
    return {
      x: (clip_x / clip_w * 0.5 + 0.5) * viewport_width,
      y: (0.5 - clip_y / clip_w * 0.5) * viewport_height,
    };
  };
}

export function camera_view_projection(camera: OrbitCamera, aspect: number): Mat4 {
  const view = mat4_look_at(camera_eye(camera), camera.pivot, v3(0, 1, 0));
  return mat4_multiply(mat4_perspective(FOV_Y, aspect, NEAR, FAR), view);
}

// The same camera without perspective: things at the pivot's depth show at the
// size camera_view_projection gives them, and depth changes no size. The eye
// stands far back along the same line of sight, so a close zoom never puts it
// inside the model.
export function camera_orthographic_view_projection(camera: OrbitCamera, aspect: number): Mat4 {
  const toward_eye = v3_normalize(v3_sub(camera_eye(camera), camera.pivot));
  const view = mat4_look_at(v3_add(camera.pivot, v3_scale(toward_eye, FAR / 2)), camera.pivot, v3(0, 1, 0));
  const half_height = camera.distance * Math.tan(FOV_Y / 2);
  return mat4_multiply(mat4_orthographic(half_height * aspect, half_height, NEAR, FAR), view);
}

// The matrix the camera is drawn with: orthographic when it says so, else perspective.
export function camera_drawn_view_projection(camera: OrbitCamera, aspect: number): Mat4 {
  if (camera.is_orthographic === true) return camera_orthographic_view_projection(camera, aspect);
  return camera_view_projection(camera, aspect);
}

// The way from `point` toward the camera that sees it: along the camera's line of sight
// (orthographic), or toward the eye, which is `distance` away (perspective; Infinity for
// orthographic, whose eye is at no particular place).
export function camera_direction_toward_eye(camera: OrbitCamera, point: V3): { direction: V3; distance: number } {
  const eye = camera_eye(camera);
  if (camera.is_orthographic === true) return { direction: v3_normalize(v3_sub(eye, camera.pivot)), distance: Infinity };
  const to_eye = v3_sub(eye, point);
  return { direction: v3_normalize(to_eye), distance: Math.hypot(to_eye.x, to_eye.y, to_eye.z) };
}
