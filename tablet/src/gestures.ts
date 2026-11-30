// Finger gestures → camera (Q9: stylus draws, finger navigates).
// 1-finger drag = orbit, 2-finger drag = pan, pinch = zoom. A multi-finger
// *tap* (all fingers barely move and lift quickly) is undo (2 fingers) / redo
// (3 fingers), Procreate-style. Pen (and mouse) events are forwarded to the caller
// (drawing modes handle them in later steps). Mouse wheel = zoom, eased
// toward a target distance over about 80 ms so notched wheels feel smooth;
// alt+drag or middle-button drag with the pen/mouse = pan (never reaches the
// pen handlers).

import { OrbitCamera, camera_orbit, camera_pan, camera_world_units_per_pixel, camera_zoom } from "./camera";
import { V2 } from "./math";

export const ORBIT_RADIANS_PER_PIXEL = 0.006; // shared with pen-drag orbiting in sketchpad.ts

// Tap thresholds (Q7, tune by feel): every finger stays within this
// displacement of where it landed, and the last finger lifts within this time
// of the first touch. The finger count is the gesture's PEAK concurrent
// touches, read at release, so a late third finger still counts as 3.
const FINGER_TAP_MAX_MOVEMENT_PIXELS = 12;
const FINGER_TAP_MAX_DURATION_MS = 250;

// Wheel zoom: one notch (deltaY ≈ 100) scales the target distance by e^0.15 ≈ 1.16x.
// The camera closes the gap to the target by elapsed time, not by frame count,
// so slow frames take bigger steps: 63% of the gap per time constant, about
// 90% done after 80 ms whatever the frame rate.
const WHEEL_ZOOM_LOG_PER_DELTA = 0.0015;
const WHEEL_ZOOM_EASE_TIME_CONSTANT_MS = 35;
const WHEEL_ZOOM_SETTLE_RATIO = 1e-3;

export type PenHandlers = {
  on_pen_down: (position: V2, event: PointerEvent) => void;
  on_pen_move: (position: V2, event: PointerEvent) => void;
  on_pen_up: (position: V2, event: PointerEvent) => void;
  // Pen/mouse moving with no button down (a hovering pen counts); null when it
  // leaves the canvas. Drives the "hot" item so the user sees what a tap hits.
  on_pen_hover: (position: V2 | null) => void;
  on_undo_tap: () => void; // two-finger tap
  on_redo_tap: () => void; // three-finger tap
};

// A mouse acts as the pen so the prototype is testable on a desktop (drags on
// empty space still orbit, via the caller's pen handlers). Fingers navigate.
// TOUR pen-stroke-to-ribbon/pen-or-finger
function is_pen_pointer(e: PointerEvent): boolean {
  return e.pointerType === "pen" || e.pointerType === "mouse";
}

