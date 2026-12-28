// Raw-WebGL renderer: reference model, stroke ribbons, fills and the edit overlay.

import { CrossSection } from "./cross_section";
import { DEFAULT_LINE_HALF_WIDTH, LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES, OUTLINE_LINE_DEPTH_PULL, SURFACE_DEPTH_PUSH_FIXED } from "./line_depth";
import { Mat4, V3, v3_add, v3_normalize, v3_scale } from "./math";
import { FLOATS_PER_REFERENCE_VERTEX, REFERENCE_AMBIENT } from "./reference";
import { FLOATS_PER_SHADED_VERTEX, ONE_LEVEL_SHADED_NORMAL_LENGTH, UNLIT_NORMAL_WITH_DIRECTION_LENGTH } from "./vertex_sink";

// The cross-section (cross_section.ts): fragments outside its box are discarded, in every
// program that draws geometry (not the edit overlay). WebGL 1 has no gl_ClipDistance, hence
// the fragment-shader discard.
const CROSS_SECTION_SHADER_UNIFORMS = `
uniform float u_cross_section_is_on;
uniform vec3 u_cross_section_lowest;
uniform vec3 u_cross_section_highest;`;
const CROSS_SECTION_SHADER_DISCARD = `
  if (u_cross_section_is_on > 0.5
    && (any(lessThan(v_world_position, u_cross_section_lowest)) || any(greaterThan(v_world_position, u_cross_section_highest)))) discard;`;

const VERTEX_SHADER = `
attribute vec3 a_position;
attribute vec3 a_color;
uniform mat4 u_view_projection;
varying vec3 v_color;
varying vec3 v_world_position;
void main() {
  gl_Position = u_view_projection * vec4(a_position, 1.0);
  v_color = a_color;
  v_world_position = a_position;
}`;

const FRAGMENT_SHADER = `
precision mediump float;
varying vec3 v_color;
varying vec3 v_world_position;
${CROSS_SECTION_SHADER_UNIFORMS}
void main() {${CROSS_SECTION_SHADER_DISCARD}
  gl_FragColor = vec4(v_color, 1.0);
}`;

// The card ribbons' fragment shader: FRAGMENT_SHADER that also leaves out the parts of a border line side that are not a contour: v_cut is (g0, g1, is_cut),
// g of the two patch sides along the line there, linear along the band; drawn where they
// have the same sign (boundary_contour.ts part_is_drawn with two uses).
const CARD_RIBBON_FRAGMENT_SHADER = `
precision mediump float;
varying vec3 v_color;
varying vec3 v_world_position;
varying vec3 v_cut;
${CROSS_SECTION_SHADER_UNIFORMS}
void main() {${CROSS_SECTION_SHADER_DISCARD}
  if (v_cut.z > 0.5 && v_cut.x * v_cut.y < 0.0) discard;
  gl_FragColor = vec4(v_color, 1.0);
}`;
// A border slot normal of this length marks a cut border side (sign baked in), as
// boundary_contour.ts fill_card_cut_slots writes it; the outline chains' full-pull flag is length 2.
export const CARD_CUT_BORDER_NORMAL_LENGTH = 3;

// The drawn strokes' ribbons finished on the graphics card (ribbon.ts "Ribbons finished on
// the graphics card" has the vertex layout and the camera-free half; card_stroke_ribbons.ts
// keeps the buffers' contents per stroke side). Per vertex: the sample's center and tangent,
// its shape (a band side or a cap's rim angle, and the half-width), two patch sides for the
// outline pull; the color in a buffer of its own. The shader is append_polyline_ribbon's
// camera half, the same formulas in the same order: the offset in the screen plane, the
// wide-line pull, the outline pull of each patch side (outline_pull_of_border_at), and the
// push along the view ray (push_vertex_pulled_toward_camera).
export const CARD_RIBBON_FLOATS_PER_VERTEX = 22;
export const CARD_RIBBON_BORDER_SLOTS = 2;
// Attribute name, float count and float offset in the geometry buffer, in location order;
// the color (location CARD_RIBBON_COLOR_LOCATION) is read from the color buffer.
const CARD_RIBBON_GEOMETRY_ATTRIBUTES: { name: string; size: number; offset: number }[] = [
  { name: "a_center", size: 3, offset: 0 },
  { name: "a_tangent", size: 3, offset: 3 },
  { name: "a_shape", size: 4, offset: 6 },
  { name: "a_border_normal_0", size: 3, offset: 10 },
  { name: "a_border_inward_0", size: 3, offset: 13 },
  { name: "a_border_normal_1", size: 3, offset: 16 },
  { name: "a_border_inward_1", size: 3, offset: 19 },
];
const CARD_RIBBON_COLOR_LOCATION = CARD_RIBBON_GEOMETRY_ATTRIBUTES.length;

// A number as a GLSL float literal, to the float's own precision.
function glsl_float(value: number): string {
  return value.toPrecision(9);
}

// As ribbon.ts: the steepest tilt the fills' push covers, its cosine and tangent.
const CARD_STEEPEST_PUSHED_TILT_RADIANS = (LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES * Math.PI) / 180;
const CARD_SMALLEST_OUTLINE_TILT_COSINE = 1e-6;
// u_line_half_width_limit_per_depth of a camera without a pixel limit.
const NO_LINE_HALF_WIDTH_LIMIT = -1;

const CARD_RIBBON_VERTEX_SHADER = `
attribute vec3 a_center;
attribute vec3 a_tangent;
attribute vec4 a_shape;
attribute vec3 a_border_normal_0;
attribute vec3 a_border_inward_0;
attribute vec3 a_border_normal_1;
attribute vec3 a_border_inward_1;
attribute vec3 a_color;
uniform mat4 u_view_projection;
uniform vec3 u_right;
uniform vec3 u_up;
uniform vec3 u_forward;
uniform vec3 u_eye;
uniform float u_is_orthographic;
uniform float u_line_half_width_limit_per_depth;
varying vec3 v_color;
varying vec3 v_world_position;
varying vec3 v_cut;
// ribbon.ts outline_line_depth_pull.
float outline_line_depth_pull(float half_width, float tilt_cosine) {
  if (tilt_cosine >= ${glsl_float(Math.cos(CARD_STEEPEST_PUSHED_TILT_RADIANS))}) return 0.0;
  float cosine = max(tilt_cosine, ${glsl_float(CARD_SMALLEST_OUTLINE_TILT_COSINE)});
  float tilt_tangent = sqrt(1.0 - cosine * cosine) / cosine;
  float pull = half_width * (tilt_tangent - ${glsl_float(Math.tan(CARD_STEEPEST_PUSHED_TILT_RADIANS))});
  return min(pull, ${glsl_float(OUTLINE_LINE_DEPTH_PULL)} * sqrt(half_width / ${glsl_float(DEFAULT_LINE_HALF_WIDTH)}));
}
// ribbon.ts outline_pull_of_border_at, from the side's normal and inward direction at the sample.
float border_outline_pull(vec3 normal, vec3 inward, vec3 toward_eye, float half_width) {
  float rise_toward_eye = dot(inward, toward_eye);
  if (rise_toward_eye <= 0.0) return 0.0;
  float normal_length = length(normal);
  if (normal_length == 0.0) return 0.0;
  float tilt_cosine = abs(dot(normal, toward_eye)) / (normal_length * length(toward_eye));
  return outline_line_depth_pull(half_width, tilt_cosine);
}
void main() {
  float half_width = a_shape.w;
  // ribbon.ts half_width_within_pixel_limit; NO_LINE_HALF_WIDTH_LIMIT is below 0.
  if (u_line_half_width_limit_per_depth >= 0.0) {
    float view_depth = dot(a_center - u_eye, u_forward);
    half_width = min(half_width, u_line_half_width_limit_per_depth * max(0.0, view_depth));
  }
  vec3 position;
  if (a_shape.z > 0.5) {
    // A cap vertex: its rim point, or the center (cos and sin 0).
    position = a_center + (u_right * (a_shape.x * half_width) + u_up * (a_shape.y * half_width));
  } else {
    // A band vertex: the tangent projected onto the screen plane, its 2D perpendicular there.
    float screen_x = dot(a_tangent, u_right);
    float screen_y = dot(a_tangent, u_up);
    float screen_length = length(vec2(screen_x, screen_y));
    vec3 offset;
    if (screen_length < ${glsl_float(1e-10)}) {
      offset = u_right * half_width;
    } else {
      offset = u_right * ((-screen_y / screen_length) * half_width) + u_up * ((screen_x / screen_length) * half_width);
    }
    position = a_center + a_shape.x * offset;
  }
  vec3 toward_eye = u_is_orthographic > 0.5 ? -u_forward : u_eye - a_center;
  float outline_pull = max(0.0, max(
    border_outline_pull(a_border_normal_0, a_border_inward_0, toward_eye, half_width),
    border_outline_pull(a_border_normal_1, a_border_inward_1, toward_eye, half_width)));
  // A contour chain's samples (ribbon.ts prepare_card_chain_ribbon) flag the full
  // pull with a first normal of length 2: ribbon.ts outline_line_largest_depth_pull.
  if (length(a_border_normal_0) > 1.5 && length(a_border_normal_0) < 2.5) {
    outline_pull = ${glsl_float(OUTLINE_LINE_DEPTH_PULL)} * sqrt(half_width / ${glsl_float(DEFAULT_LINE_HALF_WIDTH)});
  }
  float depth_pull = max(0.0, half_width - ${glsl_float(DEFAULT_LINE_HALF_WIDTH)}) * ${glsl_float(Math.tan(CARD_STEEPEST_PUSHED_TILT_RADIANS))} + outline_pull;
  if (depth_pull != 0.0) {
    if (u_is_orthographic > 0.5) {
      position = position - u_forward * depth_pull;
    } else {
      vec3 from_eye = position - u_eye;
      float kept = 1.0 - depth_pull / dot(from_eye, u_forward);
      position = u_eye + from_eye * kept;
    }
  }
  gl_Position = u_view_projection * vec4(position, 1.0);
  v_color = a_color;
  v_world_position = position;
  // A cut border side (normals of length 3, sign baked in): g of each patch side at the
  // sample, for CARD_RIBBON_FRAGMENT_SHADER; one slot = one patch side, drawn whole.
  v_cut = vec3(0.0);
  if (length(a_border_normal_0) > 2.5) {
    float g0 = dot(a_border_normal_0, toward_eye);
    float g1 = length(a_border_normal_1) > 2.5 ? dot(a_border_normal_1, toward_eye) : g0;
    v_cut = vec3(g0, g1, 1.0);
  }
}`;

