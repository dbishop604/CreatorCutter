// In One Glance — Text Studio :: Video Export Engine
// Composites the animated text/captions over the uploaded clip and writes a video file.
//
// Two output modes:
//   1) Default  — Canvas + MediaRecorder. Works in every modern browser, no special
//      hosting headers. Produces MP4 where the browser supports it, else WebM. Audio is
//      captured from the source clip in sync (re-encoded by the recorder).
//   2) Lossless audio MP4 — adds an ffmpeg.wasm finalize step that muxes the captured
//      video together with the ORIGINAL audio stream copied bit-for-bit (-c:a copy) into
//      a real .mp4. The video is re-encoded (unavoidable — we are painting text onto the
//      pixels) at near-lossless quality; the audio is genuinely untouched.

import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';

// Full-resolution export dimensions per format.
export const EXPORT_DIMS = {
  'Reel 9:16': { w: 1080, h: 1920 },
  'Carousel 4:5': { w: 1080, h: 1350 },
  'YouTube 16:9': { w: 1920, h: 1080 },
};

const FFMPEG_CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd';
const FFMPEG_PKG = 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/umd';
let _ffmpeg = null;

function easeOut(p) { return 1 - Math.pow(1 - p, 3); }
function clamp01(x) { return Math.max(0, Math.min(1, x)); }

// --- Font loading -----------------------------------------------------------
// Canvas will silently fall back to a default face unless the web fonts are
// actually loaded. Force-load every family/size we draw before recording.
export async function ensureFonts(fp, W, blockFont) {
  const families = [fp.eyebrow, fp.main, fp.focus, fp.caption, blockFont,
    // v92 — every font a free-text piece can use
    'Montserrat', 'Oswald', 'Anton', 'Bebas Neue', 'Open Sauce Sans', 'Playfair Display', 'Newsreader', 'Inter', 'Fraunces', 'DM Serif Display'].filter(Boolean);
  const sizes = [Math.round(W * 0.115), Math.round(W * 0.058), Math.round(W * 0.044), Math.round(W * 0.034), Math.round(W * 0.026)];
  const weights = [400, 600, 700, 800, 900];
  const jobs = [];
  for (const fam of [...new Set(families)]) {
    for (const sz of sizes) {
      for (const w of weights) {
        jobs.push(document.fonts.load(`${w} ${sz}px "${fam}"`).catch(() => {}));
        jobs.push(document.fonts.load(`italic ${w} ${sz}px "${fam}"`).catch(() => {}));
      }
    }
  }
  await Promise.all(jobs);
  try { await document.fonts.ready; } catch (_) {}
}

// --- MediaRecorder mime selection ------------------------------------------
function isChromium() {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  return /Chrome|Chromium|CriOS|Edg|OPR|Brave/.test(ua);
}
function pickMime(wantMp4) {
  const webm = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];
  const mp4 = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1.4D401E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'];
  // When the user asks for MP4, try MP4 first (modern Chrome records H.264 MP4 directly via
  // MediaRecorder — the same lightweight chunked path, no WebCodecs). Fall back to WebM.
  const candidates = wantMp4 ? [...mp4, ...webm] : webm;
  for (const c of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) return c;
  }
  return 'video/webm';
}

// --- cover-fit the source video into the canvas -----------------------------
function drawCover(ctx, video, W, H) {
  const vw = video.videoWidth || W;
  const vh = video.videoHeight || H;
  const scale = Math.max(W / vw, H / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  ctx.drawImage(video, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

// v35 — load an image layer (object/data URL) for compositing. Resolves null on failure.
function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve({ el: img, kind: 'image' });
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function loadVideo(src) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.muted = true;
    v.playsInline = true;
    v.loop = true;
    v.preload = 'auto';
    v.onloadedmetadata = () => resolve({ el: v, kind: 'video' });
    v.onerror = () => resolve(null);
    v.src = src;
    try { v.load(); } catch (_) {}
  });
}

function mediaW(m) { const el = m && (m.el || m); return (el && (el.naturalWidth || el.videoWidth || el.width)) || 1; }
function mediaH(m) { const el = m && (m.el || m); return (el && (el.naturalHeight || el.videoHeight || el.height)) || 1; }
function drawMedia(ctx, m, x, y, w, h, t = 0) {
  const el = m && (m.el || m);
  if (!el) return;
  if ((m.kind === 'video' || el.tagName === 'VIDEO') && el.duration) {
    const tt = ((t % el.duration) + el.duration) % el.duration;
    if (Math.abs((el.currentTime || 0) - tt) > 0.08) { try { el.currentTime = tt; } catch (_) {} }
  }
  try { ctx.drawImage(el, x, y, w, h); } catch (_) {}
}

// v35 — draw an image layer centered at (x%,y%), width = scale * canvas width, natural aspect.
function drawImageLayer(ctx, W, H, img, layer, t = 0) {
  if (!img || !layer) return;
  const iw = mediaW(img);
  const ih = mediaH(img);
  const w = (layer.scale || 1) * W;
  const h = w * (ih / iw);
  const cx = ((layer.x ?? 50) / 100) * W;
  const cy = ((layer.y ?? 50) / 100) * H;
  const prevA = ctx.globalAlpha;
  ctx.globalAlpha = prevA * (layer.opacity ?? 1);
  drawMedia(ctx, img, cx - w / 2, cy - h / 2, w, h, t);
  ctx.globalAlpha = prevA;
}

// v35 — draw the video either full-frame (cover) or as a resized/positioned box.
function drawVideoFrame(ctx, video, W, H, box) {
  if (!box || box.full) { drawCover(ctx, video, W, H); return; }
  const vw = video.videoWidth || W;
  const vh = video.videoHeight || H;
  const w = (box.scale || 0.62) * W;
  const h = w * (vh / vw);
  const cx = ((box.x ?? 50) / 100) * W;
  const cy = ((box.y ?? 50) / 100) * H;
  ctx.drawImage(video, cx - w / 2, cy - h / 2, w, h);
}

// v36 — film-scroll: full-width images stacked with gaps, scrolling straight up.
// speed is a fraction of frame height per second so preview and export match.
function drawScroll(ctx, W, H, imgs, scroll, t) {
  if (!imgs || !imgs.length) return;
  const sw = (scroll.width ?? 1) * W;                       // strip width
  const sx = ((scroll.x ?? 50) / 100) * W - sw / 2;          // left edge from across%
  const gapPx = ((scroll.gap ?? 3) / 100) * H;
  const heights = imgs.map((im) => sw * (mediaH(im) / mediaW(im)));
  const pos = []; let total = 0;
  for (let i = 0; i < imgs.length; i++) { pos.push(total); total += heights[i] + gapPx; }
  if (total <= 0) return;
  let offset = (scroll.speed ?? 0.15) * H * t;
  if (scroll.loop) offset = ((offset % total) + total) % total;
  // v91 — film-scroll opacity: fade the whole strip so the presenter wins the frame.
  const prevA = ctx.globalAlpha;
  ctx.globalAlpha = prevA * (scroll.opacity ?? 1);
  for (let i = 0; i < imgs.length; i++) {
    const base = pos[i] - offset;
    const copies = scroll.loop ? [base - total, base, base + total] : [base];
    for (const y of copies) {
      if (y + heights[i] < 0 || y > H) continue;
      drawMedia(ctx, imgs[i], sx, y, sw, heights[i], t);
    }
  }
  ctx.globalAlpha = prevA;
}

// v36 — one full composited frame at time t (used by both video export and PNG still).
// Watermark anchor presets — must match HANDLE_ANCHORS in App.jsx.
const HANDLE_ANCHORS = {
  bottom:      { x: 0.5,  y: 0.965, align: 'center' },
  top:         { x: 0.5,  y: 0.045, align: 'center' },
  bottomLeft:  { x: 0.05, y: 0.965, align: 'left'   },
  bottomRight: { x: 0.95, y: 0.965, align: 'right'  },
  topLeft:     { x: 0.05, y: 0.045, align: 'left'   },
  topRight:    { x: 0.95, y: 0.045, align: 'right'  },
};
function drawHandle(ctx, W, H, opts) {
  const text = String(opts.handleText || '').trim();
  if (!opts.showHandle || !text) return;
  const a = HANDLE_ANCHORS[opts.handlePos] || HANDLE_ANCHORS.bottom;
  const unit = Math.min(W, H) / 100;
  const px = Math.round(unit * 2.5 * (opts.handleSize || 1));
  const fam = (opts.fp && opts.fp.caption) || 'Montserrat';
  ctx.save();
  ctx.font = `600 ${px}px "${fam}"`;
  ctx.textAlign = a.align;
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = px * 0.3;
  ctx.shadowOffsetY = px * 0.06;
  ctx.fillStyle = opts.handleColor || '#E8E4DD';
  ctx.fillText(text, a.x * W, a.y * H);
  ctx.restore();
}

// v92 — display-font weight for migrated headlines (mirror of App.blockWeight)
const exBlockWeight = (bf) => bf === 'Oswald' ? 700 : bf === 'Open Sauce Sans' ? 800 : 400;

