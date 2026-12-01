// Code tours: a tour is a reading path through the tablet source, one stop at a
// time. The source marks each stop with an anchor comment directly above the
// code it is about:
//
//   // TOUR <tour-name>/<stop-id>
//   // Optional prose in markdown, as many `//` lines as needed.
//   export function the_marked_code() { ... }
//
// The tour file `tours/tour-<tour-name>.md` gives the order of the stops, a
// heading for each, and a stamp: the first 8 hex chars of a sha256 over the
// marked code. When the code changes, its stamp no longer matches and the stop
// shows as stale until someone rereads the prose and stamps it again.
//
//   node tablet/tours/code_tour.mjs check
//   node tablet/tours/code_tour.mjs build
//   node tablet/tours/code_tour.mjs stamp <tour-name> <stop-id> [<stop-id>...]
//   node tablet/tours/code_tour.mjs json <tour-name>
//
// `check` lists every stop as ok, STALE or NOT FOUND and every anchor that no
// tour file lists. `build` writes `docs/tour-<tour-name>.html` for every tour.
// `stamp` rewrites the stamp of the named stops from the code as it is now.
// `json` prints one tour as JSON on stdout, with the same prose, code and
// figures `build` puts in the page, for the review server to draw.
//
// Two kinds of lines in a tour file are not note text. A line starting with
// `>` is part of a comment thread the review server writes under a stop; the
// tools ignore it. A line that is only a link to a `figure-<topic>.html` in
// `tours/`, as `[label](figure-<topic>.html)`, is a figure: `build` embeds it
// as a sandboxed frame under the stop's note (or after the intro). Neither
// counts for the stamp, which comes from the code only.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require_from_here = createRequire(import.meta.url);
const ts = require_from_here("typescript");

const tours_dir = to_forward_slashes(path.dirname(fileURLToPath(import.meta.url)));
const tablet_dir = to_forward_slashes(path.dirname(tours_dir));
const docs_dir = tablet_dir + "/docs";

// A code block longer than this many lines plus a margin folds after this many.
const fold_after_lines = 60;
const fold_margin_lines = 10;

const kebab_name = "[a-z0-9]+(?:-[a-z0-9]+)*";
const anchor_pattern = new RegExp("^\\s*// TOUR (" + kebab_name + ")/(" + kebab_name + ")\\s*$");
const tour_file_pattern = new RegExp("^tour-(" + kebab_name + ")\\.md$");
const stop_id_line_pattern = /^`([a-z0-9-]+)`(?:\s+([0-9a-f]{8}))?\s*$/;
const figure_line_pattern = /^\[([^\]]+)\]\((figure-[^/\\()\s]+\.html)\)$/;

function to_forward_slashes(file_path) {
  return file_path.replaceAll("\\", "/");
}

// Plain code-point order, so the order does not depend on the machine's locale.
function compare_strings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function is_comment_line(line) {
  return line.trim().startsWith("//");
}

function looks_like_anchor_line(line) {
  return line.trim().startsWith("// TOUR ");
}

// `// some text` -> `some text`; a bare `//` is an empty line of markdown.
function strip_comment_marker(line) {
  const without_marker = line.trim().slice(2);
  if (without_marker.startsWith(" ")) return without_marker.slice(1);
  return without_marker;
}

// Drops nested anchor lines and the prose lines under them, so that the anchor
// of another stop inside a marked node neither shows in its code block nor
// changes its stamp.
function remove_anchor_blocks(lines) {
  const kept_lines = [];
  let is_inside_anchor_block = false;
  for (const line of lines) {
    if (looks_like_anchor_line(line)) {
      is_inside_anchor_block = true;
      continue;
    }
    if (is_inside_anchor_block && is_comment_line(line)) continue;
    is_inside_anchor_block = false;
    kept_lines.push(line);
  }
  return kept_lines;
}

function remove_common_indentation(lines) {
  let smallest_indentation = Infinity;
  for (const line of lines) {
    if (line.trim() === "") continue;
    const indentation = line.length - line.trimStart().length;
    if (indentation < smallest_indentation) smallest_indentation = indentation;
  }
  if (smallest_indentation === Infinity) return lines;
  return lines.map((line) => line.slice(smallest_indentation));
}

// ---------------------------------------------------------------------------
// Anchors in the source

function list_source_files() {
  const relative_paths = [];
  for (const entry of fs.readdirSync(tablet_dir + "/src", { recursive: true })) {
    const relative_path = "src/" + to_forward_slashes(entry);
    if (relative_path.endsWith(".ts")) relative_paths.push(relative_path);
  }
  for (const entry of fs.readdirSync(tablet_dir)) {
    if (entry.endsWith(".ts")) relative_paths.push(entry);
  }
  relative_paths.sort(compare_strings);
  return relative_paths;
}

// The outermost node whose first token is at or after `offset`, or null.
// A node that starts before `offset` but ends after it contains the offset, so
// the search goes into its children; the first node found at a given start is
// the outermost one, because parents are visited before their children.
function find_outermost_node_starting_after(source_file, offset) {
  let found_node = null;
  let found_start = Infinity;
  function visit(node) {
    if (node.end <= offset) return;
    const start = node.getStart(source_file);
    if (start >= offset) {
      if (start < found_start) {
        found_node = node;
        found_start = start;
      }
      return;
    }
    ts.forEachChild(node, visit);
  }
  ts.forEachChild(source_file, visit);
  if (found_node !== null && found_node.kind === ts.SyntaxKind.EndOfFileToken) return null;
  return found_node;
}

