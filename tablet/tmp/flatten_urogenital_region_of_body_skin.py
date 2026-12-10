"""Replace the shape of the "Urogenital region" of the body skin reference by a smooth
patch between its neighbours (Khoa, 2026-12-10: other people are in the room).

The region's border vertices stay where they are (they sit on the neighbour regions'
vertices), every other vertex of the region is moved to the average of its neighbours
until nothing moves: a membrane stretched over the border. Only `v` lines of that region
change; vertex count, faces and `o` names stay.

Usage: python -u tablet/tmp/flatten_urogenital_region_of_body_skin.py data/reference-models/z-anatomy-body-skin.obj
"""
import logging
import sys

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger(__name__)

REGION_PREFIX = "Urogenital region"
MIDLINE_HALF_WIDTH_MM = 0.2  # the .l and .r halves stop 0.1 mm short of x = 0
MAX_ROUNDS = 20000
STOP_BELOW_MM = 1e-4


def main() -> None:
    path = sys.argv[1]
    with open(path, encoding="utf-8", newline="") as file:
        lines = file.readlines()

    positions: list[list[float]] = []
    line_of_vertex: list[int] = []
    faces: list[tuple[bool, list[int]]] = []
    in_region = False
    for line_number, line in enumerate(lines):
        if line.startswith("o "):
            in_region = line[2:].strip().startswith(REGION_PREFIX)
        elif line.startswith("v "):
            positions.append([float(text) for text in line.split()[1:4]])
            line_of_vertex.append(line_number)
        elif line.startswith("f "):
            faces.append((in_region, [int(token.split("/")[0]) - 1 for token in line.split()[1:]]))

    # Regions do not share vertex numbers; vertices at the same place are one node. The
    # two halves meet across the 0.2 mm gap at the midline, so x is set to 0 there.
    def node_key(vertex: int) -> tuple[float, float, float]:
        x, y, z = positions[vertex]
        return (0.0 if abs(x) < MIDLINE_HALF_WIDTH_MM else round(x, 2), round(y, 2), round(z, 2))

    node_of_key: dict[tuple[float, float, float], int] = {}
    node_of_vertex = [node_of_key.setdefault(node_key(vertex), len(node_of_key)) for vertex in range(len(positions))]

    region_nodes: set[int] = set()
    other_nodes: set[int] = set()
    neighbours: dict[int, set[int]] = {}
    for face_in_region, face in faces:
        nodes = [node_of_vertex[vertex] for vertex in face]
        (region_nodes if face_in_region else other_nodes).update(nodes)
        if face_in_region:
            for index, node in enumerate(nodes):
                neighbours.setdefault(node, set()).update((nodes[index - 1], nodes[(index + 1) % len(nodes)]))
    if not region_nodes:
        raise SystemExit(f"no region named {REGION_PREFIX!r} in {path}")
    free_nodes = sorted(region_nodes - other_nodes)
    log.info("region: %d nodes, %d on the border (fixed), %d moved", len(region_nodes), len(region_nodes & other_nodes), len(free_nodes))

    node_position: dict[int, list[float]] = {}
    for vertex, node in enumerate(node_of_vertex):
        if node in region_nodes and node not in node_position:
            x, y, z = positions[vertex]
            node_position[node] = [0.0 if abs(x) < MIDLINE_HALF_WIDTH_MM else x, y, z]
    before = {node: list(node_position[node]) for node in free_nodes}

    for round_number in range(MAX_ROUNDS):
        largest_move = 0.0
        for node in free_nodes:
            around = [node_position[other] for other in neighbours[node]]
            average = [sum(p[axis] for p in around) / len(around) for axis in range(3)]
            largest_move = max(largest_move, max(abs(average[axis] - node_position[node][axis]) for axis in range(3)))
            node_position[node] = average
        if largest_move < STOP_BELOW_MM:
            break
    log.info("stopped after %d rounds, last largest move %.5f mm", round_number + 1, largest_move)
    log.info("largest change of a vertex: %.1f mm", max(sum((before[n][a] - node_position[n][a]) ** 2 for a in range(3)) ** 0.5 for n in free_nodes))

    free = set(free_nodes)
    changed = 0
    for vertex, node in enumerate(node_of_vertex):
        if node not in free:
            continue
        x, y, z = node_position[node]
        old_x = positions[vertex][0]
        if abs(old_x) < MIDLINE_HALF_WIDTH_MM:
            x = old_x  # each half keeps its own side of the midline gap
        line = lines[line_of_vertex[vertex]]
        ending = line[len(line.rstrip("\r\n")):]
        lines[line_of_vertex[vertex]] = f"v {x:.3f} {y:.3f} {z:.3f}{ending}"
        changed += 1
    with open(path, "w", encoding="utf-8", newline="") as file:
        file.writelines(lines)
    log.info("%d vertex lines rewritten in %s", changed, path)


if __name__ == "__main__":
    main()
