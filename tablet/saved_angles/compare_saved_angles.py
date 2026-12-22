"""One picture of two versions of a character at all its saved angles: a row per angle, the
"before" document, the "after" document, and the "after" one with the lines that moved marked
(red = only before, green = only after). Each row is zoomed in on the part that changed.

The angles are in saved_angles/<character>.json, next to this script. A `link` there is what the
drawing page's "Copy camera angle" button copies, pasted as it is: only its view (camera, eyes,
blink) is used. The host, the document or page, and the selection in it are replaced.

Both versions are drawn with the view settings (shading, layers) saved for the character's own
document link, so a difference between the two sides is a difference in the drawing. Nothing is
written to the server: the page's own saves are blocked here.

Needs a running tablet dev server.
Usage: python -u saved_angles/compare_saved_angles.py <character> --before <document> --after <document> --out <file.png>
Design: ~/notes/tasks/autodraw_ai_authored_drawing/docs-how-the-cheek-was-matched-to-a-painting.md
"""

import argparse
import base64
import io
import json
import logging
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont
from playwright.sync_api import Page, Route, sync_playwright

SCRIPT_DIR = Path(__file__).parent
WINDOW_SIZE = {"width": 1384, "height": 811}
PIXELS_PER_CSS_PIXEL = 2
CELL_SIZE = 900
LABEL_HEIGHT = 50
GAP = 10
# Grey levels, 0 to 255. The drawn lines are about 48, the darkest shading about 85.
LINE_IS_DARKER_THAN = 68
CHANGED_BY_MORE_THAN = 12
SMALLEST_ZOOMED_PIXELS = 450
ZOOM_MARGIN = 1.3
ONLY_BEFORE_COLOUR = (255, 80, 95)
ONLY_AFTER_COLOUR = (90, 215, 130)
BROWSERS_AT_ONCE = 3
LOAD_LIMIT_SECONDS = 25
# The page draws while its document and meshes are still loading: a picture counts once it came
# out the same this many times in a row.
SAME_PICTURE_COUNT = 4
POLL_MILLISECONDS = 250
SELECTION_PARAMETERS = ("stroke", "side", "select_layer", "strokes", "patch", "points")
READ_CANVAS_SCRIPT = """() => {
  window.debug_render_now();
  return document.getElementById("canvas").toDataURL("image/png");
}"""

log = logging.getLogger("compare_saved_angles")


@dataclass
class SavedAngle:
    name: str
    link: str


def read_saved_angles(character: str) -> list[SavedAngle]:
    record = json.loads((SCRIPT_DIR / f"{character}.json").read_text(encoding="utf-8"))
    return [SavedAngle(name=angle["name"], link=angle["link"]) for angle in record["angles"]]


def page_url_at_angle(server: str, document_name: str, angle: SavedAngle) -> str:
    link_query = urllib.parse.parse_qsl(urllib.parse.urlsplit(angle.link).query)
    replaced_names = ("document", "page", "layer", "user", "view", *SELECTION_PARAMETERS)
    view_query = [(name, value) for name, value in link_query if name not in replaced_names]
    query = urllib.parse.urlencode([("document", document_name), ("view", "picture"), *view_query], safe=",")
    return f"{server}/draw/?{query}"


def read_from_server(url: str) -> str:
    with urllib.request.urlopen(url, timeout=10) as response:
        return response.read().decode("utf-8")


def is_one_flat_colour(picture: Image.Image) -> bool:
    return all(low == high for low, high in picture.getextrema())


def picture_of_page(page: Page, url: str) -> Image.Image:
    page.goto(url)
    page.wait_for_function("window.debug_render_now !== undefined", timeout=LOAD_LIMIT_SECONDS * 1000)
    deadline = time.monotonic() + LOAD_LIMIT_SECONDS
    last_data_url = ""
    same_count = 0
    while time.monotonic() < deadline:
        data_url = page.evaluate(READ_CANVAS_SCRIPT)
        if data_url == last_data_url:
            same_count += 1
        else:
            same_count = 1
        last_data_url = data_url
        if same_count >= SAME_PICTURE_COUNT:
            picture = Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1]))).convert("RGB")
            if not is_one_flat_colour(picture):
                return picture
        page.wait_for_timeout(POLL_MILLISECONDS)
    raise RuntimeError(f"nothing drawn, or still changing, after {LOAD_LIMIT_SECONDS} s: {url}")


