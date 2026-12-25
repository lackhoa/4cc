"""Tests a built slider page in Chrome with a real mouse, and makes a picture sheet of it.

    python -u slider_page/test_slider_page.py <config.json>      the config it was built from

Writes slider-angles.png next to the config: rows today, 50 %, target; columns = angles.
Look at it before showing the page to Khoa: a line that breaks at one angle is only seen there.
Exit code 1 = something the page promises (build_slider_page.py) does not work.
"""
import argparse
import io
import json
import logging
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import Browser, Page, Playwright, sync_playwright

from build_slider_page import NumberPath, SliderPageConfig, is_blendable, read_slider_page_config, values_by_path

WINDOW = {"width": 1300, "height": 900}
IS_NEWEST_DRAWN = "typeof is_newest_drawn === 'function' && is_newest_drawn()"
SHOWN_PERCENTS = "Object.values(part_percents).join()"
# The app derives a pinned point again only when it is off by more than a small threshold.
SAME_NUMBER_LIMIT_METERS = 1e-6
# After the blend the app puts pinned points back on what they are pinned to, and the lines there
# follow: those numbers differ this little from the plain blend, whichever way the drawing is loaded.
PINS_SETTLE_WITHIN_METERS = 5e-4
# The app saves 2 s after a change and asks for a newer document every 2 s.
SAVE_AND_POLL_MS = 5000
CAMERA_NUMBERS = "[debug_camera.yaw, debug_camera.pitch, debug_camera.distance].map((number) => number.toFixed(3)).join(' ')"
REVIEW_SERVER = Path.home() / "notes/claude/skills/khoa-plan/review/plan_review_server.py"
SHEET_PERCENTS = [0, 50, 100]
SHEET_CELL = (410, 450)


@dataclass
class ViewAngle:
    yaw: float
    pitch: float


SHEET_ANGLES = [
    ViewAngle(yaw=0, pitch=0),
    ViewAngle(yaw=0.35, pitch=0),
    ViewAngle(yaw=0.75, pitch=0.05),
    ViewAngle(yaw=1.1, pitch=0),
    ViewAngle(yaw=1.5708, pitch=0),
    ViewAngle(yaw=-0.75, pitch=0),
    ViewAngle(yaw=0.3, pitch=0.5),
    ViewAngle(yaw=0.3, pitch=-0.5),
    ViewAngle(yaw=3.1416, pitch=0),
]


@dataclass
class CheckResult:
    name: str
    is_passed: bool


def launch_chrome(playwright: Playwright) -> Browser:
    return playwright.chromium.launch(channel="chrome", args=["--use-angle=d3d11"])


def open_page(browser: Browser, address: str) -> Page:
    page = browser.new_context(viewport=WINDOW).new_page()
    page.goto(address)
    wait_until_shown(page)
    return page


def wait_until_shown(page: Page) -> None:
    page.wait_for_function(IS_NEWEST_DRAWN)
    page.wait_for_timeout(400)


def model_picture(page: Page) -> Image.Image:
    # Without the slider panel, whose percents change.
    model_area = {"x": 200, "y": 0, "width": page.locator("#slider_bar").bounding_box()["x"] - 200, "height": WINDOW["height"]}
    return Image.open(io.BytesIO(page.screenshot(clip=model_area))).convert("RGB")


def is_same_picture(first: Image.Image, second: Image.Image) -> bool:
    return ImageChops.difference(first, second).getbbox() is None


def drag_slider(page: Page, selector: str, start_share: float, end_share: float, is_released: bool = True) -> None:
    box = page.locator(selector).bounding_box()
    y = box["y"] + box["height"] / 2
    page.mouse.move(box["x"] + 8 + (box["width"] - 16) * start_share, y)
    page.mouse.down()
    page.mouse.move(box["x"] + 8 + (box["width"] - 16) * end_share, y, steps=8)
    if is_released:
        page.mouse.up()


def sliders_in_address(percents: dict[str, float]) -> str:
    return "#" + "&".join(f"{name}={percent}" for name, percent in percents.items())


