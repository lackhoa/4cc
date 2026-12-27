// Loops of a drawing in two builds, pixel for pixel: before edits, after a nudge on head, arm and trunk, after an undo.
// Saves refused. Usage: node edited_and_tied.mjs <document> <picture|edit> <usual port> <port>
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
const [name, view, ...ports] = process.argv.slice(2);
async function hashes(port) {
  const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, protocolTimeout: 0, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu"] });
  try {
    const page = await browser.newPage(); await page.setViewport({ width: 1300, height: 900 }); page.on("pageerror", (e) => console.log(port, "PAGE ERROR", String(e.stack ?? e).slice(0, 500)));
    await page.setRequestInterception(true); page.on("request", async (r) => {
      if (r.method() !== "GET") return r.abort(); const u = new URL(r.url()); if (!u.pathname.startsWith("/api/")) return r.continue();
      const same = await fetch(`http://localhost:${ports[0]}${u.pathname}${u.search}`);
      r.respond({ status: same.status, headers: { "Content-Type": same.headers.get("content-type") ?? "application/json", "X-Revision": same.headers.get("x-revision") ?? "" }, body: Buffer.from(await same.arrayBuffer()) });
    });
    await page.goto(`http://localhost:${port}/draw/?document=${name}`); await page.waitForFunction(() => window.debug_frame_timings?.().frame_count > 3, { timeout: 60000 }); await new Promise((r) => setTimeout(r, 2500));
    return await page.evaluate(async (view) => {
      const pb = document.getElementById("picture_button"), canvas = document.getElementById("canvas"), gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      window.requestAnimationFrame = () => 0; const c = window.debug_camera; const pixels = new Uint8Array(canvas.width * canvas.height * 4), words = new Uint32Array(pixels.buffer), out = {}, log = [];
      const hash = () => { gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels); let h = 2166136261; for (let i = 0; i < words.length; i++) h = Math.imul(h ^ words[i], 16777619); return h >>> 0; };
      const p = window.debug_animation_playback(), d = window.debug_document();
      const longest = Math.max(...d.animations.map((a) => a.frame_count / (a.frames_per_second ?? 12)));
      const loops = (label) => { p.animation_play_is_on = true; p.loop_is_paused_for_edit = false; p.resume_at_ms = null; p.loop_started_at_ms = 0; let k = 0; const t0 = performance.now(); for (let t = 0; t < Math.min(6, 2 * longest); t += 1 / 12) { window.debug_apply_animation_frame_at_time(t * 1000); const near = k++ % 2; Object.assign(c, near ? { yaw: 0.5 + 0.4 * Math.sin(t), pitch: 0.05, distance: 0.62 } : { yaw: 0.35 + 0.3 * Math.sin(t), pitch: 0.05, distance: 2.2 }); c.pivot = near ? { x: 0.01, y: -0.03, z: 0 } : { x: -0.1, y: -0.45, z: 0 }; window.debug_request_camera_render(); window.debug_render_now(); out[`${label} ${t.toFixed(2)}`] = hash(); } log.push(`${label}: ${window.debug_posed_copy_keys().length} copies`); };
      if (pb.classList.contains("armed") !== (view === "picture")) pb.click(); for (const b of document.querySelectorAll("button")) if (b.textContent.trim() === "low-res" && b.classList.contains("armed")) b.click(); /* low-res is drawn beside the canvas */ window.debug_request_render(); window.debug_render_now(); loops("before");
      const escape = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      const nudge = (layer) => { for (const s of window.debug_document().strokes) { if (s.layer !== layer) continue; window.debug_select_stroke(s.id, "p1"); const was = JSON.stringify([s.d0, s.d3]); window.debug_nudge_selected_handle(0, 1, 0, true, false); if (JSON.stringify([s.d0, s.d3]) !== was) { escape(); return s.id; } } escape(); return null; };
      for (const layer of ["skin", "arm"]) { log.push(`nudged ${layer} line ${nudge(layer)}`); window.debug_render_now(); loops(`after ${layer}`); }
      document.getElementById("undo_button").click(); window.debug_request_render(); window.debug_render_now(); loops("after undo");
      return { out, log };
    }, view);
  } finally { await browser.close(); }
}
const [a, b] = await Promise.all(ports.map(hashes)); console.log(name, view, "\n ", a.log.join("; "), "\n ", b.log.join("; "));
const keys = Object.keys(a.out), bad = keys.filter((k) => a.out[k] !== b.out[k]);
const seen = (x, y) => keys.filter((k) => k.startsWith(`${x} `) && a.out[k] !== a.out[k.replace(x, y)]).length;
console.log(`  ${keys.length} pictures, ${new Set(Object.values(a.out)).size} distinct, ${bad.length} DIFFERENT`, bad.slice(0, 6), `| edits seen: skin ${seen("after skin", "before")}, arm ${seen("after arm", "after skin")}, undo ${seen("after undo", "after arm")}, undo against skin ${seen("after undo", "after skin")}`);
if (new Set(Object.values(a.out)).size < 20) { console.log("  the pictures do not change: this shows nothing"); process.exit(1); }
process.exit(bad.length === 0 && Object.keys(b.out).length === keys.length ? 0 : 1);