// Desktop app background: tweaks->background_rgb = gray 0.12 linear -> 0.384 sRGB.
// Also the fill of an unshaded patch (sketchpad.ts), which then only hides what is behind it.
export const BACKGROUND_COLOR = { r: 0.384, g: 0.384, b: 0.384 };

// Headlight on the patch fills and the spheres: brightness
// SURFACE_AMBIENT + (1 - SURFACE_AMBIENT) * |dot(unit normal, camera forward)|, two-sided
// through the abs. Lit by SHADED_SURFACE_VERTEX_SHADER; patch.ts brightness_of_normal is
// the same formula CPU-side. (The reference model is lit by REFERENCE_VERTEX_SHADER, with
// its own dimmer ambient, reference.ts REFERENCE_AMBIENT.)
export const SURFACE_AMBIENT = 0.35;

// The fill program: per-vertex base color and unit normal (FLOATS_PER_SHADED_VERTEX),
// lit per vertex against u_camera_forward and the lit color interpolated, as the
// CPU-baked colors were. Unlit: a zero normal (degenerate triangle), and a normal of length
// UNLIT_NORMAL_WITH_DIRECTION_LENGTH (flat fill, vertex_sink.ts).
// Below this squared length a non-zero normal is a lit unit normal.
const LIT_NORMAL_LENGTH_SQUARED_LIMIT = (1 + UNLIT_NORMAL_WITH_DIRECTION_LENGTH) * (1 + UNLIT_NORMAL_WITH_DIRECTION_LENGTH) / 4;
// Above this squared length a normal is a one-level shaded fill's
// (ONE_LEVEL_SHADED_NORMAL_LENGTH), halfway between it and the flat fill's length.
const ONE_LEVEL_SHADED_NORMAL_LENGTH_SQUARED_LIMIT = (UNLIT_NORMAL_WITH_DIRECTION_LENGTH + ONE_LEVEL_SHADED_NORMAL_LENGTH) * (UNLIT_NORMAL_WITH_DIRECTION_LENGTH + ONE_LEVEL_SHADED_NORMAL_LENGTH) / 4;

// One-level shading (plan-one-level-shading Q2-Q4): the side light, fixed to the screen at
// the upper left, about 45 degrees to the side of the camera and 45 degrees up, in the
// camera's own directions (camera.ts camera_basis: right, up, and toward the camera =
// -forward). Moving the light is changing these three numbers.
const SIDE_LIGHT_TOWARD_SCREEN_RIGHT = -1;
const SIDE_LIGHT_TOWARD_SCREEN_UP = 1;
const SIDE_LIGHT_TOWARD_CAMERA = 1;
// Shading levels (plan-shading-levels Q1, Q2, Q4): facing = dot(unit normal, unit side
// light), clamped to 0..1, is the lit amount itself (equal steps of facing, Q2 A since Khoa
// tried both, 2026-12-18), 0 where the surface is turned away; it is rounded up to one of the N levels, so only
// the side with no light at all is the darkest level, and each level is a tone from the
// darkest level color (the brush color, set_surface_shading_levels) to the fill color.
// With 2 levels the edge is where the surface turns exactly side-on to the light (half a
// ball in shadow). Hard edges, no blend band.
// 1 level = no shading at all: every pixel is the fill color (Khoa, 2026-12-21).
// The fewest and the most levels the "levels" box allows (sketchpad.ts), and a new page's count.
export const SHADING_LEVEL_COUNT_LOWEST = 1;
export const SHADING_LEVEL_COUNT_HIGHEST = 8;
export const SHADING_LEVEL_COUNT_DEFAULT = 2;

// GLSL: the clip position of `world` whose depth is that of `world` moved
// `distance_toward_camera` world units against u_camera_forward (negative = away from the
// camera); x, y and w stay those of `world`, so nothing moves on screen. Moving along the
// camera forward changes only the view-space depth, and the clip z and w of the perspective
// and the orthographic projection both depend on that alone, so the depth is exact for
// either; displaced.z / displaced.w is the moved point's NDC depth, times original.w because
// the rasterizer divides gl_Position by w. Needs u_view_projection and u_camera_forward.
const CLIP_POSITION_WITH_SHIFTED_DEPTH = `
vec4 clip_position_with_shifted_depth(vec3 world, float distance_toward_camera) {
  vec4 original = u_view_projection * vec4(world, 1.0);
  vec4 displaced = u_view_projection * vec4(world - u_camera_forward * distance_toward_camera, 1.0);
  return vec4(original.xy, displaced.z / displaced.w * original.w, original.w);
}`;

// The fill program's vertex shader, lit as above, its depth tested farther from the camera
// by the tilt-scaled push of line_depth.ts. A line is a band in
// the camera's screen plane (ribbon.ts), so a patch tilted by `tilt` from u_camera_forward
// rises in front of the band's edge by half-width * tan(tilt) along the forward:
// tan(acos(facing)) = sqrt(1 - facing^2) / facing, facing clamped at cos(max tilt). A flat
// fill's normal (length UNLIT_NORMAL_WITH_DIRECTION_LENGTH) gives the tilt but no lighting.
// A zero normal (degenerate triangle) has no tilt: it gets the fixed part alone.
// u_depth_push_scale multiplies the push: 1 for the fills as drawn, 0 for the skin's real
// depth in the eyeball lines' pass (draw_eyeball_lines).
const SHADED_SURFACE_VERTEX_SHADER = `
attribute vec3 a_position;
attribute vec3 a_color;
attribute vec3 a_normal;
uniform mat4 u_view_projection;
uniform vec3 u_camera_forward;
uniform float u_depth_push_scale;
varying vec3 v_color;
varying vec3 v_world_position;
varying vec3 v_normal;
${CLIP_POSITION_WITH_SHIFTED_DEPTH}
void main() {
  v_normal = a_normal;
  float normal_length_squared = dot(a_normal, a_normal);
  bool has_normal = normal_length_squared > 0.0;
  bool is_lit = has_normal && normal_length_squared < ${LIT_NORMAL_LENGTH_SQUARED_LIMIT.toFixed(6)};
  float facing = has_normal ? abs(dot(a_normal, u_camera_forward)) / sqrt(normal_length_squared) : 0.0;
  float push_away_from_camera = ${SURFACE_DEPTH_PUSH_FIXED.toFixed(8)};
  if (has_normal) {
    float capped_facing = clamp(facing, ${Math.cos(LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES * Math.PI / 180).toFixed(8)}, 1.0);
    float tan_tilt = sqrt(1.0 - capped_facing * capped_facing) / capped_facing;
    push_away_from_camera += ${DEFAULT_LINE_HALF_WIDTH.toFixed(8)} * tan_tilt;
  }
  gl_Position = clip_position_with_shifted_depth(a_position, -push_away_from_camera * u_depth_push_scale);
  float brightness = is_lit ? ${SURFACE_AMBIENT.toFixed(6)} + ${(1 - SURFACE_AMBIENT).toFixed(6)} * facing : 1.0;
  v_color = a_color * brightness;
  v_world_position = a_position;
}`;

// The fill program's fragment shader: FRAGMENT_SHADER, plus the banded shading (shading
// levels above) of a picture-view fill (a normal longer than
// ONE_LEVEL_SHADED_NORMAL_LENGTH_SQUARED_LIMIT), computed per pixel against u_side_light so
// the band edges do not follow the triangles. Two-sided: a patch may be wound either way, so
// the normal is first turned to face the camera (the side we see is the side that is lit or not).
const SURFACE_FRAGMENT_SHADER = `
precision mediump float;
varying vec3 v_color;
varying vec3 v_world_position;
varying vec3 v_normal;
// highp: the vertex shader declares it too, and a uniform shared by the two must have one precision.
uniform highp vec3 u_camera_forward;
uniform vec3 u_side_light;
uniform float u_shading_level_count;
uniform vec3 u_darkest_level_color;
${CROSS_SECTION_SHADER_UNIFORMS}
void main() {${CROSS_SECTION_SHADER_DISCARD}
  vec3 color = v_color;
  if (dot(v_normal, v_normal) > ${ONE_LEVEL_SHADED_NORMAL_LENGTH_SQUARED_LIMIT.toFixed(6)}) {
    vec3 normal = normalize(v_normal);
    if (dot(normal, u_camera_forward) > 0.0) normal = -normal;
    float facing = clamp(dot(normal, u_side_light), 0.0, 1.0);
    float steps = u_shading_level_count - 1.0;
    float banded = steps > 0.0 ? ceil(facing * steps) / steps : 1.0; // 1 level: no shading
    color = mix(u_darkest_level_color, color, clamp(banded, 0.0, 1.0));
  }
  gl_FragColor = vec4(color, 1.0);
}`;

// Where a program keeps its cross-section (CROSS_SECTION_SHADER_UNIFORMS).
type CrossSectionUniforms = { is_on: WebGLUniformLocation; lowest: WebGLUniformLocation; highest: WebGLUniformLocation };

function cross_section_uniforms_of(gl: WebGLRenderingContext, program: WebGLProgram): CrossSectionUniforms {
  return {
    is_on: gl.getUniformLocation(program, "u_cross_section_is_on")!,
    lowest: gl.getUniformLocation(program, "u_cross_section_lowest")!,
    highest: gl.getUniformLocation(program, "u_cross_section_highest")!,
  };
}

