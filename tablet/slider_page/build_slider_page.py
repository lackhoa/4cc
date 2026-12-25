"""Builds a slider page: one HTML file with a slider from today's drawing to a target, on a model
that can be turned freely. The standard way to show Khoa a change to a model before it is made.

    python -u slider_page/build_slider_page.py <config.json>
    python -u slider_page/test_slider_page.py <config.json>      always after a build

The config lies next to the trial documents; its paths are relative to it (~ works too):

    {
      "title": "Her face",
      "page": "~/notes/tasks/<slug>/figure-<topic>-slider.html",
      "today": "now.json",                     a document file, as in documents/
      "target": "target.json",                 the same points, lines and patches at other numbers
      "parts": [                               optional: a small slider each, next to the big one
        {"name": "brow", "label": "Brows", "document": "only_the_brows.json"}
      ],
      "pivot": [0, -0.045, 0],                 what the camera turns around, meters
      "distance": 0.45,                        how far the camera is, meters
      "show_above_meters": -0.27,              optional: leave out what is lower (faster)
      "opens_at": {"brow": 70}                 optional: percents the page opens at ("all" without parts)
      "recommended": {"brow": 70, "eye": 0}    optional: the percents you recommend, for every slider
    }

Khoa's picks: the review server (127.0.0.1:8737) adds every move of a small slider to
figure-<topic>-slider.picks.jsonl next to the page; the last line is the current pick. Read that
file instead of asking for the numbers, and never edit or delete it. The page opens on the last
pick, whatever link was used and however often it was rebuilt. "opens_at" is only the start, until
there is a pick. Do not move a small slider on Khoa's page yourself: that would be a pick too. A recommendation never goes into "opens_at", which is for Khoa's own numbers.
Never take a slider away that Khoa has used: its number would be lost.

A part's document is today's with only that part changed. All parts together must give the target.

What every slider page does, so that Khoa never has to learn a new one:
- One small slider per part, with its percentage. Above them one big slider, from "Today" to
  "These settings": where the small sliders stand. They stay where they are while it moves. It is
  continuous: every number of the drawing is blended. Without parts it goes from today to the target.
- A slider changes the numbers in the open drawing in place; the app loads the drawing only once.
- Left drag turns, right drag moves, wheel zooms, double-click goes back to the front. The camera
  stays where it is when a slider moves.
- All of it is one narrow panel in the top right corner, so the model keeps the window. "Less"
  folds it down to the big slider.
- With "recommended": a mark on each small slider shows the recommended percent, and the Recommended button
  moves all sliders there.
- A, or the Align button: the app's own snap to the nearest front, side or back view. No buttons
  for other fixed views: the model turns freely.
- Space flips between today and the big slider's position.
- Only the small sliders set Khoa's numbers. The big slider, today and the recommendation are
  previews; "Back to my numbers" returns, and the menu of earlier picks brings any older one back.
- The bar says when the numbers were saved, in red when they were not.
- The page's address holds the numbers and the camera, for a bookmark or a pasted link.
- It is the app's own picture view. Nothing can be edited, nothing is saved to a document.

What cannot be blended stops the build: another number of points or lines, or a point pinned to
another patch. The model stands still: loops (blink, hair) are left out.
"""
import argparse
import json
import logging
import re
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
TABLET_DIR = SCRIPT_DIR.parent
ESBUILD = TABLET_DIR / "node_modules/esbuild/bin/esbuild"
PAGE_SETTINGS_FILE = TABLET_DIR / "page_view_settings/autodraw_document_character-1.json"
APP_SCRIPT_TAG = '<script type="module" src="./main.ts"></script>'
# The review server fills this in when it serves the page (slider_page_picks.py there).
SAVED_PICKS_TAG = '<script id="saved_picks" type="application/json">null</script>'
# How far all the parts together may be from the target (meters, or a plain number for a fade).
PARTS_MISS_TARGET_LIMIT = 0.0005
# A blend of these makes no sense: they name things instead of measuring them.
NAMING_KEYS = {"id", "vertex", "patch", "stroke", "stroke_a", "stroke_b", "p0_vertex", "p3_vertex", "strokes"}

NumberPath = tuple[str | int, ...]


@dataclass
class SliderPart:
    name: str
    label: str
    document: Path


@dataclass
class SliderPageConfig:
    title: str
    page: Path
    today: Path
    target: Path
    parts: list[SliderPart]
    pivot: list[float]
    distance: float
    show_above_meters: float | None
    opens_at: dict[str, float]  # percent by slider name
    recommended: dict[str, float]  # percent by slider name, empty = no recommendation


