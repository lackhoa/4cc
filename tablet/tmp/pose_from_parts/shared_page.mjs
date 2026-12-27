// Opens character-1 with the dribble, the display loop held, saves refused, and puts helpers on window for the scripts here.
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
export async function open_page(width, height) {
  const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, protocolTimeout: 0, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--js-flags=--expose-gc"] });
  const page = await browser.newPage(); await page.setViewport({ width, height });
  await page.setRequestInterception(true); page.on("request", (r) => (r.method() === "GET" ? r.continue() : r.abort()));
  page.on("pageerror", (e) => console.log("PAGE ERROR", String(e.stack ?? e).slice(0, 600)));
  await page.evaluateOnNewDocument(() => { const real = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => (window.__hold ? 0 : real(f)); });
  await page.goto("http://localhost:5198/draw/?document=character-1");
  await page.waitForFunction(() => window.debug_frame_timings?.().frame_count > 3, { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 3500)); // the reference meshes
  await page.evaluate(async () => {
    window.__hold = true; await new Promise((r) => setTimeout(r, 200));
    const d = window.debug_document(); const a = d.animations.find((x) => x.name === "dribble");
    const value = (track, f) => { let v = 0; for (const k of track.keys) if (k.frame <= f) v = k.value; return v; };
    const rest = { blink_weight: 0, eye_yaw_turns: 0, eye_pitch_turns: 0, moved_shape_mix: 0, head_yaw_turns: 0, head_nod_turns: 0, head_roll_turns: 0, arm_elbow_turns: 0, arm_forearm_twist_turns: 0, arm_wrist_turns: 0, ball_is_held: 0, ball_height_above_floor: 0 };
    window.__pose_at = (f) => { const p = { ...rest }; for (const t of a.tracks) p[t.pose_value] = value(t, f); return p; };
    window.__frames = a.frame_count;
    window.__head = (p) => [p.head_yaw_turns, p.head_nod_turns, p.head_roll_turns].join(); window.__arm = (p) => [p.arm_elbow_turns, p.arm_forearm_twist_turns, p.arm_wrist_turns].join();
    window.__key = (p) => `${__head(p)},${__arm(p)}`; window.__arm_only_key = (p) => `0,0,0,${__arm(p)}`;
    window.__show = (p) => { window.debug_show_pose(p); window.debug_render_now(); };
    // Pairs whose head and arm came before in other pairs: { target, head_source (H, A1), arm_source (H2, A) }.
    const seen = []; window.__pairs = [];
    for (let f = 0; f < a.frame_count; f++) {
      const p = __pose_at(f); if (seen.some((s) => __key(s) === __key(p))) continue;
      const head_source = seen.find((s) => __head(s) === __head(p)); const arm_source = seen.find((s) => __arm(s) === __arm(p));
      if (head_source && arm_source && __head(p) !== "0,0,0") window.__pairs.push({ frame: f, target: p, head_source, arm_source });
      seen.push(p);
    }
  });
  return { browser, page };
}
