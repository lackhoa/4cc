// Step 7a follow-up (2026-12-09): the card ribbon paths the first checks never ran, as a
// user reaches them. Read only: every non-GET request aborted, the document served from a
// file in tmp/ (env PROFILE_DOCUMENT, as the profile scripts), page settings per scenario.
//
// node tmp/test_card_paths.mjs <label> <scenario> [port]
//   Runs the scenario's steps. After each step, `shoot` draws every view of the scenario
//   twice: a normal frame (the card where the build has it) -> label <label>, and
//   debug_what_is_drawn_at's frame (every stroke on the JavaScript path, the card not drawn)
//   -> label <label>_js. Both label files work with check_skull_picture.mjs --compare /
//   --compare-moved-ribbons. A replayable step also writes the document as it is then
//   (persistence.ts serialize_document_state) and its page settings to
//   tmp/card_paths_doc.<label>.<step>.json.
// node tmp/test_card_paths.mjs <label> replay:<docs_label> [port]
//   Loads every tmp/card_paths_doc.<docs_label>.*.json in a fresh page and shoots it with the
//   same views: a fresh reload of each edited document (or the same file in another build).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
import { PINNED_PAGE_VIEW_SETTINGS, PINNED_VIEW_STATE, profile_document_path } from "./profile_skull_pinned_view.mjs";

const tmp_directory = path.dirname(fileURLToPath(import.meta.url));
const label = process.argv[2];
const scenario_name = process.argv[3];
const port = process.argv[4] ?? "5174";
const FROZEN_REVISION = "frozen-for-profiling";

// The leg views of the pinned skull view (pivot on the legs), and an orthographic twin.
const LEG_VIEWS = [
  { name: "persp", yaw: 0.6, pitch: 0.15, is_orthographic: false },
  { name: "ortho", yaw: 0.6, pitch: 0.15, is_orthographic: true },
  { name: "persp_back", yaw: 3.6, pitch: -0.3, is_orthographic: false },
  // Legs and hanging arms in one view (the close views show the feet only).
  { name: "persp_wide", yaw: 0.4, pitch: 0.1, pivot: { x: 0, y: -0.95, z: 0.02 }, distance: 2.4, is_orthographic: false },
  { name: "ortho_wide", yaw: 0.4, pitch: 0.1, pivot: { x: 0, y: -0.95, z: 0.02 }, distance: 2.4, is_orthographic: true },
];
// The pinned leg pivot and distance (PINNED_VIEW_STATE), put back for the close views.
const LEG_PIVOT = {
  pivot: { ...PINNED_VIEW_STATE.default?.camera_pivot },
  distance: PINNED_VIEW_STATE.default?.camera_distance,
};
for (const view of LEG_VIEWS) if (view.pivot === undefined) Object.assign(view, LEG_PIVOT);
// The head: pivot and distance set by the scenario's setup.
const HEAD_VIEWS = [
  { name: "persp", yaw: 0.5, pitch: 0.2, is_orthographic: false },
  { name: "ortho", yaw: 0.5, pitch: 0.2, is_orthographic: true },
  { name: "persp_side", yaw: Math.PI / 2, pitch: 0, is_orthographic: false },
];
const ALL_LAYERS_SETTINGS = { ...PINNED_PAGE_VIEW_SETTINGS, active_layer: "skin", layers_with_eye_on: ["skull", "skin", "leg", "arm"] };
const HEAD_PIVOT = { pivot: { x: 0, y: 0, z: 0.03 }, distance: 0.45 };

function pixel_path(picture_label, picture_name) {
  return path.join(tmp_directory, `picture_check.${picture_label}.${picture_name}.rgba`);
}
function doc_path(docs_label, step) {
  return path.join(tmp_directory, `card_paths_doc.${docs_label}.${step}.json`);
}

