// The paint-over page: the newest render of the drawing page's "Paint over" button
// (GET /api/paintovers/latest, vite.config.ts), alone, for the iPad. The picture is a plain
// <img> with a real address, so a long-press offers Share and Copy (to Procreate).
// It asks for the newest folder again whenever the page is shown or gets focus, and swaps the
// picture when the folder changed: switching back to the browser shows the newest render
// without a reload.

import "../../pages.css";

const render_image = document.getElementById("render_image") as HTMLImageElement;
const paintover_status = document.getElementById("paintover_status") as HTMLDivElement;

// The folder whose render is shown; null = none shown.
let shown_folder_name: string | null = null;

async function show_newest_paintover(): Promise<void> {
  let response: Response;
  try {
    response = await fetch("/api/paintovers/latest", { cache: "no-store" });
  } catch (error) {
    console.error("paint-over page: asking for the newest folder failed", error);
    paintover_status.textContent = `could not reach the PC: ${error}`;
    return;
  }
  if (response.status === 404) {
    shown_folder_name = null;
    render_image.hidden = true;
    render_image.removeAttribute("src");
    paintover_status.textContent = "no paint-over yet";
    return;
  }
  if (!response.ok) {
    const response_text = await response.text();
    console.error(`paint-over page: the server answered ${response.status}: ${response_text}`);
    paintover_status.textContent = `the server answered ${response.status}: ${response_text}`;
    return;
  }
  const { folder_name } = await response.json() as { folder_name: string };
  if (folder_name === shown_folder_name) return;
  shown_folder_name = folder_name;
  // The folder name in the address only makes each render's address its own, so the browser
  // never shows an older one from its cache; the server always answers the newest render.
  render_image.src = `/api/paintovers/latest/render.png?folder=${encodeURIComponent(folder_name)}`;
  render_image.hidden = false;
  paintover_status.textContent = folder_name;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void show_newest_paintover();
});
window.addEventListener("focus", () => void show_newest_paintover());
// Shown again from the back-forward cache.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) void show_newest_paintover();
});
void show_newest_paintover();
