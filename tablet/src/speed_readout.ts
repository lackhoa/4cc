// The speed readout, two lines at the bottom right of the canvas: "18 fps", and under it
// "43 ms each = 36/33 drawing × 1.2 CPU". While a loop plays, the first line is instead how many
// frames of the last seconds were as authored (animation_as_authored.ts), "31/65 as authored:
// 5 dropped, 29 mistimed", and the fps stand in the second. The fps are the frames really drawn in the last second.
// The second line tells a drawing that is too much work from a CPU that is slow just now (other
// programs, or the laptop running slower because it is hot).
//
// NOTE: the fps are not 1000 / the ms: the page draws only when something changed, so a playing
// loop that holds its poses draws few frames however fast each one is.
//
// A page cannot read CPU cycles. So a small fixed calculation (the probe) is timed beside the
// frames: how much longer it takes than the fastest it ever took in this browser is how much
// slower the CPU is now. A frame's time divided by that is what the frame costs on a CPU at
// its best: like a cycle count, it goes up only when the drawing is more work.
//
// While frames answer the hand (turning, dragging, hovering), every frame is felt, also the
// dearer ones that show a new pose of a playing loop: they all count, against the recommended
// value. With the hand still, the poses alone come a few times a second and a slow one is not
// felt, so their cost is shown without a verdict: "animation 6 fps", "50 ms each = 46 drawing × 1.1 CPU".
// NOTE: neither number sees the graphics card.
// NOTE: the probe reads scattered memory and runs right after a frame, because that slows down
// as much as a frame does when other programs are busy. Plain arithmetic hardly slows down then,
// so the drawing got the blame. Means, not medians: an interruption by another program is part
// of how slow the CPU is.

import { ALLOWED_TIME_OFF_MS, FrameJudge, JUDGED_WINDOW_MS, JudgedFrameCount, count_judged_frames } from "./animation_as_authored";

const RECOMMENDED_DRAWING_MS = 33; // 30 frames a second
const BAD_DRAWING_MS = 50; // 20 frames a second
const BUSY_CPU_SLOWDOWN = 1.15;
const BAD_CPU_SLOWDOWN = 1.5;

const PROBE_STEPS = 300_000; // about 1.5 ms
const PROBE_PLACE_COUNT = 1 << 16; // 256 KB of Int32; a power of two, see scattered_places
const PROBE_INTERVAL_MS = 100;
const PROBE_WARM_UP_COUNT = 5; // the first runs are slow whatever the CPU does: not compiled yet
const KEPT_PROBE_COUNT = 20;
const KEPT_FRAME_COUNT = 20;
const LOWEST_SHOWN_FRAME_COUNT = 8; // fewer say too little
const FOLLOWING_PAUSE_MS = 1500; // after this long without a following frame, the hand is still
const REFRESH_INTERVAL_MS = 500;
const FPS_WINDOW_MS = 1000;
const FASTEST_PROBE_STORAGE_KEY = "autodraw_tablet_fastest_speed_probe_ms";

const LINE_HEIGHT_PIXELS = 18;
const VERTICAL_PADDING_PIXELS = 8;
const READOUT_HEIGHT_PIXELS = 2 * LINE_HEIGHT_PIXELS + 2 * VERTICAL_PADDING_PIXELS;
const STYLE_PANEL_GAP_PIXELS = 8;

type SpeedVerdict = "good" | "poor" | "bad"; // the CSS classes

export type FrameKind = "following" | "pose";

export type SpeedReadout = {
  element: HTMLElement;
  first_line: HTMLElement;
  second_line: HTMLElement;
  as_authored_text: HTMLElement;
  frame_kind_text: HTMLElement;
  fps_text: HTMLElement;
  frame_text: HTMLElement;
  drawing_text: HTMLElement;
  cpu_text: HTMLElement;
  frame_times_in_fps_window: number[]; // when each frame of the last second was finished
  recent_felt_frame_ms: number[];
  recent_pose_frame_ms: number[];
  last_following_frame_at_ms: number;
  recent_probe_ms: number[];
  warm_up_probes_left: number;
  fastest_probe_ms: number; // the lowest mean of KEPT_PROBE_COUNT probes; Infinity = none yet
  probe_places: Int32Array;
  last_probe_at_ms: number;
  last_probe_result: number; // kept only so that the compiler cannot drop the probe's loop
  last_refresh_at_ms: number;
};

// Each place holds the number of the next one to read; following them visits every place once
// before it is back at the first (a linear congruential sequence with a full period).
function scattered_places(): Int32Array {
  const places = new Int32Array(PROBE_PLACE_COUNT);
  for (let i = 0; i < PROBE_PLACE_COUNT; i++) places[i] = (Math.imul(i, 1664525) + 1013904223) & (PROBE_PLACE_COUNT - 1);
  return places;
}

