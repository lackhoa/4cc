"""Reads the line Khoa painted over a render, and measures how far a drawing's outline is from it.

Takes a paint-over folder (tmp/paintovers/<time>-<name>/, made by the drawing page's "Paint over"
button) and one or more documents. Prints the gap per document in mm and writes a picture: the
painting, the line as it was read, and each document's outline.

The painted line is what is darker in the painting than in the render. So a stretch painted
exactly over an old line is not seen, and neither is a line that was only erased.
Only outlines are measured, not lines inside the face.

Only reads the folder and the documents; needs no server.
Usage, from tablet/: python -u paint_over/measure_paint_over.py <folder> --document <document or file.json> [--document ...] --out <file.png>
Design: ~/notes/tasks/autodraw_ai_authored_drawing/plan-paint-over-fitting.md
"""

import argparse
import json
import logging
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

TABLET_DIR = Path(__file__).resolve().parent.parent
BUILT_DEPTH_SCRIPT = TABLET_DIR / "tmp" / "skin_depth_at_view.mjs"
# A painted line is grainy: this blur (pixels) turns it into one ridge.
BLUR_PIXELS = 5.0
# Grey levels the blurred painting must be darker than the render to count as paint.
PAINT_IS_DARKER_BY = 1.0
# Smaller specks are leftovers of erasing.
SMALLEST_PAINT_PIXELS = 400
# Grain beside the line makes ridges of its own. They are short, and much lighter than the line
# next to them (RIDGE_PART_OF_DARKEST of the darkest spot within RIDGE_NEIGHBOUR_PIXELS).
SHORTEST_RIDGE_PIXELS = 30
# The tip of a line is a blob and has no direction: a ridge has to be curved this many times
# more across than along.
CURVED_MORE_ACROSS_THAN_ALONG = 3.0
RIDGE_PART_OF_DARKEST = 0.25
RIDGE_NEIGHBOUR_PIXELS = 20
# The skin's outline is where the depth jumps by more than this, in meters.
OUTLINE_DEPTH_JUMP = 0.004
# The outline a painted point belongs to runs in about the same direction.
LARGEST_ANGLE_DEGREES = 35.0
# Beyond this the nearest outline is some other line.
LARGEST_GAP_PIXELS = 150.0
PAINTED_COLOUR = (90, 215, 130)
OUTLINE_COLOURS = [(255, 80, 95), (90, 170, 255), (255, 200, 60)]
PICTURE_ZOOM = 2
PICTURE_MARGIN_PIXELS = 60

log = logging.getLogger("measure_paint_over")


@dataclass
class PaintedLine:
    points: np.ndarray  # (n, 2): x, y in render pixels
    directions: np.ndarray  # (n, 2): unit vectors along the line


@dataclass
class ModelOutline:
    points: np.ndarray
    directions: np.ndarray
    mm_per_pixel: np.ndarray


@dataclass
class Gap:
    gaps_mm: np.ndarray  # one per painted point that has an outline
    unmatched_count: int


def newest_painting(folder: Path) -> Path:
    paintings = list(folder.glob("paintover*.png"))
    if not paintings:
        raise FileNotFoundError(f"no paintover*.png in {folder}")
    return max(paintings, key=lambda path: path.stat().st_mtime)


def grey_levels(picture: Image.Image) -> np.ndarray:
    return np.asarray(picture.convert("L"), dtype=float)


def is_on_long_ridge(rows: np.ndarray, columns: np.ndarray, is_ridge: np.ndarray, picture_shape: tuple[int, ...]) -> np.ndarray:
    ridge_picture = np.zeros(picture_shape, dtype=bool)
    ridge_picture[rows[is_ridge], columns[is_ridge]] = True
    # Touching pixels, or with one missing between them, are one ridge.
    labels, _ = ndimage.label(ndimage.binary_dilation(ridge_picture, np.ones((3, 3))), np.ones((3, 3)))
    is_long = [False]  # label 0 is the background
    for row_range, column_range in ndimage.find_objects(labels):
        length = np.hypot(row_range.stop - row_range.start, column_range.stop - column_range.start)
        is_long.append(length >= SHORTEST_RIDGE_PIXELS)
    return np.array(is_long)[labels[rows, columns]]


