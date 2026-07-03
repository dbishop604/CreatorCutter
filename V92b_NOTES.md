# IOG Creator Studio — v92b (free movable text — EXPORT PARITY)

Base: v92a. This pass makes the canvas exporter draw the free-text pieces, so the
MP4 and PNG carousel burn exactly what the preview shows. v92 is now shippable.

## Apply over your v92a copy/branch (still not the live tree until you sign off)
- `src/App.jsx`   — same as v92a (free-text model, drag, Text Pieces panel)
- `src/export.js` — UPDATED: exporter now renders pieces (this is the v92b change)
- `src/style.css` — same as v92a
- `public/fonts/opensauce/*.woff2` — Open Sauce (v91)

## What v92b changes
- The exporter (`composite` → `drawPieces`) now draws every beat's pieces at the
  same normalized position and size as the preview. Verified by headless render:
  center anchoring, per-piece color / font / italic / size, and the per-line
  background box (your highlight look) all burn correctly.
- **Front vs behind in export:** behind pieces paint before the media, front pieces
  after — matching the preview's z-order.
- **Un-edited beats still export right:** `deriveTextsExport()` mirrors the preview's
  migration, so beats you never hand-touched render identically (eyebrow up top,
  headline mid, focus, sub).
- **All piece fonts preload** before the first frame (Open Sauce, Newsreader, Anton,
  Bebas, Oswald, Playfair, etc.), so exports never fall back to a default.

## Please run one real export to confirm before going live
Headless tests pass, but I can't run your full MP4 pipeline here. Cut one short reel
(MP4) and one PNG slide and check the text matches the preview. If padding or the
drop-shadow on the box wants a nudge, that's a one-number dial in `drawPiece`
(`padX/padY`, `shadowBlur`) — tell me and I'll tune it.

## Still ahead (unchanged from before)
- **"Behind" needs the subject cutout** to sink text behind the person on a flat
  full-frame clip. Until then, "behind" sits under the whole video (same in preview
  and export now — they agree). The auto-cutout (segmentation) is the next stage.
- **Animated word-by-word highlight / one-word headline modes** aren't on pieces yet;
  pieces use the static box + global motion. Port them per-piece if you still want them.

## Build
`npm install` → `npm run build`. No new dependencies.