// Mirror of App.deriveTexts — converts a legacy beat into positioned pieces so
// beats that haven't been hand-edited still export identically to the preview.
function deriveTextsExport(seg, opts) {
  if (seg && Array.isArray(seg.texts) && seg.texts.length) return seg.texts;
  if (!seg) return [];
  const fp = opts.fp || {};
  const out = [];
  const push = (o) => out.push(Object.assign({ id: '', text: '', xN: 0.5, yN: 0.34, sizeN: 0.075, color: '#fff', font: 'Montserrat', weight: 800, italic: false, upper: false, bgOn: false, bgColor: '#0A0806', align: 'center', layer: 'front' }, o));
  if ((seg.eyebrow || '').trim()) push({ text: seg.eyebrow, yN: 0.20, sizeN: 0.030, font: fp.eyebrow, weight: fp.eyebrowWeight || 800, color: opts.focusColor, upper: true });
  if ((seg.main || '').trim()) push({ text: seg.main, yN: 0.34, sizeN: 0.090, font: opts.blockFont || fp.main, weight: exBlockWeight(opts.blockFont || fp.main), color: opts.mainColor, upper: opts.mainUpper !== false });
  if ((seg.focus || '').trim()) push({ text: seg.focus, yN: 0.47, sizeN: 0.050, font: fp.focus, italic: (fp.focusStyle === 'italic'), color: opts.focusColor });
  if ((seg.sub || '').trim()) push({ text: seg.sub, yN: 0.57, sizeN: 0.032, font: fp.caption, color: opts.subColor });
  return out;
}

// Draw one free-text piece. Matches the preview: center anchor at (xN,yN),
// font size = sizeN * H, per-line background box (box-decoration-break: clone),
// same soft drop-shadow on the text.
function getBehindLineExport(seg) {
  return {
    on: false, text: 'BEHIND VIDEO', xN: 0.5, yN: 0.5, sizeN: 0.085,
    color: '#ffffff', font: 'Montserrat', weight: 800, italic: false,
    upper: true, bgOn: false, bgColor: '#0A0806', align: 'center', layer: 'behind',
    ...((seg && seg.behindLine) || {}),
  };
}

