"""Tests a built slider page in Chrome with a real mouse, and makes a picture sheet of it.

    python -u slider_page/test_slider_page.py <config.json>      the config it was built from

Writes slider-angles.png next to the config: rows today, 50 %, target; columns = angles.
Look at it before showing the page to Khoa: a line that breaks at one angle is only seen there.
Exit code 1 = something the page promises (build_slider_page.py) does not work.
"""
import argparse
import io
import logging
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import Browser, Page, Playwright, sync_playwright

from build_slider_page import SliderPageConfig, read_slider_page_config

WINDOW = {"width": 1300, "height": 900}
IS_NEWEST_SHOWN = "window.debug_persistence !== undefined && window.debug_persistence.base_revision === shown_revision()"
CAMERA_NUMBERS = "[debug_camera.yaw, debug_camera.pitch, debug_camera.distance].map((number) => number.toFixed(3)).join(' ')"
SHEET_PERCENTS = [0, 50, 100]
SHEET_CELL = (450, 370)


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
    page.wait_for_function(IS_NEWEST_SHOWN)
    page.wait_for_timeout(400)


def model_picture(page: Page) -> Image.Image:
    # Without the slider bar: its height depends on how many sliders there are, and its percents change.
    model_area = {"x": 200, "y": 0, "width": 900, "height": page.locator("#slider_bar").bounding_box()["y"]}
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
        page = open_page(browser, address + sliders_in_address({name: 0 for name in slider_names}))
        page.on("pageerror", lambda error: errors.append(str(error)))
        today = model_picture(page)

        drag_slider(page, "#big_slider", 0, 0.5, is_released=False)
        page.wait_for_timeout(500)
        results.append(CheckResult(name="the model changes while the slider is dragged", is_passed=not is_same_picture(today, model_picture(page))))
        page.mouse.up()
        drag_slider(page, "#big_slider", 0.5, 1)
        wait_until_shown(page)
        target = model_picture(page)
        results.append(CheckResult(name="the right end is the target", is_passed=page.evaluate("shown_revision()") == all_at_target))
        page.keyboard.press("Space")
        wait_until_shown(page)
        results.append(CheckResult(name="space shows today, from the same camera", is_passed=is_same_picture(today, model_picture(page))))
        page.keyboard.press("Space")
        wait_until_shown(page)
        results.append(CheckResult(name="space goes back to the slider", is_passed=is_same_picture(target, model_picture(page))))

        if config.recommended:
            numbers_before = page.evaluate("part_percents")
            page.locator("#recommended_button").click()
            is_at_recommendation = page.evaluate("part_percents") == config.recommended
            results.append(CheckResult(name="the Recommended button moves the sliders there", is_passed=is_at_recommendation))
            page.locator("#recommended_button").click()
            is_back = page.evaluate("part_percents") == numbers_before
            results.append(CheckResult(name="pressed again it goes back to the numbers from before", is_passed=is_back))

        for part in config.parts:
            others_before = page.evaluate(f"JSON.stringify({{...part_percents, {part.name}: 0}})")
            drag_slider(page, f"[data-part={part.name}]", 1, 0.4)
            wait_until_shown(page)
            others_after = page.evaluate(f"JSON.stringify({{...part_percents, {part.name}: 0}})")
            is_moved = page.evaluate(f"part_percents.{part.name}") < 100
            results.append(CheckResult(name=f"the slider of {part.label} moves only its part", is_passed=is_moved and others_before == others_after))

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

        saved_state = [page.evaluate("shown_revision()"), zoomed_camera]
        bookmark = open_page(browser, page.url)
        bookmark_state = [bookmark.evaluate("shown_revision()"), bookmark.evaluate(CAMERA_NUMBERS)]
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

    with ThreadPoolExecutor(max_workers=4) as executor:
        controls = executor.submit(check_controls, address, config)
        rows = list(executor.map(lambda percent: pictures_from_all_angles(address, percent), SHEET_PERCENTS))
        results = controls.result()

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
