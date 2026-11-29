// The app-wide tweaks: one file, tablet/tweaks.json, served by the route /api/tweaks
// (vite.config.ts), the same for every document and every device
// (plan-stroke-drawn-by-camera-angle Q10, Q11). Set on the page pages/tweaks/.

export type Tweaks = {
  // The limit a stroke without its own drawn_whole_within_turns uses, in turns (0 to
  // 0.25): stroke_is_drawn_whole_in_picture (document.ts). Absent = no default.
  default_drawn_whole_within_turns?: number;
};

// The tweaks on the server. No file there gives tweaks with no field set; so does a failed
// request (logged), so a page still draws, as if no tweak were set.
export async function load_tweaks(): Promise<Tweaks> {
  try {
    const response = await fetch("/api/tweaks", { cache: "no-store" });
    if (!response.ok) {
      console.error(`loading tweaks failed: status ${response.status}; drawing with no tweak set`);
      return {};
    }
    const tweaks = (await response.json()) as Tweaks;
    console.log(`tweaks loaded: ${JSON.stringify(tweaks)}`);
    return tweaks;
  } catch (error) {
    console.error("loading tweaks failed (server unreachable); drawing with no tweak set", error);
    return {};
  }
}

// True when the server stored the tweaks.
export async function save_tweaks(tweaks: Tweaks): Promise<boolean> {
  try {
    const response = await fetch("/api/tweaks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(tweaks, null, 1) });
    if (!response.ok) console.error(`saving tweaks failed: status ${response.status}`);
    return response.ok;
  } catch (error) {
    console.error("saving tweaks failed (server unreachable)", error);
    return false;
  }
}