def check_controls(address: str, config: SliderPageConfig) -> list[CheckResult]:
    results: list[CheckResult] = []
    errors: list[str] = []
    slider_names = [part.name for part in config.parts] or ["all"]
    all_at_target = ",".join(["100"] * len(slider_names))
    opening_percents = {name: 0 for name in slider_names} | config.opens_at
    with sync_playwright() as playwright:
        browser = launch_chrome(playwright)
        plain_link = open_page(browser, address)
        is_opened_right = plain_link.evaluate("part_percents") == opening_percents
        results.append(CheckResult(name=f"the plain link opens at {opening_percents}", is_passed=is_opened_right))
        plain_link.close()
        today_page = open_page(browser, address + sliders_in_address({name: 0 for name in slider_names}))
        today = model_picture(today_page)
        today_page.close()
        page = open_page(browser, address + sliders_in_address({name: 100 for name in slider_names}))
        page.on("pageerror", lambda error: errors.append(str(error)))

        drag_slider(page, "#big_slider", 1, 0.5, is_released=False)
        page.wait_for_timeout(500)
        results.append(CheckResult(name="the model changes while the slider is dragged", is_passed=not is_same_picture(today, model_picture(page))))
        page.mouse.up()
        drag_slider(page, "#big_slider", 0.5, 1)
        wait_until_shown(page)
        target = model_picture(page)
        results.append(CheckResult(name="the right end, with every small slider at 100 %, is the target", is_passed=page.evaluate(SHOWN_PERCENTS) == all_at_target))
        page.keyboard.press("Space")
        wait_until_shown(page)
        results.append(CheckResult(name="space shows today, from the same camera", is_passed=is_same_picture(today, model_picture(page))))
        page.keyboard.press("Space")
        wait_until_shown(page)
        results.append(CheckResult(name="space goes back to the slider", is_passed=is_same_picture(target, model_picture(page))))

        if config.recommended:
            numbers_before = page.evaluate("my_percents")
            page.locator("#recommended_button").click()
            is_at_recommendation = page.evaluate("part_percents") == config.recommended
            results.append(CheckResult(name="the Recommended button moves the sliders there", is_passed=is_at_recommendation))
            page.locator("#back_to_mine_button").click()
            is_back = page.evaluate("part_percents") == numbers_before
            results.append(CheckResult(name="Back to my numbers undoes it", is_passed=is_back))

        front_camera = page.evaluate(CAMERA_NUMBERS)
        page.mouse.move(650, 350)
        page.mouse.down()
        page.mouse.move(800, 300, steps=6)
        page.mouse.up()
        turned_camera = page.evaluate(CAMERA_NUMBERS)
        results.append(CheckResult(name="a left drag turns the model", is_passed=turned_camera != front_camera))
        page.mouse.wheel(0, -300)
        page.wait_for_timeout(1000)
        zoomed_camera = page.evaluate(CAMERA_NUMBERS)
        results.append(CheckResult(name="the wheel zooms", is_passed=zoomed_camera.split()[2] != turned_camera.split()[2]))

        saved_state = [page.evaluate(SHOWN_PERCENTS), zoomed_camera]
        bookmark = open_page(browser, page.url)
        bookmark_state = [bookmark.evaluate(SHOWN_PERCENTS), bookmark.evaluate(CAMERA_NUMBERS)]
        results.append(CheckResult(name="the address brings sliders and camera back", is_passed=bookmark_state == saved_state))
        page.keyboard.press("a")
        aligned_by_key = page.evaluate(CAMERA_NUMBERS)
        is_aligned = aligned_by_key.split()[1] == "0.000" and aligned_by_key != zoomed_camera
        results.append(CheckResult(name="A aligns the view and keeps the zoom", is_passed=is_aligned and aligned_by_key.split()[2] == zoomed_camera.split()[2]))
        page.locator("#align_button").click()
        results.append(CheckResult(name="the Align button does the same: again goes to another view", is_passed=page.evaluate(CAMERA_NUMBERS) != aligned_by_key))
        page.mouse.dblclick(650, 350)
        results.append(CheckResult(name="a double-click goes back to the opening camera", is_passed=page.evaluate(CAMERA_NUMBERS) == front_camera))
        browser.close()
    results.append(CheckResult(name=f"no errors in the page {errors}", is_passed=not errors))
    return results