// Every anchor in one file, with its prose and the code it marks.
// Returns { anchors, problems }: a problem is an anchor-like line that is
// malformed or has no code under it.
function read_anchors_in_file(relative_path) {
  const text = fs.readFileSync(tablet_dir + "/" + relative_path, "utf8");
  if (!text.includes("// TOUR ")) return { anchors: [], problems: [] };

  const lines = text.split(/\r?\n/);
  const source_file = ts.createSourceFile(relative_path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const line_starts = source_file.getLineStarts();
  const anchors = [];
  const problems = [];

  for (let anchor_index = 0; anchor_index < lines.length; anchor_index++) {
    const line = lines[anchor_index];
    if (!looks_like_anchor_line(line)) continue;
    const location = relative_path + ":" + (anchor_index + 1);
    const match = anchor_pattern.exec(line);
    if (match === null) {
      problems.push({ location, reason: "malformed anchor (expected `// TOUR <tour-name>/<stop-id>` in kebab-case): " + line.trim() });
      continue;
    }

    // Prose: the `//` lines right under the anchor, up to the next non-comment
    // line or the next anchor.
    let line_after_prose_index = anchor_index + 1;
    const prose_lines = [];
    while (line_after_prose_index < lines.length) {
      const prose_line = lines[line_after_prose_index];
      if (!is_comment_line(prose_line)) break;
      if (looks_like_anchor_line(prose_line)) break;
      prose_lines.push(strip_comment_marker(prose_line));
      line_after_prose_index++;
    }

    // Pre-existing comment lines right above the anchor, shown with the code.
    let first_comment_above_index = anchor_index;
    while (first_comment_above_index > 0) {
      const line_above = lines[first_comment_above_index - 1];
      if (!is_comment_line(line_above)) break;
      if (looks_like_anchor_line(line_above)) break;
      first_comment_above_index--;
    }
    const comment_lines_above = lines.slice(first_comment_above_index, anchor_index);

    // The marked node must start on the first code line under the anchor
    // block. Further anchors stacked under this one are skipped over.
    let code_line_index = line_after_prose_index;
    while (code_line_index < lines.length) {
      const candidate_line = lines[code_line_index];
      if (candidate_line.trim() !== "" && !is_comment_line(candidate_line)) break;
      code_line_index++;
    }
    if (line_after_prose_index >= lines.length) {
      problems.push({ location, reason: "the anchor is at the end of the file, there is no code under it" });
      continue;
    }
    const node = find_outermost_node_starting_after(source_file, line_starts[line_after_prose_index]);
    if (node === null) {
      problems.push({ location, reason: "no statement, declaration or member follows the anchor" });
      continue;
    }
    const node_start = node.getStart(source_file);
    const start_line_index = source_file.getLineAndCharacterOfPosition(node_start).line;
    const end_line_index = source_file.getLineAndCharacterOfPosition(node.end).line;
    if (start_line_index !== code_line_index) {
      problems.push({
        location,
        reason: "the code under the anchor (line " + (code_line_index + 1) + ") is not the start of a statement, declaration or member; "
          + "the next one starts at line " + (start_line_index + 1),
      });
      continue;
    }

    const node_text_lines = remove_anchor_blocks(text.slice(node_start, node.end).split(/\r?\n/));
    const hashed_text = node_text_lines.join("\n").replace(/\s+/g, " ").trim();
    const node_display_lines = remove_anchor_blocks(lines.slice(start_line_index, end_line_index + 1));
    const display_lines = remove_common_indentation(comment_lines_above.concat(node_display_lines));

    anchors.push({
      tour_name: match[1],
      stop_id: match[2],
      relative_path,
      anchor_line: anchor_index + 1,
      node_start_line: start_line_index + 1,
      prose_markdown: prose_lines.join("\n"),
      hashed_text,
      display_lines,
    });
  }
  return { anchors, problems };
}

// `log_line` prints the progress line: console.log, or console.error when
// stdout carries the JSON of the `json` command.
function read_all_anchors(log_line) {
  const relative_paths = list_source_files();
  const anchors = [];
  const problems = [];
  let files_with_anchors = 0;
  for (const relative_path of relative_paths) {
    const result = read_anchors_in_file(relative_path);
    if (result.anchors.length > 0 || result.problems.length > 0) files_with_anchors++;
    anchors.push(...result.anchors);
    problems.push(...result.problems);
  }
  anchors.sort((left, right) => {
    const by_path = compare_strings(left.relative_path, right.relative_path);
    if (by_path !== 0) return by_path;
    return left.anchor_line - right.anchor_line;
  });
  log_line("scanned " + relative_paths.length + " .ts files: " + anchors.length + " anchors in " + files_with_anchors + " files");
  for (const problem of problems) {
    console.error("anchor problem at " + problem.location + ": " + problem.reason);
  }
  return { anchors, problems };
}

// The anchors of one stop, already in file-then-position order.
function anchors_of_stop(anchors, tour_name, stop_id) {
  return anchors.filter((anchor) => anchor.tour_name === tour_name && anchor.stop_id === stop_id);
}

function compute_stamp(stop_anchors) {
  const joined_text = stop_anchors.map((anchor) => anchor.hashed_text).join("\n");
  return createHash("sha256").update(joined_text, "utf8").digest("hex").slice(0, 8);
}

// ---------------------------------------------------------------------------
// Tour files

function list_tour_file_names() {
  const file_names = [];
  for (const entry of fs.readdirSync(tours_dir)) {
    if (tour_file_pattern.test(entry)) file_names.push(entry);
  }
  file_names.sort(compare_strings);
  return file_names;
}

// Joins the markdown lines of a note or the intro. A null entry stands for a
// line that is not note text (a thread or figure line): it is dropped, and the
// blank lines around a run of such lines become one blank line, or none at the
// start or end, so the text reads as if those lines had never been there.
function join_note_lines(lines_with_gaps) {
  const kept_lines = [];
  let index = 0;
  while (index < lines_with_gaps.length) {
    if (lines_with_gaps[index] !== null) {
      kept_lines.push(lines_with_gaps[index]);
      index++;
      continue;
    }
    let has_blank_line_around_gap = false;
    while (kept_lines.length > 0 && kept_lines[kept_lines.length - 1].trim() === "") {
      kept_lines.pop();
      has_blank_line_around_gap = true;
    }
    while (index < lines_with_gaps.length && (lines_with_gaps[index] === null || lines_with_gaps[index].trim() === "")) {
      if (lines_with_gaps[index] !== null) has_blank_line_around_gap = true;
      index++;
    }
    const has_text_on_both_sides = kept_lines.length > 0 && index < lines_with_gaps.length;
    if (has_blank_line_around_gap && has_text_on_both_sides) kept_lines.push("");
  }
  return kept_lines.join("\n").trim();
}

// Splits a tour file into title, intro and stops. A `## ` line inside a fenced
// code block is not a stop heading. Thread lines (starting with `>`) are left
// out of the intro and the notes; figure lines are left out too and listed in
// `intro_figures` or the stop's `figures`. `lines` keeps the file as it is, so
// `stamp` writes thread and figure lines back unchanged.
function read_tour_file(file_name) {
  const tour_name = tour_file_pattern.exec(file_name)[1];
  const file_path = tours_dir + "/" + file_name;
  const text = fs.readFileSync(file_path, "utf8");
  let line_ending = "\n";
  if (text.includes("\r\n")) line_ending = "\r\n";
  const lines = text.split(/\r?\n/);

  let title = tour_name;
  const intro_lines = [];
  const intro_figures = [];
  const stops = [];
  let current_stop = null;
  let has_seen_title = false;
  let is_inside_fence = false;

  for (let line_index = 0; line_index < lines.length; line_index++) {
    const line = lines[line_index];
    const is_thread_line = line.startsWith(">");
    if (is_thread_line) {
      if (current_stop === null) {
        intro_lines.push(null);
      } else {
        current_stop.markdown_lines.push(null);
      }
      continue;
    }
    if (line.trim().startsWith("```")) is_inside_fence = !is_inside_fence;

    if (!has_seen_title && !is_inside_fence && line.startsWith("# Tour: ")) {
      title = line.slice("# Tour: ".length).trim();
      has_seen_title = true;
      continue;
    }
    if (!is_inside_fence && line.startsWith("## ")) {
      current_stop = {
        heading: line.slice(3).trim(),
        heading_line: line_index + 1,
        stop_id: null,
        written_stamp: null,
        id_line_index: null,
        markdown_lines: [],
        figures: [],
      };
      stops.push(current_stop);
      continue;
    }
    let figure_match = null;
    if (!is_inside_fence) figure_match = figure_line_pattern.exec(line.trim());
    if (figure_match !== null) {
      const figure = { line: line_index + 1, label: figure_match[1], file: figure_match[2] };
      if (current_stop === null) {
        intro_figures.push(figure);
        intro_lines.push(null);
      } else {
        current_stop.figures.push(figure);
        current_stop.markdown_lines.push(null);
      }
      continue;
    }
    if (current_stop === null) {
      intro_lines.push(line);
      continue;
    }
    // The first non-blank line under a heading is the stop id line; thread and
    // figure lines above it count as blank.
    const has_only_blank_lines_so_far = current_stop.markdown_lines.every((markdown_line) => markdown_line === null || markdown_line.trim() === "");
    if (current_stop.id_line_index === null && has_only_blank_lines_so_far) {
      const id_match = stop_id_line_pattern.exec(line.trim());
      if (id_match !== null) {
        current_stop.stop_id = id_match[1];
        if (id_match[2] !== undefined) current_stop.written_stamp = id_match[2];
        current_stop.id_line_index = line_index;
        continue;
      }
    }
    current_stop.markdown_lines.push(line);
  }

  if (!has_seen_title) {
    console.error(file_name + ": no `# Tour: <title>` line, using the tour name as title");
  }
  const stops_with_id = [];
  for (const stop of stops) {
    if (stop.stop_id === null) {
      console.error(file_name + ":" + stop.heading_line + ": stop \"" + stop.heading + "\" has no `<stop-id>` line under its heading, skipped");
      continue;
    }
    stop.number = stops_with_id.length + 1;
    stop.markdown = join_note_lines(stop.markdown_lines);
    stops_with_id.push(stop);
  }

  return {
    tour_name,
    file_name,
    file_path,
    line_ending,
    lines,
    title,
    intro_markdown: join_note_lines(intro_lines),
    intro_figures,
    stops: stops_with_id,
  };
}

function figure_file_exists(figure) {
  return fs.existsSync(tours_dir + "/" + figure.file);
}

function read_all_tours() {
  const tours = list_tour_file_names().map(read_tour_file);
  console.log("read " + tours.length + " tour files from " + tours_dir);
  return tours;
}

// Status of one stop: "ok", "stale" or "not found", with its anchors.
function evaluate_stop(stop, tour_name, anchors) {
  const stop_anchors = anchors_of_stop(anchors, tour_name, stop.stop_id);
  if (stop_anchors.length === 0) {
    return { stop, status: "not found", current_stamp: null, stop_anchors };
  }
  const current_stamp = compute_stamp(stop_anchors);
  if (stop.written_stamp === current_stamp) {
    return { stop, status: "ok", current_stamp, stop_anchors };
  }
  return { stop, status: "stale", current_stamp, stop_anchors };
}

// Anchors whose tour has no tour file, or whose stop id the tour file lacks.
function find_unlisted_anchors(anchors, tours) {
  const listed_keys = new Set();
  for (const tour of tours) {
    for (const stop of tour.stops) listed_keys.add(tour.tour_name + "/" + stop.stop_id);
  }
  return anchors.filter((anchor) => !listed_keys.has(anchor.tour_name + "/" + anchor.stop_id));
}

// ---------------------------------------------------------------------------
// check

function describe_missing_figure(tour, figure) {
  return "                MISSING FIGURE tours/" + figure.file + " (linked at tours/" + tour.file_name + ":" + figure.line + ")";
}

function run_check() {
  const { anchors, problems } = read_all_anchors(console.log);
  const tours = read_all_tours();
  let ok_count = 0;
  let stale_count = 0;
  let not_found_count = 0;
  let missing_figure_count = 0;

  for (const tour of tours) {
    console.log("");
    console.log("tour " + tour.tour_name + " (tours/" + tour.file_name + "): " + tour.title);
    for (const figure of tour.intro_figures) {
      if (figure_file_exists(figure)) continue;
      missing_figure_count++;
      console.log(describe_missing_figure(tour, figure));
    }
    for (const stop of tour.stops) {
      const result = evaluate_stop(stop, tour.tour_name, anchors);
      const number_text = String(stop.number).padStart(3);
      let detail = "";
      if (result.status === "ok") {
        ok_count++;
      } else if (result.status === "stale") {
        stale_count++;
        if (stop.written_stamp === null) {
          detail = "  (no stamp yet, code is " + result.current_stamp + ")";
        } else {
          detail = "  (stamp " + stop.written_stamp + ", code is now " + result.current_stamp + ")";
        }
      } else {
        not_found_count++;
        detail = "  (no anchor `// TOUR " + tour.tour_name + "/" + stop.stop_id + "` in the source)";
      }
      const status_text = result.status === "ok" ? "ok" : result.status.toUpperCase();
      console.log(number_text + "  " + status_text.padEnd(9) + "  " + stop.stop_id + detail);
      for (const anchor of result.stop_anchors) {
        console.log("                " + anchor.relative_path + ":" + anchor.node_start_line);
      }
      for (const figure of stop.figures) {
        if (figure_file_exists(figure)) continue;
        missing_figure_count++;
        console.log(describe_missing_figure(tour, figure));
      }
    }
  }

  const unlisted_anchors = find_unlisted_anchors(anchors, tours);
  if (unlisted_anchors.length > 0) {
    console.log("");
    console.log("anchors listed in no tour file:");
    for (const anchor of unlisted_anchors) {
      console.log("  " + anchor.relative_path + ":" + anchor.anchor_line + "  // TOUR " + anchor.tour_name + "/" + anchor.stop_id);
    }
  }

  console.log("");
  console.log(
    "summary: " + ok_count + " ok, " + stale_count + " stale, " + not_found_count + " not found, "
      + unlisted_anchors.length + " unlisted anchors, " + problems.length + " anchor problems",
  );
  if (missing_figure_count > 0) {
    console.log(missing_figure_count + " figure files missing, see MISSING FIGURE above");
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// stamp

function run_stamp(command_arguments) {
  if (command_arguments.length < 2) {
    console.error("stamp needs a tour name and at least one stop id: stamp <tour-name> <stop-id> [<stop-id>...]");
    process.exitCode = 1;
    return;
  }
  const tour_name = command_arguments[0];
  const stop_ids = command_arguments.slice(1);
  const file_name = "tour-" + tour_name + ".md";
  if (!fs.existsSync(tours_dir + "/" + file_name)) {
    console.error("no tour file " + tours_dir + "/" + file_name);
    process.exitCode = 1;
    return;
  }

  const { anchors } = read_all_anchors(console.log);
  const tour = read_tour_file(file_name);
  let has_changed_lines = false;

  for (const stop_id of stop_ids) {
    const stop = tour.stops.find((candidate) => candidate.stop_id === stop_id);
    if (stop === undefined) {
      console.error("not stamped " + stop_id + ": " + file_name + " has no stop with this id");
      process.exitCode = 1;
      continue;
    }
    const stop_anchors = anchors_of_stop(anchors, tour_name, stop_id);
    if (stop_anchors.length === 0) {
      console.error("not stamped " + stop_id + ": no anchor `// TOUR " + tour_name + "/" + stop_id + "` in the source");
      process.exitCode = 1;
      continue;
    }
    const new_stamp = compute_stamp(stop_anchors);
    tour.lines[stop.id_line_index] = "`" + stop_id + "` " + new_stamp;
    has_changed_lines = true;
    const old_stamp_text = stop.written_stamp === null ? "(none)" : stop.written_stamp;
    console.log("stamped " + stop_id + ": " + old_stamp_text + " -> " + new_stamp);
  }

  if (has_changed_lines) {
    fs.writeFileSync(tour.file_path, tour.lines.join(tour.line_ending), "utf8");
    console.log("wrote " + tour.file_path);
  }
}

// ---------------------------------------------------------------------------
// Markdown: paragraphs, inline code, bold, italics, links, bullet and numbered
// lists, fenced code, tables and images.

function escape_html(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}

// Expects text that is already HTML-escaped. Italics need a non-word character
// on both sides, so snake_case names keep their underscores.
function render_emphasis(escaped_text) {
  return escaped_text
    .replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w*])\*([^*\s](?:[^*]*?[^*\s])?)\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_([^_\s](?:[^_]*?[^_\s])?)_(?!\w)/g, "$1<em>$2</em>");
}

