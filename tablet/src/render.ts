// Raw-WebGL renderer: reference model, stroke ribbons, fills and the edit overlay.

import { DEFAULT_LINE_HALF_WIDTH, LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES, SURFACE_DEPTH_PUSH_FIXED } from "./line_depth";
import { Mat4, V3 } from "./math";
import { FLOATS_PER_REFERENCE_VERTEX, REFERENCE_AMBIENT } from "./reference";
import { FLOATS_PER_SHADED_VERTEX, UNLIT_NORMAL_WITH_DIRECTION_LENGTH } from "./vertex_sink";

// One clipping plane (plan-skin-over-skull-study.md Q5): fragments with
// dot(world, normal) > offset are discarded, in every program that draws geometry
// (not the edit overlay). WebGL 1 has no gl_ClipDistance, hence the
// fragment-shader discard.
export type ClipPlane = { normal: V3; offset: number; enabled: boolean };

const CLIP_SHADER_UNIFORMS = `
uniform vec4 u_clip_plane; // xyz = normal, w = offset
uniform float u_clip_enabled;`;
const CLIP_SHADER_DISCARD = `
  if (u_clip_enabled > 0.5 && dot(v_world_position, u_clip_plane.xyz) > u_clip_plane.w) discard;`;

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
${CLIP_SHADER_UNIFORMS}
void main() {${CLIP_SHADER_DISCARD}
  gl_FragColor = vec4(v_color, 1.0);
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
${CLIP_POSITION_WITH_SHIFTED_DEPTH}
void main() {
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

function set_clip_plane_uniforms(gl: WebGLRenderingContext, u_clip_plane: WebGLUniformLocation, u_clip_enabled: WebGLUniformLocation, clip: ClipPlane | null): void {
  if (clip === null || !clip.enabled) {
    gl.uniform1f(u_clip_enabled, 0);
    return;
  }
  gl.uniform4f(u_clip_plane, clip.normal.x, clip.normal.y, clip.normal.z, clip.offset);
  gl.uniform1f(u_clip_enabled, 1);
}

export type LineRenderer = {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  u_view_projection: WebGLUniformLocation;
  u_clip_plane: WebGLUniformLocation;
  u_clip_enabled: WebGLUniformLocation;
  // The reference model: drawn first (depth writes on) when opaque, by
  // draw_reference_model_translucent in the caller's blended pass when not.
  reference: ReferenceModel;
  stroke_buffer: WebGLBuffer; // committed stroke ribbons, triangle list
  stroke_buffer_capacity_bytes: number; // see upload_into_growing_buffer
  stroke_vertex_count: number;
  // Patch fills and spheres, triangle list in the shaded-surface layout, drawn with
  // surface_program and lit from surface_camera_forward.
  surface_program: WebGLProgram;
  surface_u_view_projection: WebGLUniformLocation;
  surface_u_clip_plane: WebGLUniformLocation;
  surface_u_clip_enabled: WebGLUniformLocation;
  surface_u_camera_forward: WebGLUniformLocation;
  surface_u_depth_push_scale: WebGLUniformLocation;
  surface_a_position: number;
  surface_a_color: number;
  surface_a_normal: number;
  surface_camera_forward: V3;
  surface_buffer: WebGLBuffer;
  surface_buffer_capacity_bytes: number; // see upload_into_growing_buffer
  surface_vertex_count: number;
  // The vertex ranges of surface_buffer that are skin: every patch and sphere not on the
  // eyeball bone (set_skin_surface_ranges). An eyeball line has no head start against them.
  skin_surface_vertex_ranges: VertexRange[];
  // The vertex ranges of surface_buffer drawn only where their triangles face the camera,
  // in ranges of their own: the eyeball's socket bowls, seen only from inside
  // (set_inside_only_surface_ranges). They are skin too, but not in skin_surface_vertex_ranges.
  inside_only_surface_vertex_ranges: VertexRange[];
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

function link_program(gl: WebGLRenderingContext, vertex_source: string, fragment_source: string): WebGLProgram {
  const program = gl.createProgram()!;
  gl.attachShader(program, compile_shader(gl, gl.VERTEX_SHADER, vertex_source));
  gl.attachShader(program, compile_shader(gl, gl.FRAGMENT_SHADER, fragment_source));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`program link failed: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

export function create_line_renderer(gl: WebGLRenderingContext): LineRenderer {
  const program = link_program(gl, VERTEX_SHADER, FRAGMENT_SHADER);
  const surface_program = link_program(gl, SHADED_SURFACE_VERTEX_SHADER, FRAGMENT_SHADER);

  return {
    gl,
    program,
    u_view_projection: gl.getUniformLocation(program, "u_view_projection")!,
    u_clip_plane: gl.getUniformLocation(program, "u_clip_plane")!,
    u_clip_enabled: gl.getUniformLocation(program, "u_clip_enabled")!,
    reference: create_reference_model(gl),
    stroke_buffer: gl.createBuffer()!,
    stroke_buffer_capacity_bytes: 0,
    stroke_vertex_count: 0,
    surface_program,
    surface_u_view_projection: gl.getUniformLocation(surface_program, "u_view_projection")!,
    surface_u_clip_plane: gl.getUniformLocation(surface_program, "u_clip_plane")!,
    surface_u_clip_enabled: gl.getUniformLocation(surface_program, "u_clip_enabled")!,
    surface_u_camera_forward: gl.getUniformLocation(surface_program, "u_camera_forward")!,
    surface_u_depth_push_scale: gl.getUniformLocation(surface_program, "u_depth_push_scale")!,
    surface_a_position: gl.getAttribLocation(surface_program, "a_position"),
    surface_a_color: gl.getAttribLocation(surface_program, "a_color"),
    surface_a_normal: gl.getAttribLocation(surface_program, "a_normal"),
    surface_camera_forward: { x: 0, y: 0, z: 1 },
    surface_buffer: gl.createBuffer()!,
    surface_buffer_capacity_bytes: 0,
    surface_vertex_count: 0,
    skin_surface_vertex_ranges: [],
    inside_only_surface_vertex_ranges: [],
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
${CLIP_SHADER_UNIFORMS}
void main() {${CLIP_SHADER_DISCARD}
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
  u_clip_plane: WebGLUniformLocation;
  u_clip_enabled: WebGLUniformLocation;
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
    u_clip_plane: gl.getUniformLocation(program, "u_clip_plane")!,
    u_clip_enabled: gl.getUniformLocation(program, "u_clip_enabled")!,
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
  const model = renderer.reference;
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
  console.log(`reference model: uploaded ${triangle_count} triangles`);
}

// The headlight direction and the opacity of the next draw of the reference.
export function set_reference_model_shading(renderer: LineRenderer, camera_forward: V3, alpha: number): void {
  renderer.reference.camera_forward = camera_forward;
  renderer.reference.alpha = alpha;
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
function use_reference_program(model: ReferenceModel, view_projection: Mat4, clip: ClipPlane | null): void {
  const gl = model.gl;
  const forward = model.camera_forward;
  gl.useProgram(model.program);
  gl.uniformMatrix4fv(model.u_view_projection, false, view_projection);
  gl.uniform3f(model.u_camera_forward, forward.x, forward.y, forward.z);
  gl.uniform1f(model.u_alpha, model.alpha);
  set_clip_plane_uniforms(gl, model.u_clip_plane, model.u_clip_enabled, clip);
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
function draw_reference_model_opaque(model: ReferenceModel, view_projection: Mat4, clip: ClipPlane | null): void {
  use_reference_program(model, view_projection, clip);
  model.gl.drawArrays(model.gl.TRIANGLES, 0, model.vertex_count);
  finish_reference_model_draw(model);
}

// The translucent draw, for render_frame's `draw_translucent` pass: over what was drawn
// before, depth test on, depth writes off, back to front. Does nothing while the reference
// is opaque or empty.
export function draw_reference_model_translucent(renderer: LineRenderer, view_projection: Mat4, eye: V3, clip: ClipPlane | null): void {
  const model = renderer.reference;
  if (model.vertex_count === 0 || model.alpha >= 1) return;
  const eye_moved = model.sorted_eye === null
    || model.sorted_eye.x !== eye.x || model.sorted_eye.y !== eye.y || model.sorted_eye.z !== eye.z;
  if (eye_moved) sort_reference_model(model, eye);
  const gl = model.gl;
  use_reference_program(model, view_projection, clip);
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

// vertices: triangle list of all patch fills and spheres in the shaded-surface layout
// (vertex_sink.ts FLOATS_PER_SHADED_VERTEX: position, base color, unit normal).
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

// A run of vertices [first, first + count) of a mesh, by vertex index.
export type VertexRange = { first: number; count: number };

// The vertex ranges of the surface mesh that are skin (LineRenderer
// skin_surface_vertex_ranges), kept until the next call.
export function set_skin_surface_ranges(renderer: LineRenderer, ranges: VertexRange[]): void {
  renderer.skin_surface_vertex_ranges = ranges;
}

// The vertex ranges of the surface mesh drawn only where their triangles face the camera
// (LineRenderer inside_only_surface_vertex_ranges), in mesh order, not overlapping, kept
// until the next call. They are skin as well.
export function set_inside_only_surface_ranges(renderer: LineRenderer, ranges: VertexRange[]): void {
  renderer.inside_only_surface_vertex_ranges = ranges;
}

// The surface mesh's triangles: every one, but those of the inside-only ranges only where
// they face the camera (counterclockwise on screen, WebGL's default front face).
function draw_surface_triangles(renderer: LineRenderer, first: number, count: number): void {
  const gl = renderer.gl;
  let next = first;
  const end = first + count;
  for (const range of renderer.inside_only_surface_vertex_ranges) {
    const range_end = range.first + range.count;
    if (range_end <= next || range.first >= end) continue;
    if (range.first > next) gl.drawArrays(gl.TRIANGLES, next, range.first - next);
    const culled_first = Math.max(range.first, next);
    const culled_end = Math.min(range_end, end);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.drawArrays(gl.TRIANGLES, culled_first, culled_end - culled_first);
    gl.disable(gl.CULL_FACE);
    next = culled_end;
  }
  if (next < end) gl.drawArrays(gl.TRIANGLES, next, end - next);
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

// The camera forward the fills are lit from in the next render_frame.
export function set_surface_camera_forward(renderer: LineRenderer, camera_forward: V3): void {
  renderer.surface_camera_forward = camera_forward;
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
function use_shaded_surface_program(renderer: LineRenderer, view_projection: Mat4, clip: ClipPlane | null, depth_push_scale: number): void {
  const gl = renderer.gl;
  const forward = renderer.surface_camera_forward;
  gl.useProgram(renderer.surface_program);
  gl.uniformMatrix4fv(renderer.surface_u_view_projection, false, view_projection);
  gl.uniform3f(renderer.surface_u_camera_forward, forward.x, forward.y, forward.z);
  gl.uniform1f(renderer.surface_u_depth_push_scale, depth_push_scale);
  set_clip_plane_uniforms(gl, renderer.surface_u_clip_plane, renderer.surface_u_clip_enabled, clip);
  const stride = FLOATS_PER_SHADED_VERTEX * 4;
  gl.bindBuffer(gl.ARRAY_BUFFER, renderer.surface_buffer);
  gl.enableVertexAttribArray(renderer.surface_a_position);
  gl.vertexAttribPointer(renderer.surface_a_position, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(renderer.surface_a_color);
  gl.vertexAttribPointer(renderer.surface_a_color, 3, gl.FLOAT, false, stride, 3 * 4);
  gl.enableVertexAttribArray(renderer.surface_a_normal);
  gl.vertexAttribPointer(renderer.surface_a_normal, 3, gl.FLOAT, false, stride, 6 * 4);
}

function draw_shaded_surfaces(renderer: LineRenderer, view_projection: Mat4, clip: ClipPlane | null): void {
  const gl = renderer.gl;
  use_shaded_surface_program(renderer, view_projection, clip, 1);
  draw_surface_triangles(renderer, 0, renderer.surface_vertex_count);
  // The other programs read two attributes: leave no third array enabled behind them.
  gl.disableVertexAttribArray(renderer.surface_a_normal);
}

// Whether render_frame draws the eyeball lines with draw_eyeball_lines; otherwise they are
// drawn as every other line (no stencil buffer, or no skin to lose their head start to).
function has_eyeball_line_pass(renderer: LineRenderer): boolean {
  if (!renderer.has_stencil) return false;
  if (renderer.surface_vertex_count === 0) return false;
  return renderer.skin_surface_vertex_ranges.length > 0 || renderer.inside_only_surface_vertex_ranges.length > 0;
}

// The eyeball bone's lines: no head start against the skin (skin_surface_vertex_ranges),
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
function draw_eyeball_lines(renderer: LineRenderer, view_projection: Mat4, clip: ClipPlane | null): void {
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
  use_shaded_surface_program(renderer, view_projection, clip, 0);
  for (const range of renderer.skin_surface_vertex_ranges) {
    gl.drawArrays(gl.TRIANGLES, range.first, range.count);
  }
  // The inside-only ranges are skin too, drawn as draw_surface_triangles draws them.
  for (const range of renderer.inside_only_surface_vertex_ranges) {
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

// `clip`: the clipping plane for the geometry (null = none). `draw_translucent`: the
// caller's blended pass (the translucent reference), run after the opaque geometry and
// before the overlay so handles stay on top of it.
// TOUR pen-stroke-to-ribbon/upload-and-draw
// The stroke mesh is uploaded by `rebuild_stroke_mesh` earlier in the same
// frame, so the draw never shows the previous frame's ribbons. All stroke
// ribbons go out in one draw call, except the eyeball bone's, drawn right after them
// (draw_eyeball_lines). The line tool's preview is drawn right after
// them, with the same depth test, so it can be hidden behind a fill. The edit
// overlay comes last with the depth test off, so handles are never hidden.
export function render_frame(renderer: LineRenderer, view_projection: Mat4, clip: ClipPlane | null = null, draw_translucent: (() => void) | null = null): void {
  const gl = renderer.gl;
  gl.clearColor(BACKGROUND_COLOR.r, BACKGROUND_COLOR.g, BACKGROUND_COLOR.b, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);

  gl.useProgram(renderer.program);
  gl.uniformMatrix4fv(renderer.u_view_projection, false, view_projection);

  set_clip_plane_uniforms(gl, renderer.u_clip_plane, renderer.u_clip_enabled, clip);

  if (renderer.reference.vertex_count > 0 && renderer.reference.alpha >= 1) {
    draw_reference_model_opaque(renderer.reference, view_projection, clip);
    gl.useProgram(renderer.program);
  }

  if (renderer.surface_vertex_count > 0) {
    draw_shaded_surfaces(renderer, view_projection, clip);
    gl.useProgram(renderer.program);
  }
  if (renderer.stroke_vertex_count > 0) {
    bind_interleaved_buffer(renderer, renderer.stroke_buffer);
    gl.drawArrays(gl.TRIANGLES, 0, renderer.stroke_vertex_count);
  }
  if (renderer.eyeball_stroke_vertex_count > 0) {
    if (has_eyeball_line_pass(renderer)) {
      draw_eyeball_lines(renderer, view_projection, clip);
    } else {
      bind_interleaved_buffer(renderer, renderer.eyeball_stroke_buffer);
      gl.drawArrays(gl.TRIANGLES, 0, renderer.eyeball_stroke_vertex_count);
    }
  }
  if (renderer.preview_vertex_count > 1) {
    bind_interleaved_buffer(renderer, renderer.preview_buffer);
    gl.drawArrays(gl.LINE_STRIP, 0, renderer.preview_vertex_count);
  }

  if (draw_translucent !== null) {
    draw_translucent();
    gl.useProgram(renderer.program);
  }

  // Edit-mode overlay: always on top of the geometry, never clipped.
  if (renderer.overlay_line_vertex_count > 0 || renderer.overlay_triangle_vertex_count > 0) {
    set_clip_plane_uniforms(gl, renderer.u_clip_plane, renderer.u_clip_enabled, null);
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
${CLIP_SHADER_UNIFORMS}
void main() {${CLIP_SHADER_DISCARD}
  gl_FragColor = vec4(v_color.rgb * v_color.a, v_color.a);
}`;

export const FLOATS_PER_TRANSLUCENT_VERTEX = 7; // x y z r g b a

export type TranslucentMesh = {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  u_view_projection: WebGLUniformLocation;
  u_clip_plane: WebGLUniformLocation;
  u_clip_enabled: WebGLUniformLocation;
  buffer: WebGLBuffer;
  vertices: Float32Array; // unsorted, FLOATS_PER_TRANSLUCENT_VERTEX per vertex, triangle list
  sorted_vertices: Float32Array; // same triangles, back to front for sorted_eye
  sorted_eye: V3 | null; // eye the upload in `buffer` was sorted for; null = needs a sort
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
    u_clip_plane: gl.getUniformLocation(program, "u_clip_plane")!,
    u_clip_enabled: gl.getUniformLocation(program, "u_clip_enabled")!,
    buffer: gl.createBuffer()!,
    vertices: new Float32Array(0),
    sorted_vertices: new Float32Array(0),
    sorted_eye: null,
  };
}

// vertices: interleaved [x,y,z, r,g,b,a] triangle list; empty array hides the mesh.
export function set_translucent_mesh(mesh: TranslucentMesh, vertices: Float32Array): void {
  mesh.vertices = vertices;
  mesh.sorted_vertices = new Float32Array(vertices.length);
  mesh.sorted_eye = null;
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
}

// Draws over the current framebuffer contents (call after the opaque geometry); depth
// test on so opaque things in front still hide it, depth writes off.
export function draw_mesh_translucent(mesh: TranslucentMesh, view_projection: Mat4, eye: V3, clip: ClipPlane | null = null): void {
  draw_translucent_mesh_triangles(mesh, view_projection, eye, clip, false, 0);
}

// The same draw with depth writes on, so what is drawn later and lies behind this mesh is
// hidden by it, whatever its own alpha. `depth_offset` > 0 pushes the mesh back by that
// many depth units, so a later mesh lying ON its surface (strokes on the surface they bound)
// wins the depth test instead of z-fighting.
export function draw_mesh_translucent_writing_depth(mesh: TranslucentMesh, view_projection: Mat4, eye: V3, depth_offset: number): void {
  draw_translucent_mesh_triangles(mesh, view_projection, eye, null, true, depth_offset);
}

// The same draw with the depth test off: the mesh shows through everything drawn before
// it (markers that must stay visible inside or behind a surface).
export function draw_mesh_translucent_on_top(mesh: TranslucentMesh, view_projection: Mat4, eye: V3): void {
  draw_translucent_mesh_triangles(mesh, view_projection, eye, null, false, 0, false);
}

function draw_translucent_mesh_triangles(mesh: TranslucentMesh, view_projection: Mat4, eye: V3, clip: ClipPlane | null, writes_depth: boolean, depth_offset: number, depth_tested = true): void {
  const vertex_count = mesh.vertices.length / FLOATS_PER_TRANSLUCENT_VERTEX;
  if (vertex_count === 0) return;
  const eye_moved = mesh.sorted_eye === null
    || mesh.sorted_eye.x !== eye.x || mesh.sorted_eye.y !== eye.y || mesh.sorted_eye.z !== eye.z;
  if (eye_moved) sort_translucent_mesh(mesh, eye);
  const gl = mesh.gl;
  gl.useProgram(mesh.program);
  gl.uniformMatrix4fv(mesh.u_view_projection, false, view_projection);
  set_clip_plane_uniforms(gl, mesh.u_clip_plane, mesh.u_clip_enabled, clip);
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
