// Pointer input → camera and the editing handlers. Only the mouse edits; a
// tablet is a viewer: pen and fingers only move the view
// (plan-tablet-app-drop-pen-and-touch-editing.md).
// Pen and finger: 1-pointer drag = orbit, 2-pointer drag = pan, pinch = zoom.
// Except in paint mode (`PenHandlers.paint`): there the pen paints and fingers do nothing.
// Mouse events are forwarded to the caller's handlers (named "pen" for history:
// "pen" here now means the mouse). Mouse wheel = zoom, eased toward a target
// distance over about 80 ms so notched wheels feel smooth; alt+drag or
// right-button drag = pan (neither reaches the pen handlers). The middle button
// does nothing.

import { OrbitCamera, camera_orbit, camera_pan, camera_world_units_per_pixel, camera_zoom } from "./camera";
import { V2 } from "./math";

// PointerEvent.button: which button changed (pointerdown / pointerup).
export const MOUSE_BUTTON_LEFT = 0;
export const MOUSE_BUTTON_MIDDLE = 1;
export const MOUSE_BUTTON_RIGHT = 2;
// PointerEvent.buttons: a bit mask of the buttons held. NOTE: middle and right are
// numbered the other way round from `button` above.
const MOUSE_BUTTONS_MASK_MIDDLE = 4;

export const ORBIT_RADIANS_PER_PIXEL = 0.006; // shared with pen-drag orbiting in sketchpad.ts

// Wheel zoom: one notch (deltaY ≈ 100) scales the target distance by e^0.15 ≈ 1.16x.
// The camera closes the gap to the target by elapsed time, not by frame count,
// so slow frames take bigger steps: 63% of the gap per time constant, about
// 90% done after 80 ms whatever the frame rate.
const WHEEL_ZOOM_LOG_PER_DELTA = 0.0015;
const WHEEL_ZOOM_EASE_TIME_CONSTANT_MS = 35;
const WHEEL_ZOOM_SETTLE_RATIO = 1e-3;

// The mouse's handlers. The names say "pen" from when the stylus drew; only the
// mouse reaches them now.
export type PenHandlers = {
  on_pen_down: (position: V2, event: PointerEvent) => void;
  on_pen_move: (position: V2, event: PointerEvent) => void;
  on_pen_up: (position: V2, event: PointerEvent) => void;
  // Mouse moving with no button down; null when it leaves the canvas. Drives the
  // "hot" item so the user sees what a click hits.
  on_pen_hover: (position: V2 | null) => void;
  // Painting by hand, only on a page that has it. While paint mode is on, a real pen
  // (pointerType "pen") paints through these, and a finger or a palm does nothing: the
  // view is locked. The mouse is not affected.
  paint?: PaintHandlers;
};

export type PaintHandlers = {
  paint_mode_is_on: () => boolean;
  on_paint_pen_down: (event: PointerEvent) => void;
  on_paint_pen_move: (event: PointerEvent) => void;
  on_paint_pen_up: (event: PointerEvent) => void;
};

// Only the mouse edits (drags on empty space still orbit, via the caller's pen
// handlers). A pen is handled like a finger: it only moves the view.
// TOUR pen-stroke-to-ribbon/pen-or-finger
function is_mouse_pointer(e: PointerEvent): boolean {
  return e.pointerType === "mouse";
}