// Code spans, images and links are rendered first and parked behind
// placeholders, so emphasis never reaches into code or URLs.
function render_inline(text) {
  const parked_html = [];
  function park(html) {
    parked_html.push(html);
    return "\u0000" + (parked_html.length - 1) + "\u0000";
  }
  let result = text.replace(/`([^`]+)`/g, (whole, code) => park("<code>" + escape_html(code) + "</code>"));
  result = escape_html(result);
  result = result.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, alt_text, source) => park("<img alt=\"" + alt_text + "\" src=\"" + source + "\">"));
  result = result.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label, target) => park("<a href=\"" + target + "\">" + render_emphasis(label) + "</a>"));
  result = render_emphasis(result);
  while (result.includes("\u0000")) {
    result = result.replace(/\u0000(\d+)\u0000/g, (whole, index) => parked_html[Number(index)]);
  }
  return result;
}

const bullet_item_pattern = /^\s*[-*]\s+(.*)$/;
const numbered_item_pattern = /^\s*(\d+)[.)]\s+(.*)$/;
const table_separator_pattern = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function is_table_start(lines, index) {
  if (!lines[index].trim().startsWith("|")) return false;
  if (index + 1 >= lines.length) return false;
  return table_separator_pattern.test(lines[index + 1]);
}

function starts_other_block(lines, index) {
  const line = lines[index];
  if (line.trim().startsWith("```")) return true;
  if (bullet_item_pattern.test(line)) return true;
  if (numbered_item_pattern.test(line)) return true;
  return is_table_start(lines, index);
}