// ---- in-page helpers, installed once per page ----
function install_helpers() {
  window.read_canvas_pixels_base64 = () => {
    const canvas = document.querySelector("canvas");
    const gl = canvas.getContext("webgl");
    const pixels = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let binary = "";
    for (let i = 0; i < pixels.length; i += 0x8000) binary += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
    return btoa(binary);
  };
  const canvas = document.querySelector("canvas");
  window.test_pointer = (type, screen, buttons, modifiers = {}) => {
    const rectangle = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent(type, {
      pointerType: "mouse", pointerId: 1, isPrimary: true, bubbles: true, cancelable: true,
      buttons, button: type === "pointermove" ? -1 : 0, ctrlKey: modifiers.ctrl === true,
      clientX: rectangle.left + screen.x, clientY: rectangle.top + screen.y,
    }));
  };
  window.test_tap = (screen, modifiers = {}) => {
    window.test_pointer("pointerdown", screen, 1, modifiers);
    window.test_pointer("pointerup", screen, 0, modifiers);
    window.debug_render_now();
  };
  window.test_key = (key, modifiers = {}) => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: modifiers.ctrl === true, shiftKey: modifiers.shift === true, bubbles: true, cancelable: true }));
    window.debug_render_now();
  };
  // Nothing selected: a tap on an empty corner, the pen off.
  window.test_deselect = () => {
    window.test_tap({ x: 3, y: 3 });
    window.test_pointer("pointerleave", { x: 3, y: 3 }, 0);
    window.debug_set_hover_screen(null);
    window.debug_request_render();
    window.debug_render_now();
  };
  window.test_set_view = (view) => {
    const camera = window.debug_camera;
    camera.yaw = view.yaw;
    camera.pitch = view.pitch;
    if (view.pivot !== undefined) camera.pivot = { ...view.pivot };
    if (view.distance !== undefined) camera.distance = view.distance;
    camera.is_orthographic = view.is_orthographic;
  };
  // The frame of `view`: normal (card) and the JS path; stats of the normal frame.
  window.test_shoot = (view) => {
    window.test_set_view(view);
    window.debug_set_hover_screen(null);
    window.debug_request_render();
    window.debug_render_now();
    const out = { card: window.read_canvas_pixels_base64(), no_lines: null, js: null, stats: null };
    if (typeof window.debug_card_ribbon_stats === "function") out.stats = window.debug_card_ribbon_stats();
    if (typeof window.debug_draw_without_lines === "function") {
      window.debug_draw_without_lines();
      out.no_lines = window.read_canvas_pixels_base64();
    }
    window.debug_what_is_drawn_at({ x: -10000, y: -10000 }, 1);
    out.js = window.read_canvas_pixels_base64();
    window.debug_camera.is_orthographic = false;
    return out;
  };
  // Per drawn stroke side, how many outline pull borders reach one sample t at most (as
  // prepare_card_ribbon counts them, at the 49 cubic samples), over the patches drawn now.
  window.test_border_counts = async (layers_drawn, mirrored_is_shown) => {
    const patch_module = await import("/src/patch.ts");
    const boundary_module = await import("/src/boundary_contour.ts");
    const document_module = await import("/src/document.ts");
    const contour_module = await import("/src/contour.ts");
    const surface_partials = contour_module.surface_partials; // sketchpad's own cache is private
    const d = window.tablet_document;
    const cache = patch_module.document_patch_geometry_cache(d);
    const surfaces = [];
    for (const patch of d.patches) {
      if (!layers_drawn.includes(document_module.patch_layer(patch, d))) continue;
      const geometry = patch_module.cached_patch_geometry(cache, patch, d);
      if (geometry === null) continue;
      surfaces.push({ fill: geometry.fill, grid: geometry.grid, partials: surface_partials(geometry.grid), is_mirrored_side: false });
      if (!(d.is_mirrored_across_midline === true && mirrored_is_shown)) continue;
      const mirrored_grid = patch_module.cached_mirrored_grid(geometry);
      surfaces.push({ fill: geometry.fill, grid: mirrored_grid, partials: surface_partials(mirrored_grid), is_mirrored_side: true });
    }
    const borders = boundary_module.outline_pull_borders_of(surfaces);
    const histogram = {};
    const over_2 = [];
    for (const stroke of d.strokes) {
      if (!layers_drawn.includes(stroke.layer)) continue;
      for (const [side, by_stroke] of [["stored", borders.stored_side], ["mirrored", borders.mirrored_side]]) {
        const list = by_stroke.get(stroke.id) ?? [];
        let most = 0;
        for (let i = 0; i <= 48; i++) {
          const t = i / 48;
          let count = 0;
          for (const border of list) if (t >= border.t_low && t <= border.t_high) count++;
          most = Math.max(most, count);
        }
        histogram[most] = (histogram[most] ?? 0) + 1;
        if (most > 2) over_2.push(`${stroke.id}${side === "mirrored" ? "m" : ""}:${most}`);
      }
    }
    return { histogram, over_2_count: over_2.length, over_2_sample: over_2.slice(0, 12) };
  };
}