function set_cross_section_uniforms(gl: WebGLRenderingContext, uniforms: CrossSectionUniforms, cross_section: CrossSection | null): void {
  if (cross_section === null) {
    gl.uniform1f(uniforms.is_on, 0);
    return;
  }
  const { lowest, highest } = cross_section;
  gl.uniform3f(uniforms.lowest, lowest.x, lowest.y, lowest.z);
  gl.uniform3f(uniforms.highest, highest.x, highest.y, highest.z);
  gl.uniform1f(uniforms.is_on, 1);
}

export type LineRenderer = {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  u_view_projection: WebGLUniformLocation;
  cross_section_uniforms: CrossSectionUniforms;
  // The reference model: drawn first (depth writes on) when opaque, by
  // draw_reference_model_translucent in the caller's blended pass when not.
  reference: ReferenceModel;
  // The document's imported meshes: part of the drawing, drawn opaque right after the reference.
  imported_model: ReferenceModel;
  // Her right arm's bones in a pose (posed_arm_bones.ts), apart from the imported model so that a new
  // pose uploads them alone. Empty while that arm is at rest.
  posed_arm_bones_model: ReferenceModel;
  stroke_buffer: WebGLBuffer; // committed stroke ribbons, triangle list
  stroke_buffer_capacity_bytes: number; // see upload_into_growing_buffer
  stroke_vertex_count: number;
  // Patch fills and spheres in the shaded-surface layout, a triangle list or vertices that
  // surface_index_buffer makes triangles of, drawn with surface_program and lit from surface_camera_forward.
  surface_program: WebGLProgram;
  surface_u_view_projection: WebGLUniformLocation;
  surface_cross_section_uniforms: CrossSectionUniforms;
  surface_u_camera_forward: WebGLUniformLocation;
  surface_u_depth_push_scale: WebGLUniformLocation;
  surface_u_side_light: WebGLUniformLocation;
  surface_u_shading_level_count: WebGLUniformLocation;
  surface_u_darkest_level_color: WebGLUniformLocation;
  surface_a_position: number;
  surface_a_color: number;
  surface_a_normal: number;
  surface_camera_forward: V3;
  // The unit direction toward the side light (set_surface_side_light).
  surface_side_light: V3;
  // The picture view's number of shading levels and its darkest level's color
  // (set_surface_shading_levels).
  surface_shading_level_count: number;
  surface_darkest_level_color: { r: number; g: number; b: number };
  surface_buffer: WebGLBuffer;
  surface_buffer_capacity_bytes: number; // see upload_into_growing_buffer
  surface_vertex_count: number;
  // The triangles' corners as vertices of surface_buffer (set_surface_indices), all of them
  // in one list; none while surface_buffer is itself a triangle list.
  surface_index_buffer: WebGLBuffer;
  surface_index_count: number; // 0 = surface_buffer is a triangle list
  // The ranges of the surface triangles' corners (indices when there are any, else vertices)
  // that are skin: every patch and sphere not on the
  // eyeball bone (set_skin_surface_ranges). An eyeball line has no head start against them.
  skin_surface_ranges: VertexRange[];
  // The ranges of the surface triangles' corners drawn only where the triangles face the camera,
  // in ranges of their own: the eyeball's socket bowls, seen only from inside
  // (set_inside_only_surface_ranges). They are skin too, but not in skin_surface_ranges.
  inside_only_surface_ranges: VertexRange[];
  // The ribbons of the strokes on the eyeball bone, both sides, triangle lists: as drawn
  // (pulled toward the camera like every ribbon) and at the line's own depth (unpulled,
  // the same triangles on screen). Drawn by draw_eyeball_lines.
  eyeball_stroke_buffer: WebGLBuffer;
  eyeball_stroke_buffer_capacity_bytes: number;
  eyeball_stroke_vertex_count: number;
  eyeball_unpulled_stroke_buffer: WebGLBuffer;
  eyeball_unpulled_stroke_buffer_capacity_bytes: number;
  eyeball_unpulled_stroke_vertex_count: number;
  // Whether the drawing buffer has a stencil buffer; without one the eyeball lines are drawn
  // as every other line.
  has_stencil: boolean;
  preview_buffer: WebGLBuffer; // in-progress pen stroke, line strip
  preview_vertex_count: number;
  overlay_line_buffer: WebGLBuffer; // edit-mode handle lines, drawn depth-test-off
  overlay_line_vertex_count: number;
  overlay_triangle_buffer: WebGLBuffer; // edit-mode anchor/handle squares, depth-test-off
  overlay_triangle_vertex_count: number;
  // The drawn strokes' ribbons finished on the card, drawn right before stroke_buffer.
  card: CardRibbons;
  // The patch outlines on the card (card_stroke_ribbons.ts OutlineCardRibbons), uploaded whole every frame.
  outline_card: CardRibbons;
  // Whether render_frame leaves out every line (the stroke ribbons, the card ribbons, the
  // eyeball lines and the preview): the debug picture without lines (sketchpad
  // debug_draw_without_lines).
  lines_are_hidden: boolean;
  // Whether render_frame draws the reference model and nothing else (no lines, surfaces,
  // imported meshes or overlay): Shift+R, to flip between the reference and the model.
  only_reference_is_drawn: boolean;
};

// The card ribbons (CARD_RIBBON_VERTEX_SHADER): their program, the geometry and color
// buffers by vertex, the index buffer of the triangles drawn, and the camera they are
// finished for (ribbon.ts CameraBasis).
export type CardRibbonCamera = { right: V3; up: V3; forward: V3; eye: V3; is_orthographic: boolean; line_half_width_limit_per_depth: number | null };
type CardRibbons = {
  program: WebGLProgram;
  u_view_projection: WebGLUniformLocation;
  cross_section_uniforms: CrossSectionUniforms;
  u_right: WebGLUniformLocation;
  u_up: WebGLUniformLocation;
  u_forward: WebGLUniformLocation;
  u_eye: WebGLUniformLocation;
  u_is_orthographic: WebGLUniformLocation;
  u_line_half_width_limit_per_depth: WebGLUniformLocation;
  geometry_buffer: WebGLBuffer;
  geometry_capacity_bytes: number;
  color_buffer: WebGLBuffer;
  color_capacity_bytes: number;
  index_buffer: WebGLBuffer;
  index_capacity_bytes: number;
  index_count: number;
  camera: CardRibbonCamera;
  // Off for a frame whose strokes all went into stroke_buffer (sketchpad
  // debug_what_is_drawn_at tags each line's vertices there).
  is_drawn: boolean;
};

function compile_shader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(`shader compile failed: ${gl.getShaderInfoLog(shader)}`);
  }
  return shader;
}

