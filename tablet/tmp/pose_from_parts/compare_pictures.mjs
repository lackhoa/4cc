// Is a pose put together from parts drawn as the usual one? Pixel by pixel; and the pose its head came from, drawn again in between.
// Usage: node compare_pictures.mjs <picture|edit> <first pair> <pair after the last>
import { open_page } from "./shared_page.mjs"; import fs from "node:fs"; import path from "node:path"; import url from "node:url";
const [view, from, to] = [process.argv[2], +process.argv[3], +process.argv[4]]; const here = path.dirname(url.fileURLToPath(import.meta.url));
const { browser, page } = await open_page(1300, 900);
try {
  for (let i = from; i < to; i++) {
    const r = await page.evaluate(async (view, i) => {
      if (i >= __pairs.length) return { none: __pairs.length };
      const pb = document.getElementById("picture_button"); if (pb.classList.contains("armed") !== (view === "picture")) pb.click();
      for (const b of document.querySelectorAll("button")) if (b.textContent.trim() === "low-res" && b.classList.contains("armed")) b.click(); // every canvas pixel counts
      window.debug_request_render(); window.debug_render_now();
      const canvas = document.getElementById("canvas"), gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl"), c = window.debug_camera;
      const cameras = { face: [0.5, 0.05, 0.62, { x: 0.01, y: -0.03, z: 0 }], body: [0.35, 0.05, 2.4, { x: -0.1, y: -0.45, z: 0 }] };
      const { target, head_source, arm_source, frame } = __pairs[i]; const copies = window.debug_posed_copies();
      const states = []; for (const moved_shape_mix of [0, 1]) for (const blink_weight of [0, 0.5, 1]) states.push({ blink_weight, moved_shape_mix });
      const run = (parts, wrong, freeze, on_picture) => {
        window.debug_pose_from_parts(false); copies.clear();
        __show({ ...arm_source, ...states[0] }); __show({ ...head_source, ...states[1] }); // the head's copy was last drawn half closed
        window.debug_pose_from_parts(parts, wrong);
        const shoot = (label) => { for (const name in cameras) { const [yaw, pitch, distance, pivot] = cameras[name]; Object.assign(c, { yaw, pitch, distance }); c.pivot = { ...pivot }; window.debug_request_camera_render(); window.debug_render_now(); const px = new Uint8Array(canvas.width * canvas.height * 4); gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px); on_picture(`${label} ${name}`, px); } };
        states.forEach((s, k) => {
          __show({ ...target, ...s });
          if (k === 0 && freeze) for (const x of copies.get(__key(target)).strokes) { Object.freeze(x); Object.freeze(x.d0); Object.freeze(x.d3); }
          shoot(`target blink ${s.blink_weight} bang ${s.moved_shape_mix}`);
          const other = states[(k + 2) % 6]; __show({ ...head_source, ...other }); shoot(`head source blink ${other.blink_weight} bang ${other.moved_shape_mix}`);
        });
        __show({ ...target, ...states[0] }); shoot("target at rest again"); __show({ ...arm_source, ...states[4] }); shoot("arm source again");
        return copies.get(__key(target));
      };
      const usual = {}; const kept = run(false, null, false, (l, px) => { usual[l] = px; });
      const compare = (parts, wrong, freeze) => { let pictures = 0; const bad = []; const copy = run(parts, wrong, freeze, (l, px) => { pictures++; const a = new Uint32Array(px.buffer), b = new Uint32Array(usual[l].buffer); let n = 0; for (let q = 0; q < a.length; q++) if (a[q] !== b[q]) n++; if (n) bad.push(`${l}: ${n} px`); }); return { pictures, bad, copy }; };
      const again = compare(false, null, false); const parts = compare(true, null, true);
      let largest = 0; let own = 0; const sources = new Set([...copies.get(__key(head_source)).strokes, ...copies.get(__arm_only_key(target)).strokes]);
      const far = (a, b) => { largest = Math.max(largest, Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z)); };
      parts.copy.vertices.forEach((v, k) => far(v.position, kept.vertices[k].position)); parts.copy.strokes.forEach((s, k) => { far(s.d0, kept.strokes[k].d0); far(s.d3, kept.strokes[k].d3); if (!sources.has(s)) own++; });
      const pinned = new Set(parts.copy.patches.flatMap((p) => p.strokes.map((id) => `s${id}`)).concat(parts.copy.vertex_pins.flatMap((p) => [`s${p.host_stroke}`, `v${p.vertex}`]))); const line = parts.copy.strokes.filter((s) => (s.layer === "skin" || s.layer === "hair") && s.on_surface !== true && !pinned.has(`s${s.id}`) && !pinned.has(`v${s.p0_vertex}`) && !pinned.has(`v${s.p3_vertex}`)).find((s) => { const k = parts.copy.strokes.indexOf(s); return Math.abs(s.d0.x - copies.get(__arm_only_key(target)).strokes[k].d0.x) > 0.002; });
      let wrong; try { wrong = compare(true, line.id, false); } catch (e) { wrong = { bad: [String(e)] }; }
      const colors = new Set(new Uint32Array(usual["target blink 0 bang 0 body"].buffer)).size;
      const distinct = new Set(Object.values(usual).map((px) => { let h = 7; for (const w of new Uint32Array(px.buffer)) h = Math.imul(h ^ w, 16777619); return h; })).size;
      __show({ ...target, ...states[0] });
      return { frame, canvas: `${canvas.width} x ${canvas.height}`, pictures: parts.pictures, distinct, colors, usual_twice: again.bad, parts: parts.bad, wrong_line: line.id, wrong: `${wrong.bad.length} differ: ${wrong.bad.filter((l) => l.startsWith("target")).length} of the target, ${wrong.bad.filter((l) => l.startsWith("head")).length} of the head source, ${wrong.bad.filter((l) => l.startsWith("arm")).length} of the arm source, e.g. ${wrong.bad[0]}`, largest_number_difference: largest, own_strokes: own };
    }, view, i);
    if (r.none !== undefined) { console.log("pairs in all", r.none); break; }
    console.log(view, "pair", i, JSON.stringify(r));
    if (i === from) fs.writeFileSync(path.join(here, `${view}.png`), await page.screenshot());
  }
} finally { await browser.close(); }