def read_painted_line(render: Image.Image, painting: Image.Image) -> PaintedLine:
    added_darkness = np.clip(grey_levels(render) - grey_levels(painting), 0, None)
    blurred = ndimage.gaussian_filter(added_darkness, BLUR_PIXELS)
    labels, label_count = ndimage.label(blurred > PAINT_IS_DARKER_BY, np.ones((3, 3)))
    sizes = np.bincount(labels.ravel(), minlength=label_count + 1)
    is_large = sizes >= SMALLEST_PAINT_PIXELS
    is_large[0] = False  # label 0 is the background
    is_paint = is_large[labels]

    # The ridge: where the blurred darkness is highest across the line. The direction across
    # is the one it curves down in most (the Hessian's most negative eigenvalue).
    second_xx = ndimage.gaussian_filter(added_darkness, BLUR_PIXELS, order=(0, 2))
    second_yy = ndimage.gaussian_filter(added_darkness, BLUR_PIXELS, order=(2, 0))
    second_xy = ndimage.gaussian_filter(added_darkness, BLUR_PIXELS, order=(1, 1))
    slope_x = ndimage.gaussian_filter(added_darkness, BLUR_PIXELS, order=(0, 1))
    slope_y = ndimage.gaussian_filter(added_darkness, BLUR_PIXELS, order=(1, 0))
    rows, columns = np.nonzero(is_paint)
    hessians = np.stack([
        np.stack([second_xx[rows, columns], second_xy[rows, columns]], axis=-1),
        np.stack([second_xy[rows, columns], second_yy[rows, columns]], axis=-1),
    ], axis=-2)
    curvatures, axes = np.linalg.eigh(hessians)
    across = axes[:, :, 0]
    slope_across = slope_x[rows, columns] * across[:, 0] + slope_y[rows, columns] * across[:, 1]
    is_curved_down = curvatures[:, 0] < 0
    offset = np.full(len(rows), np.inf)
    offset[is_curved_down] = -slope_across[is_curved_down] / curvatures[is_curved_down, 0]
    # The top of the ridge is inside this very pixel.
    is_ridge = np.max(np.abs(offset[:, None] * across), axis=1) <= 0.5
    darkest_nearby = ndimage.maximum_filter(blurred, size=2 * RIDGE_NEIGHBOUR_PIXELS + 1)
    is_ridge &= blurred[rows, columns] >= RIDGE_PART_OF_DARKEST * darkest_nearby[rows, columns]
    is_ridge &= -curvatures[:, 0] >= CURVED_MORE_ACROSS_THAN_ALONG * np.abs(curvatures[:, 1])
    is_ridge &= is_on_long_ridge(rows, columns, is_ridge, blurred.shape)
    pixel_centres = np.stack([columns + 0.5, rows + 0.5], axis=1)
    points = (pixel_centres + offset[:, None] * across)[is_ridge]
    along = np.stack([-across[:, 1], across[:, 0]], axis=1)[is_ridge]
    if len(points) == 0:
        raise ValueError("no painted line found: nothing is darker in the painting than in the render")
    return PaintedLine(points=points, directions=along)


def build_depth_script() -> None:
    subprocess.run([
        "node", "node_modules/esbuild/bin/esbuild", "paint_over/skin_depth_at_view.ts", "--bundle", "--platform=node",
        "--format=esm", f"--outfile={BUILT_DEPTH_SCRIPT.as_posix()}", "--log-level=error",
    ], cwd=TABLET_DIR, check=True)


def model_outline(folder: Path, document: str) -> ModelOutline:
    with tempfile.TemporaryDirectory() as temporary_dir:
        depth_path = Path(temporary_dir) / "depth.bin"
        output = subprocess.run(
            ["node", str(BUILT_DEPTH_SCRIPT), str(folder / "view.json"), document, str(depth_path)],
            cwd=TABLET_DIR, check=True, stdout=subprocess.PIPE, text=True,
        ).stdout
        size = json.loads(output)
        depth = np.fromfile(depth_path, dtype=np.float32).reshape(size["height"], size["width"]).astype(float)

    # The empty background becomes a wall just behind the skin, so that the slope below is finite.
    is_skin = np.isfinite(depth)
    depth[~is_skin] = depth[is_skin].max() + 10 * OUTLINE_DEPTH_JUMP
    slope_x = ndimage.gaussian_filter(depth, 2.0, order=(0, 1))
    slope_y = ndimage.gaussian_filter(depth, 2.0, order=(1, 0))

    edge_points: list[np.ndarray] = []
    edge_pixels: list[np.ndarray] = []
    for row_step, column_step in ((0, 1), (1, 0)):
        first = depth[:depth.shape[0] - row_step, :depth.shape[1] - column_step]
        second = depth[row_step:, column_step:]
        rows, columns = np.nonzero(np.abs(first - second) > OUTLINE_DEPTH_JUMP)
        # The outline runs between the two pixels; the nearer one is the skin it belongs to.
        edge_points.append(np.stack([columns + 0.5 + column_step / 2, rows + 0.5 + row_step / 2], axis=1))
        is_second_nearer = second[rows, columns] < first[rows, columns]
        edge_pixels.append(np.stack([rows + row_step * is_second_nearer, columns + column_step * is_second_nearer], axis=1))
    points = np.concatenate(edge_points)
    pixels = np.concatenate(edge_pixels)
    rows, columns = pixels[:, 0], pixels[:, 1]
    along = np.stack([-slope_y[rows, columns], slope_x[rows, columns]], axis=1)
    along /= np.linalg.norm(along, axis=1, keepdims=True)
    return ModelOutline(points=points, directions=along, mm_per_pixel=depth[rows, columns] * size["mm_per_pixel_per_depth"])