// `attribute_locations`: attribute names bound to locations 0, 1, ... before linking.
function link_program(gl: WebGLRenderingContext, vertex_source: string, fragment_source: string, attribute_locations: string[] = []): WebGLProgram {
  const program = gl.createProgram()!;
  gl.attachShader(program, compile_shader(gl, gl.VERTEX_SHADER, vertex_source));
  gl.attachShader(program, compile_shader(gl, gl.FRAGMENT_SHADER, fragment_source));
  attribute_locations.forEach((name, location) => gl.bindAttribLocation(program, location, name));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

export function create_line_renderer(gl: WebGLRenderingContext): LineRenderer {
  const program = link_program(gl, VERTEX_SHADER, FRAGMENT_SHADER);
  const surface_program = link_program(gl, SHADED_SURFACE_VERTEX_SHADER, SURFACE_FRAGMENT_SHADER);

  return {
    gl,
    program,
    u_view_projection: gl.getUniformLocation(program, "u_view_projection")!,
    cross_section_uniforms: cross_section_uniforms_of(gl, program),
    reference: create_reference_model(gl),
    imported_model: create_reference_model(gl),
    posed_arm_bones_model: create_reference_model(gl),
    stroke_buffer: gl.createBuffer()!,
    stroke_buffer_capacity_bytes: 0,
    stroke_vertex_count: 0,
    surface_program,
    surface_u_view_projection: gl.getUniformLocation(surface_program, "u_view_projection")!,
    surface_cross_section_uniforms: cross_section_uniforms_of(gl, surface_program),
    surface_u_camera_forward: gl.getUniformLocation(surface_program, "u_camera_forward")!,
    surface_u_depth_push_scale: gl.getUniformLocation(surface_program, "u_depth_push_scale")!,
    surface_u_side_light: gl.getUniformLocation(surface_program, "u_side_light")!,
    surface_u_shading_level_count: gl.getUniformLocation(surface_program, "u_shading_level_count")!,
    surface_u_darkest_level_color: gl.getUniformLocation(surface_program, "u_darkest_level_color")!,
    surface_a_position: gl.getAttribLocation(surface_program, "a_position"),
    surface_a_color: gl.getAttribLocation(surface_program, "a_color"),
    surface_a_normal: gl.getAttribLocation(surface_program, "a_normal"),
    surface_camera_forward: { x: 0, y: 0, z: 1 },
    surface_side_light: { x: 0, y: 0, z: -1 },
    surface_shading_level_count: SHADING_LEVEL_COUNT_DEFAULT,
    surface_darkest_level_color: { r: 0, g: 0, b: 0 },
    surface_buffer: gl.createBuffer()!,
    surface_buffer_capacity_bytes: 0,
    surface_vertex_count: 0,
    surface_index_buffer: gl.createBuffer()!,
    surface_index_count: 0,
    skin_surface_ranges: [],
    inside_only_surface_ranges: [],
    eyeball_stroke_buffer: gl.createBuffer()!,
    eyeball_stroke_buffer_capacity_bytes: 0,
    eyeball_stroke_vertex_count: 0,
    eyeball_unpulled_stroke_buffer: gl.createBuffer()!,
    eyeball_unpulled_stroke_buffer_capacity_bytes: 0,
    eyeball_unpulled_stroke_vertex_count: 0,
    has_stencil: gl.getContextAttributes()?.stencil === true,
    preview_buffer: gl.createBuffer()!,
    preview_vertex_count: 0,
    overlay_line_buffer: gl.createBuffer()!,
    overlay_line_vertex_count: 0,
    overlay_triangle_buffer: gl.createBuffer()!,
    overlay_triangle_vertex_count: 0,
    card: create_card_ribbons(gl),
    outline_card: create_card_ribbons(gl),
    lines_are_hidden: false,
    only_reference_is_drawn: false,
  };
}

function create_card_ribbons(gl: WebGLRenderingContext): CardRibbons {
  const attribute_locations = [...CARD_RIBBON_GEOMETRY_ATTRIBUTES.map((attribute) => attribute.name), "a_color"];
  const program = link_program(gl, CARD_RIBBON_VERTEX_SHADER, CARD_RIBBON_FRAGMENT_SHADER, attribute_locations);
  const uniform = (name: string): WebGLUniformLocation => gl.getUniformLocation(program, name)!;
  return {
    program,
    u_view_projection: uniform("u_view_projection"),
    cross_section_uniforms: cross_section_uniforms_of(gl, program),
    u_right: uniform("u_right"),
    u_up: uniform("u_up"),
    u_forward: uniform("u_forward"),
    u_eye: uniform("u_eye"),
    u_is_orthographic: uniform("u_is_orthographic"),
    u_line_half_width_limit_per_depth: uniform("u_line_half_width_limit_per_depth"),
    geometry_buffer: gl.createBuffer()!,
    geometry_capacity_bytes: 0,
    color_buffer: gl.createBuffer()!,
    color_capacity_bytes: 0,
    index_buffer: gl.createBuffer()!,
    index_capacity_bytes: 0,
    index_count: 0,
    camera: { right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, forward: { x: 0, y: 0, z: -1 }, eye: { x: 0, y: 0, z: 0 }, is_orthographic: false, line_half_width_limit_per_depth: null },
    is_drawn: true,
  };
}

// The reference model on the GPU (plan-body-reference-model.md step 2): one static vertex
// buffer in the reference.ts FLOATS_PER_REFERENCE_VERTEX layout (position, triangle unit
// normal, base color), uploaded only when the meshes shown change. The headlight of
// reference.ts append_reference_mesh is applied per vertex here: every corner of a triangle
// carries the triangle's normal, so the shading stays flat. The opacity is a uniform.
// Translucent (alpha < 1): drawn back to front through an index buffer, the triangles
// re-sorted by their center's distance to the eye when the eye moved, depth writes off,
// as TranslucentMesh draws (the vertex data stays put, only the indices move).
const REFERENCE_VERTEX_SHADER = `
attribute vec3 a_position;
attribute vec3 a_normal;
attribute vec3 a_color;
uniform mat4 u_view_projection;
uniform vec3 u_camera_forward;
varying vec3 v_color;
varying vec3 v_world_position;
void main() {
  gl_Position = u_view_projection * vec4(a_position, 1.0);
  float brightness = ${REFERENCE_AMBIENT.toFixed(6)} + ${(1 - REFERENCE_AMBIENT).toFixed(6)} * abs(dot(a_normal, u_camera_forward));
  v_color = a_color * brightness;
  v_world_position = a_position;
}`;

const REFERENCE_FRAGMENT_SHADER = `
precision mediump float;
varying vec3 v_color;
varying vec3 v_world_position;
uniform float u_alpha;
${CROSS_SECTION_SHADER_UNIFORMS}
void main() {${CROSS_SECTION_SHADER_DISCARD}
  gl_FragColor = vec4(v_color * u_alpha, u_alpha);
}`;

// Sort keys of the translucent draw: the far-first distance rank, quantized to
// REFERENCE_SORT_DISTANCE_LEVELS steps of the farthest triangle's distance, times
// REFERENCE_SORT_TRIANGLE_LIMIT, plus the triangle index, so one native numeric sort of a
// Float64Array orders the triangles (both factors' product stays below 2^53).
const REFERENCE_SORT_DISTANCE_LEVELS = 2 ** 20;
const REFERENCE_SORT_TRIANGLE_LIMIT = 2 ** 21;

export type ReferenceModel = {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  u_view_projection: WebGLUniformLocation;
  u_camera_forward: WebGLUniformLocation;
  u_alpha: WebGLUniformLocation;
  cross_section_uniforms: CrossSectionUniforms;
  a_position: number;
  a_normal: number;
  a_color: number;
  vertex_buffer: WebGLBuffer;
  vertex_count: number;
  triangle_centers: Float32Array; // 3 floats per triangle, for the translucent sort
  sort_keys: Float64Array; // one per triangle, see REFERENCE_SORT_DISTANCE_LEVELS
  index_buffer: WebGLBuffer; // the triangles' corners back to front for sorted_eye
  sorted_indices: Uint32Array;
  sorted_eye: V3 | null; // eye the upload in `index_buffer` was sorted for; null = needs a sort
  camera_forward: V3; // the headlight direction of the next draw
  alpha: number; // 1 = opaque, drawn by render_frame
};

export function create_reference_model(gl: WebGLRenderingContext): ReferenceModel {
  // The whole body is more than 65535 vertices: the translucent draw needs 32-bit indices.
  if (gl.getExtension("OES_element_index_uint") === null) throw new Error("WebGL: OES_element_index_uint not available");
  const program = link_program(gl, REFERENCE_VERTEX_SHADER, REFERENCE_FRAGMENT_SHADER);
  return {
    gl,
    program,
    u_view_projection: gl.getUniformLocation(program, "u_view_projection")!,
    u_camera_forward: gl.getUniformLocation(program, "u_camera_forward")!,
    u_alpha: gl.getUniformLocation(program, "u_alpha")!,
    cross_section_uniforms: cross_section_uniforms_of(gl, program),
    a_position: gl.getAttribLocation(program, "a_position"),
    a_normal: gl.getAttribLocation(program, "a_normal"),
    a_color: gl.getAttribLocation(program, "a_color"),
    vertex_buffer: gl.createBuffer()!,
    vertex_count: 0,
    triangle_centers: new Float32Array(0),
    sort_keys: new Float64Array(0),
    index_buffer: gl.createBuffer()!,
    sorted_indices: new Uint32Array(0),
    sorted_eye: null,
    camera_forward: { x: 0, y: 0, z: 1 },
    alpha: 1,
  };
}

// vertices: the reference.ts FLOATS_PER_REFERENCE_VERTEX triangle list of every mesh shown;
// empty array hides the reference. Uploaded once, kept until the next call.
export function set_reference_model_vertices(renderer: LineRenderer, vertices: Float32Array): void {
  upload_model_vertices(renderer.reference, vertices);
  console.log(`reference model: uploaded ${renderer.reference.vertex_count / 3} triangles`);
}

// The same for the document's imported meshes, which render_frame always draws opaque.
export function set_imported_model_vertices(renderer: LineRenderer, vertices: Float32Array): void {
  upload_model_vertices(renderer.imported_model, vertices);
  console.log(`imported model: uploaded ${renderer.imported_model.vertex_count / 3} triangles`);
}

// The same for the posed bones of her right arm. Not logged: a playing loop calls it at every arm pose.
export function set_posed_arm_bones_vertices(renderer: LineRenderer, vertices: Float32Array): void {
  upload_model_vertices(renderer.posed_arm_bones_model, vertices);
}

function upload_model_vertices(model: ReferenceModel, vertices: Float32Array): void {
  const gl = model.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, model.vertex_buffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  model.vertex_count = vertices.length / FLOATS_PER_REFERENCE_VERTEX;
  const triangle_count = model.vertex_count / 3;
  if (triangle_count >= REFERENCE_SORT_TRIANGLE_LIMIT) throw new Error(`reference model: ${triangle_count} triangles, the sort keys hold ${REFERENCE_SORT_TRIANGLE_LIMIT}`);
  const stride = FLOATS_PER_REFERENCE_VERTEX;
  model.triangle_centers = new Float32Array(triangle_count * 3);
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const base = triangle * 3 * stride;
    for (let axis = 0; axis < 3; axis++) {
      model.triangle_centers[triangle * 3 + axis] = (vertices[base + axis] + vertices[base + stride + axis] + vertices[base + 2 * stride + axis]) / 3;
    }
  }
  model.sort_keys = new Float64Array(triangle_count);
  model.sorted_indices = new Uint32Array(triangle_count * 3);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, model.index_buffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, model.sorted_indices.byteLength, gl.DYNAMIC_DRAW);
  model.sorted_eye = null;
}

// The headlight direction and the opacity of the next draw of the reference.
export function set_reference_model_shading(renderer: LineRenderer, camera_forward: V3, alpha: number): void {
  renderer.reference.camera_forward = camera_forward;
  renderer.reference.alpha = alpha;
}

// The headlight direction of the next draw of the imported meshes, the posed bones included.
export function set_imported_model_camera_forward(renderer: LineRenderer, camera_forward: V3): void {
  renderer.imported_model.camera_forward = camera_forward;
  renderer.posed_arm_bones_model.camera_forward = camera_forward;
}

function sort_reference_model(model: ReferenceModel, eye: V3): void {
  const triangle_count = model.vertex_count / 3;
  const centers = model.triangle_centers;
  const keys = model.sort_keys;
  let farthest = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const x = centers[triangle * 3] - eye.x;
    const y = centers[triangle * 3 + 1] - eye.y;
    const z = centers[triangle * 3 + 2] - eye.z;
    const distance = Math.sqrt(x * x + y * y + z * z);
    keys[triangle] = distance;
    if (distance > farthest) farthest = distance;
  }
  const levels_per_distance = farthest > 0 ? (REFERENCE_SORT_DISTANCE_LEVELS - 1) / farthest : 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const nearness_rank = Math.round((farthest - keys[triangle]) * levels_per_distance);
    keys[triangle] = nearness_rank * REFERENCE_SORT_TRIANGLE_LIMIT + triangle;
  }
  keys.sort();
  for (let slot = 0; slot < triangle_count; slot++) {
    const triangle = keys[slot] % REFERENCE_SORT_TRIANGLE_LIMIT;
    model.sorted_indices[slot * 3] = triangle * 3;
    model.sorted_indices[slot * 3 + 1] = triangle * 3 + 1;
    model.sorted_indices[slot * 3 + 2] = triangle * 3 + 2;
  }
  const gl = model.gl;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, model.index_buffer);
  gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, model.sorted_indices);
  model.sorted_eye = { x: eye.x, y: eye.y, z: eye.z };
}

