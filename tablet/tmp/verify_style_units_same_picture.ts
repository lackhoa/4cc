// Check for document version 7 (plan-document-style-units): every document of documents/
// draws the same picture before and after the change. The OLD code is the main checkout
// (C:/Users/vodan/4ed/code/tablet/src, version 6: tablet units, width multipliers,
// lightness); the NEW code is this worktree's src (meters, full widths, fade). Each loads
// the same file (the new one converts it on load) and builds the line mesh of
// sketchpad.ts rebuild_stroke_mesh (strokes, computed contours, border pieces) for the
// edit view and the picture view at four camera turns, the camera being the loaded
// document's pivot and distance (the new one scaled on load).
// Asserts per mesh: the same vertex count; every position the old one times 0.1 (relative
// 1e-6, floor 1e-8 m); every color within 1/255. Colors that differ are listed by the
// stroke (or contour) that drew them: a lightness below 0 (darker than the line) or above
// 1 / FADE_PER_LIGHTNESS (lighter than the paper) has no fade inside 0..1, and a stroke
// with its own line_color converts exactly only for the grey line.
// Nothing is drawn outside sketchpad.ts: the eyeball lines' unpulled copy is not built.
// Usage (from tablet/): npx tsx tmp/verify_style_units_same_picture.ts [document ...]
import { readFileSync, readdirSync } from "node:fs";

import * as old_boundary_contour from "../../../../code/tablet/src/boundary_contour";
import * as old_camera from "../../../../code/tablet/src/camera";
import * as old_contour from "../../../../code/tablet/src/contour";
import * as old_contour_width from "../../../../code/tablet/src/contour_width";
import * as old_document from "../../../../code/tablet/src/document";
import * as old_patch from "../../../../code/tablet/src/patch";
import * as old_persistence from "../../../../code/tablet/src/persistence";
import * as old_ribbon from "../../../../code/tablet/src/ribbon";
import * as old_vertex_sink from "../../../../code/tablet/src/vertex_sink";

import * as new_boundary_contour from "../src/boundary_contour";
import * as new_camera from "../src/camera";
import * as new_contour from "../src/contour";
import * as new_contour_width from "../src/contour_width";
import * as new_document from "../src/document";
import * as new_patch from "../src/patch";
import * as new_persistence from "../src/persistence";
import * as new_ribbon from "../src/ribbon";
import * as new_vertex_sink from "../src/vertex_sink";

const METERS_PER_OLD_UNIT = 0.1;
const POSITION_RELATIVE_TOLERANCE = 1e-6;
const POSITION_TOLERANCE_FLOOR = 1e-8;
const COLOR_TOLERANCE = 1 / 255;
const FLOATS_PER_VERTEX = 6;

// Copied from sketchpad.ts (module-private there); the same in both versions.
const STROKE_COLOR = { r: 0.196, g: 0.196, b: 0.196 };
const INHIBITED_STROKE_COLOR = { r: 0.33, g: 0.33, b: 0.33 };

const VIEWS: { name: string; yaw: number; pitch: number }[] = [
  { name: "front", yaw: 0, pitch: 0 },
  { name: "three_quarter", yaw: Math.PI / 4, pitch: 0.3 },
  { name: "side", yaw: Math.PI / 2, pitch: 0 },
  { name: "back", yaw: Math.PI, pitch: 0 },
];

// The modules of one version, and what differs between them by name or number.
type CodeVersion = {
  name: string;
  boundary_contour: any;
  camera: any;
  contour: any;
  contour_width: any;
  document: any;
  patch: any;
  persistence: any;
  ribbon: any;
  vertex_sink: any;
  color_profile_or_null: (tablet_document: any, stroke: any) => number[] | null;
  edit_view_lowest_drawn_width: number;
};
const OLD_CODE: CodeVersion = {
  name: "old",
  boundary_contour: old_boundary_contour, camera: old_camera, contour: old_contour, contour_width: old_contour_width,
  document: old_document, patch: old_patch, persistence: old_persistence, ribbon: old_ribbon, vertex_sink: old_vertex_sink,
  color_profile_or_null: old_document.stroke_lightness_profile_or_null,
  edit_view_lowest_drawn_width: 0.25,
};
const NEW_CODE: CodeVersion = {
  name: "new",
  boundary_contour: new_boundary_contour, camera: new_camera, contour: new_contour, contour_width: new_contour_width,
  document: new_document, patch: new_patch, persistence: new_persistence, ribbon: new_ribbon, vertex_sink: new_vertex_sink,
  color_profile_or_null: new_document.stroke_fade_profile_or_null,
  edit_view_lowest_drawn_width: new_document.DEFAULT_JUNCTION_WIDTH,
};