@dataclass
class NumberChange:
    path: NumberPath
    step: float  # from today to the part's end


def read_slider_page_config(config_file: Path) -> SliderPageConfig:
    raw = json.loads(config_file.read_text(encoding="utf8"))
    folder = config_file.resolve().parent

    def path_from_config(text: str) -> Path:
        return folder / Path(text).expanduser()

    parts = [
        SliderPart(name=part["name"], label=part["label"], document=path_from_config(part["document"]))
        for part in raw.get("parts", [])
    ]
    return SliderPageConfig(
        title=raw["title"],
        page=path_from_config(raw["page"]),
        today=path_from_config(raw["today"]),
        target=path_from_config(raw["target"]),
        parts=parts,
        pivot=raw["pivot"],
        distance=raw["distance"],
        show_above_meters=raw.get("show_above_meters"),
        opens_at=raw.get("opens_at", {}),
        recommended=raw.get("recommended", {}),
    )


def run_esbuild(arguments: list[str]) -> None:
    subprocess.run(["node", str(ESBUILD), *arguments, "--bundle", "--log-level=warning"], cwd=TABLET_DIR, check=True)


def prepared_documents(config: SliderPageConfig, work_dir: Path) -> dict[str, dict]:
    documents = {"today": config.today, "target": config.target}
    for part in config.parts:
        documents[f"part:{part.name}"] = part.document
    output = work_dir / "prepared.json"
    job = {
        "documents": {name: str(path) for name, path in documents.items()},
        "show_above_meters": config.show_above_meters,
        "output": str(output),
    }
    job_file = work_dir / "job.json"
    job_file.write_text(json.dumps(job), encoding="utf8")
    bundle = work_dir / "prepare_slider_documents.mjs"
    run_esbuild(["slider_page/prepare_slider_documents.ts", "--platform=node", "--format=esm", f"--outfile={bundle}"])
    subprocess.run(["node", str(bundle), str(job_file)], cwd=TABLET_DIR, check=True)
    return json.loads(output.read_text(encoding="utf8"))


def values_by_path(node: object, path: NumberPath = ()) -> dict[NumberPath, object]:
    if isinstance(node, dict):
        children = list(node.items())
    elif isinstance(node, list):
        children = list(enumerate(node))
    else:
        return {path: node}
    values: dict[NumberPath, object] = {}
    for key, child in children:
        values.update(values_by_path(child, (*path, key)))
    return values


def is_blendable(path: NumberPath, value: object) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return not NAMING_KEYS.intersection(path[-2:])


def changes_between(name: str, today: dict[NumberPath, object], other: dict[NumberPath, object]) -> list[NumberChange]:
    paths_in_one_only = today.keys() ^ other.keys()
    if paths_in_one_only:
        examples = sorted(map(str, paths_in_one_only))[:5]
        raise ValueError(f"{name} does not have the same points, lines and patches as today, a slider cannot blend it: {examples}")
    changes = []
    for path, value in today.items():
        if other[path] == value:
            continue
        if not is_blendable(path, value):
            raise ValueError(f"{name} changes {path} from {value} to {other[path]}, a slider cannot blend that")
        changes.append(NumberChange(path=path, step=other[path] - value))
    return changes


def check_parts_give_target(today: dict[NumberPath, object], target: dict[NumberPath, object], changes_by_part: dict[str, list[NumberChange]]) -> None:
    all_parts = dict(today)
    for changes in changes_by_part.values():
        for change in changes:
            all_parts[change.path] += change.step
    misses = {path: abs(all_parts[path] - value) for path, value in target.items() if is_blendable(path, value)}
    worst = max(misses, key=misses.get)
    logging.info("all parts together miss the target by at most %.6f", misses[worst])
    if misses[worst] > PARTS_MISS_TARGET_LIMIT:
        raise ValueError(f"all parts together are not the target: {worst} is off by {misses[worst]}")


def slider_changes(config: SliderPageConfig, documents: dict[str, dict]) -> dict[str, list[NumberChange]]:
    values = {name: values_by_path(document["document"], ("document",)) for name, document in documents.items()}
    target_changes = changes_between("the target", values["today"], values["target"])
    if not target_changes:
        raise ValueError("the target is the same as today")
    if not config.parts:
        return {"all": target_changes}
    changes_by_part = {
        part.name: changes_between(f"part {part.name}", values["today"], values[f"part:{part.name}"])
        for part in config.parts
    }
    check_parts_give_target(values["today"], values["target"], changes_by_part)
    return changes_by_part