function run_speed_probe(readout: SpeedReadout): number {
  const started_ms = performance.now();
  const places = readout.probe_places;
  let place = 0;
  for (let i = 0; i < PROBE_STEPS; i++) place = places[place];
  readout.last_probe_result = place;
  return performance.now() - started_ms;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function push_keeping_newest(values: number[], value: number, kept_count: number): void {
  values.push(value);
  if (values.length > kept_count) values.shift();
}

function verdict_of(value: number, poor_above: number, bad_above: number): SpeedVerdict {
  if (value > bad_above) return "bad";
  if (value > poor_above) return "poor";
  return "good";
}

function load_fastest_probe_ms(): number {
  const stored = localStorage.getItem(FASTEST_PROBE_STORAGE_KEY);
  if (stored === null) return Infinity;
  return Number(stored);
}

// `container` is what the canvas is positioned in; the readout sits in its bottom right corner.
// NOTE: the page's style panel (`#style_panel`) has the same corner, so it opens above the readout.
// Its place is the same while the readout is still hidden, so an open panel never jumps.
export function create_speed_readout(container: Element): SpeedReadout {
  const style = document.createElement("style");
  style.textContent = `
    #speed_readout {
      position: absolute; right: max(12px, env(safe-area-inset-right)); bottom: max(12px, env(safe-area-inset-bottom));
      z-index: 20; box-sizing: border-box; height: ${READOUT_HEIGHT_PIXELS}px; padding: ${VERTICAL_PADDING_PIXELS}px 12px;
      border-radius: 8px; background: #2a2a30; font: 13px/${LINE_HEIGHT_PIXELS}px system-ui, sans-serif; color: #ccc;
      font-variant-numeric: tabular-nums; white-space: nowrap;
    }
    #speed_readout[hidden] { display: none; }
    #style_panel { bottom: calc(max(12px, env(safe-area-inset-bottom)) + ${READOUT_HEIGHT_PIXELS + STYLE_PANEL_GAP_PIXELS}px); }
    #speed_readout .good { color: #7fc266; }
    #speed_readout .poor { color: #e0b93a; }
    #speed_readout .bad { color: #ff6b6b; }`;
  document.head.append(style);
  const element = document.createElement("div");
  element.id = "speed_readout";
  element.title =
    `"31/65 as authored" (while an animation plays): of the 65 frames that were due in the last ${JUDGED_WINDOW_MS / 1000} seconds, 31 were shown as you authored them. Only frames that change the pose count. Green = all of them, red = not all.\n` +
    "Dropped: never drawn, because the page was still drawing an earlier one.\n" +
    `Mistimed: drawn, but it stayed on screen more than ${ALLOWED_TIME_OFF_MS} ms too long or too short. The page cannot see exactly when a picture reaches the screen, so there may be more of these than it says.\n` +
    "The \"video\" button plays every pose exactly on time.\n\n" +
    "Frames drawn in the last second (fps), then the time to draw one = what the drawing costs × how slow the CPU is now.\n\n" +
    "fps: the page draws only when something changed. An animation holds many of its poses, so it draws fewer frames a second than its keys are set to.\n\n" +
    `Drawing: ms per frame on a CPU at its best / the recommended most. Green up to ${RECOMMENDED_DRAWING_MS} (30 frames a second), red above ${BAD_DRAWING_MS}. Red = the drawing or the code is too much work.\n\n` +
    `CPU: 1.0 = as fast as this browser has ever seen it, 2.0 = half as fast. Green up to ${BUSY_CPU_SLOWDOWN}, red above ${BAD_CPU_SLOWDOWN}. Red = other programs are busy, or the laptop has slowed down (hot, or on battery). The drawing number then reads too high: judge the drawing when the CPU is green.\n\n` +
    "This is while the picture follows your hand, animation frames included. With the hand still and an animation playing, it shows \"animation\": the cost of a frame with a new pose. That one is higher and has no color, because it comes only a few times a second and nothing waits for it.\n\n" +
    "Both green but it still lags: the graphics card, which this does not see.";
  const as_authored_text = document.createElement("span");
  const frame_kind_text = document.createElement("span");
  const fps_text = document.createElement("span");
  const frame_text = document.createElement("span");
  const drawing_text = document.createElement("span");
  const cpu_text = document.createElement("span");
  const first_line = document.createElement("div");
  const second_line = document.createElement("div");
  element.append(first_line, second_line);
  element.hidden = true;
  container.append(element);
  const readout: SpeedReadout = {
    element,
    first_line,
    second_line,
    as_authored_text,
    frame_kind_text,
    fps_text,
    frame_text,
    drawing_text,
    cpu_text,
    frame_times_in_fps_window: [],
    recent_felt_frame_ms: [],
    recent_pose_frame_ms: [],
    last_following_frame_at_ms: -Infinity,
    recent_probe_ms: [],
    warm_up_probes_left: PROBE_WARM_UP_COUNT,
    fastest_probe_ms: load_fastest_probe_ms(),
    probe_places: scattered_places(),
    last_probe_at_ms: -Infinity,
    last_probe_result: 0,
    last_refresh_at_ms: -Infinity,
  };
  show_judged_frame_count(readout, null);
  return readout;
}

// Null = no loop plays, or none of its frames was judged yet: the speed alone.
export function show_judged_frame_count(readout: SpeedReadout, count: JudgedFrameCount | null): void {
  const { frame_text, drawing_text, cpu_text } = readout;
  if (count === null || count.due === 0) {
    readout.first_line.replaceChildren(readout.frame_kind_text, readout.fps_text);
    readout.second_line.replaceChildren(frame_text, " = ", drawing_text, " × ", cpu_text);
    return;
  }
  readout.as_authored_text.textContent = `${count.as_authored}/${count.due} as authored: ${count.dropped} dropped, ${count.mistimed} mistimed`;
  readout.as_authored_text.className = count.as_authored === count.due ? "good" : "bad";
  readout.first_line.replaceChildren(readout.as_authored_text);
  readout.second_line.replaceChildren(readout.fps_text, ", ", frame_text, " = ", drawing_text, " × ", cpu_text);
}

// Called after every frame with the time it took. `frame_judge`: of the playing loops, null when none plays.
export function add_frame_to_speed_readout(readout: SpeedReadout, frame_kind: FrameKind, frame_ms: number, frame_judge: FrameJudge | null): void {
  const now_ms = performance.now();
  readout.frame_times_in_fps_window.push(now_ms);
  while (readout.frame_times_in_fps_window[0] <= now_ms - FPS_WINDOW_MS) readout.frame_times_in_fps_window.shift();
  const following_has_paused = now_ms - readout.last_following_frame_at_ms > FOLLOWING_PAUSE_MS;
  if (following_has_paused) readout.recent_felt_frame_ms = [];
  if (frame_kind === "following") readout.last_following_frame_at_ms = now_ms;
  if (frame_kind === "pose") push_keeping_newest(readout.recent_pose_frame_ms, frame_ms, KEPT_FRAME_COUNT);
  const is_felt = frame_kind === "following" || !following_has_paused;
  if (is_felt) push_keeping_newest(readout.recent_felt_frame_ms, frame_ms, KEPT_FRAME_COUNT);
  if (now_ms - readout.last_probe_at_ms >= PROBE_INTERVAL_MS) {
    readout.last_probe_at_ms = now_ms;
    add_speed_probe(readout);
  }
  if (readout.recent_probe_ms.length < KEPT_PROBE_COUNT) return;
  if (now_ms - readout.last_refresh_at_ms < REFRESH_INTERVAL_MS) return;
  readout.last_refresh_at_ms = now_ms;
  refresh_speed_readout(readout);
  show_judged_frame_count(readout, frame_judge === null ? null : count_judged_frames(frame_judge, now_ms));
}

function add_speed_probe(readout: SpeedReadout): void {
  const probe_ms = run_speed_probe(readout);
  if (readout.warm_up_probes_left > 0) {
    readout.warm_up_probes_left--;
    return;
  }
  push_keeping_newest(readout.recent_probe_ms, probe_ms, KEPT_PROBE_COUNT);
  if (readout.recent_probe_ms.length < KEPT_PROBE_COUNT) return;
  const recent_mean_ms = mean(readout.recent_probe_ms);
  if (recent_mean_ms >= readout.fastest_probe_ms) return;
  readout.fastest_probe_ms = recent_mean_ms;
  localStorage.setItem(FASTEST_PROBE_STORAGE_KEY, String(recent_mean_ms));
}

// Leaves the text as it is when neither kind has enough frames.
function refresh_speed_readout(readout: SpeedReadout): void {
  if (readout.recent_felt_frame_ms.length >= LOWEST_SHOWN_FRAME_COUNT) {
    show_speed(readout, "following", mean(readout.recent_felt_frame_ms));
  } else if (readout.recent_pose_frame_ms.length >= LOWEST_SHOWN_FRAME_COUNT) {
    show_speed(readout, "pose", mean(readout.recent_pose_frame_ms));
  }
}

function show_speed(readout: SpeedReadout, frame_kind: FrameKind, frame_ms: number): void {
  const cpu_slowdown = mean(readout.recent_probe_ms) / readout.fastest_probe_ms;
  const drawing_ms = frame_ms / cpu_slowdown;
  const fps = readout.frame_times_in_fps_window.length * (1000 / FPS_WINDOW_MS);
  readout.fps_text.textContent = `${fps.toFixed(0)} fps`;
  readout.frame_text.textContent = `${frame_ms.toFixed(0)} ms each`;
  if (frame_kind === "following") {
    readout.frame_kind_text.textContent = "";
    readout.drawing_text.textContent = `${drawing_ms.toFixed(0)}/${RECOMMENDED_DRAWING_MS} drawing`;
    readout.drawing_text.className = verdict_of(drawing_ms, RECOMMENDED_DRAWING_MS, BAD_DRAWING_MS);
  } else {
    readout.frame_kind_text.textContent = "animation ";
    readout.drawing_text.textContent = `${drawing_ms.toFixed(0)} drawing`;
    readout.drawing_text.className = "";
  }
  readout.cpu_text.textContent = `${cpu_slowdown.toFixed(1)} CPU`;
  readout.cpu_text.className = verdict_of(cpu_slowdown, BUSY_CPU_SLOWDOWN, BAD_CPU_SLOWDOWN);
  readout.element.hidden = false;
}