def draw_versions_at_angle(server: str, document_names: list[str], angle: SavedAngle, settings_text: str) -> list[Image.Image]:
    def answer_settings_request(route: Route) -> None:
        # A POST gets the same answer: the page believes it saved, the file stays as it is.
        route.fulfill(status=200, content_type="application/json", body=settings_text)

    def refuse_writes(route: Route) -> None:
        if route.request.method == "GET":
            route.fallback()
        else:
            route.abort()

    pictures: list[Image.Image] = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome", args=["--use-angle=d3d11"])
        context = browser.new_context(viewport=WINDOW_SIZE, device_scale_factor=PIXELS_PER_CSS_PIXEL)
        context.route("**/api/**", refuse_writes)
        # The route added last is asked first.
        context.route("**/api/page-view-settings/**", answer_settings_request)
        page = context.new_page()
        for document_name in document_names:
            pictures.append(picture_of_page(page, page_url_at_angle(server, document_name, angle)))
            log.info("drawn: %s, %s", angle.name, document_name)
        browser.close()
    return pictures


def zoom_box_around_change(before: Image.Image, after: Image.Image) -> tuple[int, int, int, int]:
    """A square around every pixel that changed, inside the picture; the middle square when none did."""
    difference = ImageChops.difference(before.convert("L"), after.convert("L"))
    changed_box = difference.point(lambda level: 255 if level > CHANGED_BY_MORE_THAN else 0).getbbox()
    if changed_box is None:
        changed_box = (0, 0, before.width, before.height)
    left, top, right, bottom = changed_box
    size = round(max(right - left, bottom - top, SMALLEST_ZOOMED_PIXELS) * ZOOM_MARGIN)
    size = min(size, before.width, before.height)
    square_left = max(0, min((left + right - size) // 2, before.width - size))
    square_top = max(0, min((top + bottom - size) // 2, before.height - size))
    return square_left, square_top, square_left + size, square_top + size


def mark_moved_lines(before: Image.Image, after: Image.Image) -> Image.Image:
    line_mask_before = before.convert("L").point(lambda level: 255 if level < LINE_IS_DARKER_THAN else 0)
    line_mask_after = after.convert("L").point(lambda level: 255 if level < LINE_IS_DARKER_THAN else 0)
    marked = after.copy()
    marked.paste(ONLY_BEFORE_COLOUR, mask=ImageChops.subtract(line_mask_before, line_mask_after))
    marked.paste(ONLY_AFTER_COLOUR, mask=ImageChops.subtract(line_mask_after, line_mask_before))
    return marked


def compose_picture(rows: list[list[Image.Image]], angles: list[SavedAngle], document_names: list[str]) -> Image.Image:
    column_step = CELL_SIZE + GAP
    row_step = LABEL_HEIGHT + CELL_SIZE + GAP
    sheet = Image.new("RGB", (3 * column_step - GAP, row_step * len(rows) - GAP), "black")
    pen = ImageDraw.Draw(sheet)
    font = ImageFont.truetype("arial.ttf", 30)
    for row_index, ((before, after), angle) in enumerate(zip(rows, angles)):
        top = row_index * row_step
        zoom_box = zoom_box_around_change(before, after)
        cells = [
            (f"{angle.name}, before: {document_names[0]}", before),
            (f"after: {document_names[1]}", after),
            ("moved lines: red before, green after", mark_moved_lines(before, after)),
        ]
        for column_index, (label, picture) in enumerate(cells):
            left = column_index * column_step
            pen.text((left + 12, top + 8), label, font=font, fill="white")
            zoomed = picture.crop(zoom_box).resize((CELL_SIZE, CELL_SIZE), Image.Resampling.LANCZOS)
            sheet.paste(zoomed, (left, top + LABEL_HEIGHT))
    return sheet


def main() -> None:
    parser = argparse.ArgumentParser(description="One picture of two versions of a character at all its saved angles.")
    parser.add_argument("character", help="names saved_angles/<character>.json and the view settings both versions are drawn with")
    parser.add_argument("--before", required=True, help="document name")
    parser.add_argument("--after", required=True, help="document name")
    parser.add_argument("--out", type=Path, required=True, help="the PNG to write")
    parser.add_argument("--server", default="http://localhost:5174")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")

    document_names = [args.before, args.after]
    for document_name in document_names:
        # The page opens an unknown name as a new, empty drawing.
        read_from_server(f"{args.server}/api/documents/{document_name}")
    settings_text = read_from_server(f"{args.server}/api/page-view-settings/autodraw_document_{args.character}")
    angles = read_saved_angles(args.character)
    with ThreadPoolExecutor(BROWSERS_AT_ONCE) as executor:
        rows = list(executor.map(lambda angle: draw_versions_at_angle(args.server, document_names, angle, settings_text), angles))
    sheet = compose_picture(rows, angles, document_names)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(args.out)
    log.info("written: %s (%d x %d)", args.out, sheet.width, sheet.height)


if __name__ == "__main__":
    main()