def script_tag(source: str) -> str:
    return "<script>" + source.replace("</script", "<\\/script") + "</script>"


def part_slider_html(part: SliderPart, recommended: dict[str, float]) -> str:
    recommended_mark = ""
    hint = ""
    if part.name in recommended:
        percent = recommended[part.name]
        # The thumb is 16 px wide, so its middle runs from 8 px to 8 px before the end.
        recommended_mark = f'<span class="recommended" style="left: calc(8px + (100% - 16px) * {percent / 100})"></span>'
        hint = f' title="Recommended: {percent}%"'
    slider = f'<input type="range" data-part="{part.name}" min="0" max="100" step="1" value="0">'
    return f'<label{hint}><span>{part.label}</span><span class="track">{slider}{recommended_mark}</span><output></output></label>'


def slider_page_html(config: SliderPageConfig, today: dict, changes_by_part: dict[str, list[NumberChange]], app_script: str) -> str:
    unknown_sliders = config.opens_at.keys() - changes_by_part.keys()
    if unknown_sliders:
        raise ValueError(f"opens_at names sliders the page does not have: {sorted(unknown_sliders)}")
    if config.recommended and config.recommended.keys() != changes_by_part.keys():
        raise ValueError(f"recommended needs a percent for exactly these sliders: {sorted(changes_by_part)}")
    page_data = {
        "today": today,
        "parts": {name: [[change.path, change.step] for change in changes] for name, changes in changes_by_part.items()},
        "settings": json.loads(PAGE_SETTINGS_FILE.read_text(encoding="utf8")),
        "opening_percents": config.opens_at,
        "recommended_percents": config.recommended,
        "labels": {part.name: part.label for part in config.parts},
        "opening_camera": {"pivot": dict(zip("xyz", config.pivot)), "yaw": 0, "pitch": 0, "distance": config.distance},
    }
    page_data_json = json.dumps(page_data, separators=(",", ":")).replace("</", "<\\/")
    bar = (SCRIPT_DIR / "slider_bar.html").read_text(encoding="utf8")
    right_end = "These settings" if config.parts else "Target"
    bar = bar.replace("<!-- right end -->", right_end)
    bar = bar.replace("<!-- part sliders -->", "".join(part_slider_html(part, config.recommended) for part in config.parts))
    style = "<style>" + (SCRIPT_DIR / "slider_page.css").read_text(encoding="utf8") + "</style>"
    body_end = "".join([
        bar,
        SAVED_PICKS_TAG,
        f'<script id="slider_page_data" type="application/json">{page_data_json}</script>',
        script_tag((SCRIPT_DIR / "before_app.js").read_text(encoding="utf8")),
        script_tag(app_script),
        script_tag((SCRIPT_DIR / "after_app.js").read_text(encoding="utf8")),
    ])
    html = (TABLET_DIR / "draw/index.html").read_text(encoding="utf8")
    if html.count(APP_SCRIPT_TAG) != 1:
        raise ValueError(f"draw/index.html no longer has one {APP_SCRIPT_TAG}")
    html = re.sub(r'\s*<link rel="manifest"[^>]*>', "", html)
    html = re.sub(r"<title>.*?</title>", lambda _: f"<title>{config.title}</title>", html)
    html = html.replace("</head>", style + "</head>")
    return html.replace(APP_SCRIPT_TAG, body_end)


def app_script_for_slider_page(config: SliderPageConfig, work_dir: Path) -> str:
    pivot = ",".join(str(value) for value in config.pivot)
    # The page is a file without a query, so the app's own is written into the bundle.
    query = f"?document=character-1&view=picture&pivot={pivot}&yaw=0&pitch=0&dist={config.distance}"
    output = work_dir / "app.js"
    run_esbuild(["draw/main.ts", "--minify", "--format=iife", f"--define:window.location.search={json.dumps(query)}", f"--outfile={output}"])
    return output.read_text(encoding="utf8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("config", type=Path)
    arguments = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")

    config = read_slider_page_config(arguments.config)
    with tempfile.TemporaryDirectory() as work_dir_name:
        work_dir = Path(work_dir_name)
        documents = prepared_documents(config, work_dir)
        changes_by_part = slider_changes(config, documents)
        for name, changes in changes_by_part.items():
            logging.info("slider %s changes %d numbers", name, len(changes))
        app_script = app_script_for_slider_page(config, work_dir)
    html = slider_page_html(config, documents["today"], changes_by_part, app_script)
    config.page.write_text(html, encoding="utf8")
    logging.info("wrote %s, %d KB", config.page, config.page.stat().st_size // 1024)


if __name__ == "__main__":
    main()
