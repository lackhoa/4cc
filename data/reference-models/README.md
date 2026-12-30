# Reference models

The `z-anatomy-*` files are under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), like the Z-Anatomy model
they are made from. That model is based on BodyParts3D, (c) The Database Center for Life Science, licensed under CC
Attribution 4.0 International.

## `z-anatomy-head-*.obj` (skull, mandible, teeth-upper, eyeball, facial_muscles, skin_head)

Source: Z-Anatomy (https://github.com/Z-Anatomy/Models-of-human-anatomy), whose human
model derives from BodyParts3D (Database Center for Life Science, Japan,
http://dbarchive.biosciencedbc.jp/en/bodyparts3d/desc.html).

What that means for measurements taken on these meshes (as of 2026-09-26):

- **One adult male**, a 22-year-old Japanese volunteer. Every number on the tablet
  `skull-*` pages is one data point from one skull, not a population average.
- **MRI-derived, not CT.** Bone was segmented from MRI, so fine bony edges (gonion tip,
  alveolar margin, nasal spine) are smoother than on a dry skull. Landmarks are good to
  a millimeter or two, not better.
- Young, fully erupted dentition; the mouth is closed in the scan (lower incisor tip
  +0.6 mm above the upper tip).

`*.landmarks.txt` files next to the meshes hold hand-picked or confirmed landmarks in
mesh coordinates (picked on the tablet pages, see `tablet/src/reference_skull_view.ts`).

`z-anatomy-head-skin_head.obj` names Z-Anatomy's 82 skin regions on `o` lines (all
vertices first, faces grouped per region, `.l` / `.r` suffix per side). These are
Terminologia Anatomica surface regions: they say where on the head, not what the skin
looks like. There is no lip region: "Oral region" covers both lips and the skin around
them, and the border of the red lip is not marked. The tablet `z-anatomy-man-skin-draw` page colors
the mouth regions.

## `z-anatomy-head-{skin_head,skull,mandible}.measuring.obj`

Measuring copies (plan-difference-shading.md step 8): the head skin, skull and mandible
with the inner walls, rims and cavity walls taken out, every kept triangle wound to face
out. Same vertex lines as the original (so they sit exactly on it), same frame, `o` lines
kept. Difference shading on z-anatomy-man-skin-draw and z-anatomy-man-skull-draw measures against these; the pages
still draw the originals. Made once by `tablet/tmp/make_head_measuring_copies.ts`
(voxel flood of the outside, see its header); tested by
`tablet/tmp/measuring_copy_depth_walk_check.ts`. Remake them if an original changes.

## `z-anatomy-body-skeleton.obj`, `z-anatomy-body-skin.obj`

The rest of the same Z-Anatomy body below the head (plan-body-reference-model.md, exported
2026-12-02 by `P:/autodraw-reference/z-anatomy/tmp/export_body_layers.py`, its log
`export_body_layers.txt` beside it). Same frame and unit as the head files: mm, Blender
axes (z up, -y front), shifted by the same offset (minus the bbox center of the full
skull), so they line up with the head meshes as they are.

- **Skeleton**: every bone below the skull (no cranium, mandible, teeth, ossicles; the
  hyoid is kept) plus the 20 costal cartilages, 202 objects, one `o` per bone. Decimated
  to 79943 triangles in total, each bone's share by its surface area with a floor of 150
  triangles so the small hand and foot bones keep their shape. No larynx or nasal
  cartilages.
- **Skin**: the 160 skin regions not in `z-anatomy-head-skin_head.obj`, one `o` per region,
  36540 triangles, not decimated. Outer surface only: the atlas thickens each region 3 mm
  inward (a Solidify modifier) and only the original faces are kept. The head skin file
  holds the whole thickened shell (outer, inner and rim), so the two differ there. At the neck
  74 boundary vertices of the body skin sit on head skin vertices (within 0.01 mm).
  The "Urogenital region" is not the atlas's shape: its inner vertices were moved to a
  smooth patch between the neighbour regions (Khoa, 2026-12-10, by
  `tablet/tmp/flatten_urogenital_region_of_body_skin.py`; a new export needs it run again).

## `female-skull-hangar79-10k.obj`

A second skull, female, decimated to 10k faces. Not yet used by the tablet pages; the
natural second data point for the `skull-*` measurements.

## `skull.obj`

TODO provenance unknown; older reference, predates the Z-Anatomy meshes.