// Which part of the mesh drew vertices from `first_vertex` on (up to the next part).
type MeshPart = { first_vertex: number; label: string };

function widths_with_lowest_drawn_width(widths: number[], lowest_drawn_width: number): number[] {
  if (widths.every((width) => width >= lowest_drawn_width)) return widths;
  return widths.map((width) => Math.max(width, lowest_drawn_width));
}

function vertex_count_of(code: CodeVersion, sink: any): number {
  return code.vertex_sink.vertex_sink_view(sink).length / FLOATS_PER_VERTEX;
}

// rebuild_stroke_mesh and append_contour_ribbons of sketchpad.ts for one camera, nothing
// hot, selected or tinted, no hidden or locked layers, style mode off.
function build_line_mesh(code: CodeVersion, tablet_document: any, camera: any, is_picture_view: boolean, sink: any, parts: MeshPart[]): void {
  const { boundary_contour, contour, contour_width, document, patch, ribbon } = code;
  const cache = patch.document_patch_geometry_cache(tablet_document);
  const surface_partials_by_grid = new WeakMap<object, unknown>();
  const contour_width_blends = contour_width.create_contour_width_blend_cache();
  const cached_surface_partials = (grid: object): unknown => {
    const cached = surface_partials_by_grid.get(grid);
    if (cached !== undefined) return cached;
    const partials = contour.surface_partials(grid);
    surface_partials_by_grid.set(grid, partials);
    return partials;
  };
  const stroke_own_color = (stroke: any) => stroke.line_color !== undefined ? stroke.line_color : STROKE_COLOR;
  const mark_part = (label: string): void => {
    parts.push({ first_vertex: vertex_count_of(code, sink), label });
  };

  const surfaces_for_pull: any[] = [];
  for (const each_patch of tablet_document.patches) {
    const geometry = patch.cached_patch_geometry(cache, each_patch, tablet_document);
    if (geometry === null) continue;
    surfaces_for_pull.push({ fill: geometry.fill, grid: geometry.grid, partials: cached_surface_partials(geometry.grid), is_mirrored_side: false });
    if (!document.patch_has_mirrored_picture(each_patch, tablet_document)) continue;
    const mirrored_grid = patch.cached_mirrored_grid(geometry);
    surfaces_for_pull.push({ fill: geometry.fill, grid: mirrored_grid, partials: cached_surface_partials(mirrored_grid), is_mirrored_side: true });
  }
  const pull_borders = boundary_contour.outline_pull_borders_of(surfaces_for_pull);

  const strokes_drawn_on_stored_side = new Set<number>();
  const strokes_drawn_on_mirrored_side = new Set<number>();
  const eye = code.camera.camera_eye(camera);
  for (const stroke of tablet_document.strokes) {
    if (stroke.is_hidden === true) continue;
    const has_mirrored_picture = document.stroke_has_mirrored_picture(stroke, tablet_document);
    let is_in_picture_on_stored_side = true;
    let is_in_picture_on_mirrored_side = true;
    const is_inhibited = document.stroke_is_inhibited(stroke);
    if (is_picture_view && is_inhibited) {
      is_in_picture_on_stored_side = false;
      is_in_picture_on_mirrored_side = false;
    } else if (is_picture_view) {
      is_in_picture_on_stored_side = document.stroke_is_drawn_whole_in_picture(stroke, tablet_document, eye, false);
      is_in_picture_on_mirrored_side = document.stroke_is_drawn_whole_in_picture(stroke, tablet_document, eye, true);
    }
    const is_drawn_on_mirrored_side = has_mirrored_picture && is_in_picture_on_mirrored_side;
    if (!is_in_picture_on_stored_side && !is_drawn_on_mirrored_side) continue;
    let own_color = stroke_own_color(stroke);
    let own_color_profile = code.color_profile_or_null(tablet_document, stroke);
    if (is_inhibited) {
      own_color = INHIBITED_STROKE_COLOR;
      own_color_profile = null;
    }
    const own_widths = document.stroke_width_profile(tablet_document, stroke);
    let widths = own_widths;
    if (!is_picture_view) widths = widths_with_lowest_drawn_width(own_widths, code.edit_view_lowest_drawn_width);
    if (is_in_picture_on_stored_side) {
      mark_part(`stroke ${stroke.id}`);
      const borders = boundary_contour.outline_pull_borders_of_stroke(pull_borders, stroke.id, false);
      ribbon.append_stroke_ribbon(stroke, tablet_document, camera, own_color, widths, own_color_profile, null, false, sink, borders);
      strokes_drawn_on_stored_side.add(stroke.id);
    }
    if (is_drawn_on_mirrored_side) {
      mark_part(`stroke ${stroke.id} mirrored`);
      const borders = boundary_contour.outline_pull_borders_of_stroke(pull_borders, stroke.id, true);
      ribbon.append_stroke_ribbon(stroke, tablet_document, camera, own_color, widths, own_color_profile, null, true, sink, borders);
      strokes_drawn_on_mirrored_side.add(stroke.id);
    }
  }

  const frame_contour_geometries: any[] = [];
  const frame_contour_mirroring: boolean[] = [];
  tablet_document.patches.forEach((each_patch: any) => {
    frame_contour_geometries.push(null);
    frame_contour_mirroring.push(false);
    if (each_patch.fill_color !== undefined) return;
    const geometry = patch.cached_patch_geometry(cache, each_patch, tablet_document);
    if (geometry === null) return;
    const is_mirrored = document.patch_has_mirrored_picture(each_patch, tablet_document);
    frame_contour_geometries[frame_contour_geometries.length - 1] = geometry;
    frame_contour_mirroring[frame_contour_mirroring.length - 1] = is_mirrored;
    const grid = geometry.grid;
    const blend = contour_width.cached_contour_width_blend(contour_width_blends, geometry.fill, grid, tablet_document);
    mark_part(`contour of patch ${each_patch.id}`);
    const chains = contour.extract_placed_contour_chains(grid, eye, cached_surface_partials(grid));
    contour_width.append_contour_ribbons_with_blend(chains, blend, true, camera, STROKE_COLOR, sink, true);
    if (is_mirrored) {
      mark_part(`contour of patch ${each_patch.id} mirrored`);
      const mirrored_grid = patch.cached_mirrored_grid(geometry);
      const mirrored_chains = contour.extract_placed_contour_chains(mirrored_grid, eye, cached_surface_partials(mirrored_grid));
      contour_width.append_contour_ribbons_with_blend(mirrored_chains, blend, true, camera, STROKE_COLOR, sink, true);
    }
  });
  const surfaces_for_borders: any[] = [];
  for (let index = 0; index < frame_contour_geometries.length; index++) {
    const geometry = frame_contour_geometries[index];
    if (geometry === null) continue;
    surfaces_for_borders.push({ fill: geometry.fill, grid: geometry.grid, partials: cached_surface_partials(geometry.grid), is_mirrored_side: false });
    if (!frame_contour_mirroring[index]) continue;
    const mirrored_grid = patch.cached_mirrored_grid(geometry);
    surfaces_for_borders.push({ fill: geometry.fill, grid: mirrored_grid, partials: cached_surface_partials(mirrored_grid), is_mirrored_side: true });
  }
  const border_contours = boundary_contour.border_contours_of(surfaces_for_borders, tablet_document);
  const border_piece_look_of = (stroke: any, is_mirrored_side: boolean) => {
    // Asked for right before that stroke's pieces on that side are drawn.
    mark_part(`border pieces of stroke ${stroke.id}${is_mirrored_side ? " mirrored" : ""}`);
    const drawn_strokes = is_mirrored_side ? strokes_drawn_on_mirrored_side : strokes_drawn_on_stored_side;
    if (drawn_strokes.has(stroke.id)) return null;
    const widths = document.stroke_width_profile(tablet_document, stroke);
    const color_profile = code.color_profile_or_null(tablet_document, stroke);
    // The look's third field is `lightness_additions` in the old code, `fades` in the new.
    return { color: stroke_own_color(stroke), widths, lightness_additions: color_profile, fades: color_profile };
  };
  mark_part("border pieces");
  boundary_contour.append_border_contour_ribbons(border_contours, tablet_document, camera, border_piece_look_of, sink, pull_borders);
}