function split_table_row(line) {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

// Items of one list: lines matching `item_pattern`, their continuation lines,
// and further items after a single blank line.
function collect_list_items(lines, start_index, item_pattern, text_group) {
  const items = [];
  let index = start_index;
  while (index < lines.length) {
    const line = lines[index];
    const match = item_pattern.exec(line);
    if (match !== null) {
      items.push(match[text_group]);
      index++;
      continue;
    }
    if (line.trim() === "") {
      const next_is_item = index + 1 < lines.length && item_pattern.test(lines[index + 1]);
      if (!next_is_item) break;
      index++;
      continue;
    }
    if (starts_other_block(lines, index)) break;
    items[items.length - 1] += " " + line.trim();
    index++;
  }
  return { items, next_index: index };
}

function render_markdown(markdown_text) {
  const lines = markdown_text.split(/\r?\n/);
  const html_parts = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim() === "") {
      index++;
      continue;
    }

    if (line.trim().startsWith("```")) {
      const code_lines = [];
      index++;
      while (index < lines.length && !lines[index].trim().startsWith("```")) {
        code_lines.push(lines[index]);
        index++;
      }
      index++;
      html_parts.push("<pre><code>" + escape_html(code_lines.join("\n")) + "</code></pre>");
      continue;
    }

    if (is_table_start(lines, index)) {
      const header_cells = split_table_row(line);
      index += 2;
      const body_rows = [];
      while (index < lines.length && lines[index].trim().startsWith("|")) {
        body_rows.push(split_table_row(lines[index]));
        index++;
      }
      let table_html = "<table><thead><tr>";
      for (const cell of header_cells) table_html += "<th>" + render_inline(cell) + "</th>";
      table_html += "</tr></thead><tbody>";
      for (const row of body_rows) {
        table_html += "<tr>";
        for (const cell of row) table_html += "<td>" + render_inline(cell) + "</td>";
        table_html += "</tr>";
      }
      table_html += "</tbody></table>";
      html_parts.push(table_html);
      continue;
    }

    if (bullet_item_pattern.test(line)) {
      const list = collect_list_items(lines, index, bullet_item_pattern, 1);
      index = list.next_index;
      html_parts.push("<ul>" + list.items.map((item) => "<li>" + render_inline(item) + "</li>").join("") + "</ul>");
      continue;
    }

    const numbered_match = numbered_item_pattern.exec(line);
    if (numbered_match !== null) {
      const list = collect_list_items(lines, index, numbered_item_pattern, 2);
      index = list.next_index;
      let start_attribute = "";
      if (numbered_match[1] !== "1") start_attribute = " start=\"" + numbered_match[1] + "\"";
      html_parts.push("<ol" + start_attribute + ">" + list.items.map((item) => "<li>" + render_inline(item) + "</li>").join("") + "</ol>");
      continue;
    }

    const paragraph_lines = [line.trim()];
    index++;
    while (index < lines.length && lines[index].trim() !== "" && !starts_other_block(lines, index)) {
      paragraph_lines.push(lines[index].trim());
      index++;
    }
    html_parts.push("<p>" + render_inline(paragraph_lines.join("\n")) + "</p>");
  }
  return html_parts.join("\n");
}

