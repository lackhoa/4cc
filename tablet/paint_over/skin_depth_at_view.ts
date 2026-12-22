// How far the skin of a drawing is from a paint-over's camera, at each pixel of its render.png.
// Called by measure_paint_over.py (which builds it with esbuild), run from tablet/:
//   node skin_depth_at_view.mjs <view.json of a paint-over> <document name or file.json> <output file>
// Output: 32-bit floats, row by row, the depth along the viewing direction in meters (Infinity =
// no skin there). Stdout: JSON with the picture size and mm_per_pixel_per_depth (times the depth
// of a point = the millimeters one pixel covers there). Reads the document only.

import { readFileSync, writeFileSync } from "node:fs";
import { OrbitCamera, camera_basis, camera_eye, camera_screen_projector, camera_world_units_per_pixel, default_camera } from "../src/camera";
import { empty_document, patch_layer } from "../src/document";
import { V3, v3_dot, v3_sub } from "../src/math";
import { mirrored_surface_grid, patch_surface_grid } from "../src/patch";
import { apply_document_state } from "../src/persistence";

const MILLIMETERS_PER_METER = 1000;

type ScreenCorner = { x: number; y: number; inverse_depth: number };

const [view_path, document_name_or_path, output_path] = process.argv.slice(2);
if (output_path === undefined) throw new Error("give the view.json, a document and the output file");
const view = JSON.parse(readFileSync(view_path, "utf8"));
const { width, height } = view.canvas_device_pixel_size as { width: number; height: number };
const camera: OrbitCamera = {
  ...default_camera(),
  pivot: view.view_pose.camera_pivot, yaw: view.view_pose.camera_yaw,
  pitch: view.view_pose.camera_pitch, distance: view.view_pose.camera_distance,
};
const eye = camera_eye(camera);
const forward = camera_basis(camera).forward;
const project = camera_screen_projector(camera, width, height);

let document_path = `documents/${document_name_or_path}.json`;
if (document_name_or_path.endsWith(".json")) document_path = document_name_or_path;
const drawing = empty_document();
if (!apply_document_state(readFileSync(document_path, "utf8"), drawing, default_camera())) throw new Error(`${document_path}: load failed`);

const depths = new Float32Array(width * height).fill(Infinity);

function screen_corner(point: V3): ScreenCorner | null {
  const screen = project(point);
  if (screen === null) return null;
  // One over the depth is what changes evenly across a triangle on the screen.
  return { x: screen.x, y: screen.y, inverse_depth: 1 / Math.abs(v3_dot(v3_sub(point, eye), forward)) };
}

function draw_triangle(a: ScreenCorner | null, b: ScreenCorner | null, c: ScreenCorner | null): void {
  if (a === null || b === null || c === null) return;
  const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  if (area === 0) return;
  const first_row = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y) - 0.5));
  const last_row = Math.min(height - 1, Math.floor(Math.max(a.y, b.y, c.y) - 0.5));
  const first_column = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x) - 0.5));
  const last_column = Math.min(width - 1, Math.floor(Math.max(a.x, b.x, c.x) - 0.5));
  for (let row = first_row; row <= last_row; row++) {
    for (let column = first_column; column <= last_column; column++) {
      const x = column + 0.5;
      const y = row + 0.5;
      const weight_b = ((x - a.x) * (c.y - a.y) - (c.x - a.x) * (y - a.y)) / area;
      const weight_c = ((b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y)) / area;
      const weight_a = 1 - weight_b - weight_c;
      if (weight_a < 0 || weight_b < 0 || weight_c < 0) continue;
      const depth = 1 / (weight_a * a.inverse_depth + weight_b * b.inverse_depth + weight_c * c.inverse_depth);
      const index = row * width + column;
      depths[index] = Math.min(depths[index], depth);
    }
  }
}

for (const patch of drawing.patches) {
  if (patch_layer(patch, drawing) !== "skin") continue;
  const grid = patch_surface_grid(patch, drawing);
  if (grid === null) continue;
  for (const { positions } of [grid, mirrored_surface_grid(grid)]) {
    const corners = positions.map((column) => column.map(screen_corner));
    for (let i = 0; i + 1 < corners.length; i++) {
      for (let j = 0; j + 1 < corners[i].length; j++) {
        draw_triangle(corners[i][j], corners[i + 1][j], corners[i][j + 1]);
        draw_triangle(corners[i + 1][j], corners[i + 1][j + 1], corners[i][j + 1]);
      }
    }
  }
}
writeFileSync(output_path, depths);
const mm_per_pixel_per_depth = camera_world_units_per_pixel(camera, height) / camera.distance * MILLIMETERS_PER_METER;
process.stdout.write(JSON.stringify({ width, height, mm_per_pixel_per_depth }));