def check_part_sliders(address: str, config: SliderPageConfig) -> list[CheckResult]:
    results: list[CheckResult] = []
    if not config.parts:
        return results
    slider_names = [part.name for part in config.parts]
    with sync_playwright() as playwright:
        browser = launch_chrome(playwright)
        today_page = open_page(browser, address + sliders_in_address({name: 0 for name in slider_names}))
        today = model_picture(today_page)
        today_page.close()
        half_way = open_page(browser, address + sliders_in_address({name: 40 for name in slider_names}))
        drag_slider(half_way, "#big_slider", 1, 0.5)
        wait_until_shown(half_way)
        strength = half_way.evaluate("strength")
        is_share_of_settings = half_way.evaluate(f"Object.values(part_percents).every((percent) => percent === 40 * {strength} / 100)")
        is_settings_kept = half_way.evaluate("Object.values(slider_percents).every((percent) => percent === 40)")
        results.append(CheckResult(name="the big slider goes from today to the small sliders, not to 100 %", is_passed=0 < strength < 100 and is_share_of_settings))
        results.append(CheckResult(name="the small sliders stay while the big one moves", is_passed=is_settings_kept))
        drag_slider(half_way, "#big_slider", 0.5, 0)
        wait_until_shown(half_way)
        results.append(CheckResult(name="its left end is today", is_passed=is_same_picture(today, model_picture(half_way))))
        half_way.close()
        page = open_page(browser, address + sliders_in_address({name: 100 for name in slider_names}))
        for part in config.parts:
            others_before = page.evaluate(f"JSON.stringify({{...part_percents, {part.name}: 0}})")
            drag_slider(page, f"[data-part={part.name}]", 1, 0.4)
            wait_until_shown(page)
            others_after = page.evaluate(f"JSON.stringify({{...part_percents, {part.name}: 0}})")
            is_moved = page.evaluate(f"part_percents.{part.name}") < 100
            results.append(CheckResult(name=f"the slider of {part.label} moves only its part", is_passed=is_moved and others_before == others_after))
        browser.close()
    return results


def open_drawing_numbers(page: Page) -> dict[NumberPath, object]:
    return values_by_path(page.evaluate("window.debug_document()"), ("document",))


def worked_out_changed_numbers(page: Page) -> dict[NumberPath, float]:
    """The numbers the sliders change, from the page's data and percents, without the page's own code for it."""
    page_data = page.evaluate("({today: slider_page_data.today.document, parts: slider_page_data.parts, percents: part_percents})")
    today = values_by_path(page_data["today"], ("document",))
    numbers: dict[NumberPath, float] = {}
    for part_name, changes in page_data["parts"].items():
        for path, step in changes:
            number_before = numbers.get(tuple(path), today[tuple(path)])
            numbers[tuple(path)] = number_before + step * page_data["percents"][part_name] / 100
    return numbers


def largest_difference(numbers: dict[NumberPath, object], expected: dict[NumberPath, object]) -> float:
    return max(abs(numbers[path] - value) for path, value in expected.items() if is_blendable(path, value))


