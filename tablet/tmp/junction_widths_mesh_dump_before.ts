// One-off check for junction widths (plan-contour-width-where-it-lives steps 2-3), run on
// the code BEFORE the change: dumps what the sketchpad would upload for its lines, so the
// same documents dumped by tmp/junction_widths_mesh_dump_after.ts can be compared byte for
// byte. Read-only on tablet/documents/.
// The documents are made all-agreeing first (every stroke ending at a vertex has the same
// end width and lightness there: the max of the stored ones, 0 where an inhibited stroke
// ends), written as version 5 files into <out>/documents/, so both runs load the same file.
// Per document, per camera, per view (edit view and picture view): the stroke mesh floats
// exactly as rebuild_stroke_mesh (sketchpad.ts) builds them with nothing hot or selected,
// plus the contours and border contours.
// Usage (from tablet/): npx tsx tmp/junction_widths_mesh_dump_before.ts --out <dir>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { OrbitCamera, camera_eye, default_camera } from "../src/camera";
import {
  BorderContours, BorderPieceLook, BorderSurface, OutlinePullBorders, append_border_contour_ribbons, border_contours_of, outline_pull_borders_of,
  outline_pull_borders_of_stroke,
} from "../src/boundary_contour";
import { SurfacePartials, extract_placed_contour_chains, surface_partials } from "../src/contour";
import { append_contour_ribbons_with_blend, cached_contour_width_blend, create_contour_width_blend_cache } from "../src/contour_width";
import { Stroke, StrokeWidths, StrokeId, TabletDocument, empty_document, enforce_midline, stroke_is_drawn_whole_in_picture, stroke_is_inhibited, stroke_widths } from "../src/document";
import { PatchGeometry, SurfaceGrid, begin_patch_geometry_check_pass, cached_mirrored_grid, cached_patch_geometry, document_patch_geometry_cache, update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state } from "../src/persistence";
import { append_stroke_ribbon } from "../src/ribbon";
import { Rgb, VertexSink, create_vertex_sink, reset_vertex_sink, vertex_sink_view } from "../src/vertex_sink";

const out_flag_index = process.argv.indexOf("--out");
if (out_flag_index < 0 || process.argv[out_flag_index + 1] === undefined) throw new Error("usage: --out <dir>");
const out_dir = process.argv[out_flag_index + 1];
mkdirSync(`${out_dir}/documents`, { recursive: true });

const DOCUMENT_NAMES = ["native-head", "contour-stub-minimal", "test-doc", "skull-test"];
const VIEWS: { name: string; yaw: number; pitch: number }[] = [
  { name: "front", yaw: 0, pitch: 0 },
  { name: "three_quarter", yaw: Math.PI / 4, pitch: 0.3 },
  { name: "side", yaw: Math.PI / 2, pitch: 0 },
  { name: "back", yaw: Math.PI, pitch: 0 },
];

// Copied from sketchpad.ts (module-private there).
const STROKE_COLOR = { r: 0.196, g: 0.196, b: 0.196 };
const INHIBITED_STROKE_COLOR = { r: 0.33, g: 0.33, b: 0.33 };
const EDIT_VIEW_LOWEST_DRAWN_WIDTH = 0.25;
function stroke_with_lowest_drawn_width(stroke: Stroke): Stroke {
  const widths = stroke_widths(stroke);
  if (widths.every((width) => width >= EDIT_VIEW_LOWEST_DRAWN_WIDTH)) return stroke;
  const raised: StrokeWidths = [
    Math.max(widths[0], EDIT_VIEW_LOWEST_DRAWN_WIDTH),
    Math.max(widths[1], EDIT_VIEW_LOWEST_DRAWN_WIDTH),
    Math.max(widths[2], EDIT_VIEW_LOWEST_DRAWN_WIDTH),
    Math.max(widths[3], EDIT_VIEW_LOWEST_DRAWN_WIDTH),
  ];
  return { ...stroke, radii: raised };
}

type OldStroke = { p0_vertex: number; p3_vertex: number; radii?: number[]; lightness_additions?: number[] };