// Puts the reference program in use on the vertex buffer, uniforms set. The caller draws,
// then calls finish_reference_model_draw.
function use_reference_program(model: ReferenceModel, view_projection: Mat4, cross_section: CrossSection | null): void {
  const gl = model.gl;
  const forward = model.camera_forward;
  gl.useProgram(model.program);
  gl.uniformMatrix4fv(model.u_view_projection, false, view_projection);
  gl.uniform3f(model.u_camera_forward, forward.x, forward.y, forward.z);
  gl.uniform1f(model.u_alpha, model.alpha);
  set_cross_section_uniforms(gl, model.cross_section_uniforms, cross_section);
  const stride = FLOATS_PER_REFERENCE_VERTEX * 4;
  gl.bindBuffer(gl.ARRAY_BUFFER, model.vertex_buffer);
  gl.enableVertexAttribArray(model.a_position);
  gl.vertexAttribPointer(model.a_position, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(model.a_normal);
  gl.vertexAttribPointer(model.a_normal, 3, gl.FLOAT, false, stride, 3 * 4);
  gl.enableVertexAttribArray(model.a_color);
  gl.vertexAttribPointer(model.a_color, 3, gl.FLOAT, false, stride, 6 * 4);
}

// The other programs enable the arrays they read: leave none of ours enabled behind them.
function finish_reference_model_draw(model: ReferenceModel): void {
  const gl = model.gl;
  gl.disableVertexAttribArray(model.a_position);
  gl.disableVertexAttribArray(model.a_normal);
  gl.disableVertexAttribArray(model.a_color);
}

// The opaque draw, from render_frame (depth writes on).
function draw_reference_model_opaque(model: ReferenceModel, view_projection: Mat4, cross_section: CrossSection | null): void {
  use_reference_program(model, view_projection, cross_section);
  model.gl.drawArrays(model.gl.TRIANGLES, 0, model.vertex_count);
  finish_reference_model_draw(model);
}

// The translucent draw, for render_frame's `draw_translucent` pass: over what was drawn
// before, depth test on, depth writes off, back to front. Does nothing while the reference
// is opaque or empty.
export function draw_reference_model_translucent(renderer: LineRenderer, view_projection: Mat4, eye: V3, cross_section: CrossSection | null): void {
  const model = renderer.reference;
  if (model.vertex_count === 0 || model.alpha >= 1) return;
  const eye_moved = model.sorted_eye === null
    || model.sorted_eye.x !== eye.x || model.sorted_eye.y !== eye.y || model.sorted_eye.z !== eye.z;
  if (eye_moved) sort_reference_model(model, eye);
  const gl = model.gl;
  use_reference_program(model, view_projection, cross_section);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, model.index_buffer);
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(false);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied in the fragment shader
  gl.drawElements(gl.TRIANGLES, model.vertex_count, gl.UNSIGNED_INT, 0);
  gl.disable(gl.BLEND);
  gl.depthMask(true);
  finish_reference_model_draw(model);
}

// Writes `vertices` to the front of `buffer`, whose storage only grows: an upload that fits
// in `capacity_bytes` goes in with bufferSubData, a bigger one first reallocates the storage
// (at least doubled). The draw reads only the vertex count, never the bytes past it.
// Returns the buffer's capacity afterwards.
function upload_into_growing_buffer(gl: WebGLRenderingContext, buffer: WebGLBuffer, capacity_bytes: number, vertices: Float32Array): number {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  let capacity_after = capacity_bytes;
  if (vertices.byteLength > capacity_bytes) {
    capacity_after = Math.max(vertices.byteLength, 2 * capacity_bytes);
    gl.bufferData(gl.ARRAY_BUFFER, capacity_after, gl.DYNAMIC_DRAW);
  }
  if (vertices.byteLength > 0) gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
  return capacity_after;
}

// vertices: interleaved [x,y,z, r,g,b] triangle list of all stroke ribbons.
// TOUR pen-stroke-to-ribbon/upload-and-draw
export function set_stroke_mesh(renderer: LineRenderer, vertices: Float32Array): void {
  renderer.stroke_buffer_capacity_bytes = upload_into_growing_buffer(renderer.gl, renderer.stroke_buffer, renderer.stroke_buffer_capacity_bytes, vertices);
  renderer.stroke_vertex_count = vertices.length / 6;
}

// vertices: all patch fills and spheres in the shaded-surface layout
// (vertex_sink.ts FLOATS_PER_SHADED_VERTEX: position, base color, unit normal): a triangle
// list, unless set_surface_indices gave the triangles.
export function set_surface_mesh(renderer: LineRenderer, vertices: Float32Array): void {
  renderer.surface_buffer_capacity_bytes = upload_into_growing_buffer(renderer.gl, renderer.surface_buffer, renderer.surface_buffer_capacity_bytes, vertices);
  renderer.surface_vertex_count = vertices.length / FLOATS_PER_SHADED_VERTEX;
}

// A run of floats [start, end) of a mesh, by float index.
export type FloatRange = { start: number; end: number };

// set_surface_mesh when only `changed_ranges` of `vertices` differ from what the last
// upload (full or by ranges) put in the buffer: those ranges go in with bufferSubData, the
// rest of the buffer is kept. A mesh bigger than the buffer is uploaded whole.
export function set_surface_mesh_ranges(renderer: LineRenderer, vertices: Float32Array, changed_ranges: readonly FloatRange[]): void {
  if (vertices.byteLength > renderer.surface_buffer_capacity_bytes) {
    set_surface_mesh(renderer, vertices);
    return;
  }
  const gl = renderer.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, renderer.surface_buffer);
  for (const range of changed_ranges) {
    if (range.end <= range.start) continue;
    gl.bufferSubData(gl.ARRAY_BUFFER, range.start * Float32Array.BYTES_PER_ELEMENT, vertices.subarray(range.start, range.end));
  }
  renderer.surface_vertex_count = vertices.length / FLOATS_PER_SHADED_VERTEX;
}

// The surface mesh's triangles, three vertices of it each, kept until the next call; an empty
// list = the mesh is a triangle list.
export function set_surface_indices(renderer: LineRenderer, indices: Uint32Array): void {
  const gl = renderer.gl;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, renderer.surface_index_buffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.DYNAMIC_DRAW);
  renderer.surface_index_count = indices.length;
}

// A run of vertices [first, first + count) of a mesh, by vertex index (the surface mesh's
// ranges: by place in its index list, when it has one).
export type VertexRange = { first: number; count: number };

// The ranges of the surface mesh's triangles that are skin (LineRenderer
// skin_surface_ranges), kept until the next call.
export function set_skin_surface_ranges(renderer: LineRenderer, ranges: VertexRange[]): void {
  renderer.skin_surface_ranges = ranges;
}

// The ranges of the surface mesh's triangles drawn only where they face the camera
// (LineRenderer inside_only_surface_ranges), in mesh order, not overlapping, kept
// until the next call. They are skin as well.
export function set_inside_only_surface_ranges(renderer: LineRenderer, ranges: VertexRange[]): void {
  renderer.inside_only_surface_ranges = ranges;
}

// A run of the surface mesh's triangles, by index when the mesh has indices.
function draw_surface_run(renderer: LineRenderer, first: number, count: number): void {
  const gl = renderer.gl;
  if (renderer.surface_index_count > 0) gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, first * Uint32Array.BYTES_PER_ELEMENT);
  else gl.drawArrays(gl.TRIANGLES, first, count);
}

// The surface mesh's triangles: every one, but those of the inside-only ranges only where
// they face the camera (counterclockwise on screen, WebGL's default front face).
function draw_surface_triangles(renderer: LineRenderer, first: number, count: number): void {
  const gl = renderer.gl;
  let next = first;
  const end = first + count;
  for (const range of renderer.inside_only_surface_ranges) {
    const range_end = range.first + range.count;
    if (range_end <= next || range.first >= end) continue;
    if (range.first > next) draw_surface_run(renderer, next, range.first - next);
    const culled_first = Math.max(range.first, next);
    const culled_end = Math.min(range_end, end);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    draw_surface_run(renderer, culled_first, culled_end - culled_first);
    gl.disable(gl.CULL_FACE);
    next = culled_end;
  }
  if (next < end) draw_surface_run(renderer, next, end - next);
}

// The eyeball bone's stroke ribbons, both interleaved [x,y,z, r,g,b] triangle lists of the
// same triangles: `pulled_vertices` as drawn, `unpulled_vertices` at the line's own depth.
export function set_eyeball_stroke_meshes(renderer: LineRenderer, pulled_vertices: Float32Array, unpulled_vertices: Float32Array): void {
  const gl = renderer.gl;
  renderer.eyeball_stroke_buffer_capacity_bytes = upload_into_growing_buffer(gl, renderer.eyeball_stroke_buffer, renderer.eyeball_stroke_buffer_capacity_bytes, pulled_vertices);
  renderer.eyeball_stroke_vertex_count = pulled_vertices.length / 6;
  renderer.eyeball_unpulled_stroke_buffer_capacity_bytes = upload_into_growing_buffer(gl, renderer.eyeball_unpulled_stroke_buffer, renderer.eyeball_unpulled_stroke_buffer_capacity_bytes, unpulled_vertices);
  renderer.eyeball_unpulled_stroke_vertex_count = unpulled_vertices.length / 6;
}