// ---------------------------------------------------------------------------
// build

function read_git_state() {
  try {
    const short_hash = execFileSync("git", ["-C", tablet_dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const status_output = execFileSync("git", ["-C", tablet_dir, "status", "--porcelain", "--", "src"], { encoding: "utf8" });
    return { short_hash, has_uncommitted_source_changes: status_output.trim() !== "" };
  } catch (error) {
    console.error("could not read the git state of " + tablet_dir + ", the page will say so: " + error.message);
    return { short_hash: null, has_uncommitted_source_changes: false };
  }
}

function format_local_date_time(date) {
  const two_digits = (value) => String(value).padStart(2, "0");
  return date.getFullYear() + "-" + two_digits(date.getMonth() + 1) + "-" + two_digits(date.getDate())
    + " " + two_digits(date.getHours()) + ":" + two_digits(date.getMinutes());
}

// ---------------------------------------------------------------------------
// Syntax highlighting of code blocks: the TypeScript scanner cuts the shown
// text into tokens, each token gets a `tok-...` class or none, and the result
// is split per line so a block can fold at any line.

function is_trivia_kind(kind) {
  if (kind === ts.SyntaxKind.WhitespaceTrivia) return true;
  if (kind === ts.SyntaxKind.NewLineTrivia) return true;
  if (kind === ts.SyntaxKind.SingleLineCommentTrivia) return true;
  if (kind === ts.SyntaxKind.MultiLineCommentTrivia) return true;
  if (kind === ts.SyntaxKind.ShebangTrivia) return true;
  if (kind === ts.SyntaxKind.ConflictMarkerTrivia) return true;
  return false;
}

function is_keyword_kind(kind) {
  return kind >= ts.SyntaxKind.FirstKeyword && kind <= ts.SyntaxKind.LastKeyword;
}

// Contextual keywords (`type`, `get`, `from`, `number`, ...) are also valid
// names, unlike reserved words such as `if` or `return`.
function is_contextual_keyword_kind(kind) {
  return kind >= ts.SyntaxKind.FirstContextualKeyword && kind <= ts.SyntaxKind.LastContextualKeyword;
}

// After a token of one of these kinds an expression has just ended, so a `/`
// is a division; after any other token a `/` starts a regex literal.
function ends_an_expression(kind) {
  if (kind === ts.SyntaxKind.Identifier) return true;
  if (kind === ts.SyntaxKind.PrivateIdentifier) return true;
  if (kind === ts.SyntaxKind.NumericLiteral) return true;
  if (kind === ts.SyntaxKind.BigIntLiteral) return true;
  if (kind === ts.SyntaxKind.StringLiteral) return true;
  if (kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral) return true;
  if (kind === ts.SyntaxKind.TemplateTail) return true;
  if (kind === ts.SyntaxKind.RegularExpressionLiteral) return true;
  if (kind === ts.SyntaxKind.CloseParenToken) return true;
  if (kind === ts.SyntaxKind.CloseBracketToken) return true;
  if (kind === ts.SyntaxKind.CloseBraceToken) return true;
  if (kind === ts.SyntaxKind.PlusPlusToken) return true;
  if (kind === ts.SyntaxKind.MinusMinusToken) return true;
  if (kind === ts.SyntaxKind.ThisKeyword) return true;
  if (kind === ts.SyntaxKind.SuperKeyword) return true;
  if (kind === ts.SyntaxKind.TrueKeyword) return true;
  if (kind === ts.SyntaxKind.FalseKeyword) return true;
  if (kind === ts.SyntaxKind.NullKeyword) return true;
  if (kind === ts.SyntaxKind.UndefinedKeyword) return true;
  if (is_contextual_keyword_kind(kind)) return true;
  return false;
}

// Cuts `text` into raw tokens { start, end, kind }, trivia included, that
// cover the text without gaps. The scanner is fed only the shown text, which
// may be a fragment of a file; the rescans the parser would normally ask for
// are done here: `}` that closes a `${` of a template continues the template,
// and `/` where no expression has just ended is a regex literal. A `>` is never
// rescanned, so `>>` and `>=` come out as separate tokens. Text the scanner
// does not cover, or the rest after a scanner failure, is one token of kind
// Unknown.
function scan_typescript_tokens(text) {
  const raw_tokens = [];
  let covered_end = 0;
  function push_token(start, end, kind) {
    if (start > covered_end) raw_tokens.push({ start: covered_end, end: start, kind: ts.SyntaxKind.Unknown });
    raw_tokens.push({ start, end, kind });
    covered_end = end;
  }

  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  // One entry per open `{` or open template `${`, so a `}` knows what it closes.
  const open_brace_stack = [];
  let previous_significant_kind = null;
  try {
    while (true) {
      let kind = scanner.scan();
      if (kind === ts.SyntaxKind.EndOfFileToken) break;
      if (kind === ts.SyntaxKind.CloseBraceToken) {
        const closed_brace = open_brace_stack.pop();
        if (closed_brace === "template") {
          kind = scanner.reScanTemplateToken(false);
          if (kind === ts.SyntaxKind.TemplateMiddle) open_brace_stack.push("template");
        }
      } else if (kind === ts.SyntaxKind.OpenBraceToken) {
        open_brace_stack.push("brace");
      } else if (kind === ts.SyntaxKind.TemplateHead) {
        open_brace_stack.push("template");
      } else if (kind === ts.SyntaxKind.SlashToken || kind === ts.SyntaxKind.SlashEqualsToken) {
        const is_division = previous_significant_kind !== null && ends_an_expression(previous_significant_kind);
        if (!is_division) kind = scanner.reScanSlashToken();
      }
      const start = scanner.getTokenStart();
      const end = scanner.getTokenEnd();
      if (start < covered_end || end <= start) break;
      push_token(start, end, kind);
      if (!is_trivia_kind(kind)) previous_significant_kind = kind;
    }
  } catch (error) {
    // The rest of the text is added below as one plain token.
  }
  if (covered_end < text.length) raw_tokens.push({ start: covered_end, end: text.length, kind: ts.SyntaxKind.Unknown });
  return raw_tokens;
}

// The index of the next token after `index` that is not trivia, or -1.
function next_significant_index(raw_tokens, index) {
  for (let next_index = index + 1; next_index < raw_tokens.length; next_index++) {
    if (!is_trivia_kind(raw_tokens[next_index].kind)) return next_index;
  }
  return -1;
}

// The index of the last token before `index` that is not trivia, or -1.
function previous_significant_index(raw_tokens, index) {
  for (let previous_index = index - 1; previous_index >= 0; previous_index--) {
    if (!is_trivia_kind(raw_tokens[previous_index].kind)) return previous_index;
  }
  return -1;
}

function is_primitive_type_keyword_kind(kind) {
  if (kind === ts.SyntaxKind.AnyKeyword) return true;
  if (kind === ts.SyntaxKind.UnknownKeyword) return true;
  if (kind === ts.SyntaxKind.NeverKeyword) return true;
  if (kind === ts.SyntaxKind.NumberKeyword) return true;
  if (kind === ts.SyntaxKind.BigIntKeyword) return true;
  if (kind === ts.SyntaxKind.BooleanKeyword) return true;
  if (kind === ts.SyntaxKind.StringKeyword) return true;
  if (kind === ts.SyntaxKind.SymbolKeyword) return true;
  if (kind === ts.SyntaxKind.ObjectKeyword) return true;
  return false;
}

// Tokens after which a contextual keyword other than a primitive type is used
// as a name: `const type`, `let out`.
function declares_a_name(kind) {
  if (kind === ts.SyntaxKind.ConstKeyword) return true;
  if (kind === ts.SyntaxKind.LetKeyword) return true;
  if (kind === ts.SyntaxKind.VarKeyword) return true;
  return false;
}

// Tokens before which a contextual keyword other than a primitive type is used
// as a name: `f(type, out)`, `type === "x"`, `out.length`, `out = []`,
// `{ type, out }`.
function follows_a_name(kind) {
  if (kind === ts.SyntaxKind.CommaToken) return true;
  if (kind === ts.SyntaxKind.CloseParenToken) return true;
  if (kind === ts.SyntaxKind.CloseBracketToken) return true;
  if (kind === ts.SyntaxKind.CloseBraceToken) return true;
  if (kind === ts.SyntaxKind.SemicolonToken) return true;
  if (kind === ts.SyntaxKind.DotToken) return true;
  if (kind === ts.SyntaxKind.QuestionDotToken) return true;
  if (kind === ts.SyntaxKind.EqualsToken) return true;
  if (kind === ts.SyntaxKind.EqualsEqualsToken) return true;
  if (kind === ts.SyntaxKind.EqualsEqualsEqualsToken) return true;
  if (kind === ts.SyntaxKind.ExclamationEqualsToken) return true;
  if (kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) return true;
  return false;
}

// The `tok-...` class name of one token, or null for plain text.
// Any keyword right after `.` or `?.` is a property name (`map.delete(...)`).
// A contextual keyword right before `:` is a name (`{ type: ... }`), and so is
// one that is not a primitive type and stands where a name stands (see
// `declares_a_name` and `follows_a_name`); a name is classified like an
// identifier. These are guesses from the neighbouring tokens, not a parse.
function classify_token(raw_tokens, index) {
  const kind = raw_tokens[index].kind;
  const SyntaxKind = ts.SyntaxKind;
  if (kind === SyntaxKind.SingleLineCommentTrivia || kind === SyntaxKind.MultiLineCommentTrivia) return "comment";
  if (kind === SyntaxKind.StringLiteral || kind === SyntaxKind.RegularExpressionLiteral) return "string";
  if (kind === SyntaxKind.NoSubstitutionTemplateLiteral || kind === SyntaxKind.TemplateHead) return "string";
  if (kind === SyntaxKind.TemplateMiddle || kind === SyntaxKind.TemplateTail) return "string";
  if (kind === SyntaxKind.NumericLiteral || kind === SyntaxKind.BigIntLiteral) return "number";
  if (kind === SyntaxKind.TrueKeyword || kind === SyntaxKind.FalseKeyword) return "constant";
  if (kind === SyntaxKind.NullKeyword || kind === SyntaxKind.UndefinedKeyword) return "constant";

  const previous_index = previous_significant_index(raw_tokens, index);
  const next_index = next_significant_index(raw_tokens, index);
  let previous_kind = null;
  if (previous_index !== -1) previous_kind = raw_tokens[previous_index].kind;
  let next_kind = null;
  if (next_index !== -1) next_kind = raw_tokens[next_index].kind;

  let is_name = kind === SyntaxKind.Identifier;
  const is_after_dot = previous_kind === SyntaxKind.DotToken || previous_kind === SyntaxKind.QuestionDotToken;
  if (is_keyword_kind(kind) && is_after_dot) is_name = true;
  if (is_contextual_keyword_kind(kind)) {
    if (next_kind === SyntaxKind.ColonToken) is_name = true;
    if (!is_primitive_type_keyword_kind(kind)) {
      if (previous_kind !== null && declares_a_name(previous_kind)) is_name = true;
      if (next_kind !== null && follows_a_name(next_kind)) is_name = true;
    }
  }
  if (!is_name) {
    if (is_keyword_kind(kind)) return "keyword";
    return null;
  }

  const name_text = raw_tokens[index].text;
  const first_character = name_text.charAt(0);
  const starts_uppercase = first_character !== first_character.toLowerCase();
  if (starts_uppercase) return "type";
  if (next_kind === SyntaxKind.OpenParenToken) return "function";
  if (previous_kind === SyntaxKind.FunctionKeyword) return "function";
  return null;
}

// Highlighted HTML of `text`, one string per line of `text`. A token that
// spans lines is closed at each line end and reopened on the next line, so any
// slice of the lines is balanced HTML.
function highlight_typescript_lines(text) {
  const raw_tokens = scan_typescript_tokens(text);
  for (const raw_token of raw_tokens) raw_token.text = text.slice(raw_token.start, raw_token.end);
  const joined_text = raw_tokens.map((raw_token) => raw_token.text).join("");
  if (joined_text !== text) {
    console.error("syntax highlighting: the tokens do not cover the text, the block is shown without colours");
    return text.split("\n").map(escape_html);
  }

  const line_parts = [[]];
  for (let index = 0; index < raw_tokens.length; index++) {
    const class_name = classify_token(raw_tokens, index);
    const pieces = raw_tokens[index].text.split("\n");
    for (let piece_index = 0; piece_index < pieces.length; piece_index++) {
      if (piece_index > 0) line_parts.push([]);
      const piece = pieces[piece_index];
      if (piece === "") continue;
      let piece_html = escape_html(piece);
      if (class_name !== null) piece_html = "<span class=\"tok-" + class_name + "\">" + piece_html + "</span>";
      line_parts[line_parts.length - 1].push(piece_html);
    }
  }
  return line_parts.map((parts) => parts.join(""));
}

// ---------------------------------------------------------------------------
// What `build` and `json` both show of a tour, collected once: per stop its
// status, its code blocks with highlighted lines, and its figures.

// One code block: the code an anchor marks, highlighted, and where it folds.
function collect_code_block(anchor) {
  const code_text = anchor.display_lines.join("\n");
  const highlighted_lines = highlight_typescript_lines(code_text);
  let shown_line_count = highlighted_lines.length;
  if (highlighted_lines.length > fold_after_lines + fold_margin_lines) shown_line_count = fold_after_lines;
  return {
    file: anchor.relative_path,
    first_line: anchor.node_start_line,
    label: anchor.relative_path + ":" + anchor.node_start_line,
    prose_markdown: anchor.prose_markdown,
    code_text,
    highlighted_lines,
    shown_line_count,
  };
}

function collect_figure(figure) {
  return {
    line: figure.line,
    label: figure.label,
    file: figure.file,
    is_present: figure_file_exists(figure),
  };
}

function collect_tour_view(tour, anchors) {
  const stop_views = [];
  for (const stop of tour.stops) {
    const result = evaluate_stop(stop, tour.tour_name, anchors);
    stop_views.push({
      stop,
      status: result.status,
      current_stamp: result.current_stamp,
      code_blocks: result.stop_anchors.map(collect_code_block),
      figures: stop.figures.map(collect_figure),
    });
  }
  return {
    tour,
    intro_figures: tour.intro_figures.map(collect_figure),
    stop_views,
  };
}

function format_git_state(git_state) {
  if (git_state.short_hash === null) return "git state unknown";
  let git_text = "git " + git_state.short_hash;
  if (git_state.has_uncommitted_source_changes) git_text += " with uncommitted changes";
  return git_text;
}

// ---------------------------------------------------------------------------
// The page

function render_code_block(code_block) {
  const lines = code_block.highlighted_lines;
  let body_html = "";
  if (code_block.shown_line_count < lines.length) {
    const shown_lines = lines.slice(0, code_block.shown_line_count);
    const folded_lines = lines.slice(code_block.shown_line_count);
    body_html = "<pre><code>" + shown_lines.join("\n") + "</code></pre>"
      + "<details><summary>show " + folded_lines.length + " more lines</summary>"
      + "<pre class=\"folded\"><code>" + folded_lines.join("\n") + "</code></pre></details>";
  } else {
    body_html = "<pre><code>" + lines.join("\n") + "</code></pre>";
  }
  return "<figure class=\"code-block\"><figcaption>" + escape_html(code_block.label) + "</figcaption>" + body_html + "</figure>";
}

// The page is in `docs/`, the figure file in `tours/`.
function render_figure(figure) {
  if (!figure.is_present) {
    return "<div class=\"missing-bar\">Figure not found: <code>tours/" + escape_html(figure.file) + "</code> (" + render_inline(figure.label) + ")</div>";
  }
  return "<figure class=\"tour-figure\"><figcaption>" + render_inline(figure.label) + "</figcaption>"
    + "<iframe sandbox=\"allow-scripts\" src=\"../tours/" + escape_html(figure.file) + "\" title=\"" + escape_html(figure.label) + "\" loading=\"lazy\"></iframe></figure>";
}

function render_stop(stop_view, tour_name) {
  const stop = stop_view.stop;
  const parts = [];
  parts.push("<section class=\"stop\" id=\"" + stop.stop_id + "\">");
  parts.push("<h2><span class=\"stop-number\">" + stop.number + ".</span> " + render_inline(stop.heading) + "</h2>");
  if (stop_view.status === "stale") {
    let stamp_detail = "stamp " + stop.written_stamp + ", code now " + stop_view.current_stamp;
    if (stop.written_stamp === null) stamp_detail = "never stamped, code now " + stop_view.current_stamp;
    parts.push("<div class=\"stale-bar\">The code below changed since this text was written. <span class=\"stamp\">(" + stamp_detail + ")</span></div>");
  }
  if (stop_view.status === "not found") {
    parts.push("<div class=\"missing-bar\">Not found: no anchor <code>// TOUR " + escape_html(tour_name + "/" + stop.stop_id) + "</code> in the source.</div>");
  }
  const prose_parts = [];
  for (const code_block of stop_view.code_blocks) {
    if (code_block.prose_markdown.trim() !== "") prose_parts.push(code_block.prose_markdown);
  }
  if (prose_parts.length > 0) {
    parts.push("<div class=\"prose from-code\">" + render_markdown(prose_parts.join("\n\n")) + "</div>");
  }
  if (stop.markdown !== "") {
    parts.push("<div class=\"prose from-tour\">" + render_markdown(stop.markdown) + "</div>");
  }
  for (const figure of stop_view.figures) parts.push(render_figure(figure));
  for (const code_block of stop_view.code_blocks) parts.push(render_code_block(code_block));
  parts.push("</section>");
  return parts.join("\n");
}

const page_css = `
:root {
  --text: #1f2328; --muted: #656d76; --line: #d0d7de; --background: #ffffff; --panel: #f6f8fa;
  --link: #0969da; --open: #9a6700; --mark: #fff3b0; --mismatch: #cf222e; --mismatch-background: #ffebe9;
  --token-keyword: #cf222e; --token-string: #0a3069; --token-comment: #6e7781; --token-number: #0550ae;
  --token-function: #8250df; --token-type: #953800;
}
@media (prefers-color-scheme: dark) {
  :root {
    --text: #e6edf3; --muted: #8d96a0; --line: #30363d; --background: #0d1117; --panel: #161b22;
    --link: #4493f8; --open: #d29922; --mark: #5a4a00; --mismatch: #f85149; --mismatch-background: #3c1618;
    --token-keyword: #ff7b72; --token-string: #a5d6ff; --token-comment: #8b949e; --token-number: #79c0ff;
    --token-function: #d2a8ff; --token-type: #ffa657;
  }
}
* { box-sizing: border-box; }
html { scroll-padding-top: 48px; }
body { font: 15px/1.55 system-ui, sans-serif; color: var(--text); background: var(--background); margin: 0; }
a { color: var(--link); }
main { max-width: 1240px; margin: 0 auto; padding: 0 16px 16px; }
#top { font-size: 13px; color: var(--muted); margin-bottom: 8px; position: sticky; top: 0; z-index: 10; background: var(--background); padding: 6px 0; border-bottom: 1px solid var(--line); }
.stop-number { color: var(--muted); }
.stale-bar, .missing-bar { border-left: 4px solid; border-radius: 4px; padding: 6px 10px; margin: 0 0 1em; }
.stale-bar { background: var(--mark); border-color: var(--open); }
.missing-bar { background: var(--mismatch-background); border-color: var(--mismatch); }
.stamp { color: var(--muted); font-size: 13px; }
code { font-size: 13px; }
pre { background: var(--panel); padding: 8px 12px; overflow-x: auto; border-radius: 6px; }
table { border-collapse: collapse; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--line); padding: 4px 8px; vertical-align: top; }
blockquote { margin: 0 0 1em; padding: 0 12px; border-left: 3px solid var(--line); color: var(--muted); }
img { max-width: 100%; }
.code-block { margin: 1em 0; }
.code-block figcaption { font-size: 13px; color: var(--muted); margin-bottom: 2px; }
.code-block pre { margin: 0; }
.code-block details summary { cursor: pointer; font-size: 13px; color: var(--muted); padding: 4px 0; }
.code-block details pre { margin-top: 0; }
.tok-keyword { color: var(--token-keyword); }
.tok-string { color: var(--token-string); }
.tok-comment { color: var(--token-comment); }
.tok-number, .tok-constant { color: var(--token-number); }
.tok-function { color: var(--token-function); }
.tok-type { color: var(--token-type); }
`;

// Only in the page of a tour that has figures, so the page of a tour without
// any stays as it was.
const figure_css = `.tour-figure { margin: 1em 0; }
.tour-figure figcaption { font-size: 13px; color: var(--muted); margin-bottom: 2px; }
.tour-figure iframe { display: block; width: 100%; height: 560px; border: 1px solid var(--line); border-radius: 6px; background: var(--background); }
`;

function count_stop_statuses(stop_views) {
  let stale_count = 0;
  let not_found_count = 0;
  for (const stop_view of stop_views) {
    if (stop_view.status === "stale") stale_count++;
    if (stop_view.status === "not found") not_found_count++;
  }
  return { stale_count, not_found_count };
}

function render_tour_page(tour_view, git_state, built_at) {
  const tour = tour_view.tour;
  const { stale_count, not_found_count } = count_stop_statuses(tour_view.stop_views);
  const git_text = format_git_state(git_state);
  const counts_text = tour_view.stop_views.length + " stops, " + stale_count + " stale, " + not_found_count + " not found";
  let has_figures = tour_view.intro_figures.length > 0;
  for (const stop_view of tour_view.stop_views) {
    if (stop_view.figures.length > 0) has_figures = true;
  }
  let css = page_css;
  if (has_figures) css += figure_css;

  const parts = [];
  parts.push("<!doctype html>");
  parts.push("<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">");
  parts.push("<title>" + escape_html(tour.title) + "</title>");
  parts.push("<style>" + css + "</style></head><body><main>");
  parts.push("<div id=\"top\">Built " + escape_html(format_local_date_time(built_at)) + " from " + escape_html(git_text) + " · " + escape_html(counts_text) + "</div>");
  parts.push("<h1>" + render_inline(tour.title) + "</h1>");
  if (tour.intro_markdown !== "") {
    parts.push("<div class=\"prose intro\">" + render_markdown(tour.intro_markdown) + "</div>");
  }
  for (const figure of tour_view.intro_figures) parts.push(render_figure(figure));
  for (const stop_view of tour_view.stop_views) parts.push(render_stop(stop_view, tour.tour_name));
  parts.push("</main></body></html>");
  return parts.join("\n") + "\n";
}

function run_build() {
  const { anchors } = read_all_anchors(console.log);
  const tours = read_all_tours();
  const git_state = read_git_state();
  const built_at = new Date();
  for (const tour of tours) {
    const tour_view = collect_tour_view(tour, anchors);
    const output_path = docs_dir + "/tour-" + tour.tour_name + ".html";
    fs.writeFileSync(output_path, render_tour_page(tour_view, git_state, built_at), "utf8");
    const { stale_count, not_found_count } = count_stop_statuses(tour_view.stop_views);
    console.log("wrote " + output_path + " (" + tour_view.stop_views.length + " stops, " + stale_count + " stale, " + not_found_count + " not found)");
  }
}

// ---------------------------------------------------------------------------
// json: one tour for the review server, which draws it in its own page. The
// `*_html` fields are what `build` puts in docs/tour-<tour-name>.html, so both
// pages show the same thing. Line numbers are 1-based in the tour file as it is
// on disk, thread lines counted.

function figure_to_json(figure) {
  return { line: figure.line, label: figure.label, file: figure.file };
}

function code_block_to_json(code_block) {
  return {
    file: code_block.file,
    first_line: code_block.first_line,
    label: code_block.label,
    prose_markdown: code_block.prose_markdown,
    prose_html: render_markdown(code_block.prose_markdown),
    code_text: code_block.code_text,
    code_html: code_block.highlighted_lines.join("\n"),
    shown_line_count: code_block.shown_line_count,
  };
}

function stop_view_to_json(stop_view) {
  const stop = stop_view.stop;
  let state = stop_view.status;
  if (state === "not found") state = "not_found";
  return {
    stop_id: stop.stop_id,
    heading: stop.heading,
    heading_line: stop.heading_line,
    id_line: stop.id_line_index + 1,
    state,
    note_markdown: stop.markdown,
    note_html: render_markdown(stop.markdown),
    figures: stop_view.figures.map(figure_to_json),
    blocks: stop_view.code_blocks.map(code_block_to_json),
  };
}

function tour_view_to_json(tour_view, git_state, built_at) {
  const tour = tour_view.tour;
  return {
    tour_name: tour.tour_name,
    title: tour.title,
    built_at: format_local_date_time(built_at),
    git: format_git_state(git_state),
    intro_markdown: tour.intro_markdown,
    intro_html: render_markdown(tour.intro_markdown),
    intro_figures: tour_view.intro_figures.map(figure_to_json),
    stops: tour_view.stop_views.map(stop_view_to_json),
  };
}

// Prints the JSON and nothing else on stdout; progress lines go to stderr.
function run_json(command_arguments) {
  if (command_arguments.length !== 1) {
    console.error("json needs one tour name: json <tour-name>");
    process.exitCode = 1;
    return;
  }
  const tour_name = command_arguments[0];
  const file_name = "tour-" + tour_name + ".md";
  if (!tour_file_pattern.test(file_name) || !fs.existsSync(tours_dir + "/" + file_name)) {
    console.error("no tour file " + tours_dir + "/" + file_name);
    process.exitCode = 1;
    return;
  }

  const { anchors } = read_all_anchors(console.error);
  const tour = read_tour_file(file_name);
  const git_state = read_git_state();
  const built_at = new Date();
  const tour_view = collect_tour_view(tour, anchors);
  process.stdout.write(JSON.stringify(tour_view_to_json(tour_view, git_state, built_at)) + "\n");
}

// ---------------------------------------------------------------------------

const usage_text = "usage: node code_tour.mjs check | build | stamp <tour-name> <stop-id> [<stop-id>...] | json <tour-name>";
const [command, ...command_arguments] = process.argv.slice(2);
if (command === "check") {
  run_check();
} else if (command === "build") {
  run_build();
} else if (command === "stamp") {
  run_stamp(command_arguments);
} else if (command === "json") {
  run_json(command_arguments);
} else {
  console.error(usage_text);
  process.exitCode = 1;
}
