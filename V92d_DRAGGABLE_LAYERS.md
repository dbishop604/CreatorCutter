# v92d — Draggable Media Layers

- Image, Video, and Film-scroll rows in the left Layers rail are now draggable.
- Top row = front; bottom row = back.
- Dragging updates the same `layerOrder` used by preview and export.
- Preview media now receives explicit z-index values, so Video can truly sit behind Image or Film-scroll.
- Text-behind, text-front, captions, handle, safe zones, and cinematic overlays keep their intended stack positions.

Test: drag Video below Image in the left rail, then confirm the image visibly covers the video in preview and in one short export.