// The stored file with every junction's end numbers made equal (see the header).
function all_agreeing_file(json: string): string {
  const parsed = JSON.parse(json);
  const strokes: OldStroke[] = parsed.document.strokes;
  const junction_width = new Map<number, number>();
  const junction_lightness = new Map<number, number>();
  const inhibited_junctions = new Set<number>();
  for (const stroke of strokes) {
    const widths = stroke.radii ?? [0.25, 0.25, 0.25, 0.25];
    const lightness = stroke.lightness_additions ?? [0, 0, 0, 0];
    const is_inhibited = widths.every((width) => width === 0);
    const ends: [number, number][] = [[stroke.p0_vertex, 0], [stroke.p3_vertex, 3]];
    for (const [vertex, index] of ends) {
      if (is_inhibited) inhibited_junctions.add(vertex);
      junction_width.set(vertex, Math.max(junction_width.get(vertex) ?? -Infinity, widths[index]));
      junction_lightness.set(vertex, Math.max(junction_lightness.get(vertex) ?? -Infinity, lightness[index]));
    }
  }
  for (const stroke of strokes) {
    const widths = (stroke.radii ?? [0.25, 0.25, 0.25, 0.25]).slice();
    const lightness = (stroke.lightness_additions ?? [0, 0, 0, 0]).slice();
    const ends: [number, number][] = [[stroke.p0_vertex, 0], [stroke.p3_vertex, 3]];
    for (const [vertex, index] of ends) {
      widths[index] = inhibited_junctions.has(vertex) ? 0 : junction_width.get(vertex)!;
      lightness[index] = junction_lightness.get(vertex)!;
    }
    if (widths.some((width) => width !== 0.25)) stroke.radii = widths;
    else delete stroke.radii;
    if (lightness.some((value) => value !== 0)) stroke.lightness_additions = lightness;
    else delete stroke.lightness_additions;
  }
  return JSON.stringify(parsed, null, 1);
}

// rebuild_stroke_mesh + append_contour_ribbons of sketchpad.ts for one camera, nothing hot,
// selected or tinted, no hidden or locked layers.
function build_line_mesh(tablet_document: TabletDocument, camera: OrbitCamera, is_picture_view: boolean, vertices: VertexSink): void {
  const cache = document_patch_geometry_cache(tablet_document);
  const surface_partials_by_grid = new WeakMap<SurfaceGrid, SurfacePartials>();
  const contour_width_blends = create_contour_width_blend_cache();
  const cached_surface_partials = (grid: SurfaceGrid): SurfacePartials => {
    const cached = surface_partials_by_grid.get(grid);
    if (cached !== undefined) return cached;
    const partials = surface_partials(grid);
    surface_partials_by_grid.set(grid, partials);
    return partials;
  };
  const stroke_own_color = (stroke: Stroke): Rgb => stroke.line_color !== undefined ? stroke.line_color : STROKE_COLOR;

  const surfaces_for_pull: BorderSurface[] = [];
  for (const patch of tablet_document.patches) {
    const geometry = cached_patch_geometry(cache, patch, tablet_document);
    if (geometry === null) continue;
    surfaces_for_pull.push({ fill: geometry.fill, grid: geometry.grid, partials: cached_surface_partials(geometry.grid), is_mirrored_side: false });
    if (!(tablet_document.is_mirrored_across_midline === true && patch.is_one_sided !== true)) continue;
    const mirrored_grid = cached_mirrored_grid(geometry);
    surfaces_for_pull.push({ fill: geometry.fill, grid: mirrored_grid, partials: cached_surface_partials(mirrored_grid), is_mirrored_side: true });
  }
  const pull_borders: OutlinePullBorders = outline_pull_borders_of(surfaces_for_pull);

  const strokes_drawn_on_stored_side = new Set<StrokeId>();
  const strokes_drawn_on_mirrored_side = new Set<StrokeId>();
  const eye = camera_eye(camera);
  for (const stroke of tablet_document.strokes) {
    if (stroke.is_hidden === true) continue;
    let is_in_picture_on_stored_side = true;
    let is_in_picture_on_mirrored_side = true;
    const is_inhibited = stroke_is_inhibited(stroke);
    if (is_picture_view && is_inhibited) {
      is_in_picture_on_stored_side = false;
      is_in_picture_on_mirrored_side = false;
    } else if (is_picture_view) {
      is_in_picture_on_stored_side = stroke_is_drawn_whole_in_picture(stroke, tablet_document, eye, false);
      is_in_picture_on_mirrored_side = stroke_is_drawn_whole_in_picture(stroke, tablet_document, eye, true);
    }
    if (!is_in_picture_on_stored_side && !is_in_picture_on_mirrored_side) continue;
    let own_color = stroke_own_color(stroke);
    let own_lightness_additions = stroke.lightness_additions ?? null;
    if (is_inhibited) {
      own_color = INHIBITED_STROKE_COLOR;
      own_lightness_additions = null;
    }
    let stored_side_stroke = stroke;
    let mirrored_side_stroke = stroke;
    if (!is_picture_view) stored_side_stroke = stroke_with_lowest_drawn_width(stroke);
    if (!is_picture_view) mirrored_side_stroke = stored_side_stroke;
    if (is_in_picture_on_stored_side) {
      const borders = outline_pull_borders_of_stroke(pull_borders, stroke.id, false);
      append_stroke_ribbon(stored_side_stroke, tablet_document, camera, own_color, own_lightness_additions, null, false, vertices, borders);
      strokes_drawn_on_stored_side.add(stroke.id);
    }
    const is_drawn_on_mirrored_side = is_in_picture_on_mirrored_side && tablet_document.is_mirrored_across_midline === true && stroke.midline !== true && stroke.is_one_sided !== true;
    if (is_drawn_on_mirrored_side) {
      const borders = outline_pull_borders_of_stroke(pull_borders, stroke.id, true);
      append_stroke_ribbon(mirrored_side_stroke, tablet_document, camera, own_color, own_lightness_additions, null, true, vertices, borders);
      strokes_drawn_on_mirrored_side.add(stroke.id);
    }
  }

  const frame_contour_geometries: (PatchGeometry | null)[] = [];
  const frame_contour_mirroring: boolean[] = [];
  tablet_document.patches.forEach((patch) => {
    frame_contour_geometries.push(null);
    frame_contour_mirroring.push(false);
    if (patch.fill_color !== undefined) return;
    const geometry = cached_patch_geometry(cache, patch, tablet_document);
    if (geometry === null) return;
    const is_mirrored = tablet_document.is_mirrored_across_midline === true && patch.is_one_sided !== true;
    frame_contour_geometries[frame_contour_geometries.length - 1] = geometry;
    frame_contour_mirroring[frame_contour_mirroring.length - 1] = is_mirrored;
    const grid = geometry.grid;
    const blend = cached_contour_width_blend(contour_width_blends, geometry.fill, grid, tablet_document);
    const chains = extract_placed_contour_chains(grid, eye, cached_surface_partials(grid));
    append_contour_ribbons_with_blend(chains, blend, true, camera, STROKE_COLOR, vertices, true);
    if (is_mirrored) {
      const mirrored_grid = cached_mirrored_grid(geometry);
      const mirrored_chains = extract_placed_contour_chains(mirrored_grid, eye, cached_surface_partials(mirrored_grid));
      append_contour_ribbons_with_blend(mirrored_chains, blend, true, camera, STROKE_COLOR, vertices, true);
    }
  });
  const surfaces_for_borders: BorderSurface[] = [];
  for (let index = 0; index < frame_contour_geometries.length; index++) {
    const geometry = frame_contour_geometries[index];
    if (geometry === null) continue;
    surfaces_for_borders.push({ fill: geometry.fill, grid: geometry.grid, partials: cached_surface_partials(geometry.grid), is_mirrored_side: false });
    if (!frame_contour_mirroring[index]) continue;
    const mirrored_grid = cached_mirrored_grid(geometry);
    surfaces_for_borders.push({ fill: geometry.fill, grid: mirrored_grid, partials: cached_surface_partials(mirrored_grid), is_mirrored_side: true });
  }
  const border_contours: BorderContours = border_contours_of(surfaces_for_borders, tablet_document);
  const border_piece_look_of = (stroke: Stroke, is_mirrored_side: boolean): BorderPieceLook | null => {
    const drawn_strokes = is_mirrored_side ? strokes_drawn_on_mirrored_side : strokes_drawn_on_stored_side;
    if (drawn_strokes.has(stroke.id)) return null;
    return { color: stroke_own_color(stroke), lightness_additions: stroke.lightness_additions ?? null };
  };
  append_border_contour_ribbons(border_contours, tablet_document, camera, border_piece_look_of, vertices, pull_borders);
}

