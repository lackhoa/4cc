# autodraw

A 3D drawing editor for characters: you draw curves in space, the curves carry surfaces, and the program works out the outline for every camera angle.

![The editor: a character's body as curves in space, over the skeleton it is built on](readme-picture.jpg)

Designed and directed by me, written with [Claude Code](https://claude.com/claude-code).

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

```
git clone --depth 1 https://github.com/lackhoa/4cc
cd 4cc/tablet && npm ci
npm run dev
```

Then open <http://localhost:5174>. A good first page is [the skull](http://localhost:5174/draw/?page=z-anatomy-man-skull-draw): drag to turn it.

## What is interesting inside

- **Its own renderer**, in plain WebGL ([`src/render.ts`](src/render.ts)). There is no 3D engine and no UI framework: the app has no runtime dependencies at all.
- **Outlines are computed, not drawn.** Each frame it finds where a surface turns away from the camera, and makes a curve of it ([`src/contour.ts`](src/contour.ts)).
- **Surfaces are not stored.** A patch is only a list of its border curves, so it follows every edit of them ([`src/patch.ts`](src/patch.ts)).
- **Drawings are data**: JSON files with stable ids, in [`documents/`](documents/). A script can edit them like the app does ([`document_cli.ts`](document_cli.ts)).
- **Drawn over real anatomy.** The app can color a surface by its distance in millimeters to a reference mesh ([`src/difference_shading.ts`](src/difference_shading.ts)).

## License and credits

The code is under the [MIT license](LICENSE). The anatomy is not: the meshes in [`../data/reference-models/`](../data/reference-models/), the drawings made from them (`z-anatomy-man`, `skull-zanatomy-with-traced-leg`, `character-1`, `character-1-head-only`, all in `documents/`) and the picture above are under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

- The meshes come from [Z-Anatomy](https://github.com/Z-Anatomy/Models-of-human-anatomy), cut into parts, simplified and changed in places.
- Z-Anatomy is based on BodyParts3D, © The Database Center for Life Science, licensed under [CC Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).