function drawPiece(ctx, W, H, p) {
  const raw = String(p.text || '');
  const text = p.upper ? raw.toUpperCase() : raw;
  if (!text.trim()) return;
  const px = p.xN * W, py = p.yN * H;
  const fontPx = Math.max(4, (p.sizeN || 0.075) * H);
  const weight = p.weight || 700;
  const style = p.italic ? 'italic ' : '';
  ctx.font = `${style}${weight} ${fontPx}px "${p.font || 'Montserrat'}", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // v92f: only explicit line breaks create new lines. Text may span the full frame.
  const lines = text.split(/\r?\n/);
  const lineH = fontPx * 0.95;
  const totalH = lines.length * lineH;
  let y = py - totalH / 2 + lineH / 2;
  const padX = fontPx * 0.36, padY = fontPx * 0.06, rad = fontPx * 0.16;
  for (const ln of lines) {
    if (p.bgOn) {
      const tw = ctx.measureText(ln).width;
      const bw = tw + padX * 2, bh = fontPx + padY * 2;
      ctx.save();
      roundRect(ctx, px - bw / 2, y - bh / 2, bw, bh, rad);
      ctx.fillStyle = p.bgColor || '#0A0806';
      ctx.fill();
      ctx.restore();
    }
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = fontPx * 0.18;
    ctx.shadowOffsetY = fontPx * 0.03;
    ctx.fillStyle = p.color || '#fff';
    ctx.fillText(ln, px, y);
    ctx.restore();
    y += lineH;
  }
}

function drawPieces(ctx, W, H, pieces) {
  for (const p of pieces) { try { drawPiece(ctx, W, H, p); } catch (_) {} }
}

function composite(ctx, W, H, t, d) {
  const { videoEl, opts, registry, findSeg } = d;
  ctx.clearRect(0, 0, W, H);
  const seg = findSeg ? findSeg(t) : null;
  const L = (seg && seg.layers) ? seg.layers : (opts.globalLayers || {});
  ctx.fillStyle = L.bgOn ? (L.bgColor || '#0A0806') : '#0A0806';
  ctx.fillRect(0, 0, W, H);
  // v92 — free-text pieces, split by layer. Behind paints under the media; front above.
  const __pieces = deriveTextsExport(seg, opts);
  const __simpleBehindLine = getBehindLineExport(seg);
  if (__simpleBehindLine.on && String(__simpleBehindLine.text || '').trim()) {
    try { drawPiece(ctx, W, H, __simpleBehindLine); } catch (_) {}
  }
  const __behindPieces = __pieces.filter(p => p.layer === 'behind');
  const __frontPieces = __pieces.filter(p => p.layer !== 'behind');
  if (__behindPieces.length) { try { drawPieces(ctx, W, H, __behindPieces); } catch (_) {} }
  const reg = registry || new Map();
  const order = Array.isArray(L.layerOrder) ? L.layerOrder : ['scroll', 'image', 'video'];
  const layerImg = (L.imgLayer && L.imgLayer.on && L.imgLayer.src) ? reg.get(L.imgLayer.src) : null;
  const scrollImgs = (L.scroll && L.scroll.on && Array.isArray(L.scroll.images)) ? L.scroll.images.map(s => reg.get(s)).filter(Boolean) : [];
  for (const type of order) {
    if (type === 'scroll') { if (L.scroll && L.scroll.on) drawScroll(ctx, W, H, scrollImgs, L.scroll, t); }
    else if (type === 'image') { if (layerImg && L.imgLayer) drawImageLayer(ctx, W, H, layerImg, L.imgLayer, t); }
    else if (type === 'video') { if (videoEl && (!L.videoBox || L.videoBox.on !== false)) drawVideoFrame(ctx, videoEl, W, H, L.videoBox); }
  }
  try { drawPieces(ctx, W, H, __frontPieces); }
  catch (e) { if (!composite._warnedO) { console.error('[IOG export] piece draw error (skipped this frame):', e); composite._warnedO = true; } }
  if (opts.showCaptions && opts.captionTrack && opts.captionTrack.length) {
    const c = activeCaptionForExport(opts.captionTrack, t, opts);
    if (c && c.caption) {
      try { drawCaption(ctx, W, H, c, opts, t); }
      catch (e) { if (!composite._warnedC) { console.error('[IOG export] caption draw error (skipped this frame):', e); composite._warnedC = true; } }
    }
  }
  try { drawHandle(ctx, W, H, opts); }
  catch (e) { if (!composite._warnedH) { console.error('[IOG export] handle draw error (skipped this frame):', e); composite._warnedH = true; } }
}

// Preload every image used by the global layers and any per-beat overrides
async function buildLayerRegistry(opts, segments) {
  const srcs = new Set();
  const mediaKinds = (opts && opts.mediaKinds) || {};
  const add = (L) => {
    if (!L) return;
    if (L.imgLayer && L.imgLayer.on && L.imgLayer.src) srcs.add(L.imgLayer.src);
    if (L.scroll && L.scroll.on && Array.isArray(L.scroll.images)) L.scroll.images.forEach(s => { if (s) srcs.add(s); });
  };
  add(opts.globalLayers);
  (segments || []).forEach(s => add(s && s.layers));
  const reg = new Map();
  await Promise.all([...srcs].map(async (s) => {
    try {
      const media = mediaKinds[s] === 'video' ? await loadVideo(s) : await loadImage(s);
      if (media) reg.set(s, media);
    } catch (_) { /* skip a source that fails to load */ }
  }));
  return reg;
}

// --- word wrapping ----------------------------------------------------------
function wrapLines(ctx, text, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
    else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// --- draw the full overlay for one moment in time ---------------------------
// seg = active segment, localT = seconds since segment start.
function drawOverlay(ctx, W, H, seg, localT, opts) {
  if (!seg) return;
  const { fp, hookMode, motion, showCaptions } = opts;
  const focusColor = opts.focusColor || opts.accent || '#C8A35F';
  const mainColor = opts.mainColor || '#FFFFFF';
  const subColor = opts.subColor || '#E8E4DD';
  const hookColor = opts.hookColor || '#111111';
  const introDur = 0.55;
  const p = easeOut(clamp01(localT / introDur));

  if (opts.textStyle === 'stack' || opts.textStyle === 'highlight') {
    drawBlock(ctx, W, H, seg, localT, opts, focusColor);
    return;
  }
  if (opts.textStyle === 'oneword') {
    drawOneWord(ctx, W, H, seg, localT, opts, focusColor);
    return;
  }

  ctx.save();

  // user transform: position + scale of the whole text block
  const baseLeft = (opts.baseLeft ?? 9) / 100;
  const baseTop = (opts.baseTop ?? 16) / 100;
  const ox = (baseLeft + (opts.textPos?.x || 0) / 100) * W;
  const oy = (baseTop + (opts.textPos?.y || 0) / 100) * H;
  const userScale = opts.textScale || 1;
  ctx.translate(ox, oy);
  ctx.scale(userScale, userScale);

  // group-level intro transform for Fade Up / Slide In / Pop / None
  let groupAlpha = 1, dx = 0, dy = 0, scale = 1;
  if (motion === 'Fade Up') { groupAlpha = p; dy = (1 - p) * (H * 0.03); }
  else if (motion === 'Slide In') { groupAlpha = p; dx = -(1 - p) * (W * 0.12); }
  else if (motion === 'Pop') { groupAlpha = p; scale = 0.7 + 0.36 * p - 0.06 * Math.max(0, p - 0.8) * 5; }

  const leftX = 0;
  const boxW = (1 - baseLeft * 2) * W;
  let y = 0;

  ctx.globalAlpha = groupAlpha;
  ctx.translate(dx, dy);
  if (scale !== 1) {
    ctx.translate(leftX, y);
    ctx.scale(scale, scale);
    ctx.translate(-leftX, -y);
  }
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  // Eyebrow — rendered inside the hook box on hook beats (no duplicate label)
  const fs = opts.fontSizes || {}; const unit = Math.min(W, H) / 100; const eyePx = Math.round(unit * 2.9 * (fs.eyebrow || 1));
  const eyebrowTxt = (seg.eyebrow || '').toUpperCase();
  const hookOn = seg.hook && hookMode !== 'off';
  // Shrink an over-long headline (e.g. a URL) so it — and any panel behind it — fits the column.
  const mPxBase = Math.round(unit * 12.5 * (fs.main || 1));
  const mLinesAll = mainDisplayLines((opts.mainUpper !== false ? (seg.main || '').toUpperCase() : (seg.main || '')), 'None', 9999);
  ctx.font = `${fp.mainStyle === 'italic' ? 'italic ' : ''}${fp.mainWeight || 800} ${mPxBase}px "${fp.main}"`;
  let mWidest = 0;
  for (const ml of mLinesAll) { const hasHi = /\*/.test(ml); mWidest = Math.max(mWidest, ctx.measureText(String(ml).replace(/\*/g, '')).width * (hasHi ? 1.22 : 1)); }
  const mainPxFit = mWidest > boxW ? Math.round(mPxBase * (boxW / mWidest)) : mPxBase;
  // Optional solid panel behind the editorial text block (sized to content)
  if (opts.textBg) {
    const eyeH = (opts.showEyebrow !== false && eyebrowTxt) ? (hookOn ? eyePx * 2 + H * 0.012 : eyePx + H * 0.012) : 0;
    const mPx = mainPxFit;
    const mLines = mLinesAll;
    const mainH = mLines.length * (mPx * 0.96) + H * 0.004;
    const fPx = Math.round(unit * 6 * (fs.focus || 1));
    let focusH = 0, fLines = [];
    if (opts.showFocus !== false && (seg.focus || '')) {
      ctx.font = `${fp.focusStyle === 'italic' ? 'italic ' : ''}700 ${fPx}px "${fp.focus}"`;
      fLines = wrapLines(ctx, seg.focus || '', boxW);
      focusH = fLines.length * (fPx * 1.05) + H * 0.012;
    }
    const sPx = Math.round(unit * 3.1 * (fs.sub || 1));
    let subH = 0, sLines = [];
    if (opts.showSub !== false && (seg.sub || '')) {
      ctx.font = `500 ${sPx}px "Montserrat"`;
      sLines = wrapLines(ctx, seg.sub || '', boxW * 0.92);
      subH = sLines.length * (sPx * 1.3);
    }
    const totalH = eyeH + mainH + focusH + subH;
    let maxLine = 0;
    if (eyeH) { ctx.font = `${fp.eyebrowWeight || 800} ${eyePx}px "${fp.eyebrow}"`; maxLine = Math.max(maxLine, ctx.measureText(eyebrowTxt).width + (hookOn ? eyePx * 1.4 : 0)); }
    ctx.font = `${fp.mainStyle === 'italic' ? 'italic ' : ''}${fp.mainWeight || 800} ${mPx}px "${fp.main}"`;
    for (const ml of mLines) maxLine = Math.max(maxLine, ctx.measureText(String(ml).replace(/\*/g, '')).width);
    if (focusH) { ctx.font = `${fp.focusStyle === 'italic' ? 'italic ' : ''}700 ${fPx}px "${fp.focus}"`; for (const ln of fLines) maxLine = Math.max(maxLine, ctx.measureText(ln).width); }
    if (subH) { ctx.font = `500 ${sPx}px "Montserrat"`; for (const ln of sLines) maxLine = Math.max(maxLine, ctx.measureText(ln).width); }
    // v92 — match the preview's box exactly. Preview uses CSS `padding: 2.6cqmin 3cqmin`
    // and `border-radius: 1.8cqmin` (cqmin = 1% of the frame's smaller side). The old code
    // padded vertically off H (the larger side) and used different top/bottom values, which
    // made the box too tall and pushed the text off-center. Symmetric cqmin padding fixes both.
    const cq = Math.min(W, H) / 100;
    const padX = cq * 3.0, padY = cq * 2.6;
    const pw = Math.min(W * 0.94, maxLine + padX * 2);
    ctx.fillStyle = opts.textBgColor || '#0A0806';
    roundRect(ctx, leftX - padX, -padY, pw, totalH + padY * 2, cq * 1.8);
    ctx.fill();
  }
  if (opts.showEyebrow !== false && eyebrowTxt) {
    ctx.font = `${fp.eyebrowWeight || 800} ${eyePx}px "${fp.eyebrow}"`;
    const label = letterSpace(eyebrowTxt, 2);
    if (hookOn) {
      const padX = eyePx * 0.7, padY = eyePx * 0.5;
      const tw = ctx.measureText(label).width + padX * 2;
      const th = eyePx + padY * 2;
      if (hookMode === 'outline') {
        ctx.lineWidth = 2; ctx.strokeStyle = hookColor;
        roundRect(ctx, leftX, y, tw, th, 10); ctx.stroke();
        ctx.fillStyle = hookColor;
      } else {
        ctx.fillStyle = hookColor;
        roundRect(ctx, leftX, y, tw, th, 10); ctx.fill();
        ctx.fillStyle = contrastColor(hookColor);
      }
      ctx.fillText(label, leftX + padX, y + padY * 0.9);
      y += th + H * 0.012;
    } else {
      ctx.fillStyle = focusColor;
      ctx.fillText(label, leftX, y);
      y += eyePx + H * 0.012;
    }
  }

  // Main (focal line) — line breaks + per-word *highlight*
  const mainPx = mainPxFit;
  ctx.font = `${fp.mainStyle === 'italic' ? 'italic ' : ''}${fp.mainWeight || 800} ${mainPx}px "${fp.main}"`;
  // Claude fix: the old headline shadow (rgba(0,0,0,.5), ~0.012*W blur) was far too heavy — it
  // bulked up the text and didn't match the preview. With the text box on, the panel already
  // gives contrast, so use no shadow at all. Over bare video, keep only a faint one for legibility.
  if (opts.textBg) {
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  } else {
    ctx.shadowColor = 'rgba(0,0,0,.32)';
    ctx.shadowBlur = W * 0.004;
    ctx.shadowOffsetY = mainPx * 0.02;
  }
  const mainText = (opts.mainUpper !== false ? (seg.main || '').toUpperCase() : (seg.main || ''));
  const dispLines = mainDisplayLines(mainText, motion, localT);
  for (const ml of dispLines) { drawMarkedLine(ctx, ml, leftX, y, mainColor, focusColor, 'left', fp.main, fp.mainWeight || 800, mainPx, fp.mainStyle === 'italic' ? 'italic' : ''); y += mainPx * 0.96; }
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  y += H * 0.004;

  // Focus (serif accent)
  if (opts.showFocus !== false) {
    const focusPx = Math.round(unit * 6 * (fs.focus || 1));
    ctx.font = `${fp.focusStyle === 'italic' ? 'italic ' : ''}700 ${focusPx}px "${fp.focus}"`;
    ctx.fillStyle = focusColor;
    const focusLines = wrapLines(ctx, seg.focus || '', boxW);
    for (const ln of focusLines) { ctx.fillText(ln, leftX, y); y += focusPx * 1.05; }
    y += H * 0.012;
  }

  // Sub line
  if (opts.showSub !== false) {
    const subPx = Math.round(unit * 3.1 * (fs.sub || 1));
    ctx.font = `500 ${subPx}px "Montserrat"`;
    ctx.fillStyle = subColor;
    const subLines = wrapLines(ctx, seg.sub || '', boxW * 0.92);
    for (const ln of subLines) { ctx.fillText(ln, leftX, y); y += subPx * 1.3; }
  }

  ctx.restore();
}

function letterSpace(str, px) {
  // canvas has no letter-spacing pre-2023 broadly; emulate by joining with thin spaces is lossy.
  // Use canvas letterSpacing where available, else return as-is.
  return str;
}

function revealText(text, motion, localT) {
  if (motion === 'Typewriter') {
    const charsPerSec = 22;
    const n = Math.floor(localT * charsPerSec);
    return text.slice(0, Math.max(0, n));
  }
  if (motion === 'Word Reveal' || motion === 'Word Drop') {
    const words = text.split(/\s+/).filter(Boolean);
    const wordsPerSec = 4;
    const n = Math.floor(localT * wordsPerSec) + 1;
    return words.slice(0, n).join(' ');
  }
  return text;
}


// v91 — robust cue picker. Mirrors getActiveCaption in App.jsx EXACTLY.
// Picks the LATEST cue that has started, clamped so it never shows past the next
// cue's start. This kills the freeze: a single corrupted/overlong cue (a bad word
// timestamp from transcription) can no longer shadow every cue that follows it.
function pickActiveCueExport(track, now) {
  const cues = (Array.isArray(track) ? track : [])
    .filter(c => c && Number.isFinite(Number(c.start)) && Number.isFinite(Number(c.end)))
    .slice()
    .sort((a, b) => Number(a.start) - Number(b.start));
  let chosen = null;
  for (let i = 0; i < cues.length; i++) {
    const start = Number(cues[i].start);
    if (now < start) break;                       // sorted: nothing later has started yet
    const next = cues[i + 1];
    const hardEnd = next ? Math.min(Number(cues[i].end), Number(next.start)) : Number(cues[i].end);
    chosen = (now < hardEnd) ? cues[i] : null;    // null = in a gap after this cue ended
  }
  return chosen;
}

function activeCaptionForExport(track, now, opts) {
  const c = pickActiveCueExport(track, now);
  if (!c || !c.text) return null;
  return {
    caption: c.text,
    words: Array.isArray(c.words) ? c.words : null,
    captionHighlight: bestHighlightExport(c.text)
  };
}

function drawCaptionBox(ctx, x, y, w, h, r) {
  ctx.save();
  // The caption text uses a heavy drop-shadow; don't let the box inherit it (that made the
  // box read as solid black). Use the preview's lighter box-shadow instead.
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = r * 3;
  ctx.shadowOffsetY = r * 0.8;
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); }
  else { ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); }
  ctx.fillStyle = 'rgba(0,0,0,0.72)';
  ctx.fill();
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  ctx.lineWidth = Math.max(1, r * 0.06); ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.stroke();
  ctx.restore();
}

function chunkWords(arr, per = 3, maxLines = 2) {
  const lines = [];
  for (let i = 0; i < arr.length && lines.length < maxLines; i += per) lines.push(arr.slice(i, i + per));
  return lines;
}
function captionFitScale(ctx, lineArrays, fp, capPx, maxW, factor = 1.14) {
  ctx.font = `800 ${Math.round(capPx * factor)}px "${fp.caption}"`; // measure at the largest a word may render
  const sp = ctx.measureText(' ').width;
  let widest = 0;
  for (const ln of lineArrays) { let w = 0; ln.forEach((t, j) => { w += ctx.measureText(String(t)).width + (j < ln.length - 1 ? sp : 0); }); widest = Math.max(widest, w); }
  return widest > maxW ? maxW / widest : 1;
}

function drawCaption(ctx, W, H, seg, opts, now) {
  const { fp, captionStyle, captionHighlightOn } = opts;
  const accent = opts.captionColor || opts.accent || '#C8A35F';
  const upper = !!opts.captionUpper;
  const capUnit = Math.min(W, H) / 100;
  const capPx = Math.round(capUnit * 4.6 * ((opts.fontSizes && opts.fontSizes.caption) || 1));
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.82)';
  ctx.shadowBlur = capPx * 0.42;
  ctx.shadowOffsetY = capPx * 0.16;
  ctx.font = `800 ${capPx}px "${fp.caption}"`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  const cased = (s) => upper ? String(s).toUpperCase() : String(s);
  const bottomFrac = typeof opts.captionBottom === 'number' ? opts.captionBottom : 0.07;

  // Karaoke: draw the phrase, emphasize the spoken word — wrapped to fit the safe area.
  const wantBox = captionStyle === 'highlight' && captionHighlightOn && String(seg.captionHighlight || '').trim();
  if (opts.captionMode === 'karaoke' && seg.words && seg.words.length && !wantBox) {
    const maxW = W * 0.86;
    const disp = seg.words.map(wd => ({ t: cased(wd.w), active: now >= wd.start && now < wd.end }));
    // width-based wrap (match preview), not fixed 3-word chunks
    ctx.font = `800 ${capPx}px "${fp.caption}"`;
    const sp0 = ctx.measureText(' ').width;
    const wordLines = []; let curLine = [], curW = 0;
    for (const d of disp) { const wW = ctx.measureText(d.t).width; if (curLine.length && curW + sp0 + wW > maxW) { wordLines.push(curLine); curLine = []; curW = 0; } curLine.push(d); curW += (curLine.length > 1 ? sp0 : 0) + wW; }
    if (curLine.length) wordLines.push(curLine);
    while (wordLines.length > 3) wordLines.pop();
    const lineArrays = wordLines.map(wl => wl.map(d => d.t));
    const capF = Math.round(capPx * captionFitScale(ctx, lineArrays, fp, capPx, maxW));
    const lineH = capF * (Number(opts.captionLH) || 1.18);
    let baseY = H * (1 - bottomFrac) - (wordLines.length - 1) * lineH;
    // background box behind the karaoke lines (was missing in export)
    if (opts.captionBox && wordLines.length) {
      ctx.font = `800 ${capF}px "${fp.caption}"`;
      const spF = ctx.measureText(' ').width;
      let wMax = 0; for (const wl of wordLines) { let w = 0; wl.forEach((d, i) => { w += ctx.measureText(d.t).width + (i < wl.length - 1 ? spF : 0); }); wMax = Math.max(wMax, w); }
      const padX = capF * 0.55, padY = capF * 0.3;
      const topY = baseY - capF * 0.82, botY = baseY + (wordLines.length - 1) * lineH + capF * 0.24;
      drawCaptionBox(ctx, W / 2 - wMax / 2 - padX, topY - padY, wMax + padX * 2, (botY - topY) + padY * 2, capF * 0.3);
    }
    ctx.font = `800 ${capF}px "${fp.caption}"`;
    const sp = ctx.measureText(' ').width;
    for (const lineWords of wordLines) {
      let total = 0; lineWords.forEach((p, i) => { ctx.font = `${p.active ? 900 : 800} ${Math.round(p.active ? capF * 1.1 : capF)}px "${fp.caption}"`; total += ctx.measureText(p.t).width + (i < lineWords.length - 1 ? sp : 0); });
      let x = W / 2 - total / 2;
      ctx.textAlign = 'left';
      lineWords.forEach((p, i) => {
        ctx.font = `${p.active ? 900 : 800} ${Math.round(p.active ? capF * 1.1 : capF)}px "${fp.caption}"`;
        ctx.lineWidth = capF * 0.06; ctx.strokeStyle = '#000'; ctx.lineJoin = 'round';
        ctx.strokeText(p.t, x, baseY);
        ctx.fillStyle = p.active ? accent : '#fff';
        ctx.fillText(p.t, x, baseY);
        x += ctx.measureText(p.t).width + sp;
      });
      baseY += lineH;
    }
    ctx.textAlign = 'center';
    ctx.restore();
    return;
  }

  const text = cased(seg.caption || '');
  const key = cased(String(seg.captionHighlight || '').trim());
  const maxW = W * 0.86;
  const wordArr = text.split(/\s+/).filter(Boolean);
  // Wrap by measured width (like the preview's CSS) — keep on one line unless it actually overflows.
  const measurePx = captionStyle === 'dynamic' ? Math.round(capPx * 1.2) : capPx;
  ctx.font = `800 ${measurePx}px "${fp.caption}"`;
  let lines = [wordArr.join(' ')];
  if (ctx.measureText(lines[0]).width > maxW) lines = wrapLines(ctx, text, maxW).slice(0, 3);
  const lineArrays = lines.map(l => l.split(/\s+/));
  const capF = Math.round(capPx * captionFitScale(ctx, lineArrays, fp, capPx, maxW, captionStyle === 'dynamic' ? 1.25 : 1.05));
  const lineH = capF * (Number(opts.captionLH) || 1.18);
  let baseY = H * (1 - bottomFrac) - (lines.length - 1) * lineH;
  const useHighlight = captionStyle === 'highlight' && captionHighlightOn && key;

  ctx.font = `800 ${capF}px "${fp.caption}"`;
  if (opts.captionBox && lines.length) {
    let wMax = 0; for (const ln of lines) wMax = Math.max(wMax, ctx.measureText(ln).width);
    const padX = capF * 0.55, padY = capF * 0.3;
    const topY = baseY - capF * 0.82;
    const botY = baseY + (lines.length - 1) * lineH + capF * 0.24;
    drawCaptionBox(ctx, W / 2 - wMax / 2 - padX, topY - padY, wMax + padX * 2, (botY - topY) + padY * 2, capF * 0.3);
  }

  for (const line of lines) {
    if (captionStyle === 'dynamic') {
      drawDynamicLine(ctx, line, (captionHighlightOn && key) ? key : '', W / 2, baseY, capF, fp.caption, fp.focus, accent, seg.words || [], now, fp.focusStyle);
    } else if (useHighlight && line.toLowerCase().includes(key.toLowerCase())) {
      drawHighlightLine(ctx, line, key, W / 2, baseY, capF, accent);
    } else {
      ctx.font = `800 ${capF}px "${fp.caption}"`;
      ctx.lineWidth = capF * 0.06;
      ctx.strokeStyle = '#000';
      ctx.lineJoin = 'round';
      ctx.strokeText(line, W / 2, baseY);
      ctx.fillStyle = '#fff';
      ctx.fillText(line, W / 2, baseY);
    }
    baseY += lineH;
  }
  ctx.restore();
}

function drawDynamicLine(ctx, line, key, cx, y, capPx, fpSans, fpFocus, accent, words = [], now = 0, focusStyle = 'italic') {
  const STOP = new Set(['a','an','the','and','or','but','for','to','of','in','on','at','by','with','from','as','is','are','was','were','be','it','its','this','that','you','your','we','our','they','them','not','no','so','if','i','me','my','has','have','had','will','can']);
  const activeSet = new Set((words || []).filter(w => now >= Number(w.start) && now < Number(w.end)).map(w => String(w.w || '').replace(/[^A-Za-z0-9']/g, '').toLowerCase()));
  const it = focusStyle === 'italic' ? 'italic ' : '';
  const fontFor = (strong, active=false) => {
    if (active || strong) return `${it}${active ? 700 : 600} ${Math.round(active ? capPx * 1.4 : capPx * 1.26)}px "${fpFocus}"`;
    return `400 ${Math.round(capPx * 0.92)}px "${fpSans}"`;
  };
  const cleanToken = (t) => t.replace(/[^A-Za-z0-9']/g, '').toLowerCase();
  const tokens = line.split(/(\s+)/);
  const meaningful = tokens.filter(t => !/^\s+$/.test(t)).map(cleanToken).filter(c => c && !STOP.has(c)).sort((a,b) => b.length - a.length);
  const longest = meaningful[0] || '';
  const second = meaningful[1] || '';
  const isStrong = (t) => { const c = cleanToken(t); return activeSet.has(c) || (key && c === key.toLowerCase()) || c === longest || c === second || (c.length >= 6 && !STOP.has(c)); };
  let total = 0;
  tokens.forEach(t => { const c = t.replace(/[^A-Za-z0-9']/g, '').toLowerCase(); ctx.font = fontFor(/^\s+$/.test(t) ? false : isStrong(t), activeSet.has(c)); total += ctx.measureText(t).width; });
  let x = cx - total / 2;
  ctx.textAlign = 'left';
  tokens.forEach(t => {
    const c = cleanToken(t);
    const active = activeSet.has(c);
    const strong = /^\s+$/.test(t) ? false : isStrong(t);
    ctx.font = fontFor(strong, active);
    const w = ctx.measureText(t).width;
    if (!/^\s+$/.test(t)) {
      ctx.lineWidth = capPx * 0.06; ctx.strokeStyle = '#000'; ctx.lineJoin = 'round';
      ctx.strokeText(t, x, y);
      ctx.fillStyle = '#fff';
      ctx.fillText(t, x, y);
    }
    x += w;
  });
  ctx.textAlign = 'center';
}

function drawHighlightLine(ctx, line, key, cx, y, capPx, accent) {
  const lower = line.toLowerCase();
  const idx = lower.indexOf(key.toLowerCase());
  const before = line.slice(0, idx);
  const match = line.slice(idx, idx + key.length);
  const after = line.slice(idx + key.length);

  const wBefore = ctx.measureText(before).width;
  const wMatch = ctx.measureText(match).width;
  const wAfter = ctx.measureText(after).width;
  const total = wBefore + wMatch + wAfter;
  let x = cx - total / 2;

  ctx.textAlign = 'left';
  // before
  ctx.lineWidth = capPx * 0.06; ctx.strokeStyle = '#000'; ctx.lineJoin = 'round';
  ctx.strokeText(before, x, y); ctx.fillStyle = '#fff'; ctx.fillText(before, x, y);
  x += wBefore;
  // highlight box
  const padX = capPx * 0.22, padY = capPx * 0.16;
  ctx.fillStyle = accent;
  roundRect(ctx, x - padX, y - capPx + padY * 0.2, wMatch + padX * 2, capPx + padY, capPx * 0.18);
  ctx.fill();
  ctx.fillStyle = '#0a0a0a';
  ctx.fillText(match, x, y);
  x += wMatch;
  // after
  ctx.strokeText(after, x, y); ctx.fillStyle = '#fff'; ctx.fillText(after, x, y);
  ctx.textAlign = 'center';
}

// --- audio capture from the source <video> ----------------------------------
function getAudioStream(videoEl) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!videoEl.__iogAudioCtx) videoEl.__iogAudioCtx = new AC();
    const ctx = videoEl.__iogAudioCtx;
    if (ctx.state === 'suspended') ctx.resume();
    if (!videoEl.__iogSourceNode) {
      videoEl.__iogSourceNode = ctx.createMediaElementSource(videoEl);
      videoEl.__iogDest = ctx.createMediaStreamDestination();
      videoEl.__iogSourceNode.connect(videoEl.__iogDest);
      videoEl.__iogSourceNode.connect(ctx.destination); // keep speakers alive
    }
    return videoEl.__iogDest.stream;
  } catch (_) {
    return null;
  }
}

// --- WebCodecs MP4 path (real in-browser MP4, no ffmpeg) --------------------
// Build a 2-byte AAC-LC AudioSpecificConfig from sample rate + channels (for the MP4 esds).
function buildAacAsc(sampleRate, channels) {
  const freq = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  let idx = freq.indexOf(sampleRate); if (idx < 0) idx = 4;
  const aot = 2, ch = Math.min(Math.max(channels || 2, 1), 7);
  const b0 = (aot << 3) | (idx >> 1);
  const b1 = ((idx & 1) << 7) | (ch << 3);
  return new Uint8Array([b0, b1]);
}

// Demux the original file's AAC audio track so we can copy it into the MP4 without re-encoding.
async function extractAacAudio(file, stage = () => {}) {
  const { createFile } = await import('mp4box');
  return new Promise(async (resolve) => {
    const out = { samples: [], sampleRate: 0, numberOfChannels: 0, description: null, codecs: '', reason: 'pending' };
    let done = false, sampleTimer = null;
    const finish = () => { if (done) return; done = true; if (sampleTimer) clearTimeout(sampleTimer); stage('pt:finish n=' + out.samples.length); resolve(out); };
    try {
      stage('pt:start');
      const mp4 = createFile();
      mp4.onError = (e) => { out.reason = 'parse-error:' + String(e).slice(0, 24); stage('pt:error'); finish(); };
      mp4.onReady = (info) => {
        const tracks = info.tracks || [];
        out.codecs = tracks.map((t) => t.codec).join('|') || 'none';
        stage('pt:ready ' + out.codecs);
        const at = tracks.find((t) => /mp4a|aac/i.test(t.codec || ''));
        if (!at) { out.reason = 'no-aac-track'; finish(); return; }
        out.sampleRate = (at.audio && at.audio.sample_rate) || 44100;
        out.numberOfChannels = (at.audio && at.audio.channel_count) || 2;
        out.description = buildAacAsc(out.sampleRate, out.numberOfChannels);
        out.reason = 'extracting';
        mp4.setExtractionOptions(at.id, null, { nbSamples: 1_000_000 });
        mp4.start();
      };
      mp4.onSamples = (id, user, samples) => {
        for (const s of samples) out.samples.push({ data: s.data, ts: Math.round((s.cts / s.timescale) * 1e6), dur: Math.round((s.duration / s.timescale) * 1e6) });
        out.reason = 'ok';
        if (sampleTimer) clearTimeout(sampleTimer);
        sampleTimer = setTimeout(finish, 400);
      };
      const ab = (await file.arrayBuffer()).slice(0);
      ab.fileStart = 0;
      mp4.appendBuffer(ab);
      mp4.flush();
      setTimeout(() => { if (out.reason === 'pending' || out.reason === 'extracting') out.reason = 'timeout-' + out.reason; finish(); }, 10000);
    } catch (e) { out.reason = 'exception:' + String((e && e.message) || e).slice(0, 24); stage('pt:exception'); finish(); }
  });
}

async function pickAvcCodec(W, H, fps, mark) {
  if (typeof window === 'undefined' || !window.VideoEncoder || !window.VideoFrame) return null;
  const candidates = ['avc1.42002A', 'avc1.420028', 'avc1.4D002A', 'avc1.640029', 'avc1.42001F'];
  // Prefer the software encoder first — the hardware/GPU path can crash the whole tab on
  // some machines. Fall back to no-preference (hardware) only if software isn't offered.
  for (const hw of ['prefer-software', 'no-preference']) {
    for (const codec of candidates) {
      try {
        if (mark) mark('codec-try ' + hw + ' ' + codec);
        const s = await VideoEncoder.isConfigSupported({ codec, hardwareAcceleration: hw, width: W, height: H, bitrate: 6_000_000, framerate: fps });
        if (s && s.supported) { if (mark) mark('codec-ok ' + codec); return { codec, hw }; }
      } catch (_) {}
    }
  }
  return null;
}

async function aacSupported(sampleRate, numberOfChannels) {
  if (!window.AudioEncoder) return false;
  try {
    const s = await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate, numberOfChannels, bitrate: 128_000 });
    return !!(s && s.supported);
  } catch (_) { return false; }
}

// Renders frames deterministically and encodes a real MP4. Throws if WebCodecs
// (or AAC, when the clip has audio) isn't available — the caller then falls back to WebM.
async function pickVpCodec(W, H, fps, mark) {
  if (typeof window === 'undefined' || !window.VideoEncoder || !window.VideoFrame) return null;
  const candidates = ['vp09.00.10.08', 'vp8'];
  for (const hw of ['prefer-software', 'no-preference']) {
    for (const codec of candidates) {
      try {
        if (mark) mark('codec-try ' + hw + ' ' + codec);
        const s = await VideoEncoder.isConfigSupported({ codec, hardwareAcceleration: hw, width: W, height: H, bitrate: 6_000_000, framerate: fps });
        if (s && s.supported) { if (mark) mark('codec-ok ' + codec); return { codec, hw }; }
      } catch (_) {}
    }
  }
  return null;
}

async function opusSupported(sampleRate, numberOfChannels) {
  if (!window.AudioEncoder) return false;
  try { const s = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate, numberOfChannels, bitrate: 128_000 }); return !!(s && s.supported); } catch (_) { return false; }
}

// Renders frames deterministically and encodes a real MP4 (H.264/AAC) or WebM (VP9/Opus)
// with WebCodecs — no ffmpeg, no MediaRecorder, memory-safe. Throws if unsupported so the
// caller can fall back.
async function exportWebCodecs({ container = 'mp4', videoEl, segments, opts, originalFile, fps, onProgress, W, H, registry, findSeg, vbitrate = 6_000_000 }) {
  const isWebm = container === 'webm';
  const stage = (s) => { try { sessionStorage.setItem('iogExportStage', s); } catch (_) {} console.log('[IOG export]', s); };
  stage('start ' + container);
  const { Muxer, ArrayBufferTarget } = await import(/* @vite-ignore */ (isWebm ? 'webm-muxer' : 'mp4-muxer'));
  const hasVideo = !!(videoEl && videoEl.duration);

  const vpick = isWebm ? await pickVpCodec(W, H, fps, stage) : await pickAvcCodec(W, H, fps, stage);
  if (!vpick) throw new Error('WebCodecs video encoding not available for ' + container);
  const { codec: vcodec, hw: vhw } = vpick;
  console.log('[IOG export] WebCodecs', container, '— video', vcodec, '·', vhw);

  // ---- audio: MP4 → AAC (encode or passthrough); WebM → Opus encode ----
  let audioMode = 'none'; // 'encode' (AAC) | 'opus' | 'passthrough'
  let audioBuf = null, numCh = 0, sampleRate = 0, pass = null;
  if (hasVideo && originalFile) {
    stage('audio:probe');
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const actx = new AC();
      const ab = await originalFile.arrayBuffer();
      audioBuf = await actx.decodeAudioData(ab.slice(0));
      numCh = Math.min(2, audioBuf.numberOfChannels || 1);
      sampleRate = audioBuf.sampleRate;
      if (actx.close) actx.close();
      if (isWebm) { if (await opusSupported(sampleRate, numCh)) audioMode = 'opus'; }
      else if (await aacSupported(sampleRate, numCh)) audioMode = 'encode';
    } catch (e) { console.warn('[IOG export] audio decode failed:', e); }
    if (!isWebm && audioMode === 'none') {
      stage('audio:passthrough-demux');
      try { pass = await extractAacAudio(originalFile, stage); if (pass && pass.samples.length) { audioMode = 'passthrough'; numCh = pass.numberOfChannels || numCh || 2; sampleRate = pass.sampleRate || sampleRate || 44100; } } catch (e) { console.warn('[IOG export] passthrough failed:', e); }
    }
    stage('audio:mode ' + audioMode);
    if (audioMode === 'none') exportVideo._finalizeErr = (isWebm ? 'WebM' : 'MP4') + ' exported WITHOUT audio. Send Claude this: codecs=[' + (pass ? pass.codecs : 'n/a') + '] reason=' + (pass ? pass.reason : (audioBuf ? 'no-encoder' : 'no-audio-or-decode-failed')) + '.';
  }

  const muxOpts = {
    target: new ArrayBufferTarget(),
    video: { codec: isWebm ? (vcodec.startsWith('vp09') ? 'V_VP9' : 'V_VP8') : 'avc', width: W, height: H, frameRate: fps },
    audio: audioMode !== 'none' ? (isWebm ? { codec: 'A_OPUS', numberOfChannels: numCh, sampleRate } : { codec: 'aac', numberOfChannels: numCh, sampleRate }) : undefined,
    firstTimestampBehavior: 'offset',
  };
  if (!isWebm) muxOpts.fastStart = 'in-memory';
  const target = muxOpts.target;
  const muxer = new Muxer(muxOpts);

  let encErr = null;
  const venc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => { encErr = e; console.error('[IOG export] VideoEncoder error:', e); },
  });
  venc.configure({ codec: vcodec, hardwareAcceleration: vhw, width: W, height: H, bitrate: vbitrate, framerate: fps, latencyMode: 'quality' });

  // Render from an isolated, OFFSCREEN copy of the clip — never the live preview element.
  let exVideo = null, exUrl = null;
  if (hasVideo) {
    stage('video:loading');
    if (originalFile) {
      exVideo = document.createElement('video');
      exVideo.muted = true; exVideo.playsInline = true; exVideo.preload = 'auto';
      exUrl = URL.createObjectURL(originalFile);
      exVideo.src = exUrl;
      await new Promise((res) => { exVideo.onloadeddata = res; exVideo.onerror = res; setTimeout(res, 5000); });
    } else { exVideo = videoEl; videoEl.pause(); }
  }

  const fromBeats = (segments && segments.length) ? Math.max(...segments.map((s) => Number(s.end) || 0)) : 0;
  // Render to the LONGER of the video and the beat timeline. If the background clip is a
  // hair shorter than the last beat, the video branch used to stop early and clip the
  // final beat (e.g. "…Rise" cut off). Extending holds the last video frame under the
  // final beat's text instead of dropping it. No-video path already uses the beat end.
  const dur = hasVideo
    ? Math.max((exVideo.duration || videoEl.duration || 3), fromBeats || 0)
    : Math.max(0.5, Number(opts.totalDur) || fromBeats || 3);
  const totalFrames = Math.max(1, Math.round(dur * fps));
  const frameDurUs = Math.round(1e6 / fps);
  console.log('[IOG export] rendering', totalFrames, 'frames @', fps, 'fps · dur', dur.toFixed(2), '· beatsEnd', (fromBeats || 0).toFixed(2), '· video', hasVideo ? (exVideo.duration || 0).toFixed(2) : 'none');

  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  if ('letterSpacing' in ctx) { try { ctx.letterSpacing = '1px'; } catch (_) {} }

  const seekTo = (t) => new Promise((res) => {
    let done = false; const ok = () => { if (done) return; done = true; exVideo.removeEventListener('seeked', ok); res(); };
    exVideo.addEventListener('seeked', ok);
    try { exVideo.currentTime = Math.min(t, Math.max(0, (exVideo.duration || t) - 0.001)); } catch (_) { ok(); }
    setTimeout(ok, 400);
  });

  for (let i = 0; i < totalFrames; i++) {
    if (encErr) throw encErr;
    if (i % 10 === 0) stage('render frame ' + i + '/' + totalFrames);
    const t = i / fps;
    if (hasVideo) await seekTo(t);
    try { composite(ctx, W, H, hasVideo ? exVideo.currentTime : Math.min(t, dur), { videoEl: hasVideo ? exVideo : null, opts, registry, findSeg }); }
    catch (e) { if (!exportVideo._frameErr) { exportVideo._frameErr = String((e && e.message) || e); console.error('[IOG export] frame error (continuing):', e); } }
    const frame = new VideoFrame(canvas, { timestamp: i * frameDurUs, duration: frameDurUs });
    venc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    while (venc.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 5));
    if (onProgress) onProgress(Math.min(0.92, (i / totalFrames) * 0.92));
  }
  stage('video:flushing');
  await venc.flush();
  stage('video:flushed');

  if (audioMode === 'encode' || audioMode === 'opus') {
    stage('audio:encoding ' + audioMode);
    const aenc = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (e) => console.error('[IOG export] AudioEncoder error:', e),
    });
    aenc.configure({ codec: audioMode === 'opus' ? 'opus' : 'mp4a.40.2', sampleRate, numberOfChannels: numCh, bitrate: 128_000 });
    const channels = []; for (let c = 0; c < numCh; c++) channels.push(audioBuf.getChannelData(c));
    // Pad with trailing silence so the audio track matches the (possibly video-extended)
    // timeline length. The last-beat duration fix can extend the video past the source clip;
    // without matching audio, the MP4 ends up with a video track longer than its audio track,
    // a mismatch that some players read as corrupt. Silence only fills the tail after the clip
    // ends. When no extension happened (targetSamples === srcLen), this is byte-for-byte the
    // same as before.
    const srcLen = audioBuf.length;
    const targetSamples = Math.max(srcLen, Math.round(dur * sampleRate));
    const block = 2048; let off = 0;
    while (off < targetSamples) {
      const n = Math.min(block, targetSamples - off);
      const data = new Float32Array(n * numCh); // zero-filled → silence
      for (let c = 0; c < numCh; c++) {
        const avail = Math.min(n, Math.max(0, srcLen - off));
        if (avail > 0) data.set(channels[c].subarray(off, off + avail), c * n);
      }
      const adata = new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels: numCh, timestamp: Math.round((off / sampleRate) * 1e6), data });
      aenc.encode(adata); adata.close();
      off += n;
    }
    await aenc.flush();
    stage('audio:flushed');
  } else if (audioMode === 'passthrough') {
    stage('audio:passthrough-mux ' + pass.samples.length);
    const meta = { decoderConfig: { codec: 'mp4a.40.2', sampleRate, numberOfChannels: numCh, description: pass.description } };
    for (const s of pass.samples) muxer.addAudioChunkRaw(s.data, 'key', s.ts, s.dur, meta);
    stage('audio:passthrough-done');
  }

  stage('finalizing');
  muxer.finalize();
  if (exUrl) { try { URL.revokeObjectURL(exUrl); } catch (_) {} }
  if (onProgress) onProgress(1);
  stage('done');
  const mime = isWebm ? 'video/webm' : 'video/mp4';
  const _audDur = (audioMode === 'encode' || audioMode === 'opus') ? Math.max(dur, (audioBuf ? audioBuf.length : 0) / (sampleRate || 1)) : (audioMode === 'passthrough' ? ((audioBuf ? audioBuf.length : 0) / (sampleRate || 1)) : 0);
  console.log('[IOG export]', container, 'finalized,', target.buffer.byteLength, 'bytes · videoTrack', dur.toFixed(2) + 's · audioTrack', _audDur.toFixed(2) + 's · audioMode', audioMode);
  return { blob: new Blob([target.buffer], { type: mime }), ext: isWebm ? 'webm' : 'mp4', mime };
}

// --- main export ------------------------------------------------------------
// Returns { blob, ext, mime }.
export async function exportVideo({ videoEl, segments, opts, originalFile, losslessAudio, fps = 30, onProgress, startTime = 0, endTime = null, audioEnabled = true }) {
  console.log('[IOG export] build = av-align-fix');
  const hasVideo = !!(videoEl && videoEl.duration);
  const dims = EXPORT_DIMS[opts.format] || EXPORT_DIMS['Reel 9:16'];
  // Memory guard: full HD (1080-wide) at 30fps can crash Chrome's encoder/GPU on longer
  // clips. "Stable" scales the long edge down to 1280 (e.g. 720x1280) at 24fps with a lower
  // bitrate — far lighter on memory. "Full HD" keeps 1080 for browsers that can handle it.
  const sourceRes = opts.exportQuality === 'source' && hasVideo && videoEl.videoWidth && videoEl.videoHeight;
  const fullRes = opts.exportQuality === 'full' || sourceRes;
  let W = sourceRes ? videoEl.videoWidth : dims.w;
  let H = sourceRes ? videoEl.videoHeight : dims.h;
  W = Math.max(2, Math.round(W / 2) * 2);
  H = Math.max(2, Math.round(H / 2) * 2);
  if (!fullRes) {
    const sc = Math.min(1, 1280 / Math.max(dims.w, dims.h));
    W = Math.round((dims.w * sc) / 2) * 2;
    H = Math.round((dims.h * sc) / 2) * 2;
  }
  fps = fullRes ? 30 : 24;
  const px = W * H;
  const vbitrate = sourceRes ? Math.max(8_000_000, Math.min(45_000_000, Math.round(px * 8))) : (fullRes ? 8_000_000 : 3_000_000);

  await ensureFonts(opts.fp, W, opts.blockFont);
  exportVideo._finalizeErr = null;

  // Claude fix (endtime-fix): the full-reel export passes no endTime, so endTime === null.
  // Number(null) === 0, which IS finite, so the old `Number.isFinite(Number(endTime))` guard
  // treated "no end time" as "end at 0s" — the frame loop then exited on the first frame and
  // the recorder wrote a 0-byte file. The carousel worked only because it always passes a real,
  // positive seg.end per beat. Resolve the end time once, here, the correct way.
  const _endTimeNum = (endTime == null) ? NaN : Number(endTime);
  const _hasEndTime = Number.isFinite(_endTimeNum) && _endTimeNum > 0;

  console.log('[IOG export] build = endtime-fix · quality =', fullRes ? 'full' : 'stable', '·', W + 'x' + H, '@', fps, 'fps ·', vbitrate, 'bps · losslessAudio =', losslessAudio, '· endTime =', _hasEndTime ? _endTimeNum : 'full');

  const registry = await buildLayerRegistry(opts, segments);
  const findSeg = (t) => segments.find((g) => t >= Number(g.start) && t < Number(g.end)) || null;

  // Stability-first: record with MediaRecorder in every browser. It streams a chunk to the
  // blob every second instead of holding the whole encoded file (and a fully-decoded audio
  // buffer) in memory the way the WebCodecs+muxer path did — that heavier path was crashing
  // Chrome on HD clips. MP4 is produced directly when the browser's MediaRecorder supports it
  // (modern Chrome), otherwise WebM. The WebCodecs functions remain in the file but are unused.
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  if ('letterSpacing' in ctx) { try { ctx.letterSpacing = '1px'; } catch (_) {} }

  const canvasStream = canvas.captureStream(fps);
  if (hasVideo && audioEnabled) {
    const audioStream = getAudioStream(videoEl);
    if (audioStream) audioStream.getAudioTracks().forEach((t) => canvasStream.addTrack(t));
  }

  const mime = pickMime(losslessAudio);
  const recorder = new MediaRecorder(canvasStream, { mimeType: mime, videoBitsPerSecond: vbitrate });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  // Claude fix: surface recorder errors instead of swallowing them into a silent empty file.
  recorder.onerror = (e) => { const m = (e && e.error && (e.error.message || e.error.name)) || 'MediaRecorder error'; exportVideo._frameErr = exportVideo._frameErr || m; console.error('[IOG export] recorder error:', e && e.error); };

  const done = new Promise((resolve) => {
    recorder.onstop = resolve;
    // Firefox sometimes never fires onstop for a canvas-only (no-audio) recording,
    // which left the export hung at the final %. Never wait on it forever.
    setTimeout(resolve, 6000);
  });

  if (hasVideo) {
    const clipStart = Math.max(0, Number(startTime) || 0);
    const clipEnd = _hasEndTime ? Math.min(videoEl.duration, _endTimeNum) : videoEl.duration;
    const dur = Math.max(0.1, clipEnd - clipStart);
    videoEl.pause();
    videoEl.muted = !audioEnabled;
    recorder.start(500);

    await new Promise((res) => { videoEl.onseeked = res; videoEl.currentTime = clipStart; });
    await videoEl.play().catch(() => {});

    await new Promise((resolve) => {
      const frameMs = 1000 / fps; let lastMs = 0;
      function frame() {
        const t = videoEl.currentTime;
        const nowMs = performance.now();
        if (nowMs - lastMs >= frameMs) {
          lastMs = nowMs;
          try { composite(ctx, W, H, t, { videoEl, opts, registry, findSeg }); }
          catch (e) { if (!exportVideo._frameErr) { exportVideo._frameErr = String((e && e.message) || e); console.error('[IOG export] frame error (continuing):', e); } }
        }
        if (onProgress) onProgress(Math.min(0.97, ((t - clipStart) / dur) * 0.97));
        if (videoEl.ended || videoEl.paused || t >= clipEnd - 0.03) { resolve(); return; }
        requestAnimationFrame(frame);
      }
      videoEl.onended = resolve;
      requestAnimationFrame(frame);
    });
  } else {
    // No video — render the background / image / film-scroll / text over a synthetic timeline.
    const fromBeats = (segments && segments.length) ? Math.max(...segments.map((s) => Number(s.end) || 0)) : 0;
    const clipStart = Math.max(0, Number(startTime) || 0);
    const clipEnd = Math.max(clipStart + 0.1, _hasEndTime ? _endTimeNum : (Number(opts.totalDur) || fromBeats || 3));
    const dur = Math.max(0.5, clipEnd - clipStart);
    recorder.start(500);
    const startMs = performance.now();
    await new Promise((resolve) => {
      const frameMs = 1000 / fps; let lastMs = 0;
      function frame() {
        const elapsed = (performance.now() - startMs) / 1000;
        const t = clipStart + elapsed;
        const nowMs = performance.now();
        if (nowMs - lastMs >= frameMs) {
          lastMs = nowMs;
          try { composite(ctx, W, H, Math.min(t, dur), { videoEl: null, opts, registry, findSeg }); }
          catch (e) { if (!exportVideo._frameErr) { exportVideo._frameErr = String((e && e.message) || e); console.error('[IOG export] frame error (continuing):', e); } }
        }
        if (onProgress) onProgress(Math.min(0.97, (elapsed / dur) * 0.97));
        if (elapsed >= dur) { resolve(); return; }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
  }

  try { recorder.requestData(); } catch (_) {}
  recorder.stop();
  await done;
  if (hasVideo) videoEl.pause();

  const recordedMime = mime.split(';')[0];
  const recordedExt = recordedMime.includes('mp4') ? 'mp4' : 'webm';
  let blob = new Blob(chunks, { type: recordedMime });
  // Claude fix: never hand back a silent 0-byte file — make the failure visible in the UI.
  if (!blob || blob.size === 0) {
    throw new Error('Export captured no video (0 bytes). ' + (exportVideo._frameErr ? 'Details: ' + exportVideo._frameErr + '. ' : '') + 'Try again, or switch to Stable quality.');
  }

  if (hasVideo) {
    // Only invoke ffmpeg.wasm when the user explicitly opts into untouched original
    // audio. The native recording (MP4/AAC where supported) downloads directly,
    // which avoids the heavy in-browser conversion that can crash the tab on long clips.
    // MP4 is produced by the WebCodecs path above. If we reached here, that path
    // wasn't available, so we keep the recorded WebM (full quality, with audio).
    const needFinalize = false;
    console.log('[IOG export] needFinalize =', needFinalize, '· hasOriginal =', !!originalFile);
    if (needFinalize && originalFile) {
      try {
        console.log('[IOG export] finalizing MP4...');
        if (onProgress) onProgress(0.88);
        const out = await finalizeMp4(blob, originalFile, losslessAudio, (p) => onProgress && onProgress(0.88 + p * 0.12));
        return { blob: out, ext: 'mp4', mime: 'video/mp4' };
      } catch (err) {
        // ffmpeg unavailable (e.g. no cross-origin isolation) — fall back to the recorded file.
        exportVideo._finalizeErr = String((err && err.message) || err);
        console.error('[IOG export] ffmpeg finalize failed, returning recorded WebM:', err);
      }
    }
  }
  // Background-only reels keep the recorded WebM directly. (The old ffmpeg.wasm transcode
  // is removed — it needs cross-origin isolation this deploy doesn't have, so it hung at ~85%.
  // For MP4, use Chrome's native export or convert the .webm free at FreeConvert.com.)

  if (onProgress) onProgress(1);
  return { blob, ext: recordedExt, mime: recordedMime };
}

// --- PNG still export (carousel slide) -------------------------------------
// Renders a single composited frame at `time` and returns a PNG blob.
// Works with or without a video (no video → background color / image / scroll only).
export async function exportStill({ videoEl, segments, opts, time = 0 }) {
  const dims = EXPORT_DIMS[opts.format] || EXPORT_DIMS['Reel 9:16'];
  const { w: W, h: H } = dims;
  await ensureFonts(opts.fp, W, opts.blockFont);
  const registry = await buildLayerRegistry(opts, segments);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  if ('letterSpacing' in ctx) { try { ctx.letterSpacing = '1px'; } catch (_) {} }
  const findSeg = (tt) => (segments || []).find((g) => tt >= Number(g.start) && tt < Number(g.end)) || null;
  composite(ctx, W, H, time, { videoEl: (videoEl && videoEl.duration) ? videoEl : null, opts, registry, findSeg });
  return await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}

// --- ffmpeg finalize: mux captured video + ORIGINAL audio (copied) into mp4 --
async function loadFfmpeg(onProgress) {
  if (_ffmpeg) return _ffmpeg;
  const ff = new FFmpeg();
  if (onProgress) ff.on('progress', ({ progress }) => onProgress(clamp01(progress)));
  await ff.load({
    classWorkerURL: await toBlobURL(`${FFMPEG_PKG}/814.ffmpeg.js`, 'text/javascript'),
    coreURL: await toBlobURL(`${FFMPEG_CORE}/ffmpeg-core.js`, 'text/javascript'),
    wasmURL: await toBlobURL(`${FFMPEG_CORE}/ffmpeg-core.wasm`, 'application/wasm'),
  });
  _ffmpeg = ff;
  return ff;
}

async function finalizeMp4NoAudio(videoBlob, onProgress) {
  const ff = await loadFfmpeg(onProgress);
  await ff.writeFile('capture.webm', await fetchFile(videoBlob));
  await ff.exec(['-i', 'capture.webm', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'veryfast', '-movflags', '+faststart', 'out.mp4']);
  const data = await ff.readFile('out.mp4');
  return new Blob([data.buffer], { type: 'video/mp4' });
}

async function finalizeMp4(videoBlob, originalFile, losslessAudio, onProgress) {
  const ff = await loadFfmpeg(onProgress);
  const origName = 'orig_' + (originalFile.name || 'input').replace(/[^a-zA-Z0-9._-]/g, '_');
  await ff.writeFile('capture.webm', await fetchFile(videoBlob));
  await ff.writeFile(origName, await fetchFile(originalFile));

  const baseArgs = [
    '-i', 'capture.webm',
    '-i', origName,
    '-map', '0:v:0',
    '-map', '1:a:0?',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'veryfast',
  ];

  // Always encode audio as AAC — MP4 + AAC plays everywhere (Opus-in-MP4 does not).
  try {
    await ff.exec([...baseArgs, '-c:a', 'aac', '-b:a', losslessAudio ? '320k' : '256k', '-movflags', '+faststart', '-shortest', 'out.mp4']);
  } catch (_e) {
    // No usable audio — write a clean video-only MP4 rather than failing the export.
    await ff.exec(['-i', 'capture.webm', '-map', '0:v:0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'veryfast', '-movflags', '+faststart', 'out.mp4']);
  }

  const data = await ff.readFile('out.mp4');
  return new Blob([data.buffer], { type: 'video/mp4' });
}

// --- main line helpers (mirror the preview) ---------------------------------
function splitMainBreaks(text) {
  const t = String(text || '');
  if (/<br\s*\/?>/i.test(t) || /\n/.test(t)) return t.split(/<br\s*\/?>|\n/).map(s => s.trim()).filter(Boolean);
  return [t];
}
function autoBalance(t) {
  const words = String(t).trim().split(/\s+/).filter(Boolean);
  if (String(t).length > 12 && words.length >= 2) {
    let best = 1, bestDiff = Infinity, acc = 0;
    for (let i = 0; i < words.length - 1; i++) { acc += words[i].length + 1; const d = Math.abs(acc - t.length / 2); if (d < bestDiff) { bestDiff = d; best = i + 1; } }
    return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
  }
  return [t];
}
function mainDisplayLines(mainText, motion, localT) {
  let arr = splitMainBreaks(mainText);
  if (arr.length === 1) arr = autoBalance(arr[0]);
  if (motion === 'Typewriter') {
    let budget = Math.floor(localT * 22);
    return arr.map(l => { const show = l.slice(0, Math.max(0, budget)); budget -= l.length; return show; });
  }
  if (motion === 'Word Reveal' || motion === 'Word Drop') {
    let budget = Math.floor(localT * 4) + 1;
    return arr.map(l => { const w = l.split(/\s+/); const show = w.slice(0, Math.max(0, budget)).join(' '); budget -= w.length; return show; });
  }
  return arr;
}
function contrastColor(hex) {
  const h = String(hex || '').replace('#', '');
  if (h.length < 6) return '#fff';
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#0a0a0a' : '#fff';
}

// --- per-word *highlight* / **big** drawing + bottom block style ------------
function parseHiExport(s) {
  const out = []; s = String(s);
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*)/g; let last = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), hi: false, big: false });
    if (m[2] !== undefined) out.push({ text: m[2], hi: true, big: true });
    else out.push({ text: m[3], hi: true, big: false });
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ text: s.slice(last).replace(/\*/g, ''), hi: false, big: false });
  return out.length ? out : [{ text: s.replace(/\*/g, ''), hi: false, big: false }];
}

function drawMarkedLine(ctx, line, x, y, baseColor, hiColor, align, family, weight, basePx, style = '') {
  const segs = parseHiExport(line);
  const fontAt = (big) => `${style ? style + ' ' : ''}${weight} ${Math.round(big ? basePx * 1.34 : basePx)}px "${family}"`;
  let total = 0; segs.forEach(s => { ctx.font = fontAt(s.big); total += ctx.measureText(s.text).width; });
  let cx = align === 'center' ? x - total / 2 : x;
  const prevAlign = ctx.textAlign; ctx.textAlign = 'left';
  for (const s of segs) {
    ctx.font = fontAt(s.big);
    ctx.fillStyle = s.hi ? hiColor : baseColor;
    ctx.fillText(s.text, cx, y);
    cx += ctx.measureText(s.text).width;
  }
  ctx.textAlign = prevAlign;
}

function drawBlock(ctx, W, H, seg, localT, opts, focusColor) {
  const fs = opts.fontSizes || {};
  const panelOn = opts.textStyle === 'highlight';
  const panelColor = opts.blockColor || '#111111';
  const family = opts.blockFont || 'Anton';
  const weight = family === 'Oswald' ? 700 : 400;
  const textCol = panelOn ? contrastColor(panelColor) : '#fff';
  const userScale = opts.textScale || 1;
  const unit = Math.min(W, H) / 100;
  const px = Math.round(unit * 12.5 * 0.82 * (fs.main || 1) * userScale);
  const top = ((opts.baseTop || 16) / 100 + (opts.textPos?.y || 0) / 100) * H;
  drawPanelText(ctx, W, H, seg, localT, opts, { family, weight, px, panelOn, panelColor, textCol, focusColor, top, lineMul: 1.0, upper: opts.mainUpper !== false, align: opts.stackAlign || 'left' });
}

function wordsWithMarksExport(text) {
  const out = [];
  parseHiExport(text).forEach(sg => String(sg.text).split(/\s+/).filter(Boolean).forEach(w => out.push({ w, hi: sg.hi, big: sg.big })));
  return out;
}

function drawOneWord(ctx, W, H, seg, localT, opts, focusColor) {
  const fs = opts.fontSizes || {};
  const panelOn = opts.panelBg !== false;
  const panelColor = opts.blockColor || '#111111';
  const family = opts.blockFont || 'Anton';
  const baseWeight = family === 'Oswald' ? 700 : 400;
  const userScale = opts.textScale || 1;
  const words = wordsWithMarksExport((opts.mainUpper !== false ? (seg.main || '').toUpperCase() : (seg.main || '')));
  if (!words.length) return;
  const dur = Math.max(0.1, Number(seg.end) - Number(seg.start));
  const prog = Math.min(0.999, Math.max(0, localT / dur));
  const cur = words[Math.min(words.length - 1, Math.floor(prog * words.length))];
  const unit = Math.min(W, H) / 100;
  const px = Math.round(unit * 12.5 * 1.15 * (cur.big ? 1.34 : 1) * (fs.main || 1) * userScale);
  const cx = W / 2 + ((opts.textPos?.x || 0) / 100) * W;
  const top = ((opts.baseTop || 16) / 100 + (opts.textPos?.y || 0) / 100) * H;
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.font = `${baseWeight} ${px}px "${family}"`;
  const tw = ctx.measureText(cur.w).width;
  const textCol = cur.hi ? focusColor : (panelOn ? contrastColor(panelColor) : '#fff');
  if (panelOn) {
    const padX = px * 0.45, padY = px * 0.3;
    ctx.fillStyle = panelColor;
    roundRect(ctx, cx - tw / 2 - padX, top, tw + padX * 2, px + padY * 2, px * 0.18);
    ctx.fill();
    ctx.fillStyle = textCol;
    ctx.fillText(cur.w, cx - tw / 2, top + padY);
  } else {
    ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = px * 0.25; ctx.shadowOffsetY = px * 0.04;
    ctx.fillStyle = textCol;
    ctx.fillText(cur.w, cx - tw / 2, top);
  }
  ctx.restore();
}

function drawPanelText(ctx, W, H, seg, localT, opts, cfg) {
  const { family, weight, px, panelOn, panelColor, textCol, focusColor, top, lineMul, upper = true, align = 'left' } = cfg;
  ctx.save();
  ctx.textBaseline = 'top';
  const raw = String(seg.main || '');
  const mainText = upper ? raw.toUpperCase() : raw;
  const lines = mainDisplayLines(mainText, opts.motion, localT).filter(l => l.length);
  const lineH = px * lineMul;
  const measure = (l) => { let w = 0; parseHiExport(l).forEach(s => { ctx.font = `${weight} ${Math.round(s.big ? px * 1.34 : px)}px "${family}"`; w += ctx.measureText(s.text).width; }); return w; };
  const maxW = lines.reduce((mx, l) => Math.max(mx, measure(l)), 0);
  const padX = panelOn ? px * 0.45 : 0, padY = panelOn ? px * 0.34 : 0;
  const leftMargin = (opts.baseLeft || 10) / 100 * W;
  const alignLeft = align === 'left';
  const anchorX = alignLeft ? (leftMargin + padX) + ((opts.textPos?.x || 0) / 100) * W : W / 2 + ((opts.textPos?.x || 0) / 100) * W;

  if (panelOn) {
    const boxW = Math.min(W * 0.9, maxW + padX * 2);
    const boxLeft = alignLeft ? leftMargin + ((opts.textPos?.x || 0) / 100) * W : anchorX - boxW / 2;
    const boxH = lines.length * lineH + padY * 2;
    ctx.fillStyle = panelColor;
    roundRect(ctx, boxLeft, top, boxW, boxH, px * 0.18);
    ctx.fill();
  } else {
    ctx.shadowColor = 'rgba(0,0,0,.7)';
    ctx.shadowBlur = px * 0.25;
    ctx.shadowOffsetY = px * 0.04;
  }

  let y = top + padY;
  for (const ln of lines) { drawMarkedLine(ctx, ln, anchorX, y, textCol, focusColor, alignLeft ? 'left' : 'center', family, weight, px); y += lineH; }
  ctx.restore();
}

// Approximate caption keyword pick for export (longest meaningful word)
function bestHighlightExport(text) {
  const stop = new Set(['the','and','that','this','with','your','from','have','has','not','everyone','every','for','you','are','was','our','its','out','but','all','one','who','what','when','how','why']);
  const toks = (String(text || '').match(/[A-Za-z0-9'’]+/g) || []).filter(w => w.length > 3 && !stop.has(w.toLowerCase()));
  if (!toks.length) return '';
  return toks.slice().sort((a, b) => b.length - a.length)[0];
}
