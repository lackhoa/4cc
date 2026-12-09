// plan-tablet-leg-layer-fast-again step 7e (2026-12-09): the one place the bone name panel
// (master) and the card-widened lines (step 7a) meet. A whole bone selected with the panel's
// "select the whole bone" button (45 femur lines), then the same frame drawn by the card and
// by the JavaScript path (debug_what_is_drawn_at's frame), compared pixel by pixel.
// Read only: the frozen document, pinned view, every non-GET request aborted.
// Usage: node tmp/whole_bone_selected_card_vs_js.mjs [port]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
import { PINNED_PAGE_VIEW_SETTINGS, PINNED_VIEW_STATE, profile_document_path } from "./profile_skull_pinned_view.mjs";

const tmp_directory = path.dirname(fileURLToPath(import.meta.url));
const port = process.argv[2] ?? "5174";
const frozen_document = fs.readFileSync(profile_document_path(tmp_directory));
const VIEWS = { front: { yaw: 0, pitch: 0 }, profile: { yaw: Math.PI / 2, pitch: 0 }, three_quarter_above: { yaw: 0.7, pitch: 0.5 } };

const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true, protocolTimeout: 0,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,800"],
});
let failures = 0;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET") return request.abort();
    if (url.pathname === "/api/documents/skull-zanatomy") return request.respond({ status: 200, headers: { "Content-Type": "application/json", "X-Revision": "frozen" }, body: frozen_document });
    if (url.pathname === "/api/documents") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify([{ name: "skull-zanatomy", mtime_ms: 0, revision: "frozen" }]) });
    if (url.pathname === "/api/page-view-settings/autodraw_skull_draw") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(PINNED_PAGE_VIEW_SETTINGS) });
    if (url.pathname === "/api/view-state/skull-draw") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(PINNED_VIEW_STATE) });
    request.continue();
  });
  await page.goto(`http://localhost:${port}/draw/?page=skull-draw`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_hot_item === "function", { timeout: 30000 });
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const selection = await page.evaluate(() => {
    const femur_ids = window.tablet_document.strokes.filter((stroke) => stroke.converted_from_reference_bone === "Femur.l").map((stroke) => stroke.id);
    window.debug_select_stroke(femur_ids[0], null);
    window.debug_request_render();
    window.debug_render_now();
    const button = [...document.querySelectorAll("#bone_name_panel button")].find((candidate) => candidate.textContent === "select the whole bone");
    if (button === undefined) return { error: "no 'select the whole bone' button", panel: window.debug_bone_name_panel_text?.() ?? null };
    button.click();
    window.debug_render_now();
    return { femur_lines: femur_ids.length, selected: window.debug_selected_stroke_ids().length, panel: window.debug_bone_name_panel_text?.() ?? null };
  });
  console.log("selection", JSON.stringify(selection));
  if (selection.error !== undefined || selection.selected !== selection.femur_lines || selection.selected < 2) failures++;

  for (const [name, view] of Object.entries(VIEWS)) {
    const result = await page.evaluate((view) => {
      const read = () => {
        const canvas = document.querySelector("canvas");
        const gl = canvas.getContext("webgl");
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      };
      window.debug_camera.yaw = view.yaw;
      window.debug_camera.pitch = view.pitch;
      window.debug_set_hover_screen(null);
      window.debug_request_render();
      window.debug_render_now();
      const card = read();
      const stats = window.debug_card_ribbon_stats();
      window.debug_what_is_drawn_at({ x: -10000, y: -10000 }, 1);
      const js = read();
      let over_2 = 0, largest = 0, not_background = 0;
      for (let i = 0; i < card.length; i += 4) {
        const difference = Math.max(Math.abs(card[i] - js[i]), Math.abs(card[i + 1] - js[i + 1]), Math.abs(card[i + 2] - js[i + 2]));
        if (difference > 2) over_2++;
        if (difference > largest) largest = difference;
        if (card[i] !== card[0] || card[i + 1] !== card[1] || card[i + 2] !== card[2]) not_background++;
      }
      return { over_2, largest, not_background, selected: window.debug_selected_stroke_ids().length, stats };
    }, view);
    // The limits of check_skull_picture's --compare-moved-ribbons (plan Q6 B).
    const ok = result.over_2 <= 60 && result.largest <= 40 && result.not_background > 10000;
    if (!ok) failures++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}`, JSON.stringify(result));
  }
} finally {
  await browser.close();
}
console.log(failures === 0 ? "WHOLE BONE CARD VS JS: PASS" : `WHOLE BONE CARD VS JS: ${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