// ---- scenarios: page settings, views, steps (node side, each step one page.evaluate) ----
const SCENARIOS = {
  // Cases 1, 3, 6 on the leg layer: a free line drawn as a user does, split, delete, undo,
  // redo, an arm layer shown and hidden, mirror off and on.
  edits: {
    settings: PINNED_PAGE_VIEW_SETTINGS,
    views: LEG_VIEWS,
    steps: [
      { name: "s00_loaded", replayable: true, act: async () => ({}) },
      {
        name: "s01_free_line_selected", replayable: false,
        act: async (page) => page.evaluate(() => {
          window.test_set_view(window.test_leg_view);
          window.debug_request_render();
          window.debug_render_now();
          const before = window.tablet_document.strokes.length;
          document.getElementById("line_button").click();
          // In the open, up and left of the legs (no surface under the pen).
          const from = { x: 140, y: 140 };
          window.test_pointer("pointerdown", from, 1);
          for (let i = 1; i <= 12; i++) window.test_pointer("pointermove", { x: from.x + 10 * i, y: from.y + 4 * i }, 1);
          window.test_pointer("pointerup", { x: from.x + 120, y: from.y + 48 }, 0);
          window.debug_render_now();
          const strokes = window.tablet_document.strokes;
          const added = strokes.slice(before).map((s) => ({ id: s.id, layer: s.layer, on_surface: s.on_surface === true }));
          window.test_new_line_id = added.length > 0 ? added[0].id : null;
          return { added, selection: window.debug_selection_text?.() ?? null };
        }),
      },
      { name: "s02_free_line", replayable: true, act: async (page) => page.evaluate(() => { window.test_deselect(); return {}; }) },
      {
        name: "s03_split_free_line", replayable: true,
        act: async (page) => page.evaluate(async () => {
          const camera_module = await import("/src/camera.ts");
          const document_module = await import("/src/document.ts");
          const d = window.tablet_document;
          const id = window.test_new_line_id;
          window.test_set_view(window.test_leg_view);
          window.debug_select_stroke(id, null);
          window.debug_request_render();
          window.debug_render_now();
          const stroke = document_module.stroke_by_id(d, id);
          const p0 = document_module.vertex_position(d, stroke.p0_vertex);
          const p3 = document_module.vertex_position(d, stroke.p3_vertex);
          const canvas = document.querySelector("canvas");
          const middle = camera_module.camera_world_to_screen(window.debug_camera, { x: (p0.x + p3.x) / 2, y: (p0.y + p3.y) / 2, z: (p0.z + p3.z) / 2 }, canvas.clientWidth, canvas.clientHeight);
          const before = d.strokes.length;
          document.getElementById("split_button").click();
          window.test_tap(middle);
          const after = d.strokes.length;
          window.test_deselect();
          return { strokes_before: before, strokes_after: after, tapped: middle };
        }),
      },
      {
        name: "s04_delete_leg_line", replayable: true,
        act: async (page) => page.evaluate(async (view) => {
          const camera_module = await import("/src/camera.ts");
          const document_module = await import("/src/document.ts");
          const d = window.tablet_document;
          const patch_ids = new Set(d.patches.flatMap((p) => p.strokes));
          // The leg line bounding a patch whose middle is nearest the close view's center.
          window.test_set_view(view);
          const canvas = document.querySelector("canvas");
          let target = null;
          let best = Infinity;
          for (const s of d.strokes) {
            if (s.layer !== "leg" || !patch_ids.has(s.id)) continue;
            const p0 = document_module.vertex_position(d, s.p0_vertex);
            const p3 = document_module.vertex_position(d, s.p3_vertex);
            const screen = camera_module.camera_world_to_screen(window.debug_camera, { x: (p0.x + p3.x) / 2, y: (p0.y + p3.y) / 2, z: (p0.z + p3.z) / 2 }, canvas.clientWidth, canvas.clientHeight);
            if (screen === null) continue;
            const distance = Math.hypot(screen.x - 760, screen.y - 520);
            if (distance < best) { best = distance; target = s; }
          }
          window.debug_select_stroke(target.id, null);
          window.debug_render_now();
          const before = d.strokes.length;
          const patches_before = d.patches.length;
          document.getElementById("delete_button").click();
          window.debug_render_now();
          window.test_deleted_id = target.id;
          const result = { deleted: target.id, strokes_before: before, strokes_after: d.strokes.length, patches_before, patches_after: d.patches.length };
          window.test_deselect();
          return result;
        }, LEG_VIEWS[0]),
      },
      { name: "s05_undo", replayable: true, act: async (page) => page.evaluate(() => { window.test_key("z", { ctrl: true }); window.test_deselect(); return { strokes: window.tablet_document.strokes.length }; }) },
      { name: "s06_redo", replayable: true, act: async (page) => page.evaluate(() => { window.test_key("z", { ctrl: true, shift: true }); window.test_deselect(); return { strokes: window.tablet_document.strokes.length }; }) },
      {
        name: "s07_arm_layer_shown", replayable: true, settings_change: { layers_with_eye_on: ["leg", "arm"] },
        act: async (page) => page.evaluate(() => {
          const button = [...document.querySelectorAll(".layer_panel_eye")].find((b) => b.title.startsWith("show or hide the arm layer"));
          button.click();
          window.test_deselect();
          return { clicked: button !== undefined };
        }),
      },
      {
        name: "s08_arm_layer_hidden", replayable: true, settings_change: { layers_with_eye_on: ["leg"] },
        act: async (page) => page.evaluate(() => {
          const button = [...document.querySelectorAll(".layer_panel_eye")].find((b) => b.title.startsWith("show or hide the arm layer"));
          button.click();
          window.test_deselect();
          return {};
        }),
      },
      { name: "s09_mirror_off", replayable: true, settings_change: { mirrored_side_is_shown: false }, act: async (page) => page.evaluate(() => { window.test_key("m"); window.test_deselect(); return {}; }) },
      { name: "s10_mirror_on", replayable: true, settings_change: { mirrored_side_is_shown: true }, act: async (page) => page.evaluate(() => { window.test_key("m"); window.test_deselect(); return {}; }) },
      { name: "s11_undo_all", replayable: true, act: async (page) => page.evaluate(() => { for (let i = 0; i < 6; i++) window.test_key("z", { ctrl: true }); window.test_deselect(); return { strokes: window.tablet_document.strokes.length }; }) },
      { name: "s12_redo_all", replayable: true, act: async (page) => page.evaluate(() => { for (let i = 0; i < 6; i++) window.test_key("z", { ctrl: true, shift: true }); window.test_deselect(); return { strokes: window.tablet_document.strokes.length }; }) },
    ],
  },
  // Case 3: sample-count changes (cubic 49 samples <-> on-surface samples) move sides to new
  // places; the arrays grow past the first build's room, and the waste is cleaned up.
  sizes: {
    settings: PINNED_PAGE_VIEW_SETTINGS,
    views: [LEG_VIEWS[0], LEG_VIEWS[1], LEG_VIEWS[3]],
    steps: [
      { name: "z00_loaded", replayable: true, act: async () => ({}) },
      {
        // As a user does: one line selected, the on surface button, undo, redo, a few times.
        name: "z01_button_undo_redo", replayable: true,
        act: async (page) => page.evaluate(() => {
          const d = window.tablet_document;
          const leg = d.strokes.filter((s) => s.layer === "leg");
          const log = [];
          for (const stroke of leg.slice(0, 6)) {
            window.debug_select_stroke(stroke.id, null);
            window.debug_render_now();
            document.getElementById("on_surface_button").click();
            window.debug_render_now();
            log.push({ id: stroke.id, on: d.strokes.find((s) => s.id === stroke.id).on_surface === true, stats: window.debug_card_ribbon_stats?.() ?? null });
          }
          for (let round = 0; round < 3; round++) {
            for (let i = 0; i < 6; i++) window.test_key("z", { ctrl: true });
            log.push({ undone: round, stats: window.debug_card_ribbon_stats?.() ?? null });
            for (let i = 0; i < 6; i++) window.test_key("z", { ctrl: true, shift: true });
            log.push({ redone: round, stats: window.debug_card_ribbon_stats?.() ?? null });
          }
          window.test_deselect();
          return { log, on_surface_leg: d.strokes.filter((s) => s.layer === "leg" && s.on_surface === true).length };
        }),
      },
      // Many sides at once (the document edited from the console: no history step): growth
      // past the first build's room, then the cleanup.
      ...[["z02_half_on", 0.5, true], ["z03_next_frame", null, null], ["z04_all_on", 1, true], ["z05_next_frame", null, null], ["z06_third_off", 0.33, false], ["z07_all_off", 1, false], ["z08_next_frame", null, null], ["z09_all_on_again", 1, true]].map(([name, share, turn_on]) => ({
        name, replayable: true,
        act: async (page) => page.evaluate((share, turn_on) => {
          const d = window.tablet_document;
          const leg = d.strokes.filter((s) => s.layer === "leg");
          let changed = 0;
          if (share !== null) {
            for (let i = 0; i < Math.round(leg.length * share); i++) {
              const stroke = leg[i];
              if ((stroke.on_surface === true) === turn_on) continue;
              if (turn_on) stroke.on_surface = true;
              else delete stroke.on_surface;
              changed++;
            }
          }
          window.debug_request_render();
          window.debug_render_now();
          const stats = window.debug_card_ribbon_stats?.() ?? null;
          return { changed, stats };
        }, share, turn_on),
      })),
    ],
  },
  // Cases 1 (0 and 1 border) and 2 (more than 2): every layer on, the head in view.
  head_borders: {
    settings: ALL_LAYERS_SETTINGS,
    views: HEAD_VIEWS.map((view) => ({ ...view, ...HEAD_PIVOT })),
    steps: [
      {
        name: "h00_loaded", replayable: true,
        act: async (page) => page.evaluate(async () => {
          const borders = await window.test_border_counts(["skull", "skin", "leg", "arm"], true);
          window.test_set_view({ yaw: 0.5, pitch: 0.2, is_orthographic: false, pivot: { x: 0, y: 0, z: 0.03 }, distance: 0.45 });
          window.debug_request_render();
          window.debug_render_now();
          return { borders, stats: window.debug_card_ribbon_stats?.() ?? null };
        }),
      },
    ],
  },
  // Case 2 follow-up: are the over-2 (JS fallback) sides on screen in the head views? Each
  // fallback stroke's points (between its ends) and their mirror (x negated) are projected in
  // each head view and debug_what_is_drawn_at is asked what is drawn there.
  head_fallback_visible: {
    settings: ALL_LAYERS_SETTINGS,
    views: HEAD_VIEWS.map((view) => ({ ...view, ...HEAD_PIVOT })).slice(0, 1),
    steps: [
      {
        name: "f00_fallback_on_screen", replayable: false,
        act: async (page) => page.evaluate(async (views) => {
          const camera_module = await import("/src/camera.ts");
          const document_module = await import("/src/document.ts");
          const d = window.tablet_document;
          const canvas = document.querySelector("canvas");
          const borders = await window.test_border_counts(["skull", "skin", "leg", "arm"], true);
          const fallback_ids = [79, 102, 246, 274];
          const answers = [];
          for (const view of views) {
            window.test_set_view(view);
            window.debug_request_render();
            window.debug_render_now();
            for (const id of fallback_ids) {
              const stroke = document_module.stroke_by_id(d, id);
              const p0 = document_module.vertex_position(d, stroke.p0_vertex);
              const p3 = document_module.vertex_position(d, stroke.p3_vertex);
              for (const is_mirror of [false, true]) {
                const found = [];
                for (const t of [0.15, 0.3, 0.5, 0.7, 0.85]) {
                  const sign = is_mirror ? -1 : 1;
                  const world = { x: sign * (p0.x + (p3.x - p0.x) * t), y: p0.y + (p3.y - p0.y) * t, z: p0.z + (p3.z - p0.z) * t };
                  const screen = camera_module.camera_world_to_screen(window.debug_camera, world, canvas.clientWidth, canvas.clientHeight);
                  if (screen === null) { found.push({ t, screen: null }); continue; }
                  const in_frame = screen.x >= 0 && screen.y >= 0 && screen.x < canvas.clientWidth && screen.y < canvas.clientHeight;
                  if (!in_frame) { found.push({ t, in_frame }); continue; }
                  const things = window.debug_what_is_drawn_at({ x: Math.round(screen.x), y: Math.round(screen.y) }, 8);
                  const lines = things.filter((thing) => thing.kind === "stroke" || thing.kind === "border_piece");
                  const hit = lines.find((thing) => thing.id === id && thing.is_mirror_copy === is_mirror);
                  // Depth rank of the hit among every listed thing (0 = nearest the camera).
                  const by_depth = [...things].sort((a, b) => a.depth - b.depth);
                  found.push({
                    t, in_frame, listed: hit !== undefined, kind: hit?.kind ?? null,
                    distance_pixels: hit?.distance_pixels ?? null,
                    depth_rank: hit === undefined ? null : by_depth.indexOf(hit), things: things.length,
                    nearest: by_depth[0] === undefined ? null : `${by_depth[0].kind}:${by_depth[0].id}${by_depth[0].is_mirror_copy ? "m" : ""}`,
                  });
                }
                answers.push({ view: view.name, stroke: `${id}${is_mirror ? "m" : ""}`, layer: stroke.layer, found });
              }
            }
          }
          return { over_2_sample: borders.over_2_sample, answers };
        }, HEAD_VIEWS.map((view) => ({ ...view, ...HEAD_PIVOT }))),
      },
    ],
  },
  // Case 5: eyeball-bone lines next to card lines (env PROFILE_DOCUMENT=head-corrected copy).
  eyeball: {
    settings: { ...PINNED_PAGE_VIEW_SETTINGS, active_layer: "skin", layers_with_eye_on: ["skull", "skin"], eyeball_visible: true },
    view_state: "empty",
    views: null, // set in the first step from the eyeball lines
    steps: [
      {
        name: "e00_loaded", replayable: true,
        act: async (page) => page.evaluate(async () => {
          const document_module = await import("/src/document.ts");
          const d = window.tablet_document;
          const on_eyeball = d.strokes.filter((s) => document_module.stroke_handle_bone_id?.(s, d) === "eyeball"
            || [s.p0_vertex, s.p3_vertex].every((v) => document_module.vertex_by_id(d, v).bone_id === "eyeball"));
          const points = on_eyeball.flatMap((s) => [s.p0_vertex, s.p3_vertex]).map((v) => document_module.vertex_position(d, v));
          const center = { x: 0, y: 0, z: 0 };
          for (const p of points) { center.x += p.x / points.length; center.y += p.y / points.length; center.z += p.z / points.length; }
          const borders = await window.test_border_counts(["skull", "skin"], true);
          return { eyeball_strokes: on_eyeball.map((s) => s.id), center, borders };
        }),
      },
    ],
  },
  // Case 7: debug_what_is_drawn_at on a grid of points, leg view and head view.
  what_is_drawn: {
    settings: ALL_LAYERS_SETTINGS,
    views: LEG_VIEWS.slice(0, 1),
    steps: [
      {
        name: "w00_points", replayable: false,
        act: async (page) => page.evaluate(() => {
          const canvas = document.querySelector("canvas");
          const answers = [];
          for (const view of [{ ...window.test_leg_view, kind: "leg" }, { yaw: 0.5, pitch: 0.2, is_orthographic: false, pivot: { x: 0, y: 0, z: 0.03 }, distance: 0.45, kind: "head" }]) {
            window.test_set_view(view);
            for (let gx = 1; gx <= 6; gx++) {
              for (let gy = 1; gy <= 4; gy++) {
                const screen = { x: Math.round(canvas.clientWidth * gx / 7), y: Math.round(canvas.clientHeight * gy / 5) };
                const things = window.debug_what_is_drawn_at(screen, 6);
                answers.push({ view: view.kind, screen, things });
              }
            }
          }
          return { answers };
        }),
      },
    ],
  },
};

