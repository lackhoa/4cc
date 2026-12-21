// The paint layer: a 2D canvas over the sketchpad's WebGL canvas, under the toolbar and the
// panels, where a pen paints black strokes by hand in the picture view. The strokes live
// in memory only: a reload loses them.
// A point is kept in units of the canvas height, measured from the canvas centre, so the
// strokes keep their place on the screen when the window changes size: every stroke is
// redrawn then. While a pen moves, only the new piece of its stroke is drawn, so the line
// stays under the pen tip.

const BRUSH_WIDTH_AT_NO_PRESSURE_CSS_PIXELS = 1.5;
const BRUSH_WIDTH_AT_FULL_PRESSURE_CSS_PIXELS = 8;
// PointerEvent.pressure on a device that reports none, while a button is down.
const PRESSURE_WHEN_NOT_REPORTED = 0.5;
const BRUSH_COLOR = "#000";

// x, y: from the canvas centre, in canvas heights (x to the right, y down).
export type PaintPoint = { x: number; y: number; pressure: number };
export type PaintStroke = { points: PaintPoint[] };

export type PaintLayer = {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  strokes: PaintStroke[];
  stroke_being_painted_by_pointer_id: Map<number, PaintStroke>;
  is_shown: boolean;
};

// Builds the layer right after the main canvas, hidden. Earlier DOM siblings stay under
// it, the toolbar and the panels (later in the page) over it.
export function create_paint_layer(main_canvas: HTMLCanvasElement): PaintLayer {
  const canvas = document.createElement("canvas");
  canvas.id = "paint_layer";
  // Every property a page's own `canvas` rule may set.
  canvas.style.cssText = "position: fixed; inset: 0; width: 100%; height: 100%; display: none; margin: 0; border: none; border-radius: 0; pointer-events: none;";
  main_canvas.after(canvas);
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("no 2D canvas for the paint layer");
  const paint_layer: PaintLayer = {
    canvas: canvas,
    context: context,
    strokes: [],
    stroke_being_painted_by_pointer_id: new Map(),
    is_shown: false,
  };
  window.addEventListener("resize", () => {
    if (paint_layer.is_shown) resize_paint_layer_and_redraw(paint_layer);
  });
  return paint_layer;
}

export function set_paint_layer_shown(paint_layer: PaintLayer, is_shown: boolean): void {
  paint_layer.is_shown = is_shown;
  paint_layer.stroke_being_painted_by_pointer_id.clear();
  paint_layer.canvas.style.display = is_shown ? "block" : "none";
  // Sized only while shown: a hidden canvas has no client size.
  if (is_shown) resize_paint_layer_and_redraw(paint_layer);
}

function resize_paint_layer_and_redraw(paint_layer: PaintLayer): void {
  const canvas = paint_layer.canvas;
  canvas.width = Math.round(canvas.clientWidth * window.devicePixelRatio);
  canvas.height = Math.round(canvas.clientHeight * window.devicePixelRatio);
  // The same pieces, in the same order, as while the pen painted them: a dot at pen down,
  // then one piece per move.
  for (const stroke of paint_layer.strokes) {
    draw_paint_piece(paint_layer, stroke.points[0], stroke.points[0]);
    for (let i = 1; i < stroke.points.length; i++) {
      draw_paint_piece(paint_layer, stroke.points[i - 1], stroke.points[i]);
    }
  }
}

function paint_point_from_event(paint_layer: PaintLayer, e: PointerEvent): PaintPoint {
  const rectangle = paint_layer.canvas.getBoundingClientRect();
  const height = rectangle.height;
  let pressure = e.pressure;
  if (pressure === 0) pressure = PRESSURE_WHEN_NOT_REPORTED;
  return {
    x: (e.clientX - rectangle.left - rectangle.width / 2) / height,
    y: (e.clientY - rectangle.top - height / 2) / height,
    pressure: pressure,
  };
}

// One piece of a stroke, `from` -> `to`, as a round-capped line as wide as the mean
// pressure of its two ends. Round caps join the pieces without gaps.
function draw_paint_piece(paint_layer: PaintLayer, from: PaintPoint, to: PaintPoint): void {
  const context = paint_layer.context;
  const canvas_height = paint_layer.canvas.height;
  const canvas_width = paint_layer.canvas.width;
  const mean_pressure = (from.pressure + to.pressure) / 2;
  const width_css_pixels = BRUSH_WIDTH_AT_NO_PRESSURE_CSS_PIXELS
    + (BRUSH_WIDTH_AT_FULL_PRESSURE_CSS_PIXELS - BRUSH_WIDTH_AT_NO_PRESSURE_CSS_PIXELS) * mean_pressure;
  context.strokeStyle = BRUSH_COLOR;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = width_css_pixels * window.devicePixelRatio;
  context.beginPath();
  context.moveTo(canvas_width / 2 + from.x * canvas_height, canvas_height / 2 + from.y * canvas_height);
  context.lineTo(canvas_width / 2 + to.x * canvas_height, canvas_height / 2 + to.y * canvas_height);
  context.stroke();
}

// The events a move stands for: the coalesced ones where the browser has them, so a fast
// line keeps every sample the pen gave.
function events_of_pointer_move(e: PointerEvent): PointerEvent[] {
  if (typeof e.getCoalescedEvents !== "function") return [e];
  const coalesced_events = e.getCoalescedEvents();
  if (coalesced_events.length === 0) return [e];
  return coalesced_events;
}

export function paint_pen_down(paint_layer: PaintLayer, e: PointerEvent): void {
  const point = paint_point_from_event(paint_layer, e);
  const stroke: PaintStroke = { points: [point] };
  paint_layer.strokes.push(stroke);
  paint_layer.stroke_being_painted_by_pointer_id.set(e.pointerId, stroke);
  draw_paint_piece(paint_layer, point, point);
}

export function paint_pen_move(paint_layer: PaintLayer, e: PointerEvent): void {
  const stroke = paint_layer.stroke_being_painted_by_pointer_id.get(e.pointerId);
  if (stroke === undefined) return; // a hovering pen
  for (const event of events_of_pointer_move(e)) {
    const point = paint_point_from_event(paint_layer, event);
    const previous_point = stroke.points[stroke.points.length - 1];
    stroke.points.push(point);
    draw_paint_piece(paint_layer, previous_point, point);
  }
}

export function paint_pen_up(paint_layer: PaintLayer, e: PointerEvent): void {
  paint_layer.stroke_being_painted_by_pointer_id.delete(e.pointerId);
}