def measure_gap(painted: PaintedLine, outline: ModelOutline) -> Gap:
    distances = np.linalg.norm(painted.points[:, None, :] - outline.points[None, :, :], axis=2)
    alignment = np.abs(painted.directions @ outline.directions.T)
    distances[alignment < np.cos(np.radians(LARGEST_ANGLE_DEGREES))] = np.inf
    nearest = np.argmin(distances, axis=1)
    nearest_distances = distances[np.arange(len(nearest)), nearest]
    is_matched = nearest_distances <= LARGEST_GAP_PIXELS
    gaps_mm = nearest_distances[is_matched] * outline.mm_per_pixel[nearest[is_matched]]
    return Gap(gaps_mm=gaps_mm, unmatched_count=int(np.count_nonzero(~is_matched)))


def draw_picture(painting: Image.Image, painted: PaintedLine, outlines: list[ModelOutline], documents: list[str]) -> Image.Image:
    left, top = np.maximum(painted.points.min(axis=0) - PICTURE_MARGIN_PIXELS, 0).astype(int)
    right, bottom = np.minimum(painted.points.max(axis=0) + PICTURE_MARGIN_PIXELS, painting.size).astype(int)
    crop_size = ((right - left) * PICTURE_ZOOM, (bottom - top) * PICTURE_ZOOM)
    plain = painting.crop((left, top, right, bottom)).resize(crop_size, Image.Resampling.LANCZOS)
    marked = plain.copy()
    pen = ImageDraw.Draw(marked)

    def draw_points(points: np.ndarray, colour: tuple[int, int, int], radius: float) -> None:
        for x, y in (points - [left, top]) * PICTURE_ZOOM:
            pen.ellipse((x - radius, y - radius, x + radius, y + radius), fill=colour)

    for outline, colour in zip(outlines, OUTLINE_COLOURS):
        draw_points(outline.points, colour, 1.5)
    draw_points(painted.points, PAINTED_COLOUR, 1.5)

    font = ImageFont.truetype("arial.ttf", 24)
    labels = [("the line I read", PAINTED_COLOUR), *zip([Path(document).stem for document in documents], OUTLINE_COLOURS)]
    label_height = 34 * len(labels) + 10
    sheet = Image.new("RGB", (crop_size[0] * 2 + 10, crop_size[1] + label_height), "black")
    sheet_pen = ImageDraw.Draw(sheet)
    sheet_pen.text((10, 8), "your painting", font=font, fill="white")
    for index, (text, colour) in enumerate(labels):
        sheet_pen.text((crop_size[0] + 20, 8 + 34 * index), text, font=font, fill=colour)
    sheet.paste(plain, (0, label_height))
    sheet.paste(marked, (crop_size[0] + 10, label_height))
    return sheet


def main() -> None:
    parser = argparse.ArgumentParser(description="How far a drawing's outline is from the line painted over its render.")
    parser.add_argument("folder", type=Path, help="tmp/paintovers/<time>-<name>")
    parser.add_argument("--document", action="append", required=True, help="document name or .json file; up to three")
    parser.add_argument("--out", type=Path, required=True, help="the PNG to write")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    if len(args.document) > len(OUTLINE_COLOURS):
        parser.error(f"at most {len(OUTLINE_COLOURS)} documents")

    folder = args.folder.resolve()
    painting_path = newest_painting(folder)
    render = Image.open(folder / "render.png").convert("RGBA")
    painting = Image.open(painting_path).convert("RGBA")
    if painting.size != render.size:
        raise ValueError(f"{painting_path.name} is {painting.size}, the render {render.size}: the canvas was cropped or resized")
    # A painting with a clear background is the paint layer alone.
    painting = Image.alpha_composite(render, painting).convert("RGB")
    painted = read_painted_line(render, painting)
    log.info("read %s: %d points on the painted line", painting_path.name, len(painted.points))

    build_depth_script()
    with ThreadPoolExecutor() as executor:
        outlines = list(executor.map(lambda document: model_outline(folder, document), args.document))
    for document, outline in zip(args.document, outlines):
        gap = measure_gap(painted, outline)
        if len(gap.gaps_mm) == 0:
            log.info("%s: no outline near the painted line", document)
            continue
        log.info(
            "%s: gap %.1f mm on average, %.1f mm at most (9 of 10 points within %.1f mm); %d of %d painted points have no outline near them",
            document, gap.gaps_mm.mean(), gap.gaps_mm.max(), np.percentile(gap.gaps_mm, 90), gap.unmatched_count, len(painted.points),
        )
    args.out.parent.mkdir(parents=True, exist_ok=True)
    draw_picture(painting, painted, outlines, args.document).save(args.out)
    log.info("written: %s", args.out)


if __name__ == "__main__":
    main()