// ---- the run ----
async function open_page(browser, document_body, page_settings, view_state) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET") {
      request.abort();
      return;
    }
    if (url.pathname === "/api/documents/skull-zanatomy") {
      request.respond({ status: 200, headers: { "Content-Type": "application/json", "X-Revision": FROZEN_REVISION }, body: document_body });
      return;
    }
    if (url.pathname === "/api/documents") {
      request.respond({ status: 200, contentType: "application/json", body: JSON.stringify([{ name: "skull-zanatomy", mtime_ms: 0, revision: FROZEN_REVISION }]) });
      return;
    }
    if (url.pathname === "/api/page-view-settings/autodraw_skull_draw") {
      request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(page_settings) });
      return;
    }
    if (url.pathname === "/api/view-state/skull-draw") {
      request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(view_state) });
      return;
    }
    request.continue();
  });
  page.on("console", (message) => {
    const text = message.text();
    // The aborted saves (every non-GET request) are expected.
    if (text.includes("Failed to load resource") || text.includes("Failed to fetch")) return;
    if (message.type() === "error") console.log("page error:", text);
  });
  page.on("pageerror", (error) => console.log("page exception:", error.message));
  // Delete asks before it takes a patch along: yes, as the user would to go on.
  page.on("dialog", (dialog) => {
    console.log("dialog accepted:", dialog.message());
    dialog.accept();
  });
  await page.goto(`http://localhost:${port}/draw/?page=skull-draw`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_hot_item === "function", { timeout: 180000 });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await page.evaluate(install_helpers);
  await page.evaluate((view) => { window.test_leg_view = view; }, LEG_VIEWS[0]);
  await page.evaluate(() => window.test_deselect());
  // A document with an animation loop (head-corrected's idle_blink) plays it from load, so
  // the eye pose depends on the time of the shot. Stop it (the button puts the head at rest),
  // so two runs, or two builds, shoot the same pose.
  const stopped_animation = await page.evaluate(async () => {
    const button = document.getElementById("animation_play_button");
    if (button === null || button.hidden || button.textContent !== "stop") return false;
    button.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  });
  if (stopped_animation) console.log("animation loop stopped (head at rest)");
  return page;
}