def check_changes_in_place(address: str, config: SliderPageConfig) -> list[CheckResult]:
    """Moves many sliders back and forth: the open drawing must equal the same percents opened anew."""
    results: list[CheckResult] = []
    slider_names = [part.name for part in config.parts] or ["all"]
    selectors = [f"[data-part={part.name}]" for part in config.parts] or ["#big_slider"]
    round_count = 1 if config.parts else 3  # one round over all small sliders is already some 200 moves
    server_requests: list[str] = []
    with sync_playwright() as playwright:
        browser = launch_chrome(playwright)
        page = open_page(browser, address + sliders_in_address({name: 0 for name in slider_names}))
        page.on("request", lambda request: server_requests.append(request.url))
        page.evaluate("window.vertex_at_opening = debug_document().vertices[0]")

        def check_against_reopened(name: str) -> None:
            wait_until_shown(page)
            reopened = open_page(browser, address + sliders_in_address(page.evaluate("part_percents")))
            numbers = open_drawing_numbers(page)
            expected = open_drawing_numbers(reopened)
            reopened.close()
            is_same_structure = numbers.keys() == expected.keys()
            difference = largest_difference(numbers, expected)
            worked_out = worked_out_changed_numbers(page)
            difference_to_worked_out = largest_difference(numbers, worked_out)
            is_equal = is_same_structure and difference < SAME_NUMBER_LIMIT_METERS and difference_to_worked_out < PINS_SETTLE_WITHIN_METERS
            details = f"off by {difference:.1e} from opened anew, {len(worked_out)} worked out numbers by {difference_to_worked_out:.1e}"
            results.append(CheckResult(name=f"in place: {name} ({details})", is_passed=is_equal))

        for _round in range(round_count):
            for selector_index, selector in enumerate(selectors):
                drag_slider(page, selector, 0, 0.9)
                drag_slider(page, selector, 0.9, 0.2)
                drag_slider(page, selector, 0.2, 0.35 + 0.05 * selector_index)
        check_against_reopened("after many moves the drawing is right")
        percents_before_wait = page.evaluate(SHOWN_PERCENTS)
        page.wait_for_timeout(SAVE_AND_POLL_MS)
        check_against_reopened("still right after the app saved and asked for a newer document")
        is_nothing_moved = page.evaluate(SHOWN_PERCENTS) == percents_before_wait and percents_before_wait.strip("0,") != ""
        results.append(CheckResult(name="in place: the sliders stay while waiting", is_passed=is_nothing_moved))
        page.evaluate("move_sliders(every_part_at(0))")
        check_against_reopened("everything at 0 % is today")
        page.wait_for_timeout(SAVE_AND_POLL_MS)
        check_against_reopened("everything at 0 % is still today after the wait")
        is_same_drawing = page.evaluate("window.vertex_at_opening === debug_document().vertices[0]")
        results.append(CheckResult(name="in place: the app never loaded the drawing again", is_passed=is_same_drawing))
        is_without_conflict = page.evaluate("!debug_persistence.is_in_conflict && !debug_persistence.conflict_bar_element?.checkVisibility()")
        results.append(CheckResult(name="in place: no message that the document changed elsewhere", is_passed=is_without_conflict))
        results.append(CheckResult(name=f"in place: nothing is sent to a server {server_requests}", is_passed=not server_requests))
        browser.close()
    return results


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def check_saved_picks(config: SliderPageConfig) -> list[CheckResult]:
    """Picks through a real review server, on a copy of the page: Khoa's own picks are not touched."""
    results: list[CheckResult] = []
    if not config.parts:
        return results

    def check(name: str, is_passed: bool) -> None:
        results.append(CheckResult(name=f"picks: {name}", is_passed=is_passed))

    first, last = f"[data-part={config.parts[0].name}]", f"[data-part={config.parts[-1].name}]"
    port = free_port()
    with tempfile.TemporaryDirectory() as folder_name:
        folder = Path(folder_name) / "task"
        folder.mkdir()
        page_file = folder / "figure-test-slider.html"
        picks_file = folder / "figure-test-slider.picks.jsonl"
        shutil.copyfile(config.page, page_file)
        address = f"http://127.0.0.1:{port}/file/task/{page_file.name}"

        def saved() -> list[dict]:
            if not picks_file.exists():
                return []
            return [json.loads(line)["percents"] for line in picks_file.read_text(encoding="utf8").splitlines()]

        def start_server() -> subprocess.Popen:
            command = [sys.executable, str(REVIEW_SERVER), "--port", str(port), "--tasks-root", folder_name, "--log-file", str(Path(folder_name) / "server.log")]
            process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _attempt in range(100):
                with socket.socket() as probe:
                    if probe.connect_ex(("127.0.0.1", port)) == 0:
                        return process
                time.sleep(0.1)
            process.kill()
            raise RuntimeError("the review server did not start")

        def stop_server(process: subprocess.Popen) -> None:
            process.terminate()
            process.wait()

        server = start_server()
        try:
            with sync_playwright() as playwright:
                browser = launch_chrome(playwright)
                page = open_page(browser, address)
                check("opening the page saves nothing", saved() == [])
                drag_slider(page, first, 0, 0.6)
                page.wait_for_timeout(600)
                first_pick = page.evaluate("my_percents")
                check("a small slider is saved when it is let go", saved() == [first_pick])

                drag_slider(page, "#big_slider", 0.5, 0.9)
                page.keyboard.press("Space")
                page.keyboard.press("Space")
                if config.recommended:
                    page.locator("#recommended_button").click()
                page.wait_for_timeout(600)
                check("the big slider, space and Recommended save nothing", saved() == [first_pick])
                check("the plain link opens on the pick", open_page(browser, address).evaluate("part_percents") == first_pick)
                if config.recommended:
                    page.locator("#back_to_mine_button").click()

                drag_slider(page, last, 0, 0.3)
                page.wait_for_timeout(600)
                second_pick = page.evaluate("my_percents")
                check("a second pick is added, the first one stays", saved() == [first_pick, second_pick] and first_pick != second_pick)
                old_tab = open_page(browser, address + sliders_in_address(first_pick))
                old_tab.wait_for_timeout(600)
                check("an old address shows its own numbers and does not become the newest pick", old_tab.evaluate("part_percents") == first_pick and saved()[-1] == second_pick)
                old_tab.locator("#earlier_picks_menu").select_option(index=1)
                check("the menu brings a pick back", old_tab.evaluate("part_percents") == second_pick)

                stop_server(server)
                drag_slider(page, first, 0.6, 0.2)
                page.wait_for_timeout(600)
                check("the page says so when it cannot save", "NOT saved" in page.locator("#picks_save_status").inner_text())
                server = start_server()
                page.wait_for_function("document.getElementById('picks_save_status').textContent.startsWith('Saved')", timeout=15000)
                third_pick = page.evaluate("my_percents")
                check("it saves by itself once the server is back", saved() == [first_pick, second_pick, third_pick])

                # A rebuilt page has a slider more, or misses one.
                page_text = page_file.read_text(encoding="utf8")
                page_file.write_text(page_text.replace("</html>", "<!-- rebuilt --></html>"), encoding="utf8")
                picks_file.open("a", encoding="utf8").write(json.dumps({"time": "2026-01-01T00:00:00", "percents": {config.parts[0].name: 33, "slider_that_is_gone": 50}}) + "\n")
                rebuilt = open_page(browser, address)
                expected = {part.name: 0 for part in config.parts} | {config.parts[0].name: 33}
                check("a rebuilt page with other sliders keeps the numbers it knows", rebuilt.evaluate("part_percents") == expected)
                browser.close()
        finally:
            stop_server(server)
    return results


