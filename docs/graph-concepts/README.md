# Pixel art for the history graph

These mockups led to the [pixel atlas](../DESIGN.md#the-pixel-atlas), which
RustGit now draws by default. They use the same two synthetic
histories, laid out by [RustGit](../../apps/desktop/src/features/history/graphLayout.ts).
Each image shows dark and light surfaces side by side. The
[plain rings](../DESIGN.md#the-lines) are still there as a setting.

## Orbital Atlas

[![Orbital Atlas in dark and light themes, with three and twelve lanes](08-orbital-atlas.png)](08-orbital-atlas.png)

This study combines the landscape from **05**, the fine paths and pointers
from **04** and the floating platforms from **02**. Daylight keeps the
original valley. At night a crescent moon and a field of stars sit above
the lake. Both backgrounds stay inside the graph gutter.

Ordinary commits use a single-color symbol. Branch tips get a floating
platform or an orbital station. The orange pointer marks HEAD, a fork marks
a merge and a square marks the root. The last four lanes show a radio dish,
a rocket, a satellite and a ring station. At 12 px spacing the tips use
separately drawn silhouettes so the paths stay visible between them.
The wide scenes at the top are enlarged keys for the artwork.

## Original directions

| Concept | What to look for |
| --- | --- |
| [01 · Tide to Orbit](01-tide-to-orbit.png) | Fish follow the current on the first lane. Stepped paths connect the other worlds. |
| [02 · Floating Islands](02-floating-islands.png) | Dotted routes link small platforms. A flag marks the checked-out commit. |
| [03 · Power Pipes](03-power-pipes.png) | Shaded pipes make turns prominent but leave little room at crossings. |
| [04 · Pocket Ink](04-pocket-ink.png) | Single-color symbols and thin lines keep the space between lanes open. |
| [05 · Living Atlas](05-living-atlas.png) | A still landscape fills the graph gutter and stops before the commit text. |
| [06 · Arcade Tokens](06-arcade-tokens.png) | Coins give commits a consistent outline. Their centers lose detail in narrow lanes. |
| [07 · Save Points](07-save-points.png) | Sprites move into the margin so the rings and merge paths stay clear. |

## Reading the graph

The enlarged strip above each history shows the journey from water to space.
The first lane follows the checked-out history, which is `main` in the example.
The other lanes progress through shore, meadow, trees, mountains, ice, clouds,
a balloon, a rocket, a planet and a star. The artwork follows column position.
A column can be reused, so branch names and paths still identify the branches.

Try **01** for open layouts and **07** where nine or more lanes fit side by
side. At that point [lane spacing](../../apps/desktop/src/features/history/lines.ts)
falls to 12 px. In the lower sample, follow the star at `git/sync` back to
the cloud lane. The rings in 07 leave that crossing easier to trace.
The upper example uses 34 px rows and 20 px spacing. The lower one uses
28 px rows. Both keep the current space for commit text.

## Rendering constraints for a prototype

- Keep the [windowed history](../../apps/desktop/src/thread/threadWindow.ts)
  and the [SVG paths](../../apps/desktop/src/features/history/GraphCell.tsx).
  Use one shared sprite sheet and reference a tile only where a marker is
  visible. Avoid per-commit images, filters and animation timers.
- Twelve 24 × 24 RGBA tiles take 27 KiB of raw pixels at one scale. This
  excludes decoding, renderer caches and compositing. WebView2 can still use
  the GPU. The full comparison images belong only in documentation.
- Preserve distinct marks for HEAD, merges, roots, open commits and uncommitted
  work, including where several branches share the overflow column. Keep the
  existing hit targets and keyboard focus. Check the marks without color.
- Compare idle CPU, scroll frame times and memory with the current graph on
  the same history in both themes, including software rendering. The mockups
  establish visual tradeoffs only. Runtime cost remains unmeasured.

## References

- The [world maps in Super Mario Bros. 3](https://www.mariowiki.com/Super_Mario_Bros._3#Worlds)
  pair a route with a distinct landscape. Here the routes follow Git parents
  and the original sprites mark the stops.
- [Git commit ordering](https://git-scm.com/docs/git-log#_commit_ordering)
  explains why child commits appear before their parents in these examples.
- [Game Boy tile data](https://gbdev.io/pandocs/Tile_Data.html) and
  [Aseprite sprite sheets](https://www.aseprite.org/docs/sprite-sheet/)
  illustrate how a small collection of reusable tiles can carry a theme.
- [W3C graphical contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)
  and [use of color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)
  cover the visibility of meaningful lines and the need for additional cues.
- [WebView2 performance guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/performance)
  describes how to investigate CPU, memory and rendering costs.