export function attach_gestures(
  canvas: HTMLCanvasElement,
  camera: OrbitCamera,
  pen: PenHandlers,
  on_camera_change: () => void,
): void {
  const touch_positions = new Map<number, V2>(); // pointerId -> last position, CSS pixels (fingers and pens)

  function touch_centroid_and_spread(): { centroid: V2; spread: number } {
    const points = [...touch_positions.values()];
    const centroid = {
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
      y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
    };
    const spread = points.reduce((sum, p) => sum + Math.hypot(p.x - centroid.x, p.y - centroid.y), 0) / points.length;
    return { centroid, spread };
  }

  // Alt+drag / right-button pan: last position of the panning mouse,
  // null when idle. Decided at button-down, so releasing alt mid-drag keeps panning,
  // and kept here, so it never reaches a tool (also not one waiting for its drag,
  // like extrude).
  let alt_pan_last_position: V2 | null = null;

  function paint_mode_is_on(): boolean {
    return pen.paint !== undefined && pen.paint.paint_mode_is_on();
  }

  // Every position handed out is in CSS pixels from the canvas's top left corner,
  // the same origin the caller projects into (camera_world_to_screen). The
  // rectangle is read per event: an embedding page scrolls, so the canvas moves
  // in the window. On a full-window page the corner is (0, 0).
  function canvas_local_position(e: PointerEvent): V2 {
    const rectangle = canvas.getBoundingClientRect();
    return { x: e.clientX - rectangle.left, y: e.clientY - rectangle.top };
  }

  // The right button pans, so its browser menu never opens on the canvas.
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  // TOUR pen-stroke-to-ribbon/pen-or-finger
  // Every stroke starts here, as a browser pointer event on the canvas. Only the
  // mouse draws; pen and fingers only move the camera, so the sketchpad never
  // gets them as pen events. A mouse down with alt or the right button is a
  // pan, and stops here too, as does the middle button. What reaches
  // `on_pen_down` is a position in CSS pixels from the canvas corner, the space
  // the camera projects into.
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    // NOTE: throws NotFoundError for synthetic events (no active pointer) —
    // guard so dispatched test strokes still reach the handlers below.
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    const position = canvas_local_position(e);
    if (is_mouse_pointer(e)) {
      // Right button pans: the middle button is hard to hold, and it no longer pans,
      // so the right-button habit forms (Khoa, 2026-12-15).
      if (e.altKey || e.button === MOUSE_BUTTON_RIGHT) {
        alt_pan_last_position = position;
        return;
      }
      if (e.button === MOUSE_BUTTON_MIDDLE) return; // does nothing
      pen.on_pen_down(position, e);
    } else if (paint_mode_is_on()) {
      if (e.pointerType === "pen") pen.paint!.on_paint_pen_down(e);
    } else {
      touch_positions.set(e.pointerId, position);
    }
  });

  // One pointer (finger or pen) dragged by `from` -> `to`
  // turns the view, the same signs everywhere.
  function orbit_by_drag(from: V2, to: V2): void {
    camera_orbit(
      camera,
      -(to.x - from.x) * ORBIT_RADIANS_PER_PIXEL,
      (to.y - from.y) * ORBIT_RADIANS_PER_PIXEL,
    );
    on_camera_change();
  }

  canvas.addEventListener("pointermove", (e) => {
    e.preventDefault();
    const position = canvas_local_position(e);
    if (is_mouse_pointer(e)) {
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
      const held_buttons_except_middle = e.buttons & ~MOUSE_BUTTONS_MASK_MIDDLE; // the middle button is ignored
      if (held_buttons_except_middle !== 0) pen.on_pen_move(position, e);
      else pen.on_pen_hover(position);
      return;
    }
    if (paint_mode_is_on()) {
      if (e.pointerType === "pen") pen.paint!.on_paint_pen_move(e);
      return;
    }
    // A hovering pen (no contact) is not in touch_positions and moves nothing.
    if (!touch_positions.has(e.pointerId)) return;

    if (touch_positions.size === 1) {
      const previous = touch_positions.get(e.pointerId)!;
      touch_positions.set(e.pointerId, position);
      orbit_by_drag(previous, position);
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
    if (is_mouse_pointer(e)) pen.on_pen_hover(null);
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
      if (is_mouse_pointer(e)) {
        if (alt_pan_last_position !== null) {
          alt_pan_last_position = null;
          return;
        }
        if (e.button === MOUSE_BUTTON_MIDDLE) return; // does nothing
        pen.on_pen_up(position, e);
      } else {
        // Also a finger that went down before paint mode came on: it leaves here.
        touch_positions.delete(e.pointerId);
        if (paint_mode_is_on() && e.pointerType === "pen") pen.paint!.on_paint_pen_up(e);
      }
    });
  }
}

// The right and middle buttons of the draw view, for a canvas that has left-drag code of its
// own and no OrbitCamera: a right drag calls `on_pan` with each step in CSS pixels, the middle
// button does nothing, the browser menu never opens. The canvas's own pointerdown must
// ignore every button but the left.
export function attach_right_drag_pan(canvas: HTMLCanvasElement, on_pan: (delta_x: number, delta_y: number) => void): void {
  let last: V2 | null = null; // of the right drag; null when idle
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button === MOUSE_BUTTON_MIDDLE) e.preventDefault(); // no browser autoscroll
    if (e.button !== MOUSE_BUTTON_RIGHT) return;
    last = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (last === null) return;
    const delta_x = e.clientX - last.x;
    const delta_y = e.clientY - last.y;
    last = { x: e.clientX, y: e.clientY };
    on_pan(delta_x, delta_y);
  });
  for (const type of ["pointerup", "pointercancel"] as const) {
    canvas.addEventListener(type, () => { last = null; });
  }
}