def pictures_from_all_angles(address: str, percent: int) -> list[Image.Image]:
    pictures = []
    with sync_playwright() as playwright:
        browser = launch_chrome(playwright)
        page = open_page(browser, address)
        page.evaluate(f"move_sliders(every_part_at({percent}))")
        wait_until_shown(page)
        for angle in SHEET_ANGLES:
            page.evaluate(f"look_from({angle.yaw}, {angle.pitch})")
            page.wait_for_timeout(400)
            pictures.append(model_picture(page).resize(SHEET_CELL, Image.LANCZOS))
        browser.close()
    return pictures


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("config", type=Path)
    arguments = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    config = read_slider_page_config(arguments.config)
    address = config.page.resolve().as_uri()

    with ThreadPoolExecutor(max_workers=7) as executor:
        controls = executor.submit(check_controls, address, config)
        part_sliders = executor.submit(check_part_sliders, address, config)
        picks = executor.submit(check_saved_picks, config)
        in_place = executor.submit(check_changes_in_place, address, config)
        rows = list(executor.map(lambda percent: pictures_from_all_angles(address, percent), SHEET_PERCENTS))
        results = controls.result() + part_sliders.result() + picks.result() + in_place.result()

    cell_width, cell_height = SHEET_CELL
    sheet = Image.new("RGB", (cell_width * len(SHEET_ANGLES), cell_height * len(rows)))
    for row_index, row in enumerate(rows):
        for column_index, picture in enumerate(row):
            sheet.paste(picture, (column_index * cell_width, row_index * cell_height))
    sheet_file = arguments.config.resolve().parent / "slider-angles.png"
    sheet.save(sheet_file)
    logging.info("wrote %s", sheet_file)

    for result in results:
        if result.is_passed:
            logging.info("ok: %s", result.name)
        else:
            logging.error("FAILED: %s", result.name)
    if not all(result.is_passed for result in results):
        sys.exit(1)


if __name__ == "__main__":
    main()
