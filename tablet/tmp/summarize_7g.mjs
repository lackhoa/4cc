// Step 7g: the numbers of one or more measure_7g.sh runs side by side: per case (whole /
// leg, runs a and b) the medians of the hover, drag and camera frames and their pick and
// button parts. Usage: node tmp/summarize_7g.mjs <name> [<name> ...]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmp_directory = path.dirname(fileURLToPath(import.meta.url));
const names = process.argv.slice(2);
const edit_parts = [
  ["hover", "step.total"], ["hover", "frame.hot_item"], ["hover", "pick.patch"], ["hover", "pick.stroke"], ["hover", "pick.vertex"],
  ["hover", "pick.mirrored_positions"], ["hover", "pick.occlusion_tests"], ["hover", "pick.occluding_grids"],
  ["drag", "step.total"], ["drag", "step.handler"], ["drag", "panels.buttons"], ["drag", "request.refresh_panels"], ["drag", "request.total"], ["drag", "frame.total"],
  ["camera_after_drag", "step.total"],
];
const camera_parts = ["frame.total", "frame.hot_item"];
const read = (file) => {
  const full = path.join(tmp_directory, file);
  return fs.existsSync(full) ? JSON.parse(fs.readFileSync(full, "utf8")) : null;
};
const rows = [];
for (const name of names) {
  for (const suffix of ["a", "b", "leg_a", "leg_b"]) {
    const label = `${name}_${suffix}`;
    const edit = read(`profile_skull_edit_frames.${label}.json`);
    const camera = read(`profile_skull_camera_frames.${label}.json`);
    const row = { label };
    for (const [scenario, part] of edit_parts) row[`${scenario}:${part}`] = edit?.scenarios?.[scenario]?.[part] ?? "-";
    if (camera !== null) {
      const scenario_names = Object.keys(camera.scenarios ?? {});
      for (const scenario of scenario_names) for (const part of camera_parts) row[`camera:${scenario}:${part}`] = camera.scenarios[scenario][part] ?? "-";
    }
    rows.push(row);
  }
}
const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((key) => key !== "label");
console.log(["part", ...rows.map((row) => row.label)].join("\t"));
for (const key of keys) console.log([key, ...rows.map((row) => row[key] ?? "-")].join("\t"));
