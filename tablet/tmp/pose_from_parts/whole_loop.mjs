// Two rounds of the whole dribble, all repeated pairs put together from parts against all built as usual (parts of parts included): pixels, time and memory. Usage: node whole_loop.mjs
import { open_page } from "./shared_page.mjs";
const { browser, page } = await open_page(1300, 900);
try {
  const cdp = await page.createCDPSession(); const kept = {};
  for (const mode of ["usual", "parts"]) {
    const r = await page.evaluate((mode) => {
      const canvas = document.getElementById("canvas"), gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl"), px = new Uint8Array(canvas.width * canvas.height * 4), w = new Uint32Array(px.buffer);
      window.debug_pose_from_parts(mode === "parts"); window.debug_posed_copies().clear(); const c = window.debug_camera; Object.assign(c, { yaw: 0.35, pitch: 0.05, distance: 1.6 }); c.pivot = { x: -0.1, y: -0.3, z: 0 }; window.debug_request_render(); window.debug_render_now();
      const hashes = []; let first_round_ms = 0;
      for (let f = 0; f < 2 * __frames; f++) { const t = performance.now(); __show({ ...__pose_at(f % __frames), moved_shape_mix: [0, 0.4, 1][f % 3] }); gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px); if (f < __frames) first_round_ms += performance.now() - t; let h = 7; for (const x of w) h = Math.imul(h ^ x, 16777619); hashes.push(h); }
      return { hashes, first_round_ms: Math.round(first_round_ms), copies: window.debug_posed_copies().size };
    }, mode);
    for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage"); const m = await cdp.send("Runtime.getHeapUsage"); kept[mode] = r.hashes;
    console.log(mode, "first round", r.first_round_ms, "ms,", r.copies, "copies, heap", Math.round(m.usedSize / 1e6), "MB, buffers", Math.round(m.backingStorageSize / 1e6), "MB");
  }
  const differ = (a, b) => kept[a].filter((h, i) => h !== kept[b][i]).length;
  console.log(`${kept.usual.length} pictures, ${new Set(kept.usual).size} distinct; different: parts ${differ("usual", "parts")}`);
} finally { await browser.close(); }