// Writes the vertices of `changed_ranges` of `data` (`floats_per_vertex` floats each, the
// first `vertex_count` of them in use) into `buffer`, whose storage only grows; when the
// vertices in use outgrow it, the storage is reallocated (at least doubled) and all of them
// go in. Returns the buffer's capacity afterwards.
function upload_vertex_ranges_into_growing_buffer(
  gl: WebGLRenderingContext, buffer: WebGLBuffer, capacity_bytes: number, data: Float32Array, floats_per_vertex: number,
  vertex_count: number, changed_ranges: readonly VertexRange[],
): number {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const used_bytes = vertex_count * floats_per_vertex * Float32Array.BYTES_PER_ELEMENT;
  if (used_bytes > capacity_bytes) {
    const capacity_after = Math.max(used_bytes, 2 * capacity_bytes);
    gl.bufferData(gl.ARRAY_BUFFER, capacity_after, gl.DYNAMIC_DRAW);
    if (vertex_count > 0) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, vertex_count * floats_per_vertex));
    return capacity_after;
  }
  for (const range of changed_ranges) {
    if (range.count <= 0) continue;
    const start = range.first * floats_per_vertex;
    gl.bufferSubData(gl.ARRAY_BUFFER, start * Float32Array.BYTES_PER_ELEMENT, data.subarray(start, start + range.count * floats_per_vertex));
  }
  return capacity_bytes;
}

// The card ribbons' vertices (CARD_RIBBON_FLOATS_PER_VERTEX floats each in `geometry`, 3 in
// `colors`), the first `vertex_count` in use: the vertices of `changed_geometry_ranges` and
// `changed_color_ranges` differ from what the buffers hold, the rest is kept.
export function set_card_ribbon_vertices(
  renderer: LineRenderer, geometry: Float32Array, colors: Float32Array, vertex_count: number,
  changed_geometry_ranges: readonly VertexRange[], changed_color_ranges: readonly VertexRange[],
): void {
  const gl = renderer.gl;
  const card = renderer.card;
  card.geometry_capacity_bytes = upload_vertex_ranges_into_growing_buffer(gl, card.geometry_buffer, card.geometry_capacity_bytes, geometry, CARD_RIBBON_FLOATS_PER_VERTEX, vertex_count, changed_geometry_ranges);
  card.color_capacity_bytes = upload_vertex_ranges_into_growing_buffer(gl, card.color_buffer, card.color_capacity_bytes, colors, 3, vertex_count, changed_color_ranges);
}

// The card ribbons' triangles drawn, the first `index_count` of `indices`, kept until the
// next call.
export function set_card_ribbon_indices(renderer: LineRenderer, indices: Uint32Array, index_count: number): void {
  const gl = renderer.gl;
  const card = renderer.card;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, card.index_buffer);
  const used_bytes = index_count * Uint32Array.BYTES_PER_ELEMENT;
  if (used_bytes > card.index_capacity_bytes) {
    card.index_capacity_bytes = Math.max(used_bytes, 2 * card.index_capacity_bytes);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, card.index_capacity_bytes, gl.DYNAMIC_DRAW);
  }
  if (index_count > 0) gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, indices.subarray(0, index_count));
  card.index_count = index_count;
}

// The camera the card ribbons are finished for in the next render_frame (ribbon.ts
// ribbon_camera_basis), and whether they are drawn in it.
export function set_card_ribbon_camera(renderer: LineRenderer, camera: CardRibbonCamera, is_drawn: boolean): void {
  renderer.card.camera = camera;
  renderer.card.is_drawn = is_drawn;
  renderer.outline_card.camera = camera;
}

// The patch outlines' card ribbons for the next render_frame, uploaded whole
// (`vertex_count` vertices, `index_count` indices); drawn when `is_drawn`.
export function set_outline_card_ribbons(
  renderer: LineRenderer, geometry: Float32Array, colors: Float32Array, vertex_count: number, indices: Uint32Array, index_count: number, is_drawn: boolean,
): void {
  const gl = renderer.gl;
  const card = renderer.outline_card;
  card.is_drawn = is_drawn;
  card.index_count = is_drawn ? index_count : 0;
  if (!is_drawn || index_count === 0) return;
  const all: VertexRange[] = [{ first: 0, count: vertex_count }];
  card.geometry_capacity_bytes = upload_vertex_ranges_into_growing_buffer(gl, card.geometry_buffer, card.geometry_capacity_bytes, geometry, CARD_RIBBON_FLOATS_PER_VERTEX, vertex_count, all);
  card.color_capacity_bytes = upload_vertex_ranges_into_growing_buffer(gl, card.color_buffer, card.color_capacity_bytes, colors, 3, vertex_count, all);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, card.index_buffer);
  const used_bytes = index_count * Uint32Array.BYTES_PER_ELEMENT;
  if (used_bytes > card.index_capacity_bytes) {
    card.index_capacity_bytes = Math.max(used_bytes, 2 * card.index_capacity_bytes);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, card.index_capacity_bytes, gl.DYNAMIC_DRAW);
  }
  gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, indices.subarray(0, index_count));
}

// Whether render_frame leaves out every line (LineRenderer lines_are_hidden).
export function set_lines_hidden(renderer: LineRenderer, lines_are_hidden: boolean): void {
  renderer.lines_are_hidden = lines_are_hidden;
}

// Whether render_frame draws only the reference model (LineRenderer only_reference_is_drawn).
export function set_only_reference_drawn(renderer: LineRenderer, only_reference_is_drawn: boolean): void {
  renderer.only_reference_is_drawn = only_reference_is_drawn;
}

// The card ribbons, with their program; leaves `program` in use and none of the card's
// attribute arrays enabled.
function draw_card_ribbons(renderer: LineRenderer, view_projection: Mat4, cross_section: CrossSection | null, card: CardRibbons = renderer.card): void {
  const gl = renderer.gl;
  const { right, up, forward, eye } = card.camera;
  gl.useProgram(card.program);
  gl.uniformMatrix4fv(card.u_view_projection, false, view_projection);
  set_cross_section_uniforms(gl, card.cross_section_uniforms, cross_section);
  gl.uniform3f(card.u_right, right.x, right.y, right.z);
  gl.uniform3f(card.u_up, up.x, up.y, up.z);
  gl.uniform3f(card.u_forward, forward.x, forward.y, forward.z);
  gl.uniform3f(card.u_eye, eye.x, eye.y, eye.z);
  gl.uniform1f(card.u_is_orthographic, card.camera.is_orthographic ? 1 : 0);
  gl.uniform1f(card.u_line_half_width_limit_per_depth, card.camera.line_half_width_limit_per_depth ?? NO_LINE_HALF_WIDTH_LIMIT);
  const stride = CARD_RIBBON_FLOATS_PER_VERTEX * Float32Array.BYTES_PER_ELEMENT;
  gl.bindBuffer(gl.ARRAY_BUFFER, card.geometry_buffer);
  CARD_RIBBON_GEOMETRY_ATTRIBUTES.forEach((attribute, location) => {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, attribute.size, gl.FLOAT, false, stride, attribute.offset * Float32Array.BYTES_PER_ELEMENT);
  });
  gl.bindBuffer(gl.ARRAY_BUFFER, card.color_buffer);
  gl.enableVertexAttribArray(CARD_RIBBON_COLOR_LOCATION);
  gl.vertexAttribPointer(CARD_RIBBON_COLOR_LOCATION, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, card.index_buffer);
  gl.drawElements(gl.TRIANGLES, card.index_count, gl.UNSIGNED_INT, 0);
  // The other programs enable the arrays they read: leave none of ours enabled behind them.
  for (let location = 0; location <= CARD_RIBBON_COLOR_LOCATION; location++) gl.disableVertexAttribArray(location);
  gl.useProgram(renderer.program);
}

// The camera forward the fills are lit from in the next render_frame.
export function set_surface_camera_forward(renderer: LineRenderer, camera_forward: V3): void {
  renderer.surface_camera_forward = camera_forward;
}

// The side light of the picture view's one-level shading, from the camera's directions
// (camera.ts camera_basis), so it stays at the upper left of the screen as the camera turns.
export function set_surface_side_light(renderer: LineRenderer, camera_right: V3, camera_up: V3, camera_forward: V3): void {
  const toward_light = v3_add(v3_add(v3_scale(camera_right, SIDE_LIGHT_TOWARD_SCREEN_RIGHT), v3_scale(camera_up, SIDE_LIGHT_TOWARD_SCREEN_UP)), v3_scale(camera_forward, -SIDE_LIGHT_TOWARD_CAMERA));
  renderer.surface_side_light = v3_normalize(toward_light);
}

// The picture view's shading levels: how many (clamped to SHADING_LEVEL_COUNT_LOWEST..HIGHEST)
// and the darkest level's color, the brush color (the brightest is the fill color).
export function set_surface_shading_levels(renderer: LineRenderer, level_count: number, darkest_level_color: { r: number; g: number; b: number }): void {
  renderer.surface_shading_level_count = Math.min(SHADING_LEVEL_COUNT_HIGHEST, Math.max(SHADING_LEVEL_COUNT_LOWEST, Math.round(level_count)));
  renderer.surface_darkest_level_color = darkest_level_color;
}

// vertices: interleaved [x,y,z, r,g,b] line strip; empty array clears the preview.
export function set_preview_line(renderer: LineRenderer, vertices: Float32Array): void {
  const gl = renderer.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, renderer.preview_buffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
  renderer.preview_vertex_count = vertices.length / 6;
}

// vertices: interleaved [x,y,z, r,g,b] line list (pairs); empty array clears.
export function set_overlay_lines(renderer: LineRenderer, vertices: Float32Array): void {
  const gl = renderer.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, renderer.overlay_line_buffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
  renderer.overlay_line_vertex_count = vertices.length / 6;
}

