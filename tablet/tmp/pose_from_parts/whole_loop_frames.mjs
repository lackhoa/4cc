// Which frames of two rounds of the dribble differ from the usual build, and by how much: the usual build again (control), then from parts. Usage: node whole_loop_frames.mjs
import { open_page } from "./shared_page.mjs";
const { browser, page } = await open_page(1300, 900);
try {
  for (const mode of ["usual", "usual again", "parts", "parts again"]) {
    console.log(mode, await page.evaluate((mode) => {
      const canvas = document.getElementById("canvas"), gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl"), px = new Uint8Array(canvas.width * canvas.height * 4);
      window.debug_pose_from_parts(mode.startsWith("parts")); window.debug_posed_copies().clear(); const c = window.debug_camera; Object.assign(c, { yaw: 0.35, pitch: 0.05, distance: 1.6 }); c.pivot = { x: -0.1, y: -0.3, z: 0 }; window.debug_request_render(); window.debug_render_now();
      const out = []; if (mode === "usual") window.__kept = [];
      for (let f = 0; f < 2 * __frames; f++) {
        __show({ ...__pose_at(f % __frames), moved_shape_mix: [0, 0.4, 1][f % 3] }); gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
        if (mode === "usual") { window.__kept.push(px.slice()); continue; }
        const usual = window.__kept[f]; let count = 0, largest = 0, x0 = 1e9, x1 = 0, y0 = 1e9, y1 = 0;
        for (let i = 0; i < px.length; i += 4) { const d = Math.max(Math.abs(px[i] - usual[i]), Math.abs(px[i + 1] - usual[i + 1]), Math.abs(px[i + 2] - usual[i + 2])); if (d === 0) continue; count++; largest = Math.max(largest, d); const x = (i / 4) % canvas.width, y = canvas.height - 1 - Math.floor(i / 4 / canvas.width); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        if (count > 0) out.push(`frame ${f}: ${count} px, largest step ${largest}, x ${x0}-${x1} y ${y0}-${y1}`);
      }
      return out.length === 0 ? "no picture differs" : `${out.length} differ\n  ${out.join("\n  ")}`;
    }, mode));
  }
} finally { await browser.close(); }
