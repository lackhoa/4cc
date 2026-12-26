// The toolbar's "video" button, apart from the sketchpad's state: asks the server for a video of
// the document's loops (POST /api/animation-video, which runs export_video.mjs) and shows it over
// the page, repeating. Every pose in it comes exactly on time, however long the page takes to
// draw one.
import { DocumentAnimation, animations_turn_head } from "./animation";

const VIDEO_FRAMES_PER_SECOND = 60;
const SHORTEST_VIDEO_SECONDS = 5;

export type AnimationVideoLength = {
  seconds: number;
  // What an arrow key steps by: one frame of the loop the length comes from.
  loop_frames_per_second: number;
};

// `animations`: the ones that are on. Whole rounds of the loop that turns the head, or of the longest loop when none does, so the
// video repeats without a jump in that loop.
export function animation_video_length(animations: readonly DocumentAnimation[]): AnimationVideoLength {
  const round_seconds = (animation: DocumentAnimation): number => animation.frame_count / animation.frames_per_second;
  let loop = animations.find((animation) => animations_turn_head([animation]));
  if (loop === undefined) {
    loop = animations.reduce((longest, animation) => (round_seconds(animation) > round_seconds(longest) ? animation : longest));
  }
  const round_count = Math.ceil(SHORTEST_VIDEO_SECONDS / round_seconds(loop));
  return { seconds: round_count * round_seconds(loop), loop_frames_per_second: loop.frames_per_second };
}

export type AnimationVideoRequest = {
  document_name: string;
  // The query string of the page's view link (view_link.ts).
  view_query: string;
  seconds: number;
  frames_per_second: number;
  // Of the window, in CSS pixels, and the screen's pixels per CSS pixel.
  width: number;
  height: number;
  pixel_ratio: number;
};

export type AnimationVideoResult = { kind: "video"; video: Blob } | { kind: "failed"; message: string };

export async function request_animation_video(document_name: string, view_link: string, seconds: number): Promise<AnimationVideoResult> {
  const video_request: AnimationVideoRequest = {
    document_name,
    view_query: new URL(view_link).search,
    seconds,
    frames_per_second: VIDEO_FRAMES_PER_SECOND,
    width: window.innerWidth,
    height: window.innerHeight,
    pixel_ratio: window.devicePixelRatio,
  };
  try {
    const response = await fetch("/api/animation-video", { method: "POST", body: JSON.stringify(video_request) });
    if (response.headers.get("Content-Type") === "video/mp4") return { kind: "video", video: await response.blob() };
    // A server started before it had this part answers with a page instead.
    if (response.headers.get("Content-Type") !== "application/json") {
      return { kind: "failed", message: "the server does not know the video button yet: restart it (Autodraw Tablet on the desktop)" };
    }
    const answer = await response.json() as { error: string };
    return { kind: "failed", message: answer.error };
  } catch (error) {
    console.error("video: the request failed", error);
    return { kind: "failed", message: "the server cannot be reached" };
  }
}

// Shows the video over the page, playing and repeating, until Escape or "close". The space bar
// pauses it, the left and right arrows pause it and step one frame of the loop. While it is open
// the page's own keys do nothing.
export function show_animation_video(video: Blob, loop_frames_per_second: number, on_close: () => void): void {
  const video_url = URL.createObjectURL(video);
  const overlay = document.createElement("div");
  overlay.id = "animation_video";
  const player = document.createElement("video");
  player.src = video_url;
  player.loop = true;
  player.muted = true;
  player.playsInline = true;
  const close_button = document.createElement("button");
  close_button.textContent = "close";
  overlay.append(player, close_button);
  document.body.append(overlay);

  function step(step_count: number): void {
    player.pause();
    const loop_frame_count = Math.round(player.duration * loop_frames_per_second);
    const shown_loop_frame = Math.floor(player.currentTime * loop_frames_per_second);
    const next_loop_frame = (shown_loop_frame + step_count + loop_frame_count) % loop_frame_count;
    // Into the middle of the video frame, so rounding cannot land on the one before.
    player.currentTime = next_loop_frame / loop_frames_per_second + 0.5 / VIDEO_FRAMES_PER_SECOND;
  }
  function close(): void {
    window.removeEventListener("keydown", handle_key, true);
    overlay.remove();
    URL.revokeObjectURL(video_url);
    on_close();
  }
  function toggle_play(): void {
    if (player.paused) void player.play();
    else player.pause();
  }
  function handle_key(event: KeyboardEvent): void {
    event.stopImmediatePropagation();
    if (event.ctrlKey || event.metaKey || event.altKey) return; // the browser's own
    if (event.key === "Escape") close();
    else if (event.key === " " && !event.repeat) toggle_play();
    else if (event.key === "ArrowRight") step(1);
    else if (event.key === "ArrowLeft") step(-1);
    else return;
    event.preventDefault();
  }
  window.addEventListener("keydown", handle_key, true);
  close_button.addEventListener("click", close);
  void player.play();
}
