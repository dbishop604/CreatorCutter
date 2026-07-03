# v92c — Preview layer-order fix

Changed only `src/style.css`.

## Fix
Removed the fixed `z-index: 2` from the `.video` rule. The preview already renders media in `layerOrder`, from back to front. The forced video z-index overrode that order and prevented Video from moving behind Image or Film-scroll.

## Expected behavior
- Use the layer arrows to place Video below Image or Film-scroll.
- The preview now follows that order.
- Export behavior from v92b is unchanged.

## Final browser check
1. Load a video and an image.
2. Move Video below Image.
3. Confirm the image appears over the video in preview.
4. Export one PNG and one short MP4 and confirm parity.
