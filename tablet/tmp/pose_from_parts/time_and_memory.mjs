// Time (first showing) and memory of a pose built the usual way and put together from parts. Usage: node time_and_memory.mjs time|memory
import { open_page } from "./shared_page.mjs";
const { browser, page } = await open_page(1600, 1000);
try {
  const pb = await page.evaluate(() => { const b = document.getElementById("picture_button"); if (!b.classList.contains("armed")) b.click(); window.debug_request_render(); window.debug_render_now(); return __pairs.map((p) => p.frame); });
  console.log("pairs whose head and arm were built before, by frame", pb.join(" "));
  if (process.argv[2] === "time") {
    console.log(JSON.stringify(await page.evaluate(() => {
      const copies = window.debug_posed_copies(), ms = { usual: [], parts: [] }, by_part = { usual: {}, parts: {} }, cached = [];
      const gl = document.getElementById("canvas").getContext("webgl2") ?? document.getElementById("canvas").getContext("webgl"); const px = new Uint8Array(4);
      const finish = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const pairs = __pairs.slice(0, 3);
      for (let round = -2; round < 7; round++) for (const { target, head_source, arm_source } of pairs) for (const mode of round % 2 ? ["usual", "parts"] : ["parts", "usual"]) {
        window.debug_pose_from_parts(false); copies.clear(); __show(arm_source); __show(head_source); finish();
        window.debug_pose_from_parts(mode === "parts"); window.gc?.(); window.debug_reset_frame_timings();
        const t = performance.now(); __show(target); finish(); const took = performance.now() - t;
        if (round < 0) continue; ms[mode].push(took); const by = window.debug_frame_timings().milliseconds_by_part; for (const k in by) (by_part[mode][k] ??= []).push(by[k]);
        if (mode === "usual") { __show(head_source); finish(); const u = performance.now(); __show(target); finish(); cached.push(performance.now() - u); }
      }
      const median = (v) => { const s = [...v].sort((a, b) => a - b); return Math.round(s[s.length >> 1] * 10) / 10; }; const range = (v) => [Math.round(Math.min(...v)), median(v), Math.round(Math.max(...v)), `n ${v.length}`];
      const list = (m) => Object.entries(by_part[m]).map(([k, v]) => [k, median(v)]).filter((x) => x[1] >= 3).sort((a, b) => b[1] - a[1]).map((x) => x.join(" ")).join(", ");
      return { min_median_max: { usual: range(ms.usual), parts: range(ms.parts), from_cache: range(cached) }, usual_parts: list("usual"), parts_parts: list("parts") };
    }), null, 1));
  } else {
    const cdp = await page.createCDPSession();
    const used = async () => { for (let i = 0; i < 3; i++) { await cdp.send("HeapProfiler.collectGarbage"); await new Promise((r) => setTimeout(r, 200)); } const m = await cdp.send("Runtime.getHeapUsage"); return [m.usedSize / 1e6, m.backingStorageSize / 1e6]; };
    await page.evaluate(() => { for (let k = 0; k < 2; k++) for (const p of __pairs) { __show(p.arm_source); __show(p.head_source); __show(p.target); } });
    for (let round = 0; round < 3; round++) for (const mode of ["usual", "parts"]) {
      // The pose before it is shown again last, so what follows the drawn pose is the same before and after.
      const n = await page.evaluate((round) => { window.debug_pose_from_parts(false); window.debug_posed_copies().clear(); const p = __pairs[round]; __show(p.arm_source); __show(p.head_source); __show(p.arm_source); __show(p.head_source); return window.debug_posed_copies().size; }, round);
      const before = await used();
      const m = await page.evaluate((round, parts) => { window.debug_pose_from_parts(parts); const p = __pairs[round]; __show(p.target); __show(p.head_source); __show(p.target); __show(p.head_source); return window.debug_posed_copies().size; }, round, mode === "parts");
      const after = await used();
      console.log(`pair ${round} ${mode}: heap +${(after[0] - before[0]).toFixed(1)} MB, buffers +${(after[1] - before[1]).toFixed(1)} MB, copies ${n} -> ${m}`);
    }
  }
} finally { await browser.close(); }