// The document as one version loads it, ready to draw, and the camera it loaded.
function loaded_document(code: CodeVersion, json: string): { tablet_document: any; camera: any } {
  const tablet_document = code.document.empty_document();
  const camera = code.camera.default_camera();
  if (!code.persistence.apply_document_state(json, tablet_document, camera)) throw new Error(`${code.name} code could not load the document`);
  code.document.enforce_midline(tablet_document);
  code.patch.update_pinned_vertex_positions(tablet_document);
  code.patch.begin_patch_geometry_check_pass(code.patch.document_patch_geometry_cache(tablet_document), tablet_document);
  return { tablet_document, camera };
}

function part_label_at(parts: MeshPart[], vertex: number): string {
  let label = "(before any part)";
  for (const part of parts) {
    if (part.first_vertex > vertex) break;
    label = part.label;
  }
  return label;
}

const documents_directory = "documents";
let document_names = readdirSync(documents_directory).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length));
if (process.argv.length > 2) document_names = process.argv.slice(2);

const old_sink = old_vertex_sink.create_vertex_sink(1 << 15);
const new_sink = new_vertex_sink.create_vertex_sink(1 << 15);
let failed_mesh_count = 0;
let mesh_count = 0;
for (const document_name of document_names) {
  const json = readFileSync(`${documents_directory}/${document_name}.json`, "utf8");
  const old_loaded = loaded_document(OLD_CODE, json);
  const new_loaded = loaded_document(NEW_CODE, json);
  // Color differences over all meshes of the document, by the part that drew them.
  const color_differences_by_part = new Map<string, { vertex_count: number; largest: number }>();
  // Position differences over all meshes of the document, by the part that drew them.
  const position_differences_by_part = new Map<string, { coordinate_count: number; largest_relative: number }>();
  let document_vertex_count = 0;
  let document_position_failures = 0;
  let document_count_failures = 0;
  let largest_relative_position_error = 0;
  for (const view of VIEWS) {
    for (const is_picture_view of [false, true]) {
      mesh_count++;
      const label = `${document_name}.${view.name}.${is_picture_view ? "picture" : "edit"}`;
      const old_camera_of_view = { pivot: old_loaded.camera.pivot, yaw: view.yaw, pitch: view.pitch, distance: old_loaded.camera.distance };
      const new_camera_of_view = { pivot: new_loaded.camera.pivot, yaw: view.yaw, pitch: view.pitch, distance: new_loaded.camera.distance };
      old_vertex_sink.reset_vertex_sink(old_sink);
      new_vertex_sink.reset_vertex_sink(new_sink);
      const old_parts: MeshPart[] = [];
      const new_parts: MeshPart[] = [];
      build_line_mesh(OLD_CODE, old_loaded.tablet_document, old_camera_of_view, is_picture_view, old_sink, old_parts);
      build_line_mesh(NEW_CODE, new_loaded.tablet_document, new_camera_of_view, is_picture_view, new_sink, new_parts);
      const old_mesh = old_vertex_sink.vertex_sink_view(old_sink);
      const new_mesh = new_vertex_sink.vertex_sink_view(new_sink);
      if (old_mesh.length !== new_mesh.length) {
        document_count_failures++;
        failed_mesh_count++;
        console.log(`FAIL ${label}: ${old_mesh.length / FLOATS_PER_VERTEX} vertices before, ${new_mesh.length / FLOATS_PER_VERTEX} after`);
        continue;
      }
      const vertex_count = old_mesh.length / FLOATS_PER_VERTEX;
      document_vertex_count += vertex_count;
      let mesh_position_failures = 0;
      for (let vertex = 0; vertex < vertex_count; vertex++) {
        const base = FLOATS_PER_VERTEX * vertex;
        for (let axis = 0; axis < 3; axis++) {
          const expected = old_mesh[base + axis] * METERS_PER_OLD_UNIT;
          const error = Math.abs(new_mesh[base + axis] - expected);
          const scale = Math.max(Math.abs(expected), POSITION_TOLERANCE_FLOOR / POSITION_RELATIVE_TOLERANCE);
          largest_relative_position_error = Math.max(largest_relative_position_error, error / scale);
          if (error > POSITION_RELATIVE_TOLERANCE * scale) {
            mesh_position_failures++;
            const part_label = part_label_at(new_parts, vertex);
            const entry = position_differences_by_part.get(part_label) ?? { coordinate_count: 0, largest_relative: 0 };
            entry.coordinate_count++;
            entry.largest_relative = Math.max(entry.largest_relative, error / scale);
            position_differences_by_part.set(part_label, entry);
          }
        }
        let largest_color_difference = 0;
        for (let channel = 3; channel < 6; channel++) {
          largest_color_difference = Math.max(largest_color_difference, Math.abs(new_mesh[base + channel] - old_mesh[base + channel]));
        }
        if (largest_color_difference <= COLOR_TOLERANCE) continue;
        const part_label = part_label_at(new_parts, vertex);
        const entry = color_differences_by_part.get(part_label) ?? { vertex_count: 0, largest: 0 };
        entry.vertex_count++;
        entry.largest = Math.max(entry.largest, largest_color_difference);
        color_differences_by_part.set(part_label, entry);
      }
      if (mesh_position_failures > 0) {
        failed_mesh_count++;
        document_position_failures += mesh_position_failures;
        console.log(`FAIL ${label}: ${mesh_position_failures} coordinates not 0.1 times the old`);
      }
    }
  }
  console.log(
    `${document_name}: ${VIEWS.length * 2} meshes, ${document_vertex_count} vertices, ` +
    `count mismatches ${document_count_failures}, position mismatches ${document_position_failures}, ` +
    `largest relative position error ${largest_relative_position_error.toExponential(2)}`,
  );
  if (position_differences_by_part.size > 0) {
    console.log("  positions not 0.1 times the old (coordinates over all meshes, largest relative error):");
    for (const [part_label, entry] of position_differences_by_part) {
      console.log(`    ${part_label}: ${entry.coordinate_count}, ${entry.largest_relative.toExponential(2)}`);
    }
  }
  if (color_differences_by_part.size === 0) {
    console.log("  colors: all within 1/255");
    continue;
  }
  console.log("  colors differing by more than 1/255 (vertices over all meshes, largest difference):");
  for (const [part_label, entry] of color_differences_by_part) {
    const stroke_id_match = /^stroke (\d+)/.exec(part_label);
    let why = "";
    if (stroke_id_match !== null) {
      const stroke = new_document.stroke_by_id(new_loaded.tablet_document, Number(stroke_id_match[1]));
      const old_stroke = old_document.stroke_by_id(old_loaded.tablet_document, Number(stroke_id_match[1]));
      const lightness = old_document.stroke_lightness_profile(old_loaded.tablet_document, old_stroke).map((value: number) => value.toFixed(3)).join(" ");
      const ends = `vertices ${stroke.p0_vertex}, ${stroke.p3_vertex}`;
      const line_color = stroke.line_color === undefined ? "grey line" : `line_color ${JSON.stringify(stroke.line_color)}`;
      why = ` -- ${ends}, old lightness ${lightness}, ${line_color}`;
    }
    console.log(`    ${part_label}: ${entry.vertex_count}, ${entry.largest.toFixed(4)}${why}`);
  }
}
console.log(`${mesh_count} meshes, ${failed_mesh_count} failed (vertex count or positions)`);
if (failed_mesh_count > 0) process.exitCode = 1;