// vertices: interleaved [x,y,z, r,g,b] triangle list; empty array clears.
export function set_overlay_triangles(renderer: LineRenderer, vertices: Float32Array): void {
  const gl = renderer.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, renderer.overlay_triangle_buffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
  renderer.overlay_triangle_vertex_count = vertices.length / 6;
}

function bind_interleaved_buffer(renderer: LineRenderer, buffer: WebGLBuffer): void {
  const gl = renderer.gl;
  const stride = 6 * 4;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const a_position = gl.getAttribLocation(renderer.program, "a_position");
  const a_color = gl.getAttribLocation(renderer.program, "a_color");
  gl.enableVertexAttribArray(a_position);
  gl.vertexAttribPointer(a_position, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(a_color);
  gl.vertexAttribPointer(a_color, 3, gl.FLOAT, false, stride, 3 * 4);
}

// Puts surface_program in use on surface_buffer, its depth push scaled by `depth_push_scale`
// (SHADED_SURFACE_VERTEX_SHADER). Leaves the a_normal array enabled: the caller disables it
// after its draws.
function use_shaded_surface_program(renderer: LineRenderer, view_projection: Mat4, cross_section: CrossSection | null, depth_push_scale: number): void {
  const gl = renderer.gl;
  const forward = renderer.surface_camera_forward;
  gl.useProgram(renderer.surface_program);
  gl.uniformMatrix4fv(renderer.surface_u_view_projection, false, view_projection);
  gl.uniform3f(renderer.surface_u_camera_forward, forward.x, forward.y, forward.z);
  gl.uniform1f(renderer.surface_u_depth_push_scale, depth_push_scale);
  const side_light = renderer.surface_side_light;
  gl.uniform3f(renderer.surface_u_side_light, side_light.x, side_light.y, side_light.z);
  gl.uniform1f(renderer.surface_u_shading_level_count, renderer.surface_shading_level_count);
  const darkest = renderer.surface_darkest_level_color;
  gl.uniform3f(renderer.surface_u_darkest_level_color, darkest.r, darkest.g, darkest.b);
  set_cross_section_uniforms(gl, renderer.surface_cross_section_uniforms, cross_section);
  const stride = FLOATS_PER_SHADED_VERTEX * 4;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, renderer.surface_index_buffer);
  gl.bindBuffer(gl.ARRAY_BUFFER, renderer.surface_buffer);
  gl.enableVertexAttribArray(renderer.surface_a_position);
  gl.vertexAttribPointer(renderer.surface_a_position, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(renderer.surface_a_color);
  gl.vertexAttribPointer(renderer.surface_a_color, 3, gl.FLOAT, false, stride, 3 * 4);
  gl.enableVertexAttribArray(renderer.surface_a_normal);
  gl.vertexAttribPointer(renderer.surface_a_normal, 3, gl.FLOAT, false, stride, 6 * 4);
}

function draw_shaded_surfaces(renderer: LineRenderer, view_projection: Mat4, cross_section: CrossSection | null): void {
  const gl = renderer.gl;
  use_shaded_surface_program(renderer, view_projection, cross_section, 1);
  const corner_count = renderer.surface_index_count > 0 ? renderer.surface_index_count : renderer.surface_vertex_count;
  draw_surface_triangles(renderer, 0, corner_count);
  // The other programs read two attributes: leave no third array enabled behind them.
  gl.disableVertexAttribArray(renderer.surface_a_normal);
}

// Whether render_frame draws the eyeball lines with draw_eyeball_lines; otherwise they are
// drawn as every other line (no stencil buffer, or no skin to lose their head start to).
function has_eyeball_line_pass(renderer: LineRenderer): boolean {
  if (!renderer.has_stencil) return false;
  if (renderer.surface_vertex_count === 0) return false;
  return renderer.skin_surface_ranges.length > 0 || renderer.inside_only_surface_ranges.length > 0;
}

// The eyeball bone's lines: no head start against the skin (skin_surface_ranges),
// tested at their own depth against its own depth; against everything else (the eyeball's
// own surfaces, the other lines, the reference) drawn as every other line, pulled toward
// the camera against the fills' push (line_depth.ts).
// NOTE: per pixel, with the stencil buffer (cleared to 0 by render_frame):
// 1. mark: the drawn (pulled) ribbons, color and depth writes off, write stencil 1 where
//    they pass the depth test, i.e. where an ordinary line would show;
// 2. where marked, the depth buffer takes the line's own depth where that is nearer than
//    what it holds: the unpulled ribbons, the same pixels, depth test LESS, so where two
//    eyeball lines cover a pixel (the far eye behind the near one) the nearer depth stays;
// 3. the skin at its own depth (push scale 0) clears the mark where it is nearer than that
//    and keeps its depth there;
// 4. the drawn ribbons, color on, where the mark is left; they pass the depth test there
//    (LEQUAL), being nearer than what step 1 tested them against and no farther than their
//    own depth.
// Called with `program` in use; leaves it in use, the stencil test off, the color and depth
// writes on and the depth test LESS.
function draw_eyeball_lines(renderer: LineRenderer, view_projection: Mat4, cross_section: CrossSection | null): void {
  const gl = renderer.gl;
  gl.enable(gl.STENCIL_TEST);

  // 1. Mark.
  gl.colorMask(false, false, false, false);
  gl.depthMask(false);
  gl.stencilFunc(gl.ALWAYS, 1, 0xff);
  gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
  bind_interleaved_buffer(renderer, renderer.eyeball_stroke_buffer);
  gl.drawArrays(gl.TRIANGLES, 0, renderer.eyeball_stroke_vertex_count);

  // 2. The line's own depth where marked.
  gl.depthMask(true);
  gl.stencilFunc(gl.EQUAL, 1, 0xff);
  gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  bind_interleaved_buffer(renderer, renderer.eyeball_unpulled_stroke_buffer);
  gl.drawArrays(gl.TRIANGLES, 0, renderer.eyeball_unpulled_stroke_vertex_count);

  // 3. Unmark behind the skin.
  gl.stencilOp(gl.KEEP, gl.KEEP, gl.ZERO);
  use_shaded_surface_program(renderer, view_projection, cross_section, 0);
  for (const range of renderer.skin_surface_ranges) {
    draw_surface_run(renderer, range.first, range.count);
  }
  // The inside-only ranges are skin too, drawn as draw_surface_triangles draws them.
  for (const range of renderer.inside_only_surface_ranges) {
    draw_surface_triangles(renderer, range.first, range.count);
  }
  gl.disableVertexAttribArray(renderer.surface_a_normal);
  gl.useProgram(renderer.program);

  // 4. Color where still marked.
  gl.colorMask(true, true, true, true);
  gl.depthFunc(gl.LEQUAL);
  gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  bind_interleaved_buffer(renderer, renderer.eyeball_stroke_buffer);
  gl.drawArrays(gl.TRIANGLES, 0, renderer.eyeball_stroke_vertex_count);

  gl.depthFunc(gl.LESS);
  gl.disable(gl.STENCIL_TEST);
}

// `cross_section`: the box the geometry is drawn in (null = all of it). `draw_translucent`: the
// caller's blended pass (the translucent reference), run after the opaque geometry and
// before the overlay so handles stay on top of it.
// TOUR pen-stroke-to-ribbon/upload-and-draw
// The stroke mesh is uploaded by `rebuild_stroke_mesh` earlier in the same
// frame, so the draw never shows the previous frame's ribbons. All stroke
// ribbons go out in one draw call, except the eyeball bone's, drawn right after them
// (draw_eyeball_lines). The line tool's preview is drawn right after
// them, with the same depth test, so it can be hidden behind a fill. The edit
// overlay comes last with the depth test off, so handles are never hidden.
export function render_frame(renderer: LineRenderer, view_projection: Mat4, cross_section: CrossSection | null = null, draw_translucent: (() => void) | null = null): void {
  const gl = renderer.gl;
  gl.clearColor(BACKGROUND_COLOR.r, BACKGROUND_COLOR.g, BACKGROUND_COLOR.b, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);

  gl.useProgram(renderer.program);
  gl.uniformMatrix4fv(renderer.u_view_projection, false, view_projection);

  set_cross_section_uniforms(gl, renderer.cross_section_uniforms, cross_section);

  if (renderer.reference.vertex_count > 0 && renderer.reference.alpha >= 1) {
    draw_reference_model_opaque(renderer.reference, view_projection, cross_section);
    gl.useProgram(renderer.program);
  }
  const model_is_drawn = !renderer.only_reference_is_drawn;
  if (model_is_drawn && renderer.imported_model.vertex_count > 0) {
    draw_reference_model_opaque(renderer.imported_model, view_projection, cross_section);
    gl.useProgram(renderer.program);
  }
  if (model_is_drawn && renderer.posed_arm_bones_model.vertex_count > 0) {
    draw_reference_model_opaque(renderer.posed_arm_bones_model, view_projection, cross_section);
    gl.useProgram(renderer.program);
  }

  if (model_is_drawn && renderer.surface_vertex_count > 0) {
    draw_shaded_surfaces(renderer, view_projection, cross_section);
    gl.useProgram(renderer.program);
  }
  const lines_are_drawn = !renderer.lines_are_hidden && !renderer.only_reference_is_drawn;
  // The card ribbons are the drawn strokes the stroke mesh leaves out, in their order before
  // the rest of it (the strokes the card cannot draw, the sphere outlines, the contours).
  if (lines_are_drawn && renderer.card.is_drawn && renderer.card.index_count > 0) {
    draw_card_ribbons(renderer, view_projection, cross_section);
  }
  if (lines_are_drawn && renderer.outline_card.is_drawn && renderer.outline_card.index_count > 0) {
    draw_card_ribbons(renderer, view_projection, cross_section, renderer.outline_card);
  }
  if (lines_are_drawn && renderer.stroke_vertex_count > 0) {
    bind_interleaved_buffer(renderer, renderer.stroke_buffer);
    gl.drawArrays(gl.TRIANGLES, 0, renderer.stroke_vertex_count);
  }
  if (lines_are_drawn && renderer.eyeball_stroke_vertex_count > 0) {
    if (has_eyeball_line_pass(renderer)) {
      draw_eyeball_lines(renderer, view_projection, cross_section);
    } else {
      bind_interleaved_buffer(renderer, renderer.eyeball_stroke_buffer);
      gl.drawArrays(gl.TRIANGLES, 0, renderer.eyeball_stroke_vertex_count);
    }
  }
  if (lines_are_drawn && renderer.preview_vertex_count > 1) {
    bind_interleaved_buffer(renderer, renderer.preview_buffer);
    gl.drawArrays(gl.LINE_STRIP, 0, renderer.preview_vertex_count);
  }

  if (draw_translucent !== null) {
    draw_translucent();
    gl.useProgram(renderer.program);
  }

  // Edit-mode overlay: always on top of the geometry, never cut away.
  if (model_is_drawn && (renderer.overlay_line_vertex_count > 0 || renderer.overlay_triangle_vertex_count > 0)) {
    set_cross_section_uniforms(gl, renderer.cross_section_uniforms, null);
    gl.disable(gl.DEPTH_TEST);
    if (renderer.overlay_line_vertex_count > 0) {
      bind_interleaved_buffer(renderer, renderer.overlay_line_buffer);
      gl.drawArrays(gl.LINES, 0, renderer.overlay_line_vertex_count);
    }
    if (renderer.overlay_triangle_vertex_count > 0) {
      bind_interleaved_buffer(renderer, renderer.overlay_triangle_buffer);
      gl.drawArrays(gl.TRIANGLES, 0, renderer.overlay_triangle_vertex_count);
    }
    gl.enable(gl.DEPTH_TEST);
  }
}

// Translucent triangle mesh (plan-skull-construction-docs Q5, Q11): per-vertex color +
// alpha, blended over whatever was drawn before, painter-sorted back to front once per
// camera move (depth writes off, so the sort is what makes overlapping triangles look
// right). Its own program because the line renderer's vertices carry no alpha.
const TRANSLUCENT_VERTEX_SHADER = `
attribute vec3 a_position;
attribute vec4 a_color;
uniform mat4 u_view_projection;
varying vec4 v_color;
varying vec3 v_world_position;
void main() {
  gl_Position = u_view_projection * vec4(a_position, 1.0);
  v_color = a_color;
  v_world_position = a_position;
}`;

const TRANSLUCENT_FRAGMENT_SHADER = `
precision mediump float;
varying vec4 v_color;
varying vec3 v_world_position;
${CROSS_SECTION_SHADER_UNIFORMS}
void main() {${CROSS_SECTION_SHADER_DISCARD}
  gl_FragColor = vec4(v_color.rgb * v_color.a, v_color.a);
}`;

export const FLOATS_PER_TRANSLUCENT_VERTEX = 7; // x y z r g b a

export type TranslucentMesh = {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  u_view_projection: WebGLUniformLocation;
  cross_section_uniforms: CrossSectionUniforms;
  buffer: WebGLBuffer;
  vertices: Float32Array; // unsorted, FLOATS_PER_TRANSLUCENT_VERTEX per vertex, triangle list
  sorted_vertices: Float32Array; // same triangles, back to front for sorted_eye
  sorted_eye: V3 | null; // eye the upload in `buffer` was sorted for; null = needs a sort
  is_uploaded: boolean; // `buffer` holds the current triangles, sorted or not
};

export function create_translucent_mesh(gl: WebGLRenderingContext): TranslucentMesh {
  const program = gl.createProgram()!;
  gl.attachShader(program, compile_shader(gl, gl.VERTEX_SHADER, TRANSLUCENT_VERTEX_SHADER));
  gl.attachShader(program, compile_shader(gl, gl.FRAGMENT_SHADER, TRANSLUCENT_FRAGMENT_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`);
  }
  return {
    gl,
    program,
    u_view_projection: gl.getUniformLocation(program, "u_view_projection")!,
    cross_section_uniforms: cross_section_uniforms_of(gl, program),
    buffer: gl.createBuffer()!,
    vertices: new Float32Array(0),
    sorted_vertices: new Float32Array(0),
    sorted_eye: null,
    is_uploaded: false,
  };
}

// vertices: interleaved [x,y,z, r,g,b,a] triangle list; empty array hides the mesh.
export function set_translucent_mesh(mesh: TranslucentMesh, vertices: Float32Array): void {
  mesh.vertices = vertices;
  mesh.sorted_vertices = new Float32Array(vertices.length);
  mesh.sorted_eye = null;
  mesh.is_uploaded = false;
}

function sort_translucent_mesh(mesh: TranslucentMesh, eye: V3): void {
  const stride = FLOATS_PER_TRANSLUCENT_VERTEX;
  const triangle_count = mesh.vertices.length / (3 * stride);
  const distances = new Float64Array(triangle_count);
  const order = new Uint32Array(triangle_count);
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const base = triangle * 3 * stride;
    const x = (mesh.vertices[base] + mesh.vertices[base + stride] + mesh.vertices[base + 2 * stride]) / 3 - eye.x;
    const y = (mesh.vertices[base + 1] + mesh.vertices[base + stride + 1] + mesh.vertices[base + 2 * stride + 1]) / 3 - eye.y;
    const z = (mesh.vertices[base + 2] + mesh.vertices[base + stride + 2] + mesh.vertices[base + 2 * stride + 2]) / 3 - eye.z;
    distances[triangle] = x * x + y * y + z * z;
    order[triangle] = triangle;
  }
  order.sort((a, b) => distances[b] - distances[a]);
  for (let slot = 0; slot < triangle_count; slot++) {
    const source = order[slot] * 3 * stride;
    mesh.sorted_vertices.set(mesh.vertices.subarray(source, source + 3 * stride), slot * 3 * stride);
  }
  const gl = mesh.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.sorted_vertices, gl.DYNAMIC_DRAW);
  mesh.sorted_eye = { x: eye.x, y: eye.y, z: eye.z };
  mesh.is_uploaded = true;
}

function sort_translucent_mesh_if_eye_moved(mesh: TranslucentMesh, eye: V3): void {
  const eye_moved = mesh.sorted_eye === null
    || mesh.sorted_eye.x !== eye.x || mesh.sorted_eye.y !== eye.y || mesh.sorted_eye.z !== eye.z;
  if (eye_moved) sort_translucent_mesh(mesh, eye);
}

// Draws over the current framebuffer contents (call after the opaque geometry); depth
// test on so opaque things in front still hide it, depth writes off.
export function draw_mesh_translucent(mesh: TranslucentMesh, view_projection: Mat4, eye: V3, cross_section: CrossSection | null = null): void {
  sort_translucent_mesh_if_eye_moved(mesh, eye);
  draw_translucent_mesh_triangles(mesh, view_projection, cross_section, false, 0);
}

// The same draw with depth writes on, so what is drawn later and lies behind this mesh is
// hidden by it, whatever its own alpha. `depth_offset` > 0 pushes the mesh back by that
// many depth units, so a later mesh lying ON its surface (strokes on the surface they bound)
// wins the depth test instead of z-fighting.
export function draw_mesh_translucent_writing_depth(mesh: TranslucentMesh, view_projection: Mat4, eye: V3, depth_offset: number): void {
  sort_translucent_mesh_if_eye_moved(mesh, eye);
  draw_translucent_mesh_triangles(mesh, view_projection, null, true, depth_offset);
}

// The same draw with the depth test off: the mesh shows through everything drawn before
// it (markers that must stay visible inside or behind a surface).
export function draw_mesh_translucent_on_top(mesh: TranslucentMesh, view_projection: Mat4, eye: V3): void {
  sort_translucent_mesh_if_eye_moved(mesh, eye);
  draw_translucent_mesh_triangles(mesh, view_projection, null, false, 0, false);
}

// A mesh whose every vertex has alpha 1, drawn with depth: as draw_mesh_translucent_writing_depth
// but without sorting the triangles for the eye (the depth test alone orders opaque
// triangles), so turning a big mesh (the man's bones) costs no sort per frame.
export function draw_mesh_solid(mesh: TranslucentMesh, view_projection: Mat4): void {
  if (!mesh.is_uploaded) {
    const gl = mesh.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    mesh.is_uploaded = true;
  }
  draw_translucent_mesh_triangles(mesh, view_projection, null, true, 0);
}

function draw_translucent_mesh_triangles(mesh: TranslucentMesh, view_projection: Mat4, cross_section: CrossSection | null, writes_depth: boolean, depth_offset: number, depth_tested = true): void {
  const vertex_count = mesh.vertices.length / FLOATS_PER_TRANSLUCENT_VERTEX;
  if (vertex_count === 0) return;
  const gl = mesh.gl;
  gl.useProgram(mesh.program);
  gl.uniformMatrix4fv(mesh.u_view_projection, false, view_projection);
  set_cross_section_uniforms(gl, mesh.cross_section_uniforms, cross_section);
  const stride = FLOATS_PER_TRANSLUCENT_VERTEX * 4;
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
  const a_position = gl.getAttribLocation(mesh.program, "a_position");
  const a_color = gl.getAttribLocation(mesh.program, "a_color");
  gl.enableVertexAttribArray(a_position);
  gl.vertexAttribPointer(a_position, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(a_color);
  gl.vertexAttribPointer(a_color, 4, gl.FLOAT, false, stride, 3 * 4);
  if (depth_tested) gl.enable(gl.DEPTH_TEST);
  else gl.disable(gl.DEPTH_TEST);
  gl.depthMask(writes_depth);
  if (depth_offset > 0) {
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1, depth_offset);
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied in the fragment shader
  gl.drawArrays(gl.TRIANGLES, 0, vertex_count);
  gl.disable(gl.BLEND);
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.depthMask(true);
  gl.enable(gl.DEPTH_TEST);
}