const sink = create_vertex_sink(1 << 15);
for (const document_name of DOCUMENT_NAMES) {
  const agreeing_path = `${out_dir}/documents/${document_name}.json`;
  writeFileSync(agreeing_path, all_agreeing_file(readFileSync(`documents/${document_name}.json`, "utf8")));
  const tablet_document = empty_document();
  const loaded_camera = default_camera();
  if (!apply_document_state(readFileSync(agreeing_path, "utf8"), tablet_document, loaded_camera)) throw new Error(`could not load ${agreeing_path}`);
  enforce_midline(tablet_document);
  update_pinned_vertex_positions(tablet_document);
  begin_patch_geometry_check_pass(document_patch_geometry_cache(tablet_document), tablet_document);
  for (const view of VIEWS) {
    for (const is_picture_view of [false, true]) {
      const camera: OrbitCamera = { pivot: loaded_camera.pivot, yaw: view.yaw, pitch: view.pitch, distance: loaded_camera.distance };
      reset_vertex_sink(sink);
      build_line_mesh(tablet_document, camera, is_picture_view, sink);
      const mesh = vertex_sink_view(sink);
      const label = `${document_name}.${view.name}.${is_picture_view ? "picture" : "edit"}`;
      writeFileSync(`${out_dir}/before.${label}.bin`, Buffer.from(mesh.buffer, mesh.byteOffset, mesh.byteLength));
      console.log(`${label}: ${mesh.length} floats`);
    }
  }
}
