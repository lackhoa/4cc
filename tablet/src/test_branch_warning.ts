// Test-branch warning: loaded on every page only when the server's checkout is not on
// master (test_branch_warning_plugin in vite.config.ts injects this script and the
// <meta name="autodraw-test-branch"> it reads). Each checkout keeps its own
// tablet/documents/, so a page served from a feature branch shows that branch's copies of
// the documents, not master's. This module makes that impossible to miss:
//   - a red frame around the window and a badge at the bottom center naming the branch,
//     both pointer-events: none, so the canvas under them still takes the pen;
//   - a red warning favicon;
//   - the tab title prefixed with "[<branch>] ", kept when a page changes the title later
//     (draw/main.ts sets it after the document loads).

function read_test_branch_label(): string | null {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="autodraw-test-branch"]');
  if (meta === null) return null;
  return meta.content;
}

function install_warning_favicon(): void {
  // A red square with a yellow warning triangle: unlike master's favicon at a glance.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">`
    + `<rect width="32" height="32" rx="6" fill="#d32f2f"/>`
    + `<path d="M16 4 L29 27 H3 Z" fill="#ffd600" stroke="#000" stroke-width="1.5"/>`
    + `<rect x="14.5" y="11" width="3" height="9" fill="#000"/>`
    + `<rect x="14.5" y="22" width="3" height="3" fill="#000"/>`
    + `</svg>`;
  document.querySelectorAll('link[rel~="icon"]').forEach((existing_icon) => existing_icon.remove());
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.type = "image/svg+xml";
  icon.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  document.head.appendChild(icon);
}

function keep_title_prefixed(label: string): void {
  const prefix = `[${label}] `;
  const apply_prefix = () => {
    if (!document.title.startsWith(prefix)) document.title = prefix + document.title;
  };
  apply_prefix();
  // Setting document.title replaces the <title> element's text (or adds the element), so
  // watching the head's subtree catches every later change; the re-prefixed title passes
  // the startsWith check, which ends the loop.
  new MutationObserver(apply_prefix).observe(document.head, { childList: true, subtree: true, characterData: true });
}

function show_warning_strip(label: string): void {
  const style = document.createElement("style");
  // The frame has a z-index above the sketchpad's own overlays (up to 100), so it is
  // always on top. The badge sits at the bottom center (the draw page's corners hold the
  // selection readout, the style panel, the history panel and the toolbar) with no
  // z-index and first in the body: every fixed panel or readout of the page paints over
  // it where they meet, so it never hides a control.
  style.textContent = `
    #test_branch_frame {
      position: fixed; inset: 0; z-index: 1000; pointer-events: none;
      box-shadow: inset 0 0 0 4px #d32f2f;
    }
    #test_branch_badge {
      position: fixed; pointer-events: none;
      left: 0; right: 0; margin: 0 auto; width: fit-content; bottom: max(8px, env(safe-area-inset-bottom));
      max-width: min(calc(100vw - 32px), 760px); padding: 4px 12px; border-radius: 6px;
      background: #d32f2fe6; color: #fff; font: bold 13px/1.3 system-ui, sans-serif;
      text-align: center; box-shadow: 0 1px 4px #0008;
      -webkit-user-select: none; user-select: none;
    }`;
  document.head.appendChild(style);
  const frame = document.createElement("div");
  frame.id = "test_branch_frame";
  const badge = document.createElement("div");
  badge.id = "test_branch_badge";
  badge.textContent = `TEST BRANCH ${label}: documents here are this branch's own copies, not master's`;
  document.body.prepend(badge);
  document.body.append(frame);
}

function install_test_branch_warning(): void {
  const label = read_test_branch_label();
  if (label === null) return;
  install_warning_favicon();
  keep_title_prefixed(label);
  if (document.body !== null) {
    show_warning_strip(label);
    return;
  }
  document.addEventListener("DOMContentLoaded", () => show_warning_strip(label));
}

install_test_branch_warning();
