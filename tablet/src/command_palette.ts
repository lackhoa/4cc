// The command palette (Khoa, 2026-12-15): ";" opens a text field over the page; typing
// filters the commands by fuzzy match, Enter (or a click) runs the top one or the one picked
// with the arrows, Escape or a click elsewhere closes it. The commands are, for now, the
// toolbar's buttons as they are at the moment it opens (shown and enabled); commands that
// have no button can join the list later.

export type Command = {
  name: string; // what is matched and shown
  detail: string; // shown dimmed after the name; matched by word starts, below every name match
  run: () => void;
};

// The score of `query` as a fuzzy match of `text`, or null when its letters are not all in
// `text` in order (case ignored). Higher is better: letters in a row, and letters at the start
// of a word, score more; the gaps between them cost a little.
export function fuzzy_score(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (q === "") return 0;
  let score = 0;
  let ti = 0;
  let previous_match = -2;
  for (const ch of q) {
    if (ch === " ") continue; // spaces in the query only separate, as you type them
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    if (found === previous_match + 1) score += 5;
    else if (previous_match >= 0) score -= Math.min(found - previous_match - 1, 5);
    if (found === 0 || /[\s_\-(/]/.test(t[found - 1])) score += 8;
    score += 1;
    previous_match = found;
    ti = found + 1;
  }
  return score - t.length * 0.01; // the shorter text first among equals
}

// Whether each word of the query starts a word of `text` ("ref mesh" finds "reference
// mesh on/off"). The tooltips are long, so a fuzzy match there would find almost anything.
function words_start_words(query: string, text: string): boolean {
  const words = text.toLowerCase().split(/[^a-z0-9]+/);
  const query_words = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  return query_words.length > 0 && query_words.every((q) => words.some((w) => w.startsWith(q)));
}

function matching_commands(commands: Command[], query: string): Command[] {
  const scored: { command: Command; score: number }[] = [];
  for (const command of commands) {
    const by_name = fuzzy_score(query, command.name);
    // a name match always first; a tooltip match after, in the toolbar's order
    const score = by_name !== null ? by_name + 100 : words_start_words(query, command.detail) ? 0 : null;
    if (score !== null) scored.push({ command, score });
  }
  scored.sort((a, b) => b.score - a.score); // stable: equal scores keep the toolbar's order
  return scored.map((s) => s.command);
}

const palette_style = `
  #command_palette { position: fixed; top: 15vh; left: 50%; transform: translateX(-50%); z-index: 1000;
    width: min(560px, 90vw); background: #222228; border: 1px solid #555; border-radius: 6px;
    box-shadow: 0 8px 30px rgba(0,0,0,0.6); font: 15px system-ui, sans-serif; color: #ccc; }
  #command_palette input { width: 100%; box-sizing: border-box; padding: 10px 12px; font-size: 16px;
    color: #fff; background: #2a2a30; border: none; border-bottom: 1px solid #444; outline: none;
    border-radius: 6px 6px 0 0; }
  #command_palette ul { list-style: none; margin: 0; padding: 4px 0; max-height: 50vh; overflow-y: auto; }
  #command_palette li { padding: 6px 12px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #command_palette li.picked { background: #3a5a8a; color: #fff; }
  #command_palette li .detail { color: #777; margin-left: 10px; font-size: 13px; }
  #command_palette li.picked .detail { color: #bbb; }
  #command_palette .none { padding: 6px 12px; color: #666; }`;

let open_palette: HTMLDivElement | null = null;

// Opens the palette over the page with these commands; a second call while it is open does nothing.
export function open_command_palette(commands: Command[]): void {
  if (open_palette !== null) return;
  if (document.getElementById("command_palette_style") === null) {
    const style = document.createElement("style");
    style.id = "command_palette_style";
    style.textContent = palette_style;
    document.head.append(style);
  }
  const palette = document.createElement("div");
  palette.id = "command_palette";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "command";
  input.spellcheck = false;
  input.autocomplete = "off";
  const list = document.createElement("ul");
  palette.append(input, list);
  document.body.append(palette);
  open_palette = palette;

  let shown: Command[] = [];
  let picked = 0;
  function refresh(): void {
    shown = matching_commands(commands, input.value);
    picked = Math.min(picked, Math.max(shown.length - 1, 0));
    list.replaceChildren(...shown.map((command, i) => {
      const row = document.createElement("li");
      row.textContent = command.name;
      if (command.detail !== "") {
        const detail = document.createElement("span");
        detail.className = "detail";
        detail.textContent = command.detail;
        row.append(detail);
      }
      if (i === picked) row.classList.add("picked");
      row.addEventListener("click", () => run(command));
      return row;
    }));
    if (shown.length === 0) {
      const none = document.createElement("li");
      none.className = "none";
      none.textContent = "no command matches";
      list.append(none);
    }
    list.children[picked]?.scrollIntoView({ block: "nearest" });
  }
  function close(): void {
    if (open_palette !== palette) return;
    open_palette = null;
    palette.remove();
  }
  function run(command: Command): void {
    close(); // first, so the command sees the page without the palette (and the focus back)
    command.run();
  }
  input.addEventListener("input", () => {
    picked = 0;
    refresh();
  });
  input.addEventListener("keydown", (event) => {
    event.stopPropagation(); // nothing of the page's hears the typing
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (shown.length > 0) run(shown[picked]);
    } else if (event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")) {
      event.preventDefault();
      if (shown.length > 0) picked = (picked + 1) % shown.length;
      refresh();
    } else if (event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")) {
      event.preventDefault();
      if (shown.length > 0) picked = (picked - 1 + shown.length) % shown.length;
      refresh();
    }
  });
  input.addEventListener("blur", close);
  // A press on the palette is the palette's: the page under it neither selects nor draws, and
  // the input keeps the focus (else its blur closes the palette before the row's click).
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup"] as const) {
    palette.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type === "pointerdown" || type === "mousedown") event.preventDefault();
    });
  }
  refresh();
  input.focus();
}

// The commands of the toolbar's buttons that are shown and enabled now: name = the button's
// text, detail = its tooltip.
export function toolbar_button_commands(toolbar: HTMLElement): Command[] {
  const commands: Command[] = [];
  for (const button of Array.from(toolbar.querySelectorAll("button"))) {
    if (button.hidden || button.disabled || button.offsetParent === null) continue;
    const name = (button.textContent ?? "").trim();
    if (name === "") continue;
    commands.push({ name, detail: button.title, run: () => button.click() });
  }
  return commands;
}
