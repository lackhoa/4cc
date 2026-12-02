# Per picture pair: how many pixels differ, the box around them, and a picture of the
# difference (pixels only in the first picture red, only in the second green) written as
# <second label>.diff.<name>.png beside this script.
# Usage (from tablet/): python -u tmp/eye_inner_corner/picture_pair_differences.py <first prefix> <second prefix> <name>...
#   e.g. native_head.before native_head.after front three_quarter_40 profile
import sys
from pathlib import Path

import numpy
from PIL import Image

directory = Path(__file__).parent
first_prefix, second_prefix, *names = sys.argv[1:]
for name in names:
    first = numpy.asarray(Image.open(directory / f"{first_prefix}.{name}.png").convert("RGB")).astype(int)
    second = numpy.asarray(Image.open(directory / f"{second_prefix}.{name}.png").convert("RGB")).astype(int)
    differs = numpy.abs(first - second).max(axis=2) > 8
    count = int(differs.sum())
    if count == 0:
        print(f"{name}: identical (no pixel differs by more than 8 of 255)", flush=True)
        continue
    rows, columns = numpy.nonzero(differs)
    # Darker in the first picture: a line there that the second lacks.
    first_darker = differs & (first.sum(axis=2) < second.sum(axis=2))
    picture = (second * 0.35 + 140).astype(numpy.uint8)
    picture[first_darker] = [220, 30, 30]
    picture[differs & ~first_darker] = [30, 180, 30]
    Image.fromarray(picture).save(directory / f"{second_prefix}.diff.{name}.png")
    print(f"{name}: {count} pixels differ ({int(first_darker.sum())} darker in {first_prefix}), box x {columns.min()}-{columns.max()} y {rows.min()}-{rows.max()}", flush=True)
