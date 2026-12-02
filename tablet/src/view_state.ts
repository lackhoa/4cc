// The saved view of a drawing page, per user, on the server: tablet/view_state/<page>.json
// (vite.config.ts serves it), one entry per user name. The page opens on its user's entry
// when the URL carries no view of its own (src/view_link.ts), and writes the entry again
// while the view changes (src/sketchpad.ts). The entry carries the ViewPose fields of a
// view link, plus:
//   document            the document the view was of: the selected stroke id is its
//   blink_loop_playing  the page's blink loop was playing: the three eye fields are then
//                       null, since the loop sets them by itself
//   saved_at            ISO time of the write
//   device              a short name of the browser's device (view_state_device_name)
//   GET  /api/view-state/<page>              -> { "<user>": entry, ... }, {} when none yet
//   POST /api/view-state/<page>?user=<name>  -> body = this user's entry
import { ViewPose } from "./view_link";

export type ViewStateEntry = ViewPose & {
  document: string;
  blink_loop_playing: boolean;
  saved_at: string;
  device: string;
};

// The user a page writes as: `?user=<name>` in the page URL, else this one.
export const DEFAULT_VIEW_STATE_USER_NAME = "default";

// A page writes its entry at most once per this many milliseconds while the view changes.
export const VIEW_STATE_WRITE_INTERVAL_MS = 1000;

// Page and user names: mirrors is_safe_document_name in vite.config.ts.
export const VIEW_STATE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function view_state_url(page_name: string): string {
  return `/api/view-state/${encodeURIComponent(page_name)}`;
}

// This user's entry; null when there is none, or the server did not answer (logged).
export async function fetch_view_state_entry(page_name: string, user_name: string): Promise<ViewStateEntry | null> {
  try {
    const response = await fetch(view_state_url(page_name), { cache: "no-store" });
    if (!response.ok) {
      console.error(`view state of page ${page_name}: GET answered ${response.status}`, await response.text());
      return null;
    }
    const entry_by_user_name = (await response.json()) as Record<string, ViewStateEntry>;
    return entry_by_user_name[user_name] ?? null;
  } catch (error) {
    console.error(`view state of page ${page_name}: GET failed`, error);
    return null;
  }
}

// `keepalive` lets the request outlive the page (the write on pagehide).
export async function post_view_state_entry(page_name: string, user_name: string, entry: ViewStateEntry, keepalive: boolean): Promise<void> {
  const url = `${view_state_url(page_name)}?user=${encodeURIComponent(user_name)}`;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
      keepalive,
    });
    if (!response.ok) console.error(`view state of page ${page_name}, user ${user_name}: POST answered ${response.status}`, await response.text());
  } catch (error) {
    console.error(`view state of page ${page_name}, user ${user_name}: POST failed`, error);
  }
}

// "iPad", "iPhone", "Android", "Windows", "Mac", "Linux", else "unknown". iPadOS Safari
// says "Macintosh" by default; a Mac with more than one touch point is an iPad.
export function view_state_device_name(): string {
  const user_agent = navigator.userAgent;
  if (user_agent.includes("iPad")) return "iPad";
  const is_mac_user_agent = user_agent.includes("Macintosh");
  if (is_mac_user_agent && navigator.maxTouchPoints > 1) return "iPad";
  if (user_agent.includes("iPhone")) return "iPhone";
  if (user_agent.includes("Android")) return "Android";
  if (user_agent.includes("Windows")) return "Windows";
  if (is_mac_user_agent) return "Mac";
  if (user_agent.includes("Linux")) return "Linux";
  return "unknown";
}