const pictures = [];
const pictures_js = [];
const step_results = {};
let canvas_size = null;
async function shoot(page, step, views) {
  for (const view of views) {
    const out = await page.evaluate((view) => window.test_shoot(view), view);
    const name = `${step}.${view.name}`;
    fs.writeFileSync(pixel_path(label, name), Buffer.from(out.card, "base64"));
    if (out.no_lines !== null) fs.writeFileSync(pixel_path(label, `${name}.no_lines`), Buffer.from(out.no_lines, "base64"));
    fs.writeFileSync(pixel_path(`${label}_js`, name), Buffer.from(out.js, "base64"));
    // The JS picture compared as b needs b's no-lines picture: the same frame's.
    if (out.no_lines !== null) fs.writeFileSync(pixel_path(`${label}_js`, `${name}.no_lines`), Buffer.from(out.no_lines, "base64"));
    pictures.push(name);
    pictures_js.push(name);
    (step_results[step].stats_by_view ??= {})[view.name] = out.stats;
  }
  canvas_size ??= await page.evaluate(() => ({ width: document.querySelector("canvas").width, height: document.querySelector("canvas").height }));
}

function write_results() {
  const empty = { hover_steps: [], camera_steps: [], drag_steps: [], history_steps: [] };
  fs.writeFileSync(path.join(tmp_directory, `picture_check.${label}.json`), JSON.stringify({ label, scenario: scenario_name, pictures, canvas_size, ...empty, steps: step_results }, null, 1));
  fs.writeFileSync(path.join(tmp_directory, `picture_check.${label}_js.json`), JSON.stringify({ label: `${label}_js`, pictures: pictures_js, canvas_size, ...empty }, null, 1));
}