export function attach_gestures(
  canvas: HTMLCanvasElement,
  camera: OrbitCamera,
  pen: PenHandlers,
  on_camera_change: () => void,
): void {
  const touch_positions = new Map<number, V2>(); // pointerId -> last position, CSS pixels
  // Tap tracking for the whole touch gesture (first finger down -> last up).
  const touch_down_positions = new Map<number, V2>(); // pointerId -> where the finger landed
  let touch_gesture_start_ms = 0;
  let touch_gesture_peak_fingers = 0;
  let touch_gesture_is_tap = true; // falsified as soon as any finger moves too far

  function touch_centroid_and_spread(): { centroid: V2; spread: number } {
    const points = [...touch_positions.values()];
    const centroid = {
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
      y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    };
    const spread = points.reduce((sum, p) => sum + Math.hypot(p.x - centroid.x, p.y - centroid.y), 0) / points.length;
    return { centroid, spread };
  }

  // Alt+drag / middle-button pan: last position of the panning pen pointer,
  // null when idle. Decided at pen-down, so releasing alt mid-drag keeps panning.
  let alt_pan_last_position: V2 | null = null;

  // Every position handed out is in CSS pixels from the canvas's top left corner,
  // the same origin the caller projects into (camera_world_to_screen). The
  // rectangle is read per event: an embedding page scrolls, so the canvas moves
  // in the window. On a full-window page the corner is (0, 0).
  function canvas_local_position(e: PointerEvent): V2 {
    const rectangle = canvas.getBoundingClientRect();
    return { x: e.clientX - rectangle.left, y: e.clientY - rectangle.top };
  }

  // TOUR pen-stroke-to-ribbon/pen-or-finger
  // Every pen stroke starts here, as a browser pointer event on the canvas. The
  // pen and the mouse draw; fingers only move the camera, so the sketchpad never
  // gets them as pen events. A pen down with alt or the middle button is a pan
  // and stops here too. What reaches `on_pen_down` is a position in CSS pixels
  // from the canvas corner, the space the camera projects into.
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    // NOTE: throws NotFoundError for synthetic events (no active pointer) —
    // guard so dispatched test strokes still reach the handlers below.
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    const position = canvas_local_position(e);
    if (is_pen_pointer(e)) {
      if (e.altKey || e.button === 1) {
        alt_pan_last_position = position;
        return;
      }
      pen.on_pen_down(position, e);
    } else {
      if (touch_positions.size === 0) {
        touch_gesture_start_ms = performance.now();
        touch_gesture_peak_fingers = 0;
        touch_gesture_is_tap = true;
        touch_down_positions.clear();
      }
      touch_positions.set(e.pointerId, position);
      touch_down_positions.set(e.pointerId, position);
      touch_gesture_peak_fingers = Math.max(touch_gesture_peak_fingers, touch_positions.size);
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    e.preventDefault();
    const position = canvas_local_position(e);
    if (is_pen_pointer(e)) {
      if (alt_pan_last_position !== null) {
        const units_per_pixel = camera_world_units_per_pixel(camera, canvas.clientHeight);
        camera_pan(
          camera,
          -(position.x - alt_pan_last_position.x) * units_per_pixel,
          (position.y - alt_pan_last_position.y) * units_per_pixel,
        );
        alt_pan_last_position = position;
        on_camera_change();
        return;
      }
      if (e.buttons !== 0) pen.on_pen_move(position, e);
      else pen.on_pen_hover(position);
      return;
    }
    if (!touch_positions.has(e.pointerId)) return;
    const down = touch_down_positions.get(e.pointerId)!;
    if (Math.hypot(position.x - down.x, position.y - down.y) > FINGER_TAP_MAX_MOVEMENT_PIXELS) {
      touch_gesture_is_tap = false;
    }

    if (touch_positions.size === 1) {
      const previous = touch_positions.get(e.pointerId)!;
      camera_orbit(
        camera,
        -(position.x - previous.x) * ORBIT_RADIANS_PER_PIXEL,
        (position.y - previous.y) * ORBIT_RADIANS_PER_PIXEL,
      );
      touch_positions.set(e.pointerId, position);
      on_camera_change();
    } else {
      const before = touch_centroid_and_spread();
      touch_positions.set(e.pointerId, position);
      const after = touch_centroid_and_spread();
      const units_per_pixel = camera_world_units_per_pixel(camera, canvas.clientHeight);
      camera_pan(
        camera,
        -(after.centroid.x - before.centroid.x) * units_per_pixel,
        (after.centroid.y - before.centroid.y) * units_per_pixel,
      );
      if (before.spread > 1 && after.spread > 1) {
        camera_zoom(camera, before.spread / after.spread);
      }
      on_camera_change();
    }
  });

  canvas.addEventListener("pointerleave", (e) => {
    if (is_pen_pointer(e)) pen.on_pen_hover(null);
  });

  // Wheel zoom animation state: target distance, and whether the easing loop
  // is already scheduled. Wheel deltas accumulate into the target instantly.
  let wheel_zoom_target_distance: number | null = null;
  let wheel_zoom_frame_scheduled = false;
  let wheel_zoom_last_step_ms = 0;
  function ease_wheel_zoom(): void {
    wheel_zoom_frame_scheduled = false;
    if (wheel_zoom_target_distance === null) return;
    const now_ms = performance.now();
    const eased_fraction = 1 - Math.exp(-(now_ms - wheel_zoom_last_step_ms) / WHEEL_ZOOM_EASE_TIME_CONSTANT_MS);
    wheel_zoom_last_step_ms = now_ms;
    const ratio = wheel_zoom_target_distance / camera.distance;
    if (Math.abs(ratio - 1) < WHEEL_ZOOM_SETTLE_RATIO) {
      camera_zoom(camera, ratio);
      wheel_zoom_target_distance = null;
    } else {
      // Ease in log space so zooming in and out feel symmetric.
      camera_zoom(camera, Math.exp(Math.log(ratio) * eased_fraction));
      wheel_zoom_frame_scheduled = true;
      requestAnimationFrame(ease_wheel_zoom);
    }
    on_camera_change();
  }
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const current_target = wheel_zoom_target_distance ?? camera.distance;
    // Clamp through camera_zoom's own limits: apply to a scratch copy.
    const scratch = { ...camera, distance: current_target };
    camera_zoom(scratch, Math.exp(e.deltaY * WHEEL_ZOOM_LOG_PER_DELTA));
    wheel_zoom_target_distance = scratch.distance;
    if (!wheel_zoom_frame_scheduled) {
      // Start the clock one 60 Hz frame back, so the first step already moves.
      wheel_zoom_last_step_ms = performance.now() - 16;
      wheel_zoom_frame_scheduled = true;
      requestAnimationFrame(ease_wheel_zoom);
    }
  }, { passive: false });

  // TOUR pen-stroke-to-ribbon/pen-up-commits-line
  for (const type of ["pointerup", "pointercancel"] as const) {
    canvas.addEventListener(type, (e) => {
      e.preventDefault();
      const position = canvas_local_position(e);
      if (is_pen_pointer(e)) {
        if (alt_pan_last_position !== null) {
          alt_pan_last_position = null;
          return;
        }
        pen.on_pen_up(position, e);
      } else {
        touch_positions.delete(e.pointerId);
        if (touch_positions.size === 0 && touch_gesture_is_tap && type === "pointerup") {
          const duration = performance.now() - touch_gesture_start_ms;
          if (duration <= FINGER_TAP_MAX_DURATION_MS) {
            if (touch_gesture_peak_fingers === 2) pen.on_undo_tap();
            if (touch_gesture_peak_fingers === 3) pen.on_redo_tap();
          }
        }
      }
    });
  }
}
