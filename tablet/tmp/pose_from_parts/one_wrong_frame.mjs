// Frames 7 and 29 as usual and from parts, side by side. Usage: node one_wrong_frame.mjs <out.png>
import { open_page } from "./shared_page.mjs"; import fs from "node:fs";
const { browser, page } = await open_page(1300, 900);
try {
  const r = await page.evaluate(() => {
    const canvas = document.getElementById("canvas"), out = document.createElement("canvas"); out.width = 1600; out.height = 640; const g = out.getContext("2d"); const info = [];
    ["usual", "parts"].forEach((mode, m) => {
      window.debug_pose_from_parts(mode === "parts"); window.debug_posed_copies().clear(); const c = window.debug_camera; Object.assign(c, { yaw: 0.35, pitch: 0.05, distance: 1.6 }); c.pivot = { x: -0.1, y: -0.3, z: 0 }; window.debug_request_render(); window.debug_render_now();
      for (let f = 0; f < 30; f++) {
        const p = { ...__pose_at(f % __frames), moved_shape_mix: [0, 0.4, 1][f % 3] }; const keys = new Set(window.debug_posed_copies().keys()); __show(p);
        const added = [...window.debug_posed_copies().keys()].filter((k) => !keys.has(k)); if (mode === "parts") info.push(`${f}: ${added.length ? "new " + added.join(" + ") : "kept"} ball ${p.ball_is_held} ${(+p.ball_height_above_floor).toFixed(3)}`);
        if (f === 7 || f === 29) g.drawImage(canvas, 420, 600, 400, 300, (f === 7 ? 0 : 800) + m * 400, 0, 400, 300);
      }
    });
    return { url: out.toDataURL(), info };
  });
  fs.writeFileSync(process.argv[2], Buffer.from(r.url.split(",")[1], "base64")); console.log(r.info.join("\n"));
} finally { await browser.close(); }