const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true, protocolTimeout: 0,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,800"],
});
try {
  if (scenario_name.startsWith("replay:")) {
    const docs_label = scenario_name.slice("replay:".length);
    const prefix = `card_paths_doc.${docs_label}.`;
    const files = fs.readdirSync(tmp_directory).filter((file) => file.startsWith(prefix) && file.endsWith(".json")).sort();
    for (const file of files) {
      const step = file.slice(prefix.length, -".json".length);
      const saved = JSON.parse(fs.readFileSync(path.join(tmp_directory, file), "utf8"));
      const page = await open_page(browser, saved.document_json, saved.page_settings, saved.view_state);
      step_results[step] = { file };
      await shoot(page, step, saved.views);
      step_results[step].strokes = await page.evaluate(() => window.tablet_document.strokes.length);
      console.log(`${step}: shot, strokes ${step_results[step].strokes}, stats ${JSON.stringify(step_results[step].stats_by_view?.[saved.views[0].name])}`);
      await page.close();
    }
  } else {
    const scenario = SCENARIOS[scenario_name];
    const document_body = fs.readFileSync(profile_document_path(tmp_directory));
    const view_state = scenario.view_state === "empty" ? {} : PINNED_VIEW_STATE;
    let page_settings = { ...scenario.settings };
    const page = await open_page(browser, document_body, page_settings, view_state);
    let views = scenario.views;
    for (const step of scenario.steps) {
      const started = Date.now();
      const result = await step.act(page);
      if (views === null) {
        // The eyeball scenario: views around the eyeball lines' middle.
        const pivot = result.center;
        views = [
          { name: "persp", yaw: 0.35, pitch: 0.1, pivot, distance: 0.12, is_orthographic: false },
          { name: "ortho", yaw: 0.35, pitch: 0.1, pivot, distance: 0.12, is_orthographic: true },
          { name: "persp_far", yaw: 0.2, pitch: 0.0, pivot, distance: 0.3, is_orthographic: false },
        ];
      }
      if (step.settings_change !== undefined) page_settings = { ...page_settings, ...step.settings_change };
      step_results[step.name] = { result };
      await shoot(page, step.name, views);
      if (step.replayable) {
        const document_json = await page.evaluate(async () => {
          const persistence = await import("/src/persistence.ts");
          return persistence.serialize_document_state(window.tablet_document, window.debug_camera);
        });
        fs.writeFileSync(doc_path(label, step.name), JSON.stringify({ step: step.name, page_settings, view_state, views, document_json }));
      }
      const stats = step_results[step.name].stats_by_view?.[views[0].name];
      console.log(`${step.name} (${Date.now() - started} ms): ${JSON.stringify(result).slice(0, 600)} | stats ${JSON.stringify(stats)}`);
    }
  }
  write_results();
  console.log(`${label}: ${pictures.length} pictures`);
} finally {
  await browser.close();
}
