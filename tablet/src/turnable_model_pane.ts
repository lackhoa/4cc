// What the turnable model panes share: the head model pane (head_model_pane.ts) and the
// body model pane of fit-body-to-figure-drawing (model_points_pane.ts). Each is two canvases
// stacked in one pane, WebGL below for the model and its markers, 2D on top for the names;
// a drag on the top canvas turns the model (explainer/orbit_controls.ts), the wheel zooms,
// a tap picks the point under it.
import { mirrored_across_midline } from "./document";
import { V2, V3 } from "./math";
import { MOUSE_BUTTON_LEFT } from "./gestures";

// How a tap reaches the points: within `radius_pixels` of a point's picture; through the
// point's mirror image on the other side of the body too when `mirror_images_are_hit`.
export type TapReach = { radius_pixels: number; mirror_images_are_hit: boolean };

export type PointNameColors = { name_color: string; selected_name_color: string };

// Gives `canvas` one pixel per device pixel of its size on the page.
export function size_canvas_to_pane(canvas: HTMLCanvasElement): void {
  const device_pixel_ratio = window.devicePixelRatio || 1;
  const width = Math.round(canvas.clientWidth * device_pixel_ratio);
  const height = Math.round(canvas.clientHeight * device_pixel_ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

// The candidate under the tap: among the candidates within reach that are not hidden, the
// one closest to the tap.
export function candidate_under_tap<Candidate extends { world_position: V3 }>(
  candidates: Candidate[], tap: V2, project: (world: V3) => V2 | null, is_hidden: (world: V3) => boolean, reach: TapReach,
): Candidate | null {
  let best: Candidate | null = null;
  let best_distance = reach.radius_pixels;
  for (const candidate of candidates) {
    const positions = [candidate.world_position];
    if (reach.mirror_images_are_hit) positions.push(mirrored_across_midline(candidate.world_position));
    for (const position of positions) {
      const screen = project(position);
      if (screen === null) continue;
      const tap_distance = Math.hypot(screen.x - tap.x, screen.y - tap.y);
      if (tap_distance >= best_distance || is_hidden(position)) continue;
      best = candidate;
      best_distance = tap_distance;
    }
  }
  return best;
}

// Calls `on_tap` (CSS pixels within the canvas) for a left press that ends within a few
// pixels of where it began; anything longer was a drag.
export function attach_tap_listener(canvas: HTMLCanvasElement, on_tap: (tap_point: V2) => void): void {
  let press_start: V2 | null = null;
  let press_travel_pixels = 0;
  canvas.addEventListener("pointerdown", (e) => {
    press_start = { x: e.clientX, y: e.clientY };
    press_travel_pixels = 0;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (press_start !== null) press_travel_pixels = Math.max(press_travel_pixels, Math.hypot(e.clientX - press_start.x, e.clientY - press_start.y));
  });
  canvas.addEventListener("pointerup", (e) => {
    const was_tap = press_start !== null && press_travel_pixels < 4 && e.button === MOUSE_BUTTON_LEFT;
    press_start = null;
    if (!was_tap) return;
    const rectangle = canvas.getBoundingClientRect();
    on_tap({ x: e.clientX - rectangle.left, y: e.clientY - rectangle.top });
  });
  canvas.addEventListener("pointercancel", () => { press_start = null; });
}

// A point's name beside its picture `screen` (CSS pixels; the context's transform maps CSS
// pixels), outlined so it reads over the model.
export function draw_point_name(context: CanvasRenderingContext2D, name: string, screen: V2, is_selected: boolean, colors: PointNameColors): void {
  context.font = is_selected ? "bold 15px system-ui, sans-serif" : "12px system-ui, sans-serif";
  context.lineWidth = 3;
  context.strokeStyle = "#14161c";
  context.fillStyle = is_selected ? colors.selected_name_color : colors.name_color;
  context.strokeText(name, screen.x + 8, screen.y - 6);
  context.fillText(name, screen.x + 8, screen.y - 6);
}
