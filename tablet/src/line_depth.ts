// Line depth: how a line lying on a patch stays in front of the patch in the depth test.
// A line is a band in the camera's screen plane (ribbon.ts), so a patch it lies on, tilted
// by `tilt` from the view ray, rises in front of the band's edge by half-width * tan(tilt)
// along the view ray. The patch fills and spheres (render.ts SHADED_SURFACE_VERTEX_SHADER)
// are tested farther from the camera by
//   SURFACE_DEPTH_PUSH_FIXED + DEFAULT_LINE_HALF_WIDTH * tan(tilt),
// tilt capped at LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES: enough for a line of the default
// half-width up to that tilt. The lines make up the rest (ribbon.ts): the part of a ribbon
// wider than DEFAULT_LINE_HALF_WIDTH is drawn nearer the camera by
// (half-width - DEFAULT_LINE_HALF_WIDTH) * tan(LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES), and
// where a line lies on the outline of a patch it bounds, steeper than that tilt, it is drawn
// nearer by the outline pull, at most OUTLINE_LINE_DEPTH_PULL for a default line. Both sides
// change only the depth each vertex is tested with, never where it lands on screen.
// Except for a line on the eyeball bone against the skin (every surface not on that bone):
// there neither side applies, each is tested at its own depth (render.ts draw_eyeball_lines).
// Lengths in meters. The preview pages (head_meshes.ts)
// push their surfaces back with the browser's polygon offset instead of the fill shader's
// push; their ribbons get the wide-line pull and no outline pull.
export const SURFACE_DEPTH_PUSH_FIXED = 0.00005;
// The default line's half-width: half of DEFAULT_JUNCTION_WIDTH (document.ts, 0.5 mm),
// written out because document.ts imports this module through ribbon.ts.
export const DEFAULT_LINE_HALF_WIDTH = 0.00025;
export const LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES = 70;
export const OUTLINE_LINE_DEPTH_PULL = 0.006;
