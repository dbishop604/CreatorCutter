import React, { useMemo, useRef, useState, useEffect } from 'react';
import { Sparkles, Play, Pause, Upload, Volume2, Download, Plus, Trash2, Wand2, Film } from 'lucide-react';
import { exportVideo, exportStill } from './export.js';

const FONT_PACKAGES = {
  'Editorial · Montserrat + Playfair': { eyebrow: 'Montserrat', eyebrowWeight: 800, main: 'Montserrat', focus: 'Playfair Display', caption: 'Montserrat', mainWeight: 900, focusStyle: 'italic' },
  'Impact · Anton + Playfair': { eyebrow: 'Montserrat', eyebrowWeight: 800, main: 'Anton', focus: 'Playfair Display', caption: 'Montserrat', mainWeight: 400, focusStyle: 'italic' },
  'Elegant · Playfair + Inter': { eyebrow: 'Inter', eyebrowWeight: 300, main: 'Playfair Display', mainStyle: 'italic', focus: 'Inter', caption: 'Inter', mainWeight: 700, focusStyle: 'normal' },
  'Clean · Oswald + Montserrat': { eyebrow: 'Oswald', eyebrowWeight: 400, main: 'Oswald', focus: 'Montserrat', caption: 'Montserrat', mainWeight: 700, focusStyle: 'normal' },
  'Reels · Inter + DM Serif': { eyebrow: 'Inter', eyebrowWeight: 700, main: 'Inter', focus: 'DM Serif Display', caption: 'Inter', mainWeight: 800, focusStyle: 'normal' },
  'Magazine · Montserrat + Fraunces': { eyebrow: 'Fraunces', eyebrowWeight: 300, main: 'Montserrat', focus: 'Fraunces', caption: 'Montserrat', mainWeight: 800, focusStyle: 'italic' },
  // v91 — new packs
  'Punch · Open Sauce + Playfair': { eyebrow: 'Open Sauce Sans', eyebrowWeight: 700, main: 'Open Sauce Sans', focus: 'Playfair Display', caption: 'Open Sauce Sans', mainWeight: 800, focusStyle: 'italic' },
  'Captions · Playfair + Newsreader': { eyebrow: 'Montserrat', eyebrowWeight: 700, main: 'Montserrat', focus: 'Newsreader', caption: 'Montserrat', mainWeight: 800, focusStyle: 'italic' },
};

// v91 — display-font weight: Open Sauce needs heavy for headlines, Oswald medium-bold, display faces sit at 400.
const blockWeight = (bf) => bf === 'Oswald' ? 700 : bf === 'Open Sauce Sans' ? 800 : 400;

// ============================================================================
// v92 — FREE TEXT MODEL
// Beats move from fixed eyebrow/main/focus/sub slots to an array of free,
// draggable pieces. Each piece is fully self-styled and positioned.
//   xN,yN  : 0..1 fraction of the stage (anchor = center of the piece)
//   sizeN  : font size as a fraction of stage HEIGHT (parity preview<->export)
//   layer  : 'front' (above video) | 'behind' (below video / behind subject)
//   role   : original slot name when migrated ('eyebrow'|'main'|'focus'|'sub')
//            or 'free' for pieces added with + ADD. Kept so the legacy exporter
//            still has something to draw until v92b makes export piece-aware.
// ============================================================================
const MAX_TEXTS = 6;
let __pieceSeq = 1;
const newPieceId = () => `t${Date.now().toString(36)}${(__pieceSeq++).toString(36)}`;

function makePiece(over = {}) {
  return {
    id: newPieceId(), text: 'NEW TEXT', role: 'free',
    xN: 0.5, yN: 0.34, sizeN: 0.075,
    color: '#ffffff', font: 'Montserrat', weight: 800, italic: false, upper: false,
    bgOn: false, bgColor: '#0A0806', align: 'center', layer: 'front',
    ...over,
  };
}

// v92e — one simple optional line that always renders behind all media.
function getBehindLine(seg) {
  return {
    on: false, text: 'BEHIND VIDEO', xN: 0.5, yN: 0.5, sizeN: 0.085,
    color: '#ffffff', font: 'Montserrat', weight: 800, italic: false,
    upper: true, bgOn: false, bgColor: '#0A0806', align: 'center', layer: 'behind',
    ...((seg && seg.behindLine) || {}),
  };
}

// Convert a legacy beat into positioned pieces. Pure: caller passes the current
// global styling so migrated pieces inherit the look the beat had.
function deriveTexts(seg, ctx) {
  if (seg && Array.isArray(seg.texts) && seg.texts.length) return seg.texts;
  if (!seg) return [];
  const { fp, blockFont, mainColor, focusColor, subColor, mainUpper } = ctx;
  const out = [];
  if ((seg.eyebrow || '').trim())
    out.push(makePiece({ role: 'eyebrow', text: seg.eyebrow, yN: 0.20, sizeN: 0.030, font: fp.eyebrow, weight: fp.eyebrowWeight || 800, color: focusColor, upper: true }));
  if ((seg.main || '').trim())
    out.push(makePiece({ role: 'main', text: seg.main, yN: 0.34, sizeN: 0.090, font: blockFont || fp.main, weight: blockWeight(blockFont || fp.main), color: mainColor, upper: mainUpper !== false }));
  if ((seg.focus || '').trim())
    out.push(makePiece({ role: 'focus', text: seg.focus, yN: 0.47, sizeN: 0.050, font: fp.focus, italic: (fp.focusStyle === 'italic'), color: focusColor }));
  if ((seg.sub || '').trim())
    out.push(makePiece({ role: 'sub', text: seg.sub, yN: 0.57, sizeN: 0.032, font: fp.caption, color: subColor }));
  return out;
}

const FORMATS = {
  'Reel 9:16': { w: 360, h: 640 },
  'Carousel 4:5': { w: 432, h: 540 },
  'YouTube 16:9': { w: 640, h: 360 },
};

// Approximate areas covered by platform UI (fractions of height/width).
// Captions and key text should stay inside these margins.
const SAFE_ZONES = {
  'Off': null,
  'Instagram Reels': { top: 0.10, bottom: 0.20, left: 0.035, right: 0.13, captionBottom: 0.22 },
  'TikTok': { top: 0.08, bottom: 0.22, left: 0.035, right: 0.14, captionBottom: 0.24 },
  'YouTube Shorts': { top: 0.08, bottom: 0.16, left: 0.035, right: 0.11, captionBottom: 0.18 },
};

const STOPWORDS = new Set('a an the and or but for to of in on at by with from as is are was were be been being it its this that these those you your we our they them he she his her i me my mine not no do does did have has had will would can could should they them then than so if into out up down over under again more most some any all every each'.split(/\s+/));

// Default position of the grouped text block (percent of canvas). Pulled inward
// from the left so it clears Instagram/Reels safe margins by default.
const BASE_LEFT = 10;
const BASE_TOP = 16;
// Base type sizes as a fraction of the canvas (cqmin in preview, *W in export).
const TYPE_BASE = { eyebrow: 2.9, main: 12.5, focus: 6, sub: 3.1, caption: 4.6 };
const HANDLE_TYPE = 2.5; // handle base size, same scale as TYPE_BASE
// Watermark anchor presets. x/y are 0..1 within the safe frame; align is the text anchor.
// Shared with export.js so the preview and the burned-in frame match exactly.
const HANDLE_ANCHORS = {
  bottom:      { x: 0.5,  y: 0.965, align: 'center' },
  top:         { x: 0.5,  y: 0.045, align: 'center' },
  bottomLeft:  { x: 0.05, y: 0.965, align: 'left'   },
  bottomRight: { x: 0.95, y: 0.965, align: 'right'  },
  topLeft:     { x: 0.05, y: 0.045, align: 'left'   },
  topRight:    { x: 0.95, y: 0.045, align: 'right'  },
};
const HANDLE_LABELS = { bottom:'Bottom center', top:'Top center', bottomLeft:'Bottom left', bottomRight:'Bottom right', topLeft:'Top left', topRight:'Top right' };

// Transcription quality tiers map to Whisper model sizes (English-only).
// Bigger = fewer misheard words, but larger first-time download and slower to run.
const TRANSCRIBE_MODELS = {
  fast: { id: 'Xenova/whisper-tiny.en', label: 'Fast', note: 'fastest, lightest (~40 MB) — expect more corrections' },
  accurate: { id: 'Xenova/whisper-base.en', label: 'Accurate', note: 'good balance of speed and quality (~75 MB)' },
  max: { id: 'Xenova/whisper-small.en', label: 'Maximum Accuracy', note: 'best results — larger download (~240 MB), slower on older machines' },
};

const MOTIONS = ['Word Reveal', 'Word Drop', 'Fade Up', 'Slide In', 'Pop', 'None'];
const SFX = ['Swoosh', 'Thud', 'Off'];

// ── Gumroad license gate ──────────────────────────────────────────────
// Where buyers go to purchase a license (your Gumroad product page).
// The PRODUCT ID lives on the server as the GUMROAD_PRODUCT_ID env var.
const GUMROAD_BUY_URL = 'https://creatorstage.gumroad.com/l/creator-studio';
// Launch framing shown on the unlock screen. Set to '' to hide it later.
const FOUNDING_NOTE = 'Founding User pricing — for the first 25 creators only.';
const COLORS = ['#C8A35F', '#FFFFFF', '#E8251A', '#3FB6A8', '#FF4D8D', '#111111'];

const starterScript = ''; // clean start: no demo script

const seedSegments = [
  { start: 0, end: 3, hook: false, eyebrow: '', main: '', focus: '', sub: '', caption: '', captionHighlight: '' },
];


function looksLikeOldDemoProject(script, segments = []) {
  const hay = [script, ...segments.flatMap(s => [s?.eyebrow, s?.main, s?.focus, s?.sub, s?.caption])].join(' ').toLowerCase();
  return [
    'every designer has the tools',
    'not everyone has the direction',
    'the one-glance method teaches',
    'one framework. one format. repeated',
    '0 to 14k in 60 days',
    'get another hook and a flash',
    'ctrl + shift + r',
    'tools are everywhere',
    'the difference direction'
  ].some(x => hay.includes(x));
}

function cleanSegmentTiming(seg, fallbackStart = 0, fallbackEnd = 3) {
  const start = Number.isFinite(Number(seg?.start)) ? Math.max(0, Number(seg.start)) : fallbackStart;
  let end = Number.isFinite(Number(seg?.end)) ? Number(seg.end) : fallbackEnd;
  if (end <= start) end = start + 2;
  return { ...seg, start: Number(start.toFixed(2)), end: Number(end.toFixed(2)) };
}

function enforceNoOverlap(segments, changedIndex = -1) {
  const out = segments.map((seg, idx) => cleanSegmentTiming(seg, idx ? Number(segments[idx-1]?.end || idx*2) : 0, idx ? Number(segments[idx-1]?.end || idx*2) + 2 : 3));
  if (changedIndex >= 0 && out[changedIndex]) {
    // Make the edited beat own its span. Earlier beats may end before it; later beats are pushed after it.
    let nextStart = out[changedIndex].start;
    for (let i = changedIndex - 1; i >= 0; i--) {
      const dur = Math.max(0.3, Number(out[i].end) - Number(out[i].start));
      if (out[i].end > nextStart) {
        out[i].end = Number(Math.max(0, nextStart).toFixed(2));
        out[i].start = Number(Math.max(0, out[i].end - dur).toFixed(2));
      }
      nextStart = out[i].start;
    }
    let prevEnd = out[changedIndex].end;
    for (let i = changedIndex + 1; i < out.length; i++) {
      const dur = Math.max(0.3, Number(out[i].end) - Number(out[i].start));
      if (out[i].start < prevEnd) {
        out[i].start = Number(prevEnd.toFixed(2));
        out[i].end = Number((prevEnd + dur).toFixed(2));
      }
      prevEnd = out[i].end;
    }
  } else {
    let prevEnd = 0;
    for (let i = 0; i < out.length; i++) {
      const dur = Math.max(0.3, Number(out[i].end) - Number(out[i].start));
      if (out[i].start < prevEnd) { out[i].start = Number(prevEnd.toFixed(2)); out[i].end = Number((prevEnd + dur).toFixed(2)); }
      prevEnd = out[i].end;
    }
  }
  return out;
}

function estimateSegments(script) {
  // Director-first, line-by-line. You control exactly what lands in each slot.
  // Within a beat, your pasted lines fill the four overlay slots top-to-bottom:
  //   line 1 -> eyebrow
  //   line 2 -> headline (main)
  //   line 3 -> focus
  //   line 4 -> subline
  // A BLANK LINE starts a new beat. Fewer than 4 lines just leaves the lower
  // slots empty; a 5th line (or more) is appended to the subline so nothing is
  // lost. No word-picking, no reordering -- exactly what you typed, where you put it.
  const blocks = String(script || '')
    .replace(/\r/g, '')
    .split(/\n[ \t]*\n+/)                              // blank line(s) separate beats
    .map(b => b.split('\n').map(s => s.trim()).filter(Boolean))
    .filter(b => b.length);

  let t = 0;
  return blocks.slice(0, 12).map((lines, i) => {
    const [eyebrow = '', main = '', focus = '', ...rest] = lines;
    const sub = rest.join(' ').trim();                 // 4th line + any extras
    const caption = lines.join(' ').trim();            // spoken words for this beat
    const wordCount = caption.split(/\s+/).filter(Boolean).length || 1;
    const dur = Math.max(2, Math.min(5, wordCount / 2.6));

    const seg = {
      start: Number(t.toFixed(1)),
      end: Number((t + dur).toFixed(1)),
      hook: i === 0,
      eyebrow,
      main,
      focus,
      sub,
      caption,
      captionHighlight: bestHighlight(caption, main, focus),
    };
    t += dur;
    return seg;
  });
}

function makeMain(text) {
  const STOP = new Set(['the','a','an','and','or','but','for','to','of','in','on','at','by','with','from','as','is','are','was','were','be','it','its','this','that','you','your','we','our','they','them','not','no','so','if','i','me','my','has','have','had','will','can','just','now','here','what','when','how','then','over','about','into','out','up','off','need','want']);
  const tokens = (String(text || '').match(/[A-Za-z0-9']+/g) || []);
  const content = tokens.filter(w => w.length > 3 && !STOP.has(w.toLowerCase()));
  if (!content.length) {
    const any = tokens.filter(w => w.length > 2);
    return (any.slice(0, 2).join(' ') || 'FRAME IT').toUpperCase();
  }
  // Pick the two most distinctive (longest) content words, kept in spoken order.
  const ranked = content.map((w, i) => ({ w, i })).sort((a, b) => b.w.length - a.w.length || a.i - b.i);
  const pick = ranked.slice(0, 2).sort((a, b) => a.i - b.i).map(o => o.w);
  return pick.join(' ').toUpperCase();
}

// A short real-word kicker for the eyebrow line — drawn from the sentence,
// skipping tiny/stop words and anything already used in the main line.
function makeEyebrow(text, mainStr) {
  const STOP = new Set(['the','a','an','and','or','but','for','to','of','in','on','at','by','with','from','as','is','are','was','were','be','it','its','this','that','you','your','we','our','they','them','not','no','so','if','i','me','my','has','have','had','will','can','just','now','here','what','when','how']);
  const used = new Set(String(mainStr || '').toLowerCase().split(/\s+/));
  const words = (String(text || '').match(/[A-Za-z0-9']+/g) || [])
    .filter(w => w.length > 2 && !STOP.has(w.toLowerCase()) && !used.has(w.toLowerCase()));
  const kicker = words.slice(0, 2).join(' ').toUpperCase();
  return kicker.length > 22 ? kicker.slice(0, 22).trim() : kicker;
}

function chooseHighlight(text, main, focus) {
  return bestHighlight(text, main, focus);
}

// Picks the most emphasis-worthy 1-2 words from the caption.
// Prefers words that also appear in the main/focus line, then the longest
// non-stopword. Returns a phrase that exists verbatim in the caption.
function bestHighlight(caption, main = '', focus = '') {
  const raw = String(caption || '');
  const tokens = raw.match(/[A-Za-z0-9'’]+/g) || [];
  if (!tokens.length) return '';
  const anchor = (main + ' ' + focus).toLowerCase();
  const anchorWords = new Set(anchor.match(/[a-z0-9'’]+/g) || []);

  // 1) prefer a caption word that echoes the main/focus
  const echo = tokens.find(w => w.length > 2 && anchorWords.has(w.toLowerCase()));
  if (echo) {
    const i = tokens.indexOf(echo);
    const next = tokens[i + 1];
    if (next && !STOPWORDS.has(next.toLowerCase()) && (echo.length + next.length) < 16) {
      return (echo + ' ' + next).toLowerCase();
    }
    return echo.toLowerCase();
  }

  // 2) otherwise the longest non-stopword (with a neighbor if it reads as a phrase)
  let best = '', bi = -1;
  tokens.forEach((w, i) => {
    if (STOPWORDS.has(w.toLowerCase())) return;
    if (w.length > best.length) { best = w; bi = i; }
  });
  if (!best) best = tokens[0];
  const nxt = tokens[bi + 1];
  if (nxt && !STOPWORDS.has(nxt.toLowerCase()) && (best.length + nxt.length) < 16) {
    return (best + ' ' + nxt).toLowerCase();
  }
  return best.toLowerCase();
}

const DEFAULT_LAYERS = {
  bgOn: false,
  bgColor: '#0A0806',
  imgLayer: { src: '', on: false, x: 50, y: 50, scale: 1, opacity: 1 },
  videoBox: { full: true, x: 50, y: 50, scale: 0.62, on: true },
  scroll: { images: [], on: false, speed: 0.15, gap: 3, loop: true, width: 1, x: 50, opacity: 1 },
  layerOrder: ['scroll', 'image', 'video'],
};
const cloneLayers = (L) => JSON.parse(JSON.stringify(L || DEFAULT_LAYERS));
const stripLayers = (L) => ({ ...L, imgLayer: { ...L.imgLayer, src: '' }, scroll: { ...L.scroll, images: [], on: false } });
const validOrder = (a) => Array.isArray(a) && a.length === 3 && ['scroll', 'image', 'video'].every(t => a.includes(t));

function App() {
  const [script, setScript] = useState(starterScript);
  const [segments, setSegments] = useState(seedSegments);
  const [format, setFormat] = useState('Reel 9:16');
  const [fontPack, setFontPack] = useState(Object.keys(FONT_PACKAGES)[0]);
  const [focusColor, setFocusColor] = useState('#C8A35F');
  const [mainColor, setMainColor] = useState('#FFFFFF');
  const [subColor, setSubColor] = useState('#E8E4DD');
  const [captionColor, setCaptionColor] = useState('#C8A35F');
  const [hookColor, setHookColor] = useState('#111111');
  const [hookMode, setHookMode] = useState('filled');
  const [textStyle, setTextStyle] = useState('editorial');
  const [blockColor, setBlockColor] = useState('#111111');
  const [blockFont, setBlockFont] = useState('Anton');
  const [panelBg, setPanelBg] = useState(true);
  const [textBg, setTextBg] = useState(false);
  const [textBgColor, setTextBgColor] = useState('#0A0806');
  const [stackAlign, setStackAlign] = useState('left');
  const [showEyebrow, setShowEyebrow] = useState(true);
  const [showFocus, setShowFocus] = useState(true);
  const [showSub, setShowSub] = useState(true);
  const [staggerLines, setStaggerLines] = useState(true);
  // Handle / watermark — editable @username that burns onto every frame (and PNG slides)
  const [handleText, setHandleText] = useState('@debbiebishop_author');
  const [showHandle, setShowHandle] = useState(true);
  const [handleColor, setHandleColor] = useState('#E8E4DD');
  const [handlePos, setHandlePos] = useState('bottom');   // anchor preset (see HANDLE_ANCHORS)
  const [handleSize, setHandleSize] = useState(1);
  const [captionTrack, setCaptionTrack] = useState([]);
  const [captionMode, setCaptionMode] = useState('phrase');
  const [captionWords, setCaptionWords] = useState([]);
  const [captionsEdited, setCaptionsEdited] = useState(false);
  const [captionUpper, setCaptionUpper] = useState(false);
  const [mainUpper, setMainUpper] = useState(true);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [library, setLibrary] = useState([]); // shared image pool: { id, src, name }
  const [showHelp, setShowHelp] = useState(false);
  const [imgPickerOpen, setImgPickerOpen] = useState(false);
  const [scrollPickerOpen, setScrollPickerOpen] = useState(false);
  const [fitTick, setFitTick] = useState(0);
  const [captionPos, setCaptionPos] = useState(0.16);
  const [transcribeStatus, setTranscribeStatus] = useState('');
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeQuality, setTranscribeQuality] = useState(() => {
    try { return localStorage.getItem('iog_transcribe_quality') || 'max'; } catch { return 'max'; }
  });
  useEffect(() => { try { localStorage.setItem('iog_transcribe_quality', transcribeQuality); } catch {} }, [transcribeQuality]);
  useEffect(() => {
    try {
      const s = sessionStorage.getItem('iogExportStage');
      if (s && s !== 'done') setExportNote('Heads-up: a previous MP4 export stopped at "' + s + '" (likely a crash). Please send this exact text to Claude.');
      sessionStorage.removeItem('iogExportStage');
    } catch (_) {}
  }, []);
  const [aiCleanup, setAiCleanup] = useState(() => {
    try { return localStorage.getItem('iog_ai_cleanup') !== '0'; } catch { return true; }
  });
  useEffect(() => { try { localStorage.setItem('iog_ai_cleanup', aiCleanup ? '1' : '0'); } catch {} }, [aiCleanup]);
  const [motion, setMotion] = useState('Word Reveal');
  const [sfx, setSfx] = useState('Swoosh');
  const [sfxVol, setSfxVol] = useState({ Swoosh: 0.8, Thud: 0.9 });
  const [showCaptions, setShowCaptions] = useState(true);
  const [captionStyle, setCaptionStyle] = useState('dynamic');
  const [captionHighlightOn, setCaptionHighlightOn] = useState(true);
  const [captionBox, setCaptionBox] = useState(false);
  const [captionLH, setCaptionLH] = useState(1.15);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoDur, setVideoDur] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [authToken, setAuthToken] = useState('');
  const [losslessAudio, setLosslessAudio] = useState(false);
  const [exportQuality, setExportQuality] = useState('stable');
  const [fullAudioOn, setFullAudioOn] = useState(true);
  const [beatAudioDefault, setBeatAudioDefault] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [exportNote, setExportNote] = useState('');
  const [videoFile, setVideoFile] = useState(null);
  const [safeZone, setSafeZone] = useState('Off');
  const [textScale, setTextScale] = useState(1);
  const [textPos, setTextPos] = useState({ x: 0, y: 0 });
  const [fontSizes, setFontSizes] = useState({ eyebrow: 1, main: 1, focus: 1, sub: 1, caption: 1.15 });
  // v35 — background color, image layer, and a resizable/movable video box.
  const [layers, setLayers] = useState(DEFAULT_LAYERS);   // global default (applies to all beats)
  const [draggingMediaLayer, setDraggingMediaLayer] = useState(null); // v92d — draggable media stack
  const [editTarget, setEditTarget] = useState('global'); // 'global' | segment index
  const [controlTab, setControlTab] = useState('story'); // v82: right sidebar tabs
  const [selectedLayer, setSelectedLayer] = useState('main'); // v84: layer rail selects detailed text controls
  const [selPieceId, setSelPieceId] = useState(null); // v92: currently selected free-text piece
  const [cineGrade, setCineGrade] = useState('clean');
  const [cineGrain, setCineGrain] = useState('off');
  const [cineLight, setCineLight] = useState('none');
  const [cineStrength, setCineStrength] = useState(65);
  const [stripH, setStripH] = useState(0);
  const scrollRef = useRef(null);
  const videoRef = useRef(null);
  const audioCtxRef = useRef(null);
  const sfxRef = useRef({ status: 'idle', buf: {} });
  const lastSegmentRef = useRef(-1);
  const timeRef = useRef(0);
  const stageHostRef = useRef(null);
  const [stageBox, setStageBox] = useState({ w: 320, h: 568 });

  // ── License gate (Gumroad) ──
  const [licensed, setLicensed] = useState(true); // v81: open by default for local testing; re-enable Gumroad gate before public sales
  const [licenseChecking, setLicenseChecking] = useState(false);
  const [licenseError, setLicenseError] = useState('');
  useEffect(() => {
    try { if (localStorage.getItem('iog_license_ok') === '1') setLicensed(true); } catch (_e) {}
  }, []);
  async function submitLicense(key) {
    const trimmed = String(key || '').trim();
    if (!trimmed) { setLicenseError('Please paste your license key.'); return; }
    setLicenseChecking(true); setLicenseError('');
    try {
      const res = await fetch('/api/license', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ license_key: trimmed }) });
      const data = await res.json().catch(() => ({}));
      if (data && data.ok) {
        try { localStorage.setItem('iog_license_ok', '1'); localStorage.setItem('iog_license_key', trimmed); if (data.email) localStorage.setItem('iog_license_email', data.email); } catch (_e) {}
        setLicensed(true);
      } else {
        setLicenseError((data && data.error) || 'That key could not be verified.');
      }
    } catch (_e) {
      setLicenseError('Could not reach the license server. Check your connection and try again.');
    } finally {
      setLicenseChecking(false);
    }
  }
  function signOutLicense() {
    try { localStorage.removeItem('iog_license_ok'); localStorage.removeItem('iog_license_key'); localStorage.removeItem('iog_license_email'); } catch (_e) {}
    setLicensed(false);
  }

  // ---- Project autosave: text, beats, captions, and settings persist across reloads.
  // The video file itself can't be saved by a browser (security), so you re-pick the clip
  // after a reload — but all your authored text/beats/captions come back automatically.
  const PERSIST_KEY = 'iog_project_v1';
  const restoredRef = useRef(false);
  const didDistributeRef = useRef(false);
  function applySnapshot(s) {
    if (!s || typeof s !== 'object') return;
    if (typeof s.script === 'string') setScript(s.script);
    if (Array.isArray(s.segments) && s.segments.length) { setSegments(s.segments); didDistributeRef.current = true; }
    if (s.format) setFormat(s.format);
    if (s.fontPack) setFontPack(s.fontPack);
    if (s.captionColor) setCaptionColor(s.captionColor);
    if (s.mainColor) setMainColor(s.mainColor);
    if (s.subColor) setSubColor(s.subColor);
    if (s.textStyle) setTextStyle(s.textStyle);
    if (s.blockColor) setBlockColor(s.blockColor);
    if (s.blockFont) setBlockFont(s.blockFont);
    if (typeof s.panelBg === 'boolean') setPanelBg(s.panelBg);
    if (typeof s.textBg === 'boolean') setTextBg(s.textBg);
    if (s.textBgColor) setTextBgColor(s.textBgColor);
    if (s.stackAlign) setStackAlign(s.stackAlign);
    if (typeof s.showEyebrow === 'boolean') setShowEyebrow(s.showEyebrow);
    if (typeof s.showFocus === 'boolean') setShowFocus(s.showFocus);
    if (typeof s.showSub === 'boolean') setShowSub(s.showSub);
    if (typeof s.handleText === 'string') setHandleText(s.handleText);
    if (typeof s.showHandle === 'boolean') setShowHandle(s.showHandle);
    if (s.handleColor) setHandleColor(s.handleColor);
    if (s.handlePos && HANDLE_ANCHORS[s.handlePos]) setHandlePos(s.handlePos);
    if (typeof s.handleSize === 'number') setHandleSize(s.handleSize);
    if (Array.isArray(s.captionTrack)) setCaptionTrack(s.captionTrack);
    if (s.captionMode) setCaptionMode(s.captionMode);
    if (Array.isArray(s.captionWords)) setCaptionWords(s.captionWords);
    if (typeof s.captionUpper === 'boolean') setCaptionUpper(s.captionUpper);
    if (typeof s.mainUpper === 'boolean') setMainUpper(s.mainUpper);
    if (typeof s.captionPos === 'number') setCaptionPos(s.captionPos);
    if (typeof s.showCaptions === 'boolean') setShowCaptions(s.showCaptions);
    if (s.captionStyle) setCaptionStyle(s.captionStyle);
    if (typeof s.captionHighlightOn === 'boolean') setCaptionHighlightOn(s.captionHighlightOn);
    if (typeof s.captionBox === 'boolean') setCaptionBox(s.captionBox);
    if (typeof s.captionLH === 'number') setCaptionLH(s.captionLH);
    if (s.safeZone) setSafeZone(s.safeZone);
    if (typeof s.textScale === 'number') setTextScale(s.textScale);
    if (s.textPos) setTextPos(s.textPos);
    if (s.fontSizes) setFontSizes(s.fontSizes);
    if (s.layers) { const L = s.layers; setLayers({ ...DEFAULT_LAYERS, ...L, imgLayer: { ...DEFAULT_LAYERS.imgLayer, ...(L.imgLayer || {}), src: '', on: false }, videoBox: { ...DEFAULT_LAYERS.videoBox, ...(L.videoBox || {}) }, scroll: { ...DEFAULT_LAYERS.scroll, ...(L.scroll || {}), images: [], on: false }, layerOrder: validOrder(L.layerOrder) ? L.layerOrder : DEFAULT_LAYERS.layerOrder }); }
    if (s.motion) setMotion(MOTIONS.includes(s.motion) ? s.motion : 'Word Reveal');
    if (s.sfx) setSfx(SFX.includes(s.sfx) ? s.sfx : 'Swoosh');
    if (s.sfxVol) setSfxVol(s.sfxVol);
    if (typeof s.losslessAudio === 'boolean') setLosslessAudio(s.losslessAudio);
    if (typeof s.fullAudioOn === 'boolean') setFullAudioOn(s.fullAudioOn);
    if (typeof s.beatAudioDefault === 'boolean') setBeatAudioDefault(s.beatAudioDefault);
    if (typeof s.authToken === 'string') setAuthToken(s.authToken);
    if (s.captionsEdited) setCaptionsEdited(true);
  }
  useEffect(() => {
    try {
      const raw = localStorage.getItem(PERSIST_KEY);
      if (raw) {
        const snap = JSON.parse(raw);
        if (looksLikeOldDemoProject(snap.script, snap.segments)) {
          localStorage.removeItem(PERSIST_KEY);
        } else {
          applySnapshot(snap);
        }
      }
    } catch (_e) {}
    restoredRef.current = true;
  }, []);
  useEffect(() => {
    if (!restoredRef.current) return;
    try {
      const snap = { script, segments: segments.map(s => s.layers ? { ...s, layers: stripLayers(s.layers) } : s), format, fontPack, captionColor, mainColor, subColor, textStyle, blockColor, blockFont, panelBg, textBg, textBgColor, stackAlign, showEyebrow, showFocus, showSub, handleText, showHandle, handleColor, handlePos, handleSize, captionTrack, captionMode, captionWords, captionUpper, mainUpper, captionPos, showCaptions, captionStyle, captionHighlightOn, captionBox, captionLH, safeZone, textScale, textPos, fontSizes, motion, sfx, sfxVol, losslessAudio, fullAudioOn, beatAudioDefault, authToken, captionsEdited, layers: stripLayers(layers) };
      localStorage.setItem(PERSIST_KEY, JSON.stringify(snap));
    } catch (_e) {}
  }, [script, segments, format, fontPack, captionColor, mainColor, subColor, textStyle, blockColor, blockFont, panelBg, textBg, textBgColor, stackAlign, showEyebrow, showFocus, showSub, handleText, showHandle, handleColor, handlePos, handleSize, captionTrack, captionMode, captionWords, captionUpper, mainUpper, captionPos, showCaptions, captionStyle, captionHighlightOn, captionBox, captionLH, safeZone, textScale, textPos, fontSizes, motion, sfx, sfxVol, losslessAudio, fullAudioOn, beatAudioDefault, authToken, captionsEdited, layers]);
  function clearSavedProject() {
    try { localStorage.removeItem(PERSIST_KEY); } catch (_e) {}
  }
  function startFresh() {
    const end = Number((videoDur || 3).toFixed(1));
    setScript('');
    setSegments([{ start: 0, end, hook: false, eyebrow: '', main: '', focus: '', sub: '', caption: '', captionHighlight: '' }]);
    setCaptionTrack([]); setCaptionWords([]); setCaptionsEdited(true);
    setEditTarget('global');
    setCurrentTime(0);
    clearSavedProject();
  }

  const dim = FORMATS[format];
  const fp = FONT_PACKAGES[fontPack];
  const activeIndex = (() => {
    // If beats overlap after a drag, the beat with the latest start owns the playhead.
    let idx = -1;
    let latestStart = -Infinity;
    segments.forEach((s, i) => {
      const st = Number(s.start);
      const en = Number(s.end);
      if (Number.isFinite(st) && Number.isFinite(en) && currentTime >= st && currentTime < en && st >= latestStart) { idx = i; latestStart = st; }
    });
    return idx;
  })();
  const active = activeIndex >= 0 ? segments[activeIndex] : null;

  // v92 — free-text pieces for the active beat (derive from legacy slots if not yet migrated)
  const styleCtx = { fp, blockFont, mainColor, focusColor, subColor, mainUpper };
  const activeTexts = deriveTexts(active, styleCtx);
  const selPiece = activeTexts.find(p => p.id === selPieceId) || null;
  const behindLine = getBehindLine(active);

  function updateBehindLine(patch) {
    if (activeIndex < 0) return;
    setSegments(prev => prev.map((seg, i) => i === activeIndex
      ? { ...seg, behindLine: { ...getBehindLine(seg), ...patch } }
      : seg));
  }

  // Persist a texts[] change onto the active beat. First write also "freezes" the
  // migrated pieces so further edits build on them (and legacy slots stop driving).
  function setActiveTexts(updater) {
    if (activeIndex < 0) return;
    setSegments(prev => prev.map((s, i) => {
      if (i !== activeIndex) return s;
      const base = Array.isArray(s.texts) && s.texts.length ? s.texts : deriveTexts(s, styleCtx);
      const next = typeof updater === 'function' ? updater(base) : updater;
      return { ...s, texts: next };
    }));
  }
  function addPiece() {
    if (activeTexts.length >= MAX_TEXTS) return;
    const p = makePiece({ yN: 0.30 + activeTexts.length * 0.07 });
    setActiveTexts(list => [...list, p]);
    setSelPieceId(p.id);
  }
  function updatePiece(id, patch) {
    setActiveTexts(list => list.map(p => p.id === id ? { ...p, ...patch } : p));
  }
  function deletePiece(id) {
    setActiveTexts(list => list.filter(p => p.id !== id));
    if (selPieceId === id) setSelPieceId(null);
  }


  // Preview + export reflect the playhead's beat (its override, else the global default)
  const view = (active && active.layers) ? active.layers : layers;
  const { bgOn, bgColor, imgLayer, videoBox, scroll, layerOrder } = view;
  // The Background & Layers panel edits whatever target is selected
  const editSeg = (editTarget !== 'global' && segments[editTarget]) ? segments[editTarget] : null;
  const edit = editSeg ? (editSeg.layers || layers) : layers;

  function patchLayers(partial) {
    if (editTarget === 'global') setLayers(p => ({ ...p, ...partial }));
    else setSegments(prev => prev.map((s, i) => i === editTarget ? { ...s, layers: { ...(s.layers || cloneLayers(layers)), ...partial } } : s));
  }
  const setImgLayer = (u) => patchLayers({ imgLayer: typeof u === 'function' ? u(edit.imgLayer) : u });
  const setVideoBox = (u) => patchLayers({ videoBox: typeof u === 'function' ? u(edit.videoBox) : u });
  const setScroll = (u) => patchLayers({ scroll: typeof u === 'function' ? u(edit.scroll) : u });
  const setBgOn = (v) => patchLayers({ bgOn: v });
  const setBgColor = (v) => patchLayers({ bgColor: v });
  const setLayerOrder = (u) => patchLayers({ layerOrder: typeof u === 'function' ? u(edit.layerOrder) : u });
  function customizeBeat(i) { setSegments(prev => prev.map((s, idx) => idx === i ? { ...s, layers: cloneLayers(layers) } : s)); }
  function useGlobalForBeat(i) { setSegments(prev => prev.map((s, idx) => idx === i ? { ...s, layers: null } : s)); }
  function resetAllBeats() { setSegments(prev => prev.map(s => (s.layers ? { ...s, layers: null } : s))); setEditTarget('global'); }
  function toggleLayerVisible(type) {
    if (type === 'video') setVideoBox(p => ({ ...p, on: p.on === false }));
    else if (type === 'image') setImgLayer(p => ({ ...p, on: !p.on }));
    else setScroll(p => ({ ...p, on: !p.on }));
  }
  const capBottom = SAFE_ZONES[safeZone] ? SAFE_ZONES[safeZone].captionBottom : captionPos;
  const cc = getActiveCaption({
    words: captionWords,
    cues: captionTrack,
    now: currentTime,
    mode: captionMode,
    styleMode: captionStyle,
    highlightOn: captionHighlightOn,
  });

  const totalDur = useMemo(() => Math.max(...segments.map(s => Number(s.end) || 0), 1), [segments]);
  const hasExportable = useMemo(() => {
    if (videoUrl) return true;
    const anyText = segments.some(s => (s.eyebrow || s.main || s.focus || s.sub || s.caption || '').trim());
    const layerOn = (L) => !!(L && (L.bgOn || (L.imgLayer && L.imgLayer.on && L.imgLayer.src) || (L.scroll && L.scroll.on && (L.scroll.images || []).length)));
    return anyText || layerOn(layers) || segments.some(s => layerOn(s.layers));
  }, [videoUrl, segments, layers]);
  const timelineTotal = videoDur || totalDur;
  const mediaKinds = useMemo(() => Object.fromEntries((library || []).map(it => [it.src, it.type || 'image'])), [library]);

  function distributeTo(total) {
    const n = segments.length;
    if (!n || !total) return;
    const seg = total / n;
    setSegments(prev => prev.map((s, i) => ({ ...s, start: Number((i * seg).toFixed(1)), end: Number(((i + 1) * seg).toFixed(1)) })));
  }
  function distributeAcrossVideo() { distributeTo(videoDur || totalDur); }

  // Fit the stage as large as possible inside the center area, preserving ratio.
  useEffect(() => {
    const host = stageHostRef.current;
    if (!host) return;
    const compute = () => {
      const availW = host.clientWidth;
      const availH = host.clientHeight;
      if (!availW || !availH) return;
      const ratio = dim.w / dim.h;
      let w = availW, h = w / ratio;
      if (h > availH) { h = availH; w = h * ratio; }
      setStageBox({ w: Math.floor(w), h: Math.floor(h) });
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(host);
    return () => ro.disconnect();
  }, [dim.w, dim.h, fitTick]);

  // Rebuild caption cues when the sync mode changes (if we have transcribed words).
  useEffect(() => { if (captionWords.length && !captionsEdited) setCaptionTrack(buildCues(captionWords, captionMode)); }, [captionMode]);

  // Ctrl+0 → fit the preview.
  useEffect(() => {
    const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); setPreviewZoom(1); setFitTick(t => t + 1); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Unified playback clock — advances through beats with OR without a video.
  useEffect(() => {
    if (!playing || exporting) return;
    const v = videoRef.current;
    if (v) v.play().catch(() => {});
    let raf;
    let last = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      let t;
      if (v && v.duration && !v.paused && !v.ended) t = v.currentTime;
      else t = timeRef.current + dt;
      const end = (v && v.duration) ? v.duration : totalDur;
      if (t >= end) {
        timeRef.current = end; setCurrentTime(end); setPlaying(false);
        return;
      }
      timeRef.current = t;
      setCurrentTime(t);
      const idx = segments.findIndex(s => t >= Number(s.start) && t < Number(s.end));
      if (idx !== -1 && idx !== lastSegmentRef.current) {
        lastSegmentRef.current = idx;
        playSfx(sfx, (segments[idx]?.main || '').length);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); if (v) v.pause(); };
  }, [playing, totalDur, sfx, segments, exporting]);

  const updateSegment = (i, key, val) => setSegments(prev => prev.map((s, idx) => idx === i ? { ...s, [key]: key === 'hook' ? Boolean(val) : val } : s));
  const addSegment = () => setSegments(prev => {
    const dur = videoDur || totalDur || 30;
    const at = Math.min(Math.max(0, timeRef.current || currentTime || 0), Math.max(0, dur - 2));
    const start = Number(at.toFixed(1));
    const end = Number(Math.min(start + 6, dur).toFixed(1));
    const beat = { start, end, hook: false, eyebrow: '', main: '', focus: '', sub: '', caption: '', captionHighlight: '' };
    return enforceNoOverlap([...prev, beat].sort((a, b) => Number(a.start) - Number(b.start)));
  });
  const deleteSegment = (i) => setSegments(prev => prev.filter((_, idx) => idx !== i));

  async function autoFrame() {
    setLoading(true);
    try {
      // Director-first: place the pasted lines into beats in order, verbatim.
      {
        const framed = estimateSegments(script);
        const cleaned = enforceNoOverlap(framed);
        setSegments(cleaned);
      }
    } finally {
      setLoading(false);
      setCurrentTime(0);
    }
  }

  function applyTimings(rawSegments, sourceScript) {
    let t = 0;
    return rawSegments.slice(0, 12).map((s, i) => {
      const text = s.sub || s.caption || sourceScript;
      const words = String(text).split(/\s+/).filter(Boolean).length;
      const dur = Math.max(2, Math.min(5, words / 2.4));
      const caption = s.caption || s.sub || '';
      const out = { start: Number(t.toFixed(1)), end: Number((t + dur).toFixed(1)), hook: i === 0, caption, captionHighlight: s.captionHighlight || s.caption_highlight || bestHighlight(caption, s.main, s.focus), ...s };
      t += dur;
      return out;
    });
  }

  function handleVideo(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    setVideoFile(file);
    setVideoUrl(URL.createObjectURL(file));
    didDistributeRef.current = false;
  }
  function clearVideo() {
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    setVideoFile(null);
    setVideoUrl('');
    setPlaying(false);
    didDistributeRef.current = false;
  }

  function addToLibrary(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return [];
    const entries = files.map(f => ({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, src: URL.createObjectURL(f), name: f.name || 'media', type: (f.type || '').startsWith('video/') ? 'video' : 'image' }));
    setLibrary(prev => [...prev, ...entries]);
    return entries;
  }
  function pickImageForLayer(src) {
    setImgLayer(prev => ({ ...prev, src, on: true }));
    setLayerOrder(prev => { const a = prev.filter(t => t !== 'image'); a.push('image'); return a; });
  }
  function removeFromLibrary(id) {
    const item = library.find(it => it.id === id);
    if (!item) return;
    const src = item.src;
    const strip = (L) => {
      if (!L) return L;
      const next = { ...L };
      if (next.imgLayer && next.imgLayer.src === src) next.imgLayer = { ...next.imgLayer, src: '', on: false };
      if (next.scroll && next.scroll.images && next.scroll.images.includes(src)) { const imgs = next.scroll.images.filter(s => s !== src); next.scroll = { ...next.scroll, images: imgs, on: imgs.length > 0 ? next.scroll.on : false }; }
      return next;
    };
    setLayers(prev => strip(prev));
    setSegments(prev => prev.map(s => s.layers ? { ...s, layers: strip(s.layers) } : s));
    setLibrary(prev => prev.filter(it => it.id !== id));
    try { URL.revokeObjectURL(src); } catch {}
  }
  function handleImageLayer(e) {
    const entries = addToLibrary(e.target.files);
    if (entries.length) pickImageForLayer(entries[0].src);
    e.target.value = '';
  }
  function clearImageLayer() {
    setImgLayer(prev => ({ ...prev, src: '', on: false }));
  }
  const imgLayerStyle = { position: 'absolute', left: `${imgLayer.x}%`, top: `${imgLayer.y}%`, width: `${imgLayer.scale * 100}%`, height: 'auto', transform: 'translate(-50%, -50%)', opacity: imgLayer.opacity ?? 1, pointerEvents: 'none' };
  const videoBoxStyle = videoBox.full ? undefined : { inset: 'auto', left: `${videoBox.x}%`, top: `${videoBox.y}%`, width: `${videoBox.scale * 100}%`, height: 'auto', transform: 'translate(-50%, -50%)' };
  const cineClass = `grade-${cineGrade} grain-${cineGrain} light-${cineLight}`;

  function handleScrollImages(e) {
    const entries = addToLibrary(e.target.files);
    if (!entries.length) return;
    setScroll(prev => ({ ...prev, images: entries.slice(0, 6).map(x => x.src), on: true }));
    setLayerOrder(prev => { const a = prev.filter(t => t !== 'scroll'); a.push('scroll'); return a; });
    e.target.value = '';
  }
  function toggleScrollImage(src) {
    setScroll(prev => {
      const has = prev.images.includes(src);
      const imgs = has ? prev.images.filter(s => s !== src) : (prev.images.length < 6 ? [...prev.images, src] : prev.images);
      return { ...prev, images: imgs, on: imgs.length > 0 ? true : prev.on };
    });
    setLayerOrder(prev => { const a = prev.filter(t => t !== 'scroll'); a.push('scroll'); return a; });
  }
  function clearScroll() {
    setScroll(prev => ({ ...prev, images: [], on: false }));
  }
  function measureStrip() { if (scrollRef.current) setStripH(scrollRef.current.offsetHeight || 0); }
  useEffect(() => { const id = requestAnimationFrame(measureStrip); return () => cancelAnimationFrame(id); }, [scroll.width, scroll.gap, scroll.images.length]);
  function moveLayer(type, dir) {
    setLayerOrder(prev => {
      const i = prev.indexOf(type); if (i < 0) return prev;
      const j = i + dir; if (j < 0 || j >= prev.length) return prev;
      const next = prev.slice(); [next[i], next[j]] = [next[j], next[i]]; return next;
    });
  }
  // v92d — the left Layers rail is now a real draggable media stack.
  // UI order is top=front, while layerOrder is stored bottom=back -> top=front.
  function dropMediaLayer(dragType, targetType) {
    if (!dragType || !targetType || dragType === targetType) return;
    setLayerOrder(prev => {
      const frontToBack = prev.slice().reverse();
      const from = frontToBack.indexOf(dragType);
      const to = frontToBack.indexOf(targetType);
      if (from < 0 || to < 0) return prev;
      const next = frontToBack.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next.reverse();
    });
  }
  function dragLayer(e, which) {
    e.preventDefault(); e.stopPropagation();
    const wrap = e.currentTarget.closest('.stageWrap'); if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const cur = which === 'image' ? edit.imgLayer : edit.videoBox;
    const start = { x: e.clientX, y: e.clientY, bx: cur.x, by: cur.y };
    const move = (ev) => {
      const dx = ((ev.clientX - start.x) / rect.width) * 100;
      const dy = ((ev.clientY - start.y) / rect.height) * 100;
      const nx = Math.max(0, Math.min(100, start.bx + dx));
      const ny = Math.max(0, Math.min(100, start.by + dy));
      if (which === 'image') setImgLayer(p => ({ ...p, x: nx, y: ny }));
      else setVideoBox(p => ({ ...p, full: false, x: nx, y: ny }));
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
  // v92 — drag a free-text piece to any position (normalized 0..1, zoom-safe)
  function dragPiece(e, id) {
    e.preventDefault(); e.stopPropagation();
    setSelPieceId(id);
    const wrap = e.currentTarget.closest('.stageWrap'); if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const move = (ev) => {
      const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const ny = Math.max(0.02, Math.min(0.98, (ev.clientY - rect.top) / rect.height));
      updatePiece(id, { xN: nx, yN: ny });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
  function dragBehindLine(e) {
    e.preventDefault(); e.stopPropagation();
    const stage = stageRef.current;
    if (!stage || activeIndex < 0) return;
    const move = (ev) => {
      const rect = stage.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const ny = Math.max(0.02, Math.min(0.98, (ev.clientY - rect.top) / rect.height));
      updateBehindLine({ xN: nx, yN: ny });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }

  function resetLayers() {
    if (editTarget === 'global') setLayers(cloneLayers(DEFAULT_LAYERS));
    else setSegments(prev => prev.map((s, i) => i === editTarget ? { ...s, layers: cloneLayers(DEFAULT_LAYERS) } : s));
  }
  // Derive a friendly, filesystem-safe filename from the reel's own words.
  function projectSlug(fallback = 'iog-reel') {
    const first = segments[0] || {};
    const source = (first.main || first.eyebrow || segments.find(s => s.main)?.main || script || '').trim();
    const slug = source
      .replace(/[*_]/g, '')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .split(/\s+/).slice(0, 6).join('-')
      .replace(/-+/g, '-')
      .toLowerCase()
      .slice(0, 60);
    return slug || fallback;
  }

  function buildExportOpts(extra = {}) {
    const sz = SAFE_ZONES[safeZone];
    // Claude fix: mainColor + subColor were never passed to the exporter, so the headline fell
    // back to white (#FFFFFF) on export while the preview drew it in the chosen color. Pass them.
    return { format, fp, mainColor, subColor, focusColor, captionColor, hookColor, hookMode, motion, showCaptions, captionStyle, captionHighlightOn, captionBox, captionLH, captionMode, captionUpper, mainUpper, exportQuality, captionBottom: sz ? sz.captionBottom : captionPos, captionTrack, textScale, textPos, baseLeft: BASE_LEFT, baseTop: BASE_TOP, fontSizes, textStyle, blockColor, blockFont, panelBg, textBg, textBgColor, stackAlign, showEyebrow, showFocus, showSub, staggerLines, handleText, showHandle, handleColor, handlePos, handleSize, globalLayers: layers, totalDur, mediaKinds, ...extra };
  }

  function safeName(name) { return String(name || 'file').replace(/[^a-z0-9._-]+/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').toLowerCase(); }
  function makeZip(files) {
    const enc = new TextEncoder();
    const crcTable = makeZip._crc || (makeZip._crc = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; } return t; })());
    const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const dosTime = () => { const d = new Date(); return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; };
    const parts = [], central = []; let offset = 0; const dt = dosTime();
    for (const f of files) {
      const nameBytes = enc.encode(f.name); const data = f.data instanceof Uint8Array ? f.data : new Uint8Array(f.data); const crc = crc32(data);
      const local = new ArrayBuffer(30 + nameBytes.length); const v = new DataView(local); let o = 0;
      v.setUint32(o, 0x04034b50, true); o += 4; v.setUint16(o, 20, true); o += 2; v.setUint16(o, 0, true); o += 2; v.setUint16(o, 0, true); o += 2; v.setUint16(o, dt.time, true); o += 2; v.setUint16(o, dt.date, true); o += 2; v.setUint32(o, crc, true); o += 4; v.setUint32(o, data.length, true); o += 4; v.setUint32(o, data.length, true); o += 4; v.setUint16(o, nameBytes.length, true); o += 2; v.setUint16(o, 0, true); o += 2; new Uint8Array(local, 30).set(nameBytes);
      parts.push(local, data); const cbuf = new ArrayBuffer(46 + nameBytes.length); const cv = new DataView(cbuf); o = 0;
      cv.setUint32(o, 0x02014b50, true); o += 4; cv.setUint16(o, 20, true); o += 2; cv.setUint16(o, 20, true); o += 2; cv.setUint16(o, 0, true); o += 2; cv.setUint16(o, 0, true); o += 2; cv.setUint16(o, dt.time, true); o += 2; cv.setUint16(o, dt.date, true); o += 2; cv.setUint32(o, crc, true); o += 4; cv.setUint32(o, data.length, true); o += 4; cv.setUint32(o, data.length, true); o += 4; cv.setUint16(o, nameBytes.length, true); o += 2; cv.setUint16(o, 0, true); o += 2; cv.setUint16(o, 0, true); o += 2; cv.setUint16(o, 0, true); o += 2; cv.setUint16(o, 0, true); o += 2; cv.setUint32(o, 0, true); o += 4; cv.setUint32(o, offset, true); o += 4; new Uint8Array(cbuf, 46).set(nameBytes);
      central.push(cbuf); offset += local.byteLength + data.length;
    }
    const cdStart = offset; const cdSize = central.reduce((n, b) => n + b.byteLength, 0); parts.push(...central);
    const end = new ArrayBuffer(22); const ev = new DataView(end); let o = 0; ev.setUint32(o, 0x06054b50, true); o += 4; ev.setUint16(o, 0, true); o += 2; ev.setUint16(o, 0, true); o += 2; ev.setUint16(o, files.length, true); o += 2; ev.setUint16(o, files.length, true); o += 2; ev.setUint32(o, cdSize, true); o += 4; ev.setUint32(o, cdStart, true); o += 4; ev.setUint16(o, 0, true); parts.push(end);
    return new Blob(parts, { type: 'application/zip' });
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    // Keep the blob alive well past the click. The browser is still streaming it to
    // disk — or waiting on a "choose location" dialog — after click() returns. Revoking
    // too soon cuts the write off mid-file, so the saved video freezes / ends early at
    // whatever byte the write reached (which looks "random"). 2 min covers slow saves.
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 120000);
  }

  async function handleExportCarouselImages() {
    if (!hasExportable) { setExportNote('Add a video, text, or a background first.'); return; }
    setExporting(true); setExportPct(0); setExportNote('Rendering carousel images…');
    try {
      const opts = buildExportOpts();
      const files = [];
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const t = Number(seg.start) + Math.max(0.05, (Number(seg.end) - Number(seg.start)) / 2);
        const blob = await exportStill({ videoEl: (videoRef.current && videoRef.current.duration) ? videoRef.current : null, segments, opts, time: t });
        files.push({ name: `slide-${String(i + 1).padStart(2, '0')}.png`, data: new Uint8Array(await blob.arrayBuffer()) });
        setExportPct(Math.round(((i + 1) / segments.length) * 100));
      }
      downloadBlob(makeZip(files), `${projectSlug('carousel-images')}-images.zip`);
      setExportNote(`Done — ${segments.length} carousel image slides downloaded as a ZIP.`);
    } catch (err) { setExportNote(err.message || 'Carousel image export failed.'); }
    finally { setExporting(false); }
  }

  async function handleExportBeatVideos(wantMp4 = true) {
    if (!hasExportable) { setExportNote('Add a video, text, or a background first.'); return; }
    setExporting(true); setExportPct(0); setExportNote(wantMp4 ? 'Rendering carousel MP4 videos…' : 'Rendering carousel WebM videos…');
    try {
      const hasVideo = !!(videoRef.current && videoRef.current.duration);
      const opts = buildExportOpts();
      const files = [];
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const { blob, ext } = await exportVideo({
          videoEl: hasVideo ? videoRef.current : null,
          segments,
          opts,
          originalFile: hasVideo ? videoFile : null,
          losslessAudio: wantMp4,
          fps: 30,
          startTime: Number(seg.start) || 0,
          endTime: Number(seg.end) || ((Number(seg.start) || 0) + 3),
          audioEnabled: seg.audioOn !== false,
          onProgress: (p) => setExportPct(Math.round(((i + p) / segments.length) * 100)),
        });
        files.push({ name: `slide-${String(i + 1).padStart(2, '0')}.${ext}`, data: new Uint8Array(await blob.arrayBuffer()) });
      }
      downloadBlob(makeZip(files), `${projectSlug('carousel-videos')}-videos.zip`);
      setExportNote(`Done — ${segments.length} beat videos downloaded as a ZIP.`);
    } catch (err) { setExportNote(err.message || 'Carousel video export failed.'); }
    finally {
      setExporting(false); timeRef.current = 0; setCurrentTime(0); if (videoRef.current) videoRef.current.currentTime = 0;
    }
  }

  async function handleDownloadImage() {
    try {
      setExportNote('Rendering image…');
      const opts = buildExportOpts();
      const blob = await exportStill({ videoEl: (videoRef.current && videoRef.current.duration) ? videoRef.current : null, segments, opts, time: currentTime });
      if (!blob) { setExportNote('Image export failed.'); return; }
      downloadBlob(blob, `${projectSlug('iog-slide')}.png`);
      setExportNote('Image downloaded (PNG).');
    } catch (err) { setExportNote(err.message || 'Image export failed.'); }
  }

  async function handleExport(wantMp4 = false) {
    const hasVideo = !!(videoRef.current && videoRef.current.duration);
    if (!hasVideo && !hasExportable) {
      setExportNote('Add a video, some text, or a background/image to export.');
      return;
    }
    setExporting(true);
    setExportPct(0);
    setExportNote(wantMp4 ? 'Rendering overlays and recording…' : 'Rendering…');
    try {
      const wasPlaying = playing;
      if (wasPlaying) togglePlay();
      try { exportVideo._frameErr = null; exportVideo._finalizeErr = null; } catch (_) {}
      const opts = buildExportOpts();
      const { blob, ext } = await exportVideo({
        videoEl: hasVideo ? videoRef.current : null,
        segments,
        opts,
        originalFile: hasVideo ? videoFile : null,
        losslessAudio: wantMp4,
        fps: 30,
        audioEnabled: fullAudioOn,
        onProgress: (p) => {
          setExportPct(Math.round(p * 100));
          if (p > 0.86 && wantMp4) setExportNote('Finalizing MP4…');
        },
      });
      downloadBlob(blob, `${projectSlug('iog-reel')}.${ext}`);
      const fe = (() => { try { return exportVideo._frameErr; } catch (_) { return null; } })();
      const finErr = (() => { try { return exportVideo._finalizeErr; } catch (_) { return null; } })();
      if (fe) setExportNote('Exported, but a drawing step failed on some frames. Please send this to Claude: ' + fe);
      else if (ext === 'mp4') setExportNote(finErr || 'Done — MP4 downloaded.');
      else if (wantMp4) setExportNote('This browser can’t make MP4 directly, so it saved as WebM (same quality). For one-click MP4, use Chrome — or convert the .webm to MP4 free at FreeConvert.com or CloudConvert.');
      else setExportNote('Done — saved a .webm. For an Instagram-ready MP4, convert it free at FreeConvert.com or CloudConvert.');
    } catch (err) {
      setExportNote(err.message || 'Export failed.');
    } finally {
      setExporting(false);
      timeRef.current = 0;
      setCurrentTime(0);
      if (videoRef.current) videoRef.current.currentTime = 0;
    }
  }

  function togglePlay() {
    if (playing) { setPlaying(false); return; }
    const end = (videoRef.current && videoRef.current.duration) ? videoRef.current.duration : totalDur;
    if (timeRef.current >= end - 0.02) {
      timeRef.current = 0; setCurrentTime(0);
      if (videoRef.current) videoRef.current.currentTime = 0;
    }
    lastSegmentRef.current = -1;
    setPlaying(true);
  }

  function scrubTo(t) {
    timeRef.current = t;
    setCurrentTime(t);
    if (videoRef.current && videoRef.current.duration) videoRef.current.currentTime = t;
  }

  function autoHighlightAll() {
    setSegments(prev => prev.map(s => {
      if (/\*/.test(s.main || '')) return s;
      const words = String(s.main || '').split(/\s+/).filter(w => w.replace(/[^A-Za-z]/g, '').length > 3);
      if (!words.length) return s;
      const word = words.slice().sort((a, b) => b.length - a.length)[0];
      const re = new RegExp('(' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')');
      return { ...s, main: String(s.main).replace(re, '*$1*') };
    }));
  }

  function onBlockPointerDown(e) {
    if (e.target.closest('.caption')) return;
    e.preventDefault();
    const wrap = e.currentTarget.closest('.stageWrap');
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, bx: textPos.x, by: textPos.y };
    const move = (ev) => {
      const dx = ((ev.clientX - start.x) / rect.width) * 100;
      const dy = ((ev.clientY - start.y) / rect.height) * 100;
      setTextPos({
        x: Math.max(-BASE_LEFT, Math.min(70, start.bx + dx)),
        y: Math.max(-BASE_TOP, Math.min(80, start.by + dy)),
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function resetTextBlock() { setTextScale(1); setTextPos({ x: 0, y: 0 }); setFontSizes({ eyebrow: 1, main: 1, focus: 1, sub: 1, caption: 1 }); }

  // Captions / Subtitles track (System 2) — independent of the creative beats
  const addCaption = () => { setCaptionsEdited(true); setCaptionTrack(prev => {
    const last = prev[prev.length - 1];
    const start = last ? Number(last.end) : 0;
    return [...prev, { start, end: start + 2, text: '', edited: true }].sort((a, b) => a.start - b.start);
  }); };
  const updateCaption = (i, patch) => { setCaptionsEdited(true); setCaptionTrack(prev => prev.map((c, idx) => {
    if (idx !== i) return c;
    const next = { ...c, ...patch };
    if ('text' in patch || 'start' in patch || 'end' in patch) {
      next.words = splitWordsEven(next.text, next.start, next.end);
      next.edited = true;
    }
    return next;
  })); };
  const removeCaption = (i) => { setCaptionsEdited(true); setCaptionTrack(prev => prev.filter((_, idx) => idx !== i)); };
  const clearCaptions = () => { setCaptionsEdited(true); setCaptionTrack([]); };

  const CAPTION_PRESETS = {
    'Captions App — light + bold': { mode: 'phrase', style: 'dynamic', boxOn: false, upper: false, size: 1.3, pos: 0.18, box: false, lh: 1.18 },
    'Big & Bold — extra large': { mode: 'phrase', style: 'dynamic', boxOn: false, upper: false, size: 1.7, pos: 0.16, box: false, lh: 1.12 },
    'Word Pop — highlight each word': { mode: 'karaoke', style: 'dynamic', boxOn: true, upper: true, color: '#FFD400', size: 1.4, pos: 0.2, box: false, lh: 1.08 },
    'Boxed — white text on black bar': { mode: 'full', style: 'classic', boxOn: false, upper: false, size: 1.1, pos: 0.09, box: true, lh: 1.2 },
    'Clean — white, no box': { mode: 'full', style: 'classic', boxOn: false, upper: false, size: 1.2, pos: 0.1, box: false, lh: 1.25 },
    'Podcast — short phrases, no box': { mode: 'phrase', style: 'classic', boxOn: false, upper: false, size: 1.2, pos: 0.18, box: false, lh: 1.2 },
  };
  function applyCaptionPreset(name) {
    const p = CAPTION_PRESETS[name]; if (!p) return;
    setCaptionMode(p.mode); setCaptionStyle(p.style); setCaptionHighlightOn(p.boxOn); setCaptionUpper(p.upper);
    if (p.color) setCaptionColor(p.color);
    if (typeof p.box === 'boolean') setCaptionBox(p.box);
    if (typeof p.lh === 'number') setCaptionLH(p.lh);
    setFontSizes(f => ({ ...f, caption: p.size }));
    if (!SAFE_ZONES[safeZone]) setCaptionPos(p.pos);
    if (captionWords.length && !captionsEdited) setCaptionTrack(buildCues(captionWords, p.mode));
  }

  async function decodeTo16kMono(file) {
    const arrayBuf = await file.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const tmp = new AC();
    const decoded = await tmp.decodeAudioData(arrayBuf.slice(0));
    tmp.close();
    const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const src = off.createBufferSource(); src.buffer = decoded; src.connect(off.destination); src.start();
    const rendered = await off.startRendering();
    return rendered.getChannelData(0);
  }

  // Transcription model is loaded from a CDN at click-time, NOT bundled or installed
  // via npm. This keeps the Vercel install/build fast (the package is ~heavy and was
  // timing out npm install). If the CDN/model can't load, transcription fails softly
  // and the rest of the app (manual captions, export) keeps working.
  async function loadTransformers() {
    const urls = [
      'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2',
      'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2/+esm',
    ];
    let lastErr;
    for (const u of urls) {
      try {
        const mod = await import(/* @vite-ignore */ u);
        if (mod && (mod.pipeline || (mod.default && mod.default.pipeline))) return mod.pipeline ? mod : mod.default;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('transcription module unavailable');
  }

  // Optional second pass: send the caption lines through the AI backend to fix obvious
  // speech-recognition mistakes. Per-line timing is preserved (we re-split the corrected
  // text evenly across each line's existing start/end). Falls back to the raw cues if the
  // backend is unavailable, so transcription still works without it.
  async function cleanCuesWithAI(cues) {
    if (!cues || !cues.length) return cues;
    try {
      const lines = cues.map(c => c.text);
      const headers = { 'Content-Type': 'application/json' };
      if (authToken.trim()) headers.Authorization = `Bearer ${authToken.trim()}`;
      const res = await fetch('/api/clean', { method: 'POST', headers, body: JSON.stringify({ lines }) });
      if (!res.ok) return cues;
      const data = await res.json();
      const fixed = Array.isArray(data.lines) ? data.lines : null;
      if (!fixed || fixed.length !== cues.length) return cues;
      return cues.map((c, i) => {
        const text = (String(fixed[i] ?? '').trim()) || c.text;
        return { ...c, text, words: splitWordsEven(text, c.start, c.end) };
      });
    } catch (_e) {
      return cues;
    }
  }

  async function transcribeAudio() {
    if (!videoFile) { setTranscribeStatus('Upload a video first.'); return; }
    const tier = TRANSCRIBE_MODELS[transcribeQuality] || TRANSCRIBE_MODELS.accurate;
    setTranscribing(true);
    setTranscribeStatus(`Loading the ${tier.label} speech model (first time downloads it — can take a minute)…`);
    try {
      const tf = await loadTransformers();
      setTranscribeStatus('Reading your clip\u2019s audio…');
      const audio = await decodeTo16kMono(videoFile);
      setTranscribeStatus(`Transcribing your audio (${tier.label})…`);
      const asr = await tf.pipeline('automatic-speech-recognition', tier.id, {
        progress_callback: (p) => { if (p && p.status === 'progress' && p.file) setTranscribeStatus(`Downloading ${tier.label} model: ${p.file} ${Math.round(p.progress || 0)}%`); }
      });
      let out;
      try {
        out = await asr(audio, { chunk_length_s: 30, stride_length_s: 5, return_timestamps: 'word' });
      } catch (e) {
        out = await asr(audio, { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true });
      }
      const words = asrToWords(out, videoDur);
      let cues = buildCues(words, captionMode);
      {
        setCaptionsEdited(false);
        setCaptionWords(words);
        setCaptionTrack(cues);
        setTranscribeStatus(cues.length ? `Done — ${words.length} words synced into ${cues.length} caption lines. Edit any line below to correct it.` : 'No speech detected in the clip.');
      }
    } catch (err) {
      setTranscribeStatus('Couldn\u2019t transcribe in this browser (' + (err?.message || 'failed') + '). Captions from beat text still work.');
    } finally {
      setTranscribing(false);
    }
  }

  function ensureSfxLoaded(ac) {
    const s = sfxRef.current;
    if (s.status !== 'idle') return;
    s.status = 'loading';
    const base = (import.meta.env && import.meta.env.BASE_URL) || '/';
    const files = { swoosh: 'swoosh-short.wav', thud: 'heavy-thud.wav' };
    Promise.all(Object.entries(files).map(([k, f]) =>
      fetch(`${base}sfx/${f}`).then(r => { if (!r.ok) throw new Error('missing'); return r.arrayBuffer(); })
        .then(ab => ac.decodeAudioData(ab)).then(b => { s.buf[k] = b; }).catch(() => {})
    )).then(() => { s.status = Object.keys(s.buf).length ? 'ready' : 'failed'; });
  }

  function playBuffer(ac, buf, t, gain = 1) {
    if (!buf) return;
    const src = ac.createBufferSource(); src.buffer = buf;
    const g = ac.createGain(); g.gain.value = gain;
    src.connect(g); g.connect(ac.destination); src.start(t);
  }

  function playSfx(kind, charCount = 10) {
    if (kind === 'Off') return;
    try {
      if (!audioCtxRef.current) audioCtxRef.current = new (window.AudioContext || window.webkitAudioContext)();
      const ac = audioCtxRef.current;
      if (ac.state === 'suspended') ac.resume();
      ensureSfxLoaded(ac);
      const s = sfxRef.current;
      const useFiles = s.status === 'ready';
      const now = ac.currentTime + 0.02;
      const vol = (sfxVol[kind] != null ? sfxVol[kind] : 0.8);
      if (vol <= 0) return;
      // master gain for synth fallback so volume applies there too
      const master = ac.createGain(); master.gain.value = vol; master.connect(ac.destination);
      if (kind === 'Swoosh') {
        if (useFiles && s.buf.swoosh) playBuffer(ac, s.buf.swoosh, now, 0.9 * vol); else windGust(ac, now, master);
      } else if (kind === 'Thud') {
        if (useFiles && s.buf.thud) playBuffer(ac, s.buf.thud, now, 1.0 * vol); else bigThud(ac, now, master);
      }
    } catch (_) {}
  }

  function exportJson() {
    const payload = { script, segments: segments.map(s => s.layers ? { ...s, layers: stripLayers(s.layers) } : s), format, fontPack, focusColor, mainColor, subColor, captionColor, hookColor, hookMode, textStyle, blockColor, blockFont, panelBg, textBg, textBgColor, stackAlign, showEyebrow, showFocus, showSub, handleText, showHandle, handleColor, handlePos, handleSize, captionTrack, captionMode, captionWords, captionUpper, mainUpper, captionPos, showCaptions, captionStyle, captionHighlightOn, captionBox, captionLH, safeZone, motion, sfx, sfxVol, losslessAudio, fullAudioOn, beatAudioDefault, textScale, textPos, fontSizes, layers: stripLayers(layers) };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'iog-creator-project.json'; a.click(); URL.revokeObjectURL(a.href);
  }

  function importJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try { applySnapshot(JSON.parse(String(reader.result))); setExportNote('Project loaded from file. (You\u2019ll still re-pick the video and any images — those can\u2019t live in a text file.)'); }
      catch (_e) { setExportNote('That file could not be read as a project (.json).'); }
    };
    reader.readAsText(file);
  }

  const hookBoxStyle = active?.hook
    ? (hookMode === 'outline'
        ? { background: 'transparent', color: hookColor, borderColor: hookColor }
        : { background: hookColor, color: pickContrast(hookColor), borderColor: 'transparent' })
    : {};

  if (!licensed) {
    return <LicenseGate onSubmit={submitLicense} checking={licenseChecking} error={licenseError} buyUrl={GUMROAD_BUY_URL} />;
  }

  function selectLayer(layer) {
    setSelectedLayer(layer);
    if (['caption','sub','focus','main','eyebrow','handle'].includes(layer)) setControlTab('text');
    else if (['image','video','scroll','background'].includes(layer)) setControlTab('media');
    else if (layer === 'lighting') setControlTab('cinematic');
  }

  function toggleNamedTextLayer(layer) {
    selectLayer(layer);
    if (layer === 'caption') setShowCaptions(v => !v);
    if (layer === 'sub') setShowSub(v => !v);
    if (layer === 'focus') setShowFocus(v => !v);
    if (layer === 'eyebrow') setShowEyebrow(v => !v);
  }


  function editActiveText(field, value) {
    const idx = activeIndex >= 0 ? activeIndex : 0;
    setSegments(prev => prev.map((seg, i) => i === idx ? { ...seg, [field]: value } : seg));
  }

  function applyCinematicPreset(name) {
    const presets = {
      "Debbie's Stack": {
        textStyle: 'editorial', motion: 'Word Reveal', focusColor: '#C8A35F', mainColor: '#FFFFFF', subColor: '#E8E4DD',
        captionColor: '#C8A35F', grade: 'debbie', grain: 'subtle', light: 'vignette', strength: 62,
        textBg: true, textBgColor: '#050403', captionBox: true, captionStyle: 'dynamic', captionLH: 1.18,
        fontSizes: { eyebrow: 1.08, main: 1.06, focus: 1.05, sub: 1.04, caption: 1.18 }
      },
      'Focused Clarity': { textStyle: 'editorial', motion: 'Word Reveal', focusColor: '#C8A35F', grade: 'clarity', grain: 'off', light: 'spot', strength: 46 },
      'Documentary': { textStyle: 'editorial', motion: 'Fade Up', focusColor: '#3FB6A8', grade: 'warm', grain: 'subtle', light: 'dust', strength: 48 },
      'Editorial': { textStyle: 'editorial', motion: 'Word Reveal', focusColor: '#C8A35F', grade: 'clean', grain: 'off', light: 'none', strength: 35 },
      'Authority': { textStyle: 'highlight', motion: 'Slide In', focusColor: '#E8251A', grade: 'mono', grain: 'subtle', light: 'bars', strength: 70 },
      'Luxury Dark': { textStyle: 'editorial', motion: 'Fade Up', focusColor: '#C8A35F', grade: 'cinematic', grain: 'subtle', light: 'vignette', strength: 78 },
      'Raw TikTok': { textStyle: 'stack', motion: 'Word Drop', focusColor: '#FFFFFF', grade: 'punchy', grain: 'off', light: 'none', strength: 40 },
    };
    const p = presets[name];
    if (!p) return;
    setTextStyle(p.textStyle); setMotion(p.motion); setFocusColor(p.focusColor);
    if (p.mainColor) setMainColor(p.mainColor); if (p.subColor) setSubColor(p.subColor); if (p.captionColor) setCaptionColor(p.captionColor);
    setCineGrade(p.grade); setCineGrain(p.grain); setCineLight(p.light); setCineStrength(p.strength);
    if (typeof p.textBg === 'boolean') setTextBg(p.textBg); if (p.textBgColor) setTextBgColor(p.textBgColor);
    if (typeof p.captionBox === 'boolean') setCaptionBox(p.captionBox); if (p.captionStyle) setCaptionStyle(p.captionStyle); if (p.captionLH) setCaptionLH(p.captionLH);
    if (p.fontSizes) setFontSizes(f => ({ ...f, ...p.fontSizes }));
  }

  const scrollImages = (scroll.images || []).filter(Boolean);
  const _scrollRaw = (scroll.speed || 0.15) * stageBox.h * currentTime;
  const scrollOffsetPx = (scroll.loop && stripH) ? (_scrollRaw % stripH) : _scrollRaw;
  const gapPx = (scroll.gap / 100) * stageBox.h;
  const scrollBlock = (scroll.on && scrollImages.length > 0) ? (
    <div className="scrollLayer" style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', opacity: scroll.opacity ?? 1 }}>
      <div style={{ position: 'absolute', top: 0, bottom: 0, width: `${(scroll.width ?? 1) * 100}%`, left: `${scroll.x ?? 50}%`, transform: 'translateX(-50%)', overflow: 'hidden' }}>
        <div style={{ transform: `translateY(${-scrollOffsetPx}px)`, willChange: 'transform' }}>
          <div ref={scrollRef}>
            {scrollImages.map((src, i) => (mediaKinds[src] === 'video' ? <video key={i} src={src} muted loop playsInline autoPlay onLoadedMetadata={measureStrip} style={{ display: 'block', width: '100%', marginBottom: `${gapPx}px` }} /> : <img key={i} src={src} alt="" onLoad={measureStrip} style={{ display: 'block', width: '100%', marginBottom: `${gapPx}px` }} />))}
          </div>
          {scroll.loop && <div>
            {scrollImages.map((src, i) => (mediaKinds[src] === 'video' ? <video key={'b' + i} src={src} muted loop playsInline autoPlay style={{ display: 'block', width: '100%', marginBottom: `${gapPx}px` }} /> : <img key={'b' + i} src={src} alt="" style={{ display: 'block', width: '100%', marginBottom: `${gapPx}px` }} />))}
          </div>}
        </div>
      </div>
    </div>
  ) : null;

  const mediaRailByKey = {
    image: { key:'image', icon: '🖼', name: 'Image', sub: edit.imgLayer?.on && edit.imgLayer?.src ? 'on' : 'off', on: !!(edit.imgLayer?.on && edit.imgLayer?.src), media: true, action: () => { selectLayer('image'); toggleLayerVisible('image'); } },
    video: { key:'video', icon: '🎬', name: 'Video', sub: videoUrl ? (edit.videoBox?.on === false ? 'off' : 'on') : 'none', on: !!videoUrl && edit.videoBox?.on !== false, media: true, action: () => { selectLayer('video'); toggleLayerVisible('video'); } },
    scroll: { key:'scroll', icon: '▥', name: 'Film-scroll', sub: edit.scroll?.images?.length ? `${edit.scroll.images.length} media` : 'off', on: !!(edit.scroll?.on && edit.scroll?.images?.length), media: true, action: () => { selectLayer('scroll'); toggleLayerVisible('scroll'); } },
  };
  const layerRail = [
    { key:'handle', icon: '@', name: 'Handle', sub: showHandle ? (handleText || '@handle') : 'off', on: showHandle, action: () => selectLayer('handle') },
    { key:'caption', icon: '▦', name: 'Caption', sub: showCaptions ? 'spoken words' : 'off', on: showCaptions, action: () => toggleNamedTextLayer('caption') },
    { key:'sub', icon: 'S', name: 'Sub Text', sub: active?.sub || 'subline', on: showSub, action: () => toggleNamedTextLayer('sub') },
    { key:'focus', icon: 'E', name: 'Emphasis', sub: active?.focus || 'focus', on: showFocus, action: () => toggleNamedTextLayer('focus') },
    { key:'main', icon: 'A', name: 'Headline', sub: active?.main || 'main text', on: true, action: () => selectLayer('main') },
    { key:'eyebrow', icon: '—', name: 'Eyebrow', sub: active?.eyebrow || 'episode / label', on: showEyebrow, action: () => toggleNamedTextLayer('eyebrow') },
    { key:'lighting', icon: '✦', name: 'Lighting', sub: motion, on: true, action: () => selectLayer('lighting') },
    ...edit.layerOrder.slice().reverse().map(k => mediaRailByKey[k]).filter(Boolean),
    { key:'background', icon: '■', name: 'Background', sub: edit.bgOn ? edit.bgColor : 'off', on: !!edit.bgOn, action: () => { selectLayer('background'); setBgOn(v => !v); } },
  ];

  const jumpToBeat = (i) => { const s = segments[i]; if (!s) return; scrubTo(Number(s.start) + 0.05); setEditTarget(i); };

  return <div className="app v81">
    <header className="topbar reelTopbar">
      <div className="brandWrap">
        <img className="brandLogo" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAgAAAAIACAYAAAD0eNT6AAAABHNCSVQICAgIfAhkiAAAAAlwSFlzAAAL0AAAC9ABdzF0jwAAABl0RVh0U29mdHdhcmUAd3d3Lmlua3NjYXBlLm9yZ5vuPBoAACAASURBVHic7J13eFTV1offwySZSSE0FVCKUkPvIEgJiEpRUUCaoCgoRRSwXf0sV6/13qsUu2JHeldRVJQYCFVQevOqiIpUW8pMkpnz/bGDcrkBUtYpM7Pf5zlPLMlvr32m7HXWXnstwzRNNBqNezA3Vz4PqAYYTtsixDFgr9HsoP6y0WhchKEdAI3GeUJfnTMS6Ae0BM5x2Bwr+AP4CvgMeLJM80N+h+3RaKIe7QBoNA4S+vLs84DXgUudtsVGdgHXlWlxeIPThmg00Yx2ADQahwh9eXZ9YA1QwWlbHCAfGFimxeGFThui0UQr2gHQaBwgtOksD5ABtHPaFgc5CjQq0/LIQacN0WiikRinDdBoohLTvJvoXvwBKgGvAH2cNkSjiUZ0BECjcYDQxkoHicxkv5JQq0yro986bYRGE23oCIBGYzOhLypWQy/+J9IK0A6ARmMz2gHQaOzGNFs6bYLLaAnMd9oIjSbaKOO0ARpNFFLfaQNchr4fGo0DaAdAo7Efj9MGuAx9PzQaB9BbABqN7ejEW41G4zzaAdBo7Eav/xqNxgXoLQCNRqPRaKIQ7QBoNBqNRhOFaAdAo9FoNJooROcAaDS2o5MANBqN82gHQKMJT44APzptBFAeqOm0ERqNpvhoB0CjsRuZAMCMMu1+myCiVApC68oNAmY5bYdGoyk+OgdAo9FoNJooREcANBrbiaQcgEiai0YTXWgHQGMJoXXJHqALMABoDvwK/AJ8DTxfpt3vPztonkbjGkLrkpOAm4HWQCXgLOAHYDbwbpl2v2c5aJ4mgtEOgEaU0LpkH3A7MJ5Tt7y9I7QueRrweJl2vx+0zTiNxkWE1iUnAHegPiuVTvrfLYErgezQuuR3gAfKtPv9kM0maiIcnQOgESO0LrkfsAN4jNP3u48HbgM+D61LrmiHbRqNmwitS45BtUD+B/+7+J9IAio6sDe0LvmO0LrkWDvs00QH2gHQlJrQ2uRmobXJKzCZj8kFmFDEqz4mS0Jrk71O2e4IRb8/p7/cQCTNxU5MXsSkZzHuUTImT2GyPbQ2+XKnzNZEFtoB0JSY0NqyZ4XWln0JzI1gppbw278jmC84Yb9zRNKqGUlzsYfQ2rK3gjmyhPeqLpjvhdaWXRZaW7aBIxPQRAzaAdAUm9DasrGhtWUnAnuBUZS+n/sNobVl25XeMo3G3YTWlj0beERA6jJgS2ht2amhtWUrCOhpohDtAGiKRWht2Z7AVmASqgqcBAYwNbS2rCGkp9G4lceAckJaMahcmr2htWXHhNaWLa0jrokytAOgKRKhtWXrh9aWXQp8ANS3YIh2wDALdDUaVxBaW7Y5MMIC6UrAC8CXobVlu1mgr4lQtAOgOS2hNcnlQ2uSJ2EaWzGNXpgGFl5PhNYkJzk9Z8uRul9uIJLmYjWmMRXTKGPh56cJpvFpaE3ywtCa5FpOT1fjfrQDoCmU0JrkMqE1yaOAPcBEwI7jR+cC99owjkZjK6E1ydcAnW0a7mpgR2hNcnQ41JoSox0Azf8QWpOcCmwCXgLOtnn4O0Jrki+weUyNxjJCa5LjgX/bPKwXuAfYE1qTPDy0JjlKwiya4qAdAM2fhFYnnx9anTwfkxWYNBM74VW8y4vJU7ZM2Cki6eRcJM3FKkzuxKSmQ5+nqpi8gcm60Ork9rbMVxM2aAdAQ2h1ucTQ6nKPgrETjH4qKd/Rq29odbmu1s/cKaTukxuIpLnIE1pdrhoY97jgM9UGjNWh1eVmKJs0Gu0ARDWh1eWM0Opyw1D7/PcBPodNOpGpodXl9LEmTbjzT1Q5X7cwBNgdWl3ugdDqcvFOG6NxFu0ARCmh1eXaAWuAt1HJd26jCaoGukYTloRWl+uAWnDdRgKqB8Gu0OpyA5w2RuMcuhtglBHMKH8u8CQYQ3F/7PWRYEb52Z6Lfv3FaUMkMSPo2FskzUWSYEZ5A4ypTttxBmoAc4IZ5ccB4z0X/fql0wZp7EVHAKKEYEZ5XzCj/H2ocP8w3L/4gypw8pDTRmg0JWA40NppI4pIJ+CLYEb5acGM8qfr4qmJMLQDEAUEM8r3A3YCjwKJDptTXMYGM8rrpieasCGYUb4s8LjTdhSTMsBIYG8wo/ydwYzycU4bpLEe7QBEMMFV5ZsFV5U/3qb3fIeOIZX2isFkiiU3yCki6ehcJM1FCpP7Manigs9OSa5kTP6NybbgqvK67XCEox2ACCS4qsLZwVUVXgJjExipLjiCVNrr0uCqChH0ZRRJR+ciaS6lJ7iqQm0wJrjgM1Paqy4Y7wVXVfgouKqCjsBFKNoBiCCCqyrEBldVmIja5x+Fc6+vCbwJrBfUnBRcVUGHJTVu52lA6n16BHgA+ENIryRcCmwJrqowNbiqgm47HGFoByBCCK6s0AuTrZhMwqS8gyHENZi083T85QZMxmFiCunWxeQ2C26d/URS2DyS5lJKgisrdMekj+Bn6X5Px18exaQeJm8KfpaKe8Vgchsme4MrK4wNrqyg63NECNoBCHOCKyvWD66s+AEYS8Go72DI8EcwhoJxkafTLxsA1E/jbcExHgiurFhZ+h7aTySFzSNpLiUnuLJiDBhTBN/rm8F4FcDT6ZefPZ1+uQGMdmCscfAzXgmM58H4Kriy4sXS91BjP9oBCFOCKyuWD66sOAnYCvR00BQ/8AhQz9Pp2AxPp2MnP8/dC2QKjZUMPCakpdFIMhpoJKg3wdPpWPDE/+DpdGwDcBEwFPhRcKzi0hhYHlxZcVFwZUXddjiM0Q5AmBFMr+gJplcchcleTCZiEutQWBBM5mGS4ul07EFPp2PZhdnr6XTsACaPC455QzC9YsvS3kdHiaSweSTNpYQE0ytWxORhwff4Ak+nY2mFjeXpdMz0dDo2A5P6mDyKid/Bz/9VmOwIpld8IphesWwpb6PGAbQDEEYE0yumAhtRbXrPctCUr4Auns7HBng6H9tXhN+fBHwjNHYZwO0V1jTRxT+AikJaAeCuM/2Sp/OxLE/nYw8ADYAFQmOXhD/bDgfTKw4PplcM//2cKEI7AGFAML1SjWB6pflgrACjmYN7gIfBuBmMVp7Ox9KLar+n87EAGHcK2tExmF5pUHHuobuIpH3zSJpL8QmmV2oMxmjB9/bTns7Hvi3q+J7Ox77zdD7WH4yuYGxx8LuhChhvgLE+mF6pXXHuocY5tAPgcoLpldoCXwD9HDQjD/UUX9fT+eg0T+ejoeIKeDofXQR8JmjTv4LplXQ3M43TTAaksuIPAE+U5A89nY+mAS2BMajjg07RGlgZTK90rYM2aIqIdgBcTPDzSn0wWYHJ2Q7u8y3FpLGn89E7PJ2P/laqCZlMwCQoZFd1TO4ulT1OEUn75pE0l2JS8PnsLvhZu8fT+WiJE2Y9nY8GPZ2PvoQ6MjsVk3yHvjNiMZke/LzS30o6F409aAfApQQ/P6smGPPASHAopLcLjJ6eLkcv93Q5ukdiTp4uR7eC8YqgjX8Lfn5WdQnb7CWSwuaRNJeiE/z8LC8YTwu+l9eDMV3CNk+Xo796uhydAEZTMD5y6PvDAOPJ4Odn9ZGYk8YatAPgXu4FYh0Y91dgItDE0+XIMgv0HywYQ4J44F9CWhpNcZgA1BbSMoHxni5HRGMhni5Hdnq6HOkBXAHsldQuBg86NK6mCGgHwIUE086qhskNNoftgpi8hEldT5cjUzxdjuRbMTdPlyNHMHlI0O5BwbSzOlphq2VEUtg8kuZSRIJpZ1XB5D7B9/AMT5cja62y19PlyPuYNMbkLkx+t/l7pWUw7awI6uMRWWgHwJ10Qq6eeFFIA1p6Uo+M8aQesSOB6Hlgl6De1GDaWfq9rLGLJwCpc+9ZqGN0luJJPZLrST3yFFAPeA0odiJvKbjExrE0xUB/aboSo4JN+3TfgtHfk3qkqyf1yBa7ZudJPZIPxkTBebQE4wa77C89kbRvHklzOTPBtLPbgHG94Hv3SU/qEduq+nlSjxz0pB4ZCUZbMDJs+p7RTYRcinYAXIhpUsE0wcIryzS5zzRp6Ek97EgREU/q4WWmyVLBOT2Wv+LsZCfmUlyk5uwGImkuZyJ/xdmGaTLVNDGE5r3PNHnKibl4Ug9v9KQe7miaDDFN9lv8faMdAJeiHQB3IlU7/2RMYDpQL6br4cdjuh72WzROUbkdVWNAgsqo1qkajVUMAdoL6t3l9GcwpuvhWUAKqpphjkXDONnOWHMatAPgSoxFYJjCYbh1YLSP6Xr4upiuh3+yeUKFEtP18B4wnhWc4235K86pa/c8ik8khc0jaS6nJn/FOYlg/FPwvZoe0/XwPLvnURgxXQ9nx3Q9/HcwUsCYa8EWwHx7Z6QpKtoBcCExXQ99D6wTlPwKaB/T9ZCkphT/AA4LacWhKhZqNNLcA5wnpBVCHSN0FTFdD30f0/XQQOBlQdk/gA8E9TSCaAfArZi8JXgUpzkml9o9haIQ0/XQb8JHqi7P/+wcV871T6Tm6gYiaS6nIP+zc2picqfge/T1mK6HvrR7HkUh/7NzzsVkqOBcZ8V0PeT0VqPmFGgHwL28CuwU1Juc/9k5MYJ6kryGilJIMcXFc9WEH/8GfEJavwP3CWlZwT+BRCGtP4C/C2lpLEA7AC4lptsh6aNyDcAYa/c8ikJMt0MhMMZHw1wVkbRvHklz+V/yP6vcBYxrBN+b/4jpduiQ3fMoCvmfVb4QjGsF5/pYTLdDP9s9D03R0Q6Ai4npdvAjTN4XDMc9lP9p5Up2z6MoxHQ7mI7JvGiYa0SFzSNpLieR/2nlMphMEXxP7sXkWbvnURTyP61soBoIGUJz/Q8mU2yfiKZYaAfA/dwO5AppVQAeFtKygrsAqf3CCsAjQloi5H9auXr+p5UHAN2dtsVlNMz/tPIN+Z9WbpD/aWU3hQNGAs0F9W6Pufig1GdZmmFAW0G9O2IuPhgQ1NNYgGGGSxWOKCb/08r/Bu4UkgsCzWMuPrhNSE+U/E8rPwLcLyQXBFrEXHxwq5Bekcn/tHI8qjf6hSdc5woOMTXm4oOOZ5Lnf1p5EDBLUPIX1AmYNQXX+piLD5auDXUJyP+0cjlUA52zhSQ/jrn44GVCWqLkf1o5CdiN3Pvz05iLD2onNwzQiVLhgGk8AlwHnCOg5gEm49b63KbxJHADMkeuPMBUoJuA1mnJX16lDv+12BvNiIbPlyn+wF4B6FFwAYTyl1fZyV8OwVpgZ0z3n619cjGNvyO3+OejOmy6E9O4F7nFP4gLjzhqCkdHAMKE/OVVRqBOBkhxVUz3n5cI6omRv7zKUFTFQin6xXT/eaGUWP7yKmVR4dITn+7PktIvIlNjuv/s+Bdt/vIq0hGAovAr/x0lWBfT/WexKEH+8ir1ga3IteN+Nqb7z7cJaYmSv7zKBajTRl4hyedjuv88TkhLYzGR/4QSObwBjAVaCuk9nb+8yocx3X92457kDOAW1MIqwVP5y6ssjen+c4n3JPOXV0kBrgKuRoX2df6Mc5QHLiu4AMz85VU2A0uAxTHdfy7tkdLJyC3+R3H3UbinkFv8f8Hdc9WchHYAwoSY7j+H8pdXHQ+sFJKsjQrV/UtIT4yY7j+bBXNdi8wZsQuAO4DHi/oH+curGkAb/lz0jRQBOyIQV+TsGahkvebA3/OXV/0OWFxwrYrpfiBYVKH85VV7gdFT0La/x3Q/8Iugnhj5y6t2BaOvoOTfY7ofOCqop7EYvQUQZuR/UnU2MFBI7g+gbswlBw4K6YmS/0nVt1C5DxJkAvVjLjlwyj4I+Z9UjQG6oJ7yr0Ku9KsVTI255IDzWwCfVHViC6A4HAXeAxYBn8RccuCUDW/yP6kaiwr91xcaexvQPOaSojsgdpH/SVUPsAloKiS5A2gWc8mBfCE9jQ3oCED4cRdwJRAvoFUW9VQ8QkDLCu4B+gJJAlpJwBPA9Sf+x/xPqiagQslXA5dD2LQuDTltQAFuseNUVAKGF1zZ+Z9U/QgVGXg/5pIDx0763XHILf4AE924+BdwE3KLP6i56sU/zNARgDAk/5OqDyG31xYC2sRccmCTkJ4o+Z9UvZdihO7PgIlq57oXuAK16F+KjDNlN7fEXHLgBaeNyP+kaktgo9N2lIB8IJ2/tgr8qPdFOSH9JTGXHLhKSEuU/E+qlkfNVSpx9b2YSw5cKaSlsREdAQhHTONfwI1AdQG1Mqijcp0EtOQxjUmop5ULBNQMVGeyZML/vb/ZaQMAMI3tqMU03O5nDOp4aDfgGeAQcot/LirnxJ2oI45Si38uqliZJgzRmcxhSMylP2WbcLdchVI65n18rlRegSgxl/4UMOFOwblWNCFGUM+JK9+ELaW+uQIUvD7bXXBPSnudI6g1JebSn/5T2ntrBXkfn5tiwjjBuU6NufSnr+2eh0YG7QCEKbGX/jQbWCUo+a+8j891ZSg89tKfFgIrnLbDRTwbe+lPfzhtxAlIbdFEAgeBR5024jRMRi5a4/a5as6AdgDCGdMYj2mEMA0ErhqYxl1OT+mUmMYETCMoNNdwvg5iGg85/XKcSOylP83FNNJccG/ccP2fy5yzP8n76LzemEYPwbneF3vpT787PS9NydEOQBgTe9mPm1AFgqT4W95H51UT1BMj9rIftwDTnLbDYTKB4bGX/ejGL92bgW+dNsJhNgJvOm1EYeR9dF4sMElQUvq7R+MA2gEIf+4DpBaEBOCfQlpW8ACqDGw0she4MPayH5c5bUhhxF72415UhcTlTtviIONjL/vRrccibwXqCeq5ea6aIqKPAUYAecvOuwvZin4dYnv8uEZQT4y8ZedNQO1jRgP5wOeoIjbvxPb40faueMUlb9l5HuAaVP2GXkCisxbZxuzYHj8OdtqIwshbdt7ZyB5xnBPb48dBQloaB9EOQASQt6xaHLAdqCMkuQFoF9vjB9e9OfKWVYtFZcBHWmneP1DV1LahXsttwMbYHj+cXKwmbMhbVs2Higo0Ahqf8FOqy55byAHqx/b4Yb/ThhRG3rJqr6CO0kqQA6TE9vjheyE9jYNoByBCyFtW7QrgXUHJ4bE9fnhLUE+MvGXVeqLO84cjOajua8cX+eML/vdudLisIG9ZtbP5b4fg+D+Xd9KuUvBwbI8fHnLaiMLIW1atOSo3QWq79x+xPX74u5CWxmG0AxBB5C2r9hGqsp0EB4B6sT1+yBTSEyVvWbWlqBCz2/keyEAd2cwAtsb2+EHvnRZC3rJqtYCLgI4FPxvikm5Dp2E/6ok422lDCiNvWbXPgc5Ccj+gIh2unKum+GgHIILI+7B6Q1SFOKlzvk/E9tz/f0JaouR9WF26Z7sEIZRNxxf7VbE997syLBwO5H1YvQLQAeUQdERtJ/gcNep/GRLbc78rmyHlfVj9GmCuoKRr56opGdoBiDDyPqw+FbhNSC4ANIjtud+Vx7vyPqw+CZjosBkbgQ9Ri/6a2J773XhELyLI+7B6HMoJuAgV6eqCsw5gRmzP/R0dHP+U5H1Y3QfsAmoKSa6O7bn/IiEtjUsIt/rdmjPzEHAtqgtaafECTwH9BLSs4GFgKPYmlQWAz1D5Fu/F9tz/o41jRzWxPffnAqsLrn/nfVg9GdXJ8QrUdpDEe76omIDj7ZhPw53ILf4mMF5IS+MidAQgAsn7oPpY4HlByW6xvfa7shRv3gfVbwZetniYI8D7qL7yH8X22p9l8XiaYpL3QXUPqtPjFah22VafEnkjttf+Gy0eo0TkfVD9PGA3ckcwXTtXTenQDkAEkvdBDQ/wJdBESHIL0DK21/eu622e90GNMqiqZM2Epfeg2sS+C6yJ7fW9TtwLI/I+qFGHv5yBzsgWPfsDqBfb6/ufBTXFyPugxjuoKKAErp6rpnRoByBCyfugRjfgU0HJ0bG9vrf6SbtE5H1Qowkq6a5sKaWOAbOBt2N7fb+u1IZpXEHeBzWqA9cB1wN1BSSHxPb63pXJcHkf1GiP+ixInZ64J7bX926uDqopBdoBiGDyltZYCFwtJHcEqBvb+3tXluLNW1qjJypE7ynun6KS+N4C3o/t/X2utG0a95C3tEYHlCMwkJJVxnswtvf3j8haJUPe0hoGsA5oIyT5H6Ch/kxELtoBiGDyltashaou5xWSnBzbe9/tQlri5C2tORB4BjinCL++EXgbmBnbe98RSw3TuI68pTV9wFXAcKA7Z3Ycc4B/xfbe95C1lpWcvKU1r0e2GdFVsb33LRHU07gM7QBEOHlLaz4O3CslBzSJ7b1vt5CeOHlLa5ZFzXcUUPGE/5WPqrr3MfB2bO992x0wT+NC8pbWPBcYhsoXaAHEn/C/f0X1Yngwtve+Hxwwr0jkLa2ZhMpbqSokuTy2975LhLQ0LkU7ABFOrvwXwwdxvff1FtKylNylNSvxVwe0r+J678tx0h6N+8ldWjMGVZa4ArArrve+sEh+y5V19INA87je+7YJ6WlcinYAooDc98VDg73iLt/3oaCeRqMpIbnvi2/1PR93+b5xQloaFyN5NEbjWoy3wVivEoNFrkm575+vi0hpNK7AeAoMr9Bn+xcwHrR9ChpH0A5AFBB3+XfHK3lJhXtSAP2EoNE4TO7753dD7qQPwN/jLv8ubFtQa4qH3gKIInLfO386qnSuBL8CdeOu+E5n0Gs0DpD73vnSBb92AM3irvguX0hP43J0BCC6uAeQKmNbHnDleWiNJkq4GbnFH2CCXvyjCx0BiDJy37vgPuBRIbkg0CLuim+3CulpNJoikPveBRWAvcg1QHov7opvrxTS0oQJOgIQbZg8jcl3mCBweTCZYvscNJpox+QhTCoJfY5zMXFtgS+NdWgHIMqIu/JbP6pVqBTdct+9QDIJSaPRnIbcdy9oAIwVlJwad+W3XwvqacIE7QBEIXFXfrsAjDTBY4FP5b5bS+oMskajOS3GZDBihD67B8GQ2hLUhBnaAYhWTCZgEhIKIdbCZKLtc9BooozcJbUux+Qyoc8tmNwXd+U3v9s9D407iKgkwNwltVoCg1GJMRVQDs77wIK4Pt/os60nkbuk1kuomvkS/AHUi+vzTViUTtVowo3cJbVige3ItDQG2AS0ievzTUhILyLIXVIrCdUXoj+qxfgvBddy1FoSMfcrIhyA3CW12gIPAqeqUZ8HLAPuj+vzzRbbDHM5uUtqnYXKJC4vJPlmXJ9vbhDS0mg0J5C7pNYdwFOCkp3i+nyzSlAvrMldUqs66oTUNfx3Q6gT2QE8Ftfnm5m2GWYhYe8A5C6p3RN4FyhKadogMA14IK7Pf3QBGyB3Se0JwGQhOROoFdfnP98J6Wk0GiB3Se1Y4AByx/7mxPX5zyAhrbAmd0nteODugiuhiH/2WFyf/9xvnVX2ENY5ALmLa7fEZC4mMcU4tjYak725i2tPyF1cO9Yx492CyfOY7BLaTzQwudb2OWg0kY7a95c69peDyd22z8GF5C6uPbDg++8hTBKKkzuRu7j2SKfsliJsHYDcxbUrofb3k0rw5+VRT71bchfX7iFqWJgRd9V/8oAvBCWlSg1rNJq/kHSs9wJHBfXCjtzFtVvkLq6dDswGapRQ5sXcxbUvEjTLdsJ2CyB3cZ3ngFuE5D4Abo+76uvdQnphQe7iOh7gVWC4sLQ37qqvc4U1NZqoJXdxne1AQ0HJdUDvuKu+jipHIHdxnXOAx4AbkXkA/hJoHXfV12GZGBiWEYDcRXUaF4TypY7C9MJka+6iOk/nLqpTzu75OEHuojo+TBZhMlzwPh6/wvLDoNG4FpM84c9oO0xW5i6qU83mmThC7qI6sbmL6tyByV5MRmJSRug+tsBkhO0TEiIsHQATppjgEV63Yk243YS9gUV1bg4sqhOW96YoBBbVKWfCxyZcIb/2g6mSLTUajRAm5FrwOW1gwurAojop9s7GXgKL6lxuwnYTnjIh2YL7+GggTB8cw26RCyyq0we42MIhzgZeBjYGFtXpYuE4jhBYVKcKkA50smiIzd6rvzYt0tZoopVNFulWB1YFFtVpa5G+YwQW1WkQWFRnGfAecrUTCuMc4AEL9S0jrHIAAgvrxqHOYda2cdj5wF3evnu/s3FMSwgsrFsb+AS4wMJhbvX23fuchfqaIhJYWDcBSEYVMynspw/YCXzh7btXH4t1MYGFdVsDGywcIgu42tt37ycWjmELgYV1ywMPoXLEinI8XII8oLG37949No0nQrg5AH8DnnRgaD+qAMeT3r57sxwYv9QEFtZtjiqGVNnCYbKAat6+e3+1cIyoJrCwrg/1NFMfSCn4eQ6FL/KeYkh/i3p/vyJqsEaMwMK6G4GWFg6RC1zn7bt3joVjWEZgYV0PcBPwCHCWAya87+279woHxi0xYeMABBbWrQLsQX2xOcWPwD3ADG/fveFx44DAwrpdUMWSki0cJgT08/bdu9jCMaKGgvf78QX+xJ81sXbr7mNghLfv3h8sHENTAgIL69YHVgMVLRwmBNzm7bv3eQvHECewsG5XYArQ1GFTenj77v3IYRuKTBg5APVeB9xSZnYtMN7bd896pw05E4GF9a4CZqHCvVZyq7fvHh36LyaBhfVigLaonIyG/LXYO5lUtB9o4u2757eS/HFgYb2zgTHAEFRlteORiG3ASlQOynpv3z1+AVujisDCeh1RNemt7r75sLfvnocsHqPUBBbWuwAVne3rtC0F7ASaevvuyXfakKIQFg5AYEG91sB6VP9Kt2AC04F7vP32HHDamMIILKg3ApXQWJxQcHEJArd7++15xsIxIobAgnplgBZAN6ArauEvSTErq3nD22/PjcX5g8CCejGoAls3ceYFKoDa004vuFZ7++35oySGRhuBBfW6A3NRDc+s5EVgnLffHtcd6w0sqJcI/B9wB9Y7Q8VlfLh8H4aLA5ABdHDajlOQCTwBPO3ttyfgtDHHCSyodw/KLiv5FRjo7bfnY4vHCVsCC+oZQCP+WvBTkWu+ZDW9vP32fFiUXyxY/GehInM9DwAAIABJREFUOqiVhCDwFcoZWAms9PbboxMTT0FgQb26qOz2+hYPNRcY5u23xxWFvQo+T0NRuWDnOmzOqfgFqOvtt8f1RZZc7wAEFtQbDIRD56VvgTu9/fYsdNqQwIJ6k4CJFg+zB7jC229PWGW92kHBl3O3gisVlaQXjhQ5ChBYUG8uqouaFCYqnLoCtQit9Pbb4+4vK5sJLKhXDpgDXGbxUMuBq7z99jiaAB1YUK8dMBVo56QdReRFb789Y5024ky42gEIzK+fAOwGwqla1Qpggrf/bkfaDgfm1/8nWN7o42NgoLf/bp3tX0Bgfv36wDBUzfbznbVGjM3e/rubn+mXAvPrd0Q9tVvJD6jFbqa3/26rzsSHHYH59T3Av7He4V8O9Pb23217JCAwv/65qCf+obhrG/h0BIEW3v67tzptyOlwuwPwMPCg03aUgD/bDnv777YtjBmYX/9O1JeBlUwF7vD23x311f4C8+tXAgahFv5weCopLvlAWW//3adN1gvMrz8de5tA7UFtN8z09t+tI1BAYH79G1F79nEWDjMXGOztv9uWnIDA/Ppe1B7/vbgzT+ZMfObtv9vKonWlxrUOQGB+/RrALiDeaVtKwa/Aw8Bz3v67Lc0KDcyvfz3wBtZ5yHnAWG//3a9apB8WBObXjwN6A9cV/IzkltIhINnbf/cpQ7+B+fUrAD9h/SmTU7EJ5QzM9vbfHdVHFwsiMQtR1Uyt4kVv/92Wh7YD8+v3RWX3W1m0zA76evvvXuS0EafCvQ7AvJTZwECn7RBiFzDRe82uZVaIB+alXIH64FtV9eow0M97zS6rw7yuJTAv5ULUoj8Qa89hu4ld3mt2NTjdLwTmpTQFNttkz+kwUdsQs4B53mt2uT4BywoC81Jqomp+WHke/mHvNbseskK44P00BZUwGwl8AzT0XrPLNQniJ+JKByAwL0V6T3EO0BE4T1CzJHyAcgTEwpYF9+pjrIuU/Ae4xHvNrm8t0nctgXkp56PC+8Owtpa4W5nhvWbXaUP7gXkpjQG37XPmAZOAf3iv2ZXttDF2E5iXkoh6ILjUwmHGea/ZJVYsKDAv5SxUBb+bsPbY8pnIAt4BRglq3uu9ZpcTFWzPiOuaAQXmpZRB7TNL8TXqya0e6g3mZPGRXsC2wLyUpwPzUkpd6CUwL6UJ6iiQVYv/NqBjtC3+gXkpLQLzUuahnJ9/EJ2LP8DSIvyOG3NBYoG/AdsD81KsanrlWrzX7MoCjkcFreKZwLyUUkdoA/NSYgLzUsYDe4HROLf4H6/rUs97za7RqHwHKe4LzEupKqgnhusiAIG5KSMAyX3mK70Ddr13gn5NVKKc5JGlknAYuB941TtgV7GTagJzUy4AMgCr3lgbgB7eAbuOWaTvOgJzU9qjXpNeTtviApZ6B+y6/Ey/FJibUgE4gPuKsRznGNDKO2DXd04bYjeBuSke4HXUA5AV5AKXewfsKlEDocDclMtQhaNOu81kA+uA8d4Bu9Yd/w8F68RO5B6u3vIO2DVcSEsMVzkAgbkNklEZvlINaz72DthZ6BnZwNwGnVGRhjMec7KYr4AJ3gE7Py/qHwTmNjgHtfjXscimNOBK74CdUVGZLTC3wcXAfUTOvmNpOQY09g7YWaQKl4G5Dd4ErrfUotLxJdDBO2Bn1JUeDsxtYADPAOMsGiIL6OYdsLPIZdEDcxvURW3RnNHBtJi/ersM2Pk/C2FgboN/INfm1wTaeQfstLKjY7Fx2xbA/cgt/vnAhFP9T++AnelAK+Bm1NO4UzQH0gJzG8wLzG1w/pl+ucBJWoZ1i/9SoGc0LP6BuQ0uD8xtsAZ1xlkv/optQPeiLv4FuL0HRAvcUyveVrwDdpreATtvBR63aIhE4IPA3AYpZ/rFwNwGyYG5Df4NbMfZxd8PPArU9w7Y+U5hi38BT6LqT0hgAFMLHDLX4JoIgH9ugzqoN4bUOdZnfAN2ji/i2OVQnt5tOHus68+2w74BO//n6JV/bgMvavFPtWj8OcAw34CdeRbpO45/boMyqHK1/wc0c9gcNxFAPZU95Buws9jFXvxzG7yFdaFmCZb4Buy8ymkjnMQ/t8HdwD8tkt8PdPAN2Pk/C2bBZ+5G4DGcr4o5D7jLN2DnvqL8sn9ugyHADMHxh/oG7JTUKxXucQDmNHwXlbgiwVGgrm/gjl+KaUM91JdgbyE7SsqfoSnfwB0mgH9OQw/qzXu1RWO+CozyDdzhusYfEvjnNIxBVem7F+vrp7sFExWi/aOQKxNVs3wrKt9jq2/gjhJXefPPaVgGVYfCrU6AHyjvG7jDlcex7MI/p+Fo4Hmsif7uBDr5Bu748wimf07DTqit1hYWjFccvgLG+wbuSC/uH/rnNJTsRfMDUN83cIcrTqe4wgHwz2l4CeoomxRjfQN3vFgKe3qgklPOGNaymLWoN+16/5yG04CRFo0zyTdwxx0WaTtOwfvrOdRJkEggBHyHKpN9/PoataCfuMhnHXcg7aDACXgcGAuUtWvcYpDsG7gj4re2zoR/TsMhwFtYUzdkHXAxUAn4F87XcjmE2lp+raQPN/45DaW70T7iG7jDFRVuHXcACp7MNqN6oUuwBWjpG7ijVMeTCuy6BXgIZ7u3magntLYW6U/1DdxxylyJcMY/p+G5KEdugNO2lJBf+WuB33XCP3/t5idZ/5yGSajSwDehnvzcsu+Z6JYnL6cpcAKmY00kYAvq6KyTVVxzgWeBf/gG7vi9tGL+OQ3fAIaXVqeAHKCBb+COIm1DWInzDsDshreislSl6OYbtGOFlJh/dkO3FKiwgjeAEb5B9j0l2oF/dkMPcCvqDL8bn0QLI4gqa/sZqqHUl75BOw45a1Lp8c9uWBFVhKsz0AloiXUVK09HHpDoG7QjYvNbiot/dsPRqP4BkcZ7wB2+QTv2Sgn6ZzesgjqhJvV9Mtc3aIfT0RFnHQD/7EYVUQUgpEqrLvAN2l7SfuSnxT+7UaSVqJwPDPIN2u7GQi4lxj+7UXvUl5rbE/xMVMb9ZwXX575B239z1iTr8c9ulAi0RzkDnVFNlOx4UlzkG7Q9Kk8CnA7/7EZWJgbazQ5gom/Qdsnt5D/xz270N9TJACm6+AZtL3ZOgiROOwDPocLsInJAA9+g7d8J6RU+yOxGkdCkYhlwpW/Q9oh5GvLPblQJ9UV2I+4JOZ/MXv5a8Ff4Bm138vipK/DPbhQLtEY5A51R+8dWFBW63Ddoe1EqG0Yd/tmNHkOdiglXjqG2al/0DdpuWdM1/+xGXtRJtdpCkl8CrX2DtjuWeO2YA+Cf1agxKjNTKqz+mG/w9vuFtE6Lf1YjL3A76kMTbm0qVwKX+QZvz3HaEAn8sxoZwAiUZ17JYXNOxkQVVZoBfOQbvD2qu9UVBf+sRuVQZ/YHA92Q+X7YALT3DY6saJck/lmNnsW6YkFWEQReAh70Dd5uS8VS/6xGfYDFgpI3+QZvd6zDqpMOwCdAdyG5H4H6vsHbT9m21Ar8sxpVRS08w3DvU+eJbAS6+QZvL3VSjBvwz2rUDBXub++0LSexE5Vg9Y5v8Pb9ThsTrvhnNToHlcA5GPUal+Qz9i1q8T8oaVukUeBIv4l7j3GezHJggm/w9u12D+yf1Wg5KlIlwSGgrlPfyY44AP5ZjaW9qGG+wdveEdQrFv5Zjduizrpe6JQNRWAH0Nk3eFvYt0n1z2ocg0rMvAv3JGYeRrWine4bvO0Lp42JNPyzGtdEHSkbTNHLd+8E+voGb9tlmWERhH9WYw+qCY6bcyW+Bu7wDd72rlMG+Gc1lo5eP+0bvO1OIa1iYbsD4J/VOA61GEnto6wFOvgGb3M0k90/q7GBKjTzJM63HT6Zb4BOvsHbfnLakNLin9W4OjAbucIcpcGPyjh+G1jmG7zNsv1HzV/4ZzVOQTkC/VGNZE6ODBwDHgZe0K9J8Sj4fn4Pa1sJl4TfUeV7p/oGbytxwSop/LMaS+av5QGNfIO3iZ1aKCr2OwAzG0tmnZpAO9+Qba5psOCf2TgRVcXvTsDnsDmgisO08w2x/80ljX9m496oAiZO7/VvQu09zvMN2farw7ZENf6ZjcuiIgJNgJ9RJyv+4xuyTe/3l5CC77DVQFOnbUEVvXoDuM83ZJtrtnH8MxtLn2B73zdkm1Ql3CJjqwPgn9lE+izlW74hW4cLaYnin9nkfFTbYUuOJRaRINDTN2Rridp1ugX/zCYxqApzd+JsrkUG8JhvyNYPHbRBo7Ec/8wmNVHJk2c7aMZKYIJvyNZNDtpwSvwzm4xDFRuSoodvyNaPBPXOiN0OwOvADUJymUA935CtxelaZjv+mU26oPIDnDiXfptvyFbJN6jt+Gc2cUPI/xPUwl/kls0aTbjjn9mkI/Apcg3aisr3wF2+IVvn2jxusSh4MJGsYrsTaOobstW2bSvb2gH7ZzRphclwTBC6HnP74g/gG7L1c0xaYjIKk8OC8z/TNS3sF/8ZTXpj8iUmHWy8b8cvE5MlmLT1Ddl6qV78NdGGb8jWVZiMsfEzl43Jg5ikuH3xB/AN2ZqPyQTB+TfAZKydc7AtAuCf0WQVcJGQ3H+ARr5rt7q2Hnph+Gc0KQf8HXXe1sq2w+lAd9+1W8Oy0I9/hqMh/yAqE/px37Vbt9k8tkbjOvwzmkwCJlo4hAnMBO7xXbs17Gpl+Gc0WQJcKST3C1DXd+1WW05r2eIA+Gc0HYx6gaW42nftFsljhLbin9G0PqrtcC8L5L8F2vqu3XLEAm3L8c9o6lTIPxd1dv9J37VbvrZ5bI3GtfhnNPUAS4HLLJDfAIz3XbtljQXatuCf0bQOqkKg1FbJC75rt0idMDgtljsA/neaJqA6mVUXklzuG7rlEiEtR/G/07QnyhGQajucCbT3Dd0Slk+u/nea9gDewf4s/4+Acb6heuHXaArD/07TcqhWv/WFJA8A9wJv+4ZusS8RzSL87zT9F6ouiQRBoIVv6JatQnqnxPIcABPuNqG60DZJ0ISIaV3rG7rlQxOamjDRhF9LeW9CJlwbrot/zjtNh5vwngmVbNzq/8GEa3xDt/TQi79Gc2p8Q7f8ZsIVJvxSys9cwITHTajnG7rlrUhY/AFMeMSEg0LfSx5TNZ6zHEsjADnvNKuBevqX6vb1XPzQzbcKabmKnHeanYUqdDGSklWYuit+6OanZK2yh5x3mkl32ToT+aiTGQ/FD92caeO4Gk1Yk/NOs+7A+5SsYdMC1PfUt7JWuYOcd5rdCLwmKHl1/NDNlm51W+sATG82G1W+U4JjQN34YZttafrgFDnTmzVFLU6pRfyTIDAmftjmaZYZZRE505sZwNNYm2B0MiuBsfHDNodlpESjcZqc6c06AksoehGczcCE+GGb0ywzygXkTG9WBlgPtBKS/AZoGD9ss2XJ7pZtARS8SaQWf4AHI33xB4gftnlL/LDNXVEFhM5UvW8/cGWYLv6xqKQ7uxb/Q8Dw+GGbO+vFX6MpOfHDNq9CJemeqUDPj8BooGWkL/4A8cM2h4DxgpK1sPj70ZIIQIEntAFoKSS5DWgeP2xz1JX3zJnerD0wBBURCKHqRn+LKo+5rOBNF1bkTG+WiAoHWpFVfDIh4GXgvvhhm3+xYTyNJmrImd6sNWrbsgVq67IM6on/HWBFOH4/lZac6c1mAYOE5DJRke+fhfT+C4scgOY3AK8LSnaPH/bVp4J6GofImd68EvAB0NaG4fYAQ+OHfeWaXhEajSayyZnevDoq9y1BSPL1+GFfjRDS+i+s2QIwGS2Yqr1UL/6RQc7bzWtgkoFJWxtS/Gdi0kov/hqNxk7ih321H5PJgt9lQ3Lebp5kha3iEYCct5ufjwpRSxEAJgOPx1/31R+CuhobyXm7eWNgGda3SvYDt8Vf91XY5UVoNJrwJuft5h5gDKodtVSnQIBr46/7SrKYHmBJBMAYqKq3il1eMO4BY0/O2y2G57zdwslucJoSkPN2i4vASAfjPOH3xsnXbjDa6cVfo9HYTc7bLbqDsRmMZ8GoKPzdJplQ/yfyDoBJDYtCulUweQOT9TlvtXCyM5ymGOS81eJCTD7GpILFIf8ZmLSOv+7LLTZOT6PRRDk5b7Wok/NWiyWYfIJJI4u+3yyJnMZYoGl1DfrWQEbOWy1mAXfHX/9l2DWPiBZy3mrRAFVDXCoZptBhgNvir//yVQvH0Gg0mv8i560WZYH7UdVprW6ZbElzICscAFu6GAGDgT45b7X4J/Dv+Ou/zLFpXE0RyHmrRXVUjX3JfbCT2Q1cE3/9l5bXzNZoNBqAnLdalAGGozqWVrZpWEserC3YAjA2YhrYdCVgGg9jGrty3mxpyR6JpvjkvNmyEqbxEaZR3cLXfiam0Vov/hqNxi5y3mx5EaaxHtN4DdOobONat96K+VhTB+DNlulAJ3HhM7MKGB8/fNOZKlRpLCLnzZaJwKdAOwuHeTx++Kb7LNTXaDSaP8l5s2V14F/IFfgpDkeA8+OHb8qSFrbKAegBfCguXDRCwJvA/8UP33TQIRuikpw3W8YC7wI9LBrCBCbED9/0jEX6Go1G8yc5b7aMB/4G3I1cU7vi8kD88E2PWiFsWTOgnDdbTQVus0S8aPyB6q43JX74xlwH7YgKct5sZaBq+19r0RB5wPXxwzfOskhfo9Fo/iTnzVaDUE/91R0040Ogf/zwjdlWiFvbDfCNVrcDT6EOMjrF18Ad8TdsfNdBGyKenDdaTUZlw1pBJtAv/oaNH1ukr9FoNADkvNGqFaoj60UOm/IqMCb+ho35Vg1gqQMAkPNGqyuB54Fqlg50ZpYDE+Jv2LjdYTsijpw3Wt0DPGGR/BGgV/wNG3VJX41GYxk5b7SqjMrsH46FnXKLwG/AA/E3bHzW6oEsdwAAst9olYDaR7kL5/ZRAILAS8CDCTdsjPjWwnaQ/UarEShP1Qr2AZcl3LBxt0X6Go0mysl+o1UcKnp5P1DWQVNCqO/S+xNu2HjYjgFtcQCOk/166xrAv4EBtg1aOMeAh4AXE278wrLwSqST/XrrS1B7VB4L5LcBlyXc+MVPFmhHNNmvtzZQPRdqATWB8qgvtuSTfiahvnQCJ1y5J/zzEeDASdehhBu/iLq23JrIJPv11n2Ap4HaDpvyOTAh4cYvvrJzUFsdgONkv966E2qPpYXtg/83O4CJCTd+ofeWi0n2662rAl8B51ggnwFckXDjF79YoB0xZL/eOgloBbQE6gAXoBb98wGvRcOGgEOoVstbUY7aVmBbwo1f/GbRmBqNKNmvt24ETAG6O2zKPuCuhBu/mOfE4I44AADZr7cuA9wIPIY1i0hxeA+4I+HGL/Y6bEdYkP16aw8qpyLVAvm1wMUJN35hSdZruJL9eus4oBnQBmhb8DMFZ/cqT2Y/yhnIAD4DvtARNo2byH69dUXgH8BorIlcFpUs4EngqYQbv/A7ZYRjDsBxsl9rkww8gDoyaHU95dORCzwDPJIwYsPvDtrherJfa/Mw8KAF0juBTgkjNthVTtrVZL/WphbQu+BKxbqneqv4A0hHOQOfAZsTRmxw9gtHE5Vkv9YmBrXoP4y15cnPhAnMAO5JGLHhRwftAFzgABwn+7U2dYFJwOUOm3IIuA94PWHEhpDDtriO7NfaXAx8jPyT5w9Ah4QRG/YL64YN2a+1iQU68tein+KsReIcAZYAc4AVCSM26OiAxnKyX2tzCSrc39BhU9YD4xNGbFjrsB1/4hoH4DjZr7W5FPViNXDYlC9RL9ZKh+1wDdmvtamC2veXboBxDPXkv0NYNyzIfq1NO+AGYCAqYS8aOAIsAOYCnyeM2KATCzWiZL/Wpg4qwe9Kh005ANwLvO22CJjrHAD4M1wzFpWpX8FZa5gL3J0wYsM+h+1wlOzX2pQBPgG6SUsD3RNGbFgjrOtqCpypYagzx04/mTjNQdTn7IWEERt2OW2MJrwp2Fa+HxiPs9vKAVRU+/GEERsyHbTjlLjSAThO9qttKqESNkbhbMJGDqqi4ZMJIzdEZXJa9qttHkTtn0mSD/RJGLnhA2FdV5L9ahsDuAIYCfTEmnbc4YyJSi59FliaMFJvwWmKTvarbcqgImmPYV+b3lOxCLgjYeSGbx2247S42gE4TvarbZugtgWknz6Lyw/APcDMhJHr3X/jhMh+tW1X1Bez5L6/CVyfMHL9dEFNV5L9atsYYAiqGFa0P+0XlW9QFURfTxi5/lenjdG4m+xX23ZEHS1v6bApW4EJCSPXf+awHUUiLByA42S/2vYq1J5OLYdNWQOMTxi5PuLL02a/2vYc1L5/VWHpOxNGrn9aWNNVZL/aNh71tH8nUMNhc8KVLOBl4MmEkettqY6mCR+yX21bA9WwZ6DDphxBnYx6JWHk+rDJZwkrBwAge1pbLzARlamf5KApJvA2cG/CTesPOGiHZWRPa1sGWAZcIiz974Sb1t8trOkasqe1TULtP44HznbYnEghExUFfDrhJh0RiHayp7V1S3n5fFSk6qFwfF+GnQNwnOxp7aqiGjdcj7PdBjML7JiUcNO6gIN2iJM9rd3dwD+FZd8Frkq4aV14vvHOQPa0ducBS1FFezTy/IIqJ/5Mwk3rspw2RmM/2dPaDUY99TvdYO4jYGLCTet2OmxHiQlbB+A42dPatUHt/bR32JRvgTsTblq30GE7RMie1u58YDuQICi7D2iRcNO6iCzxmz2tXTPU4n+e07ZEAYdQCcIvJty0TicLRgHZ09q1Rn3Xd3DYlD3A7Qk3rVvqsB2lJuwdgONkT2t3Laq0otNe4QpgQsJN67Y4bEepyJ7W7l1UxroUeUCnhJvWrRPUdA3Z09rVA77A2W5i0chGYFTCTes2Om2Ixhqyp7Wrwl9tep2M9v4GPIKKPuU5aIcYEeMAAGS/0i4BlaV/J863Hf4ncH/CzeEX6s5+pd2VqIptktyRcPO6ScKariH7lXZTUHv+GvsJofZh70+4eZ0u4x1BZL/SbjAqCdTpNr2vod5fhxy0Q5yIcgCOk/3KhTVRe0ROtx1eAAxLuHltjsN2FJnsVy5MQHVJrCko+27CzWv7COq5iuxXLvQBP+F80apo5ydgQsLNax3prKaRJfuVCx9AbfM4STrqPfWlw3ZYQkQWIkm4ee0+YGD2yxc+j8ocdqrtcD/USYUeDo1ffEzuR3bx/x4VuotcTAagF383cC4wN/vlC5cCNyaMWhtRT2vRRPbLF1rVcKyoqDa9oyLbmYzICMCJZL98YRlgBPAozrUd7p0waq3rq91lv3xhCrAZufKZeUDnhFFrXdP8wgqyX75wEupoqtvIQ5XZ/QlVj/zASf/8G5CICq+eeCUV8u8VUEWMJJNCreRnYGjCqLWfOm2Ipnhkv3xhDWA34HNieFQu2b8TRq11rE2vXUS8A3CcrJfbl+OvtsOxNg+/HWiaOGqNq7OVs15u/xnQVVDyzsRRayK62A9A1svt/w9VftQpfgNWohJQd/DXAn84cdQasQ941svtPagmXa0KrpZAc5QT4UZCwBPA3xNHrQmb4izRTtbL7WegKmfaiQnMBO5JHLXmB5vHdoyocQCOk/Vy+3qoaoJ2tx1OSRy1ZrfNYxaZrJfbD0H1qZbiPaCP5ALkVrJebn8zKlHJLjL5a8FPAzY5tcBlvdy+DKptcasTrha4yynIAIYkjlrzvdOGaE5P1svtDdT7285I0wZgfOKoNVHVkAyi0AE4TtZL7S8DJmNf2+GrE0evWWzTWMUi66X25YBdQBUhye+BFomj1xwT0nM1WS+174tK+LSKbNQitqLg+iJx9Jp8C8crFVkvtY8DegFDUY6211mLAFVA6PrE0Wvec9oQzanJeql9NWC/TcMdAP4PeCtxdOQ/qBRGRCYBFoXE0Ws+ynqpfVPgFuDvWJ/ElWKxfml4FLnFH2BUtCz+BXyGKkxjRY7Jb0CbxNFr9lqgbQmJo9fkAouBxQXOZX+UM9AF585xVyiw567E0Wsi9jhqBFDXhjECqIe/xxJHr3Flm167iNoIwIlkvdShEqrAw81Y13Z4dOLo1XaGiYtE1ksdWgLrkZv3gsTRq/sLaYUNWS91GIbqDWEF3wGpiaNX77NI3xayXupQDbW3OxRo4qApzwPjE0ev1nkBLiPrpQ5NUYnIVrEIuDNx9OpvLBwjbNAOwAlkvdjByrbDrRLHrN5kgW6pyHqxwyrgIik5ICVxzOqoSaI5kawXO6ShnnKt4DsgNXFMeDsBxyn4rA1F9W93omHS+8CgxDGrdT8BF5H1YgcP8DvyOQBbgQmJY1aHRZteu5Ds7x72JI5ZvTVxzOqLgb6ofuRS+FFvQFeR9WKHbsgt/gAPR+viX8DNgFUta88H0rJe7CBZo8ExCj5rfwNqAw8Bf9hswuVAetaLHaTbXGtKQeKY1UFA8kHpKGqbt4Ve/P8X7QAUQuKY1YvAaAhGmtqyLPW1LHHMahfWjjbuE5ofYGwHY7LdM3ATiWNW7wHjYjAOC97XE6/zwUjLevGiiHACABLHrP4jcczqh8GoDcZUMHItuneFXS3BWJf14kVuzs+JQowlQq/vITDqJo5Z/UKBY6E5Ce0AnJpc5BJS3hTSESPrxYvaI7vVMTZxTIZrM9PtInFMxlbUfbU4EhA5TgBA4piMw4ljMiYA9VC5FHbVzKgOfJb14kX1bBpPc2beQfVTKS3nAOUEdCIW7QCcCpM2mJyHCaW8DmPiviqAJvcJzO34NT1xTEa63VNwK4ljMrZh0q3gtZe6xyde52OSlvVCZDkBAIljMvYljsm4HpNmmLxn0f07+aqKyYqsFy6qY9tENackcUzGz5h8JPTaXm37BMII7QCcGqk3zszEsRmuCv9nvXBRc6C3kNyvqO6LmhNIHJuxDTsiARHoBIC6f4ljM64EOgKrbBjyXGBF1gsX1bZhLM2ZeUtI5yohnYhEOwCnxLhKaB9K6o0siPF/gvuo9yWOzdBNVwpBOQFGN8vQoG6nAAAgAElEQVRzAl7oGJFOAEDi2IyMxLEZncAYCUa2xTkB1cBYkfVCxwtsnKKmUIx3wfhV4DXtmPVCRydOmYQF2gEohKznO6ZgkiIQftqSOHaVq9pIFsytn1B4bSMmL9k+iTAicewqe7YDno9cJwAgceyq11Dbctst3g6ojsmKSL+fbidx7Co/JnMEXs8ymFxp/wzCA+0AFI5U+N+FT//ci9zrPi7xllWubnDkBhJvWWXPdkCEL1qJt6zaAbQBXrV4qJrA0qznOyZbPI7m9Eh9f+o8gFOgCwEVQtbzndajvmhKQz5QLfGWlQcFTBIh6/lOFwB7kCkB/XHiLSsvE9CJGrKe79QYVTbYqpDkd0Bq4i0r91mk7xqynu80GNWAqayFwywDLk+8ZaU+QuYQWc932o06GVIaAsBZibesjOqyv4WhIwAnkfVcp2qYtBYIPS1z0+IPgMndmMQIhUqdbH8bliTestKe7YDnOkV0JAAg8ZaVszBpickmC7cDemAyxc55aU7C5C2B19GLSU/7jXc/2gH4X/qgskdKy5sCGmJkPdfpXFTZVQlWJY5bqY/9lYDEcSvt2Q6IBidg3MqvgfbAsxYOMy7ruU63WKivOT3TkakJobcBCkE7ACdhwtUCDw+/meCqtqMm3GmCV+jhSD/9l4LEcSu3mdDNhMMWPbyeb0JaZnQ4AbmJ41beVvC5/dWi+zk187lOl9o6MQ0AieNW7jchXeA17JX5XKc4+2fgbrQDcAKZz3WuAEYXgaMnHyWNW5lr/wwKJ/O5zvEFx6gQuDYmjVu5zPZJRBhJ41bacURwReZznWvYNyvnSBq3cjGqDPMvFtxLDxhzM5/rrGsEOILxrsBrWA6Mrvbb7m60A3AiJpcjs0fuqqd/TK7CpKzQ49DjttsfoSSNS7c6J+ACTNIyn40WJyB9EyaXYPKrBfeyHCYzM5/tLJFAqykOchUh9TbASWgH4L+ReIMEwXWlf68T0tmB6qetESLp1nSrcwIugChyAm5N3whcCvxmgXxbVOdCjY0k3Zr+NbBLQKpP5rOdJfK7IgbtABSQ+WzneEDiWFtG0q3pxwR0RMh8tnMV4BIhuSeSbk03hbQ0BWgnQJakW9M3YJ0TcG/ms507W6CrOT3vCmhUAS4U0IkYtANwHNO4DNNIwDQo5eWy8L8xBNPwCMzrG0xjltPTiVSSbk3fhml0xTQOC7xWhV0XYBppmc90iRYnYH3BZ/p34ftYBtOYnvlMl/JOzzGqMI33hF4/vQ1wAtoB+Is+QjrucgDkwv//TLrtc10QxUKSbvt8O9AVsKq3gooERIsTcNvn61BRvT+EpWugihBp7GMNcFRAR+p7PiLQDsBfSIT19ibd9vluAR0RMp/p0hRoJiB1AJfVNYhUCpyAbmgnQISk2z5fC/RA3gkYkPlMl8HCmppTUPDwIZFbVS/zmS6VBXQiAu0AAJlTU8/BNGpFYPj/OqGw2fSk2z53zbHGSCfpts+3YxrdMI1Dlm4HTE2NFidgNabRE9PIFL6PkzKnpup+AXYhtw2g8wAK0A6AQuoN4RoHIHNqqgcYIiT3tpCOpogkjU+zJxIQLU7A+LQM4Fph2SrAI8KamlPzEZAnoKMdgAK0A6CQeEP8CqwS0JGiO1BVQOfLgsVIYzPaCZAlaXzau8BzwrK3ZE5NbSGsqSmEpPFpvwOfC0i1F9CICHRRC4WEA7AiaXxavoCOFFLJf2Hx9J85NbUaMAKV9PUb6kjdESA9aXzaYidtKw1J49O2Z05N7YbqIniOBUMcdwJSk8anfW+Bvtu4E+iETG4MgAd4MXNqavuk8Wn6iKz1fIx6uCkNrTOnpnqSxqdFfVJz1EcACkLlpW39Cy56+s+cmloWuEpAKh9w9dG/zKmpbTKnpi5BtcJ9COXd9wCGAROBRZlTUz/MnJoatmVcdSRAjqTxaQFgEJAtKNsOGCmopzk1GQIaiUATAZ2wJ+odAEwaY5IkUGZS4o0pg0k/TBIE5vRx0vg0d7U0PoHMKakNMfkEkysx8ZxmHj0w2ZY5JfVuJ+0tDUnj07YXlA0+ZGnZ4ClR4QTswuRW4fv3ZOaUVF0bwGpMvsDEL/B66TwAtAMAMuH/HGCTgI4Ug4R0XBv+z5ySWhl1LKhcEf/EB/wzc0rqE9ZZZS1JE2yKBESDEzAh7XVgtqBkReB2QT1NISRNSMsFvhCQ0g4A2gEAmYSQ9UkT0iSyU0tN5pTUONQeZ2n5HZnym+JkTkmNQZ24qFmCP79HOwGnJWqcAGAU8K2g3oTMKamVBPU0hSOx3aodALQDADJvBNfs/6PmkyCgMy9pQlqOgI4VDKZ0eRvaCTg9FwArIt0JSJqQ9jvqvSTlvJdFJRlqrEViu7Ve5pTUigI6YU1UOwCZU1IrAPUEpNyz/w8XC+lMF9IRJXNKqgHcIyClnYDTUwvlBFS3SN8VJE1IWwc8ICh5a+aU1LMF9TT/SwZqJ780GKjkzagmqh0A1NOyUUqNEKpOtVvoJqCxD0gX0LGCK4GGQlqR4ARY2TugFmo7IKKdAOBfwEohrUTgb0JamkJImpD2C6o1eWmJ+m2A6HYATC4UyCbdnjQh7Vf7jf9fMienJmLSTmBOc5ImpJXWw7YGk3uFs7fvyZwc1k7ADky6Wng6oBYmaZmTI9cJSJqQZmJyj+A9G5s5ObWK3fOIKkwy9EmA0hPdDoCMB+im8H8nIFZAZ7mAhjiZk1O7Yk3YLrydgIlpO7AjEhDJTsDEtNXA+0Jy8cBoIS1N4UjkXbXLnJxa2ghwWBO1DkDBCy+xmLgpAVAi/J+Lu5yaE7nXQu17MienPm6hvqVoJ0CE+yn93vJxbsqcnKorrVqHxHdUOaCBgE7YErUOAOqFL+oZ8tOxUUBDCgkHYG3SxDTJKmkiZE5ObQpcYvEw92on4LREtBOQNDFtMzBHSO5cdO95y0iamPYNqv9KaYnqbYBCPdTMyalnA60KriaoIiqRhsQeXS7wtYBOqcmcnFoBkGhK8pmAhhXcaNM492ZOTiVpYtr/2TSeKEkT03YUbJWswJreAcedgNSkiWn7LdB3mgeB/sj0SRkLLBDQ0RTOduCiUmrckzk59UoJY1xGENiNKlC3MWliWqH1LgzT/CvilTk51Qs8iqpoFc3RgaKyJWlimlRTkVKROTn1amChgFTnpIlpUhnRImROTo0FfgLOsnHYJ8LVCQDInJzaEOucAIBvgIh0AjInp05DrrZ/StLEtN1CWpoTyJyc+hKqmJPmzLwL3Jw08b9Lu/+5yGdOSm2OySZM7sSkjEUZxZF2bSvq3bccVSe+tPPJxmSd/cafAZMrMDnL5tf23sxJYb4doE4HHLTo/qjTAZMicDvA5B+YBITu0xjb7Y8WTLa5YA0Il+tKTLZnTkrte+ItLAOQOSm1IqquutT56v9n77zD5KrKP/5J6JKdCqiAokgRBEFENMjcCaBItQF2QEggJCSk7aZtSdlkN2VTSEJCCS0B7KJgQ3/Azr2LNEGaEJqgVMGdshs64f7+OBNT2J3s7rznlpnzeZ55EEy+5713yvne95zzvtXCP/wOYDMkCgDdOWRi+zsCOtKc69O44TYBE9sfQ+0L0dXQSS0HVJgJGDKx/XngMiG5c9YvHrajkJZhS4L0+xsGksDP1i8e9r8qqhszACuBj/oSUrgJRAZg/eJhH0FmN2vg1v+L13aijyEYE1CaijQBQAuwXkAnBpwgoGP4IIH4/Q0Z2wNr1i8etjPA4PWLh50IfNffmEJLUD6ARwvpBM4AAGchsyGrHIwJKE3FmYAhE9tfRT0YSXCGkI5hM4ZMbH8NeM3vOELIpymWUx+MzNGxauQNZDuJlcOBAhoFgnWkcSPf9zuAItPWLx421+8gBooxAQPiOiGdr69fPEyiQJfhgwTlISxsHAcw2IUj/N+fEMrXY0MmtrsDuPHiuHCgwPXYQya2b/A++t7pXjxsTxc+F4D3euNrenfITYALx7nwH033Z18X2rsrxAQU79fDAvcl7so16TJshgv/CMDvQhhfh3cvHjZoMC5H+B1JSF/B2YDicqDA9bR7Hve2cDk5AO/z1q/p3YvCawJqJrY/hjoxovN0wB3diyrDBODyU6H7YpYBdGBOAgz0VYPL/oOB+EDuuyFQqSeJJYBHBDSkOcXvAHoh3CZg0v8qBupaDvgUVIwJ+KmQzje7F5nSwBoIzoNY+EiYYj8Dp93vAAC6Fw3bHRkTF6hiJd2Lhu0IfMXvOEoQdhPwON6YgL016XtCzaT2Z4G7BaSSwFABHcOW/A143e8gwooxAAPj+ZpJ7X/zO4giEk//bwJBq+hmAUMEdHRmNowJKM2ngPawmwDksgBpIR1DkZpJ7W+hatgYBoAxAANDouSuFBIG4MmaSe2ugI4kUun/04GlQlo9YUxAaSrBBPwceF9AxxLQMHyQIP0ehwpjAPrPc6h+CUFBwgAEKv1fRGLX9Is1k9qfqpnUPgFjAnrFmIDS1ExqfxnICEgdbfYBaOEXwP/5HUQYMTX/+/d6HZdv1kxq/+8A77c8MicAAmUAutuGDcHlMwLXdcdGzZpJ7RNwWarxszG9u21YkIxhv6iZ1P44ensHfAqX9u62cJoAXH4icA92xeXz3gdf2dRMat+Ay3dxeVbj97siXyYD0HfWASfX1LY/5HcgW1GJGYAjkfls3rH5v9TUas8E1IfaBNR6lAkIpwn4FfCugE5aQMOwFTW17VngawRkc3ZYMAagNC6q2t8U4LM1te22z/FsQXfbsO1RFdjKJWgG4CghnTu2/g/GBJTGmICeKU4wdwlImX0AmqipbX+qprb9WFRp+4eA93wOKfBIrUedjYw7Dgouqv/8QzW17V1+B1OCfQGJEqNBMwBfFND4V01t+7M9/R81te0TutuGAYwXGKcn6rvbhlFT296gSV8rNbXtj3e3DTsWZaA+rGGIjSZgWE1t+wsa9HXxd8qfwKXMraEXamrbfw78vLtt2E7AZ4D9qLyH3XnAPuWKDOpamHYFgtmlprb9LQEdQz/obht2GnBzmTIv1dS27yURjxTdbcOeB8p9Qry2pra9ZBvh7rZhS9BnAgDmhtUEAHS3DTsIfSYA4BkgNCagu23YOcC1AlIfrqltf1VAx1CldLcNexA4rEyZoZXmiqqN/QU0AvX03902bE/Kn/yhh/T/1pjlgNKY5YAP8KCQzmeEdAyGspA7BWDwHpeEwHsXKAOAy2FCn8ltGgAomgC9pwPquxeG3ASo0wGvaLo/6nTAwhCYAJfHcHlH4JoP8T54Q0Uh9P0zGYBwUyOg8ayAhiSfFND4Z01de58rG9bUeZAJCLMJqGt/HNU+9BVNQ6hMQMBNQE1d+7vI9AAxGQBDIDAGINxEBDSCtslRwgD0u2iLRyagWaO+VjwyAXcE3QQgswxgMgCGQGAMQLiRyAB0C2hIImEAnhnIX/LABDRUgAk4Fn0mYD+UCdhTk74EfxfQMBkAQyAwBiDcSGQA1gtoSCJhAF4a6F80JqA0NXXt69BvAq7RpC2BRAYg1r1wmGnDbvAdYwDCTSVmAD4hoPFyOX/ZmIDSeGACTuheOOx8Tdrl8hAy2551Ha00GPqMOQUQZlwiAu9dYAxA94JhEWRONpRlAKBoAvSeDmjoXhByE6D3dEBb94Jhu3l6UX2gpq69G5enBa5vD++jN1QMQt+zwXLfWIP3uDUC711gDAC4ewt9Hge8BLA5NZPbJ4C7VMfsVnw1dC9Ih9cETG5fB+6x4L6i4d5EwB3q7RX1FfdpgeszGQBDGch8z8wSQLiR2AMQIAMgcj3vAmLdGmsmZ/QvB4TaBGR0LgccoUFTgtcFNIwBMPiOMQDhptL2AEhcz39qJmdEU1LGBJRmMxMgvaH0cGE9Kd4Q0DBLAAbfMQYgpHQvSO+KzPsXpFMAEhkAkfT/1nhkAmZr1NfN94AhwpqdwnpSSBgAkwEw+I4xAOFF4mn5jZrJmfcFdKSQuKayNwD2hgcmoDGMJqB7QXomMEOD9AMaNCWQMABRAQ2DoSzMKYCwUmEnAACpa9KSAdhIzeSM7tMBjd3zw2MCuuenZ+IyQ9O9CKYBcHlD4NqkWrEbqhGh75jJAISXSlv/h4BnADZSM8WDTEAITED3fG1P/gB3A/dp0i4XiQzAdgIaBkNZGAMQXnYR0HhLQEOSDwlovC2gsU2q3QRonvzfAs6tmZLZoEm/XCQMgMkAGHzHGIDwInEUaVcBDUneE9CQ3ojWK9VqAjRP/gANNVMy6zTql4vJABgqAmMAwotEFz/PJss+8q6AhsQyQt8HqzIT4MHkv7RmSmaRRn0JjAEwVATGAIQXifV7TyfLPvCOgIbn11QtJsCjyX+CRn0pzBKAoSIwpwDCikuXwPu2c/e8dHB+iFzeFbgmX0xNzRQPTgfMS8/y8po2p3ue1t3+4IZm8geX9wSuN0jHbw1hQ+h7ZzIAIaVmauYtQpgy3wYSGQDfljVqpmrPBDT5YQK653nw5D81JJO/QqKIT0FAw2AoC2MAwk2lLQOEcglgi8ErzASYyb9H9hLQMAbA4DvGAISbSjMAEkf4fL+eSjEBZvLvFQkDkBfQMBjKwhiAcCNxEsD3CXMz/iOgEYjrCbsJMJN/SfYW0DAGwOA7xgCEm0o7CihRxS8w1xNWE2Am/21ilgAMFYE5BRBmXLrDumu+R1xeqajroWgC9J4OaOpulTMB3a0e7PYP9+QPLnsJ3AeTATAMHKHvo8kAhJtKWwJ4jfKrAX6ouzUdmCwAQM00DzIBAiagu9WDJ/9p4Z78u1vTOwNJAamgtjo2VBHGAISbitoEWDMt4yKzD+BwAQ1RPDIBMwf6l83k32f2FNL5p5COwTBgBktl9gze40KXwHsX9z7y3nHhZYFr+rz3kW+bmmmZCS4s1ZddZ0bXAExAV2t6pgszNMZVKZM/LuwlcD/ed40BMJSB1HfTZADCjUQGYD8BDUleFNAIpAEAiOjPBPTLBHR58OQfqZDJv4jEBsAXItMynnStNBhKYQxAuHlVQONAAQ1JHhfQCKwBgOCYADP5D4iPC2g8I6BhMJSNOQUQZlyeEHjvgmUAXB4VuKZPd7Wkg9bqeAsi07SfDpjR1dK7Cehq0b/bvwInf3A5WuDePO194IaKQuh7KtUIZmFXS3qDkFYQcIGXgAeBhyLTMxJP2jp4QkAj3tWS3j0yPfOagJYEjwhoDEZtBLxTQEsbkemZCV0taYDxmoaY0dWSJjI9M3Pz/1g0BjM0jQmwNDK98ib/rpb0dkBaQMoYAM10taRrgM8Ch6GWOSst2y2xFCVmAMYI6QSSrpb0TcCEyPTMv/yOZSteQLUm/VCZOgeijuAFgXWoo4DlfjaPIOAGALw3AWbyL4sjgJiAzpMCGoYe6GpJR4CZwFhMy+VtUmmuSBffAh7vakkHyuhEpmdc4CkBqcAsA0SmZ95B5gcy0PsANqc4YerdE9CSnmkm/7I5XkjnPiEdw2Z0taRPRP12TMBM/n3CGIC+swuwrKsl/W2/A9kKiWWAwBiAIhLLAKExAOCNCcBM/uUiYQCej0zPSJx0MWxGV0v6M8AvkGnVXDUYA9A/BgFrulrSh/gdyGZUogF4WEDjoK6WdLlLI57igQnQRcVP/l0t6Z2ALwtI3S2gYdiMrpZ0FLiJAPUBCQtypwCq57UrLlMGdrs1IHMS4NPeB14CF1vgmrbDZaj3wZdHZLr20wHSr4qf/AFwGYrLLgL36y7vg69wXH6Ey/4B+C6E7mUyAAPj1K656R38DqKIRAZg36656SCtmd0DvC6g830BDc+J1IcmE7C0GGs1ILX+bzIA8nzL7wDCijEAAyMGDPM7iCISBmB74FMCOiJE6jPvAh0CUmd0zU3vLKDjOSEwAdU0+YOMAXgHeEBAx1Cka246gczRzKrEGICB8yW/AwCI1Ge6gZcFpIK2D+B2AY0ocKqAji8E2ARU1eTfNTddA3xBQOqBSL0pASzM5zE7/geKOxh1ltzQfyptI+DnBDQkkTAAAD8U0vGFAJqAqpr8iwxDZpL5o4CGYUuC9DscNl4YjElJDZTP+B3AZkgYgGMFNCR5AMgL6JzcNTcdqI6H/SVAJqAaJ3+AEUI6NwvpGDYRpN/hMPFqpD7zojEAA+eACtsIOLRrbnoXAR0RIvWZ95HJAuwIfEdAx1cCYAKqcvLvmpveF5llpOcj9ZkHBXQMW2IyAAPjAVDHAH+Ly3t+H0cI4WsHXA4YyJ0Xx+UxgevZEVfknLMcLr8Ueq9CvQywkUi9b0cEq3LyB8BlDK7IcelbvA++sumakx6Ey8EBmAvC+PoVwOBIQ+ZBoKX/t99AcNznX1H188vlOAENSW4B3hTQOaZrTnofAR3fiTR4nglYWhyz6uiakx4CnCckZ9L/8nwcqPE7iBDy50hDZjVsOgUwB7MUMBACsf4Uach0A38TkAqUAYg0ZNYDfxCQGgT8QEAnEHhoAqp28i9yDuokSbl0A3cI6Bi2JBC/vyEjx2amdjBApCHzLvAV4EafggorQckAgMx6+ZFdc9IRAR1Jfiak8yMhnUDggQmo6sm/a056EKqjnAR/ijRk3hHSMmwiSL+/YeAeYGikYVMviv/VAYg0ZHKRhswPgTMw/ar7SpA+gLcJaGwHWAI6kvwemaqAB3fNSZ8moBMYNJqAqp78i5yAXG2M64R0DFsSpN/fIPMqMB34cqQhs8WG8UGu6/b4N7qa03FU/+tDgVBWU9sGBwDnlqmxARgSacy8JRBPWXQ1p3dGHZvbqUypJZHGzESBkMToak7/FPiugNSjwGGRxsz7AlqBoas5vQQYLyS3NNJY9ZM/Xc3pPwAnCUi9COwTacxsENAybEZXc/p+1BxVDrcB/ycQTtDYgDod9kCkMdNrrZ9ei1tEGjM51M2ReLIMHF3N6Y9TvgHYDjgI+Hv5EZVHpDHzVldz+q+Uf54/UPsAiqxFxgAcgloKWCOgFRgijZkJXc1pKN8EmMkf6GpOHwCcKCR3jZn85elqTg9G/faWy+WRxswvBHRCSdWWAo40Zv4NvCQgdZSAhhQSZu2zXc3ppICOJH8E/imkNaurOb2jkFZgKE7c5SwHmMl/E2NQG0fLxQWuFtAxfJBDAYm6JVXdnKlqDUARiTc/SGfnJTYCDiJgVQGLKftLheQ+AVwopBUoyjABZvIvUlxK+7GQ3G2RxsyzQlqGLZH43X0p0ph5XkAntBgDUD7HCGhIcR/qyFG5fE1AQ5qrkdkMCNDQ1ZyuyPPDxYn8PPpWRrkADDeT/xaciNzZ8tVCOoYPIvG7W9VP/2AMgMQH4JNdzemPCuiUTaQx8x7gCEid3tWcLnczoSiRxkwetRdAgt2BQG10lCTSmLkGdUb6ZqCnDY8uqr7CIZHGjElRb8npQjoucKeQluGDSGQA7hLQCDXVbQBc/oZMGeTgZAFcbhO4njhuANvouqwQLIU5qWt2enevL8ErIo2ZlyKNmW/gEsUlhcs4XMbjYuESjTRmTim1O7hqcdlf6PM1CJc/VPJnzC+6Zqc/hsvHBd6jqs8AVHUf5UhT5s2u2emHUD2ly+EYICg7SaXa6J4Nql50UIg0Zf7RNTt9OzInFWqAeuSOzwWSSFNmPdBRfBm85VDgtq7Z6eMjTZnX/A6mgpB44HoXuF9AJ9RUdwZAUWkbAR8COgV0Tuqand5NQEeaOYJao7pmpz8hqGcIP28L6200ASYTIIfE7+1DkaaMRJ+RUGMMgIwBOLxrdnqIgE7ZRJoyLvAXAakdgO8J6IgSacrcgVxtih2B67pmp7cT0jOEH4nvztYYEyCL2QAohDEAMh+E7YAvCuhIcYOQzllCOtI0CGpZwAxBPUO40bXsZUyAAF2z0xHUvSwXYwAwBoBIU+Zp4L8CUsHZCAh/QtV/LpejumanpeqhixFpytyN6hEgRX3X7HQQKyAaPCbSlHkcuEmTvDEB5TMUmXmr6k8AgDEACpe7K+kkQKQp8x4uPxHazRzMLIBLAy6u0DUOxuX6rlnpPTy/DkPwcDkfl5cFT5xs/joUl9u6ZhkTMCBcjhF4D16LNGWkKouGGmMAFBLpoFTXrPSuAjpSSJ2Z/1HXrLREWVRRIjMyDyKbrv0osDaI12rwlsiMTCdq/8sbmoZQmQBjAgaCRIMmk/4vYgyAQuIDsROqhWggiMzI3A88JiC1D5AW0NFBPSDZZ/0EYIqgniGkRGZkbOA0jAkIDF2z0ntSfvc/MAbgfxgDoLiXnium9Zeg9ZuX6noXyGWAyIzMk8A8Ydnmrlnpo4U1DSEkMiNzO8YEBIlTkWnSZNb/ixgDAERmZLqReVo+pWtWOkj39AZkjM13umalEwI6OmgFnhbU2x74SdesdFxQ0xBSjAkIFBIPWBtQPVMMGAOwORIV9PYgQO2BIzMyLwB3CEgNAcYJ6IgTmZF5CxgtLPtx4BphTUNIKZqAUzEmwDe6ZqV3AY4XkLovMiOzXkCnIjAGYCMuNwnt8g3WMoDLGqHrGts1M5gd9CIzMn8RPPWw8fWNrpnpgbTWNVQgkRmZO3A5FZc3tJ4OmGlMQI+4fAWXXQTus64jnqHEGIAiLjgudAp8lwNlAFz4tQuvC1xX3JV/0hbDhQku5IV/l8cVZqaXeXwphoASmZm5w4VTXXhDjwfgUBduKxgT8AFcOE3oHhsDsBnGABSJzsxsAG4RkDq0MDM49eWjMzPrgV8LyU0ozEzvIqQlSnRm5j9ArQbpsYWZ6eUadA0hJDozcwceLAcYE7CJwsz0IBDpTvqP6MzMUwI6FYMxAFsi5Q4DlQVAribAh4ERQlriRGdmrgJ+rkF6TGFm+tLiD5GhyjEmwHOORNXpKJffCGhUFMYAbMlfgNcFdIJmAG4DpHq/1xVmpncQ0tLBBcCzGnRHAyuNCTCAMQEeI/V7atL/W2EMwGZEZ2beBG4VkEoXZqZjAjoiRGdm3gekNrR9DDhbSGHf/BMAACAASURBVEuc6MxMAVXF7V0N8hcClxkTYABjAjzkmwIa/47OzNwvoFNRGAPwQSRc4o4Er5XuZUCnkNaUwszgttCNzszci6oSqIMLgCuMCTCAMQG6KcxMH45M97/fCmhUHMYAbI3L73B5V2C76TneB9870ZmZ13G5RGi78v64fMfzi+gPLm24/EnHVm1cRuByZWGGMQGGognw4IhgYUYVmgCXc4TuoUn/94AxAFsRnZXJAxkBqS8VZgSule5yoEtIa1qQJ8DorIyLWqp4TtMQw4FfF2aYioEGiM7yKBNQRSagMCO9A/BDAalOwBbQqTiMAegZKbcYqLXyorm5VEjuUOBMIS0tRGdlXgNOBvKahvgm8FBhRjowraAN/mFMgDgnAxLXekt0VmaDgE7FYQxAz/wGlTgql7MKMwLVGwBgCXI/UIsLM9JDhLS0EJ2VeRz4NrJdAzfnY0B7YUa6KYDvtcFjjAkQRWoZ1Rz/6wXzg9UD0VmZl1AdAsvlY8BxAjpiFJ+KrxCS2wuYKaSljeKP8vkah9gOmAXcXpiR3kvjOIYQYExA+RRmpHdDpvjPG8CfBXQqEmMAekfKNQZqM2CRNuSeiMcVZqQPEdLSRnRWZg36zUoatSTwdc3jGAKOMQFl831Aot7In6KzMm8K6FQkxgD0hlxzoG8XmoLVRCc6K/MiLtcKXd/2uKwqNAV3Q+BGorMys5BrjtTbK4nLbwtN6WWFpvROHl6eIWBEZ3l0OqCpAk2Ay4/N7n/9GAPQC9HZmSeAxwWkPkQwN8vNB94T0jqGgG14LMFw9JQL3pqxwD2FpvSnPRjLEFCisz3KBFSQCSg0pQ8BjhCQeg/4vYBOxWIMQC8UmtIfB6RSR4FbBojOzvwT+Img5MJCU/CPxEVnZ94DfgD81IPhDgMeLDSlF1fSD7ShfxgT0G+kfi+7kCkiVLEYA7AVhab0hwpN6VnAOmRcKMCXC03pXYW0JGlF5rQDqOM6LUJaWonOzmwAfgTc4MFwOwETgH8WmtLNhaZ01IMxDQHDmIB+8VUhnQSQKTSlf1ZoSu8jpFlRDHJdqd//8FNoSn8fWADsrUHeis7OOBp0y6LQlL4RteFGgveBL0VnZ+4T0tNKoSk9GLgWOMvDYbOoz9jy6OyMrskgtBSa0p8AvgOcDnwBGIQyqXcDvwJujM7OvOxbgGVSaEofC/wOtTSog0eA46OzM69p0tdKoSm9C+rJfXth6TdRm5/nme/dJowBAApN6c8DlwBf1jjMxOjszBKN+gOi0JTeE5XtkNqoeD9wVHR25n0hPa0UTcBVwI89HvoVYA5wZXR2RleNgtBQaEp/BbgYOIXSmck8cEF0duYXngSmAWMCeqfQlD4auFPjEC8AU6KzMzdqHCM0VLUBKDSmP4xKW5+LetLQyfhoc+YSzWMMiEJjegKwWFDyomhzZqWgnlYKjelBqE2RdT4M/xzqeOL10ebqqlZWaEx/CJV9uRg4uJ9/fSUwNtocDqO5NYVGj0xAc7hMQKEx/SXgLg+G+iswLtqc+ZsHYwWWqjQAhcb0jsB4oAG5J99tcWK0OSPRalicQmN6O+AB4LNCkq8DX4g2ZyROUXhGoTF9HqprosT54/6yDrga+Fm0OfNvH8b3jEJjeh/gImAEUM7G0WuAEcYE9EroTEChMR1FX+nurXFRS4DTo82ZVzwaM1BUnQEoNKa/DiwC9vN46H2C/MNeaEwfDXQglwl5FDgq2hyuIhyFxvQw1FpzwqcQXNTTyU+AX0SbM6/6FIc4hcZ0GhgHfB1VPVECYwJKE0YT8BLwUQ+H7EYtxy2NNlfXclzVGIBCo3UwsBS5Hab94dZos32iD+P2i0KjtRp1Tl6Kq6PNtqSeJxQarf1RP8oH+BzKBuB21JHFX0ebba+ejEQoNFqDgcOB41GnLqQyTFtTNAF2SE2A5ZEJsENhAgqN1kxghg9DPwNMjDbbN/swti9UvAEoNFpxVJ32UcjvLO0L7wOfizbbD/swdr8oNFpJ4AkgKSh7drTZXiuo5wnFz80vUJNXEHgH+CPKDNwSbbZf9zmeHik0Wgei7tlxwLF4l0kxJqA0oTEBhUZrCPA08GGfQvgLMCHabP/Dp/E9o2INQKHB2g4YCcxGdkLrL4uic+xaH8fvF4UGawRwpaDk68CR0Tn2OkFNTyg0WIOB6ainET/MY2+8h6pS+SDw9+I/H4zOsXNeB1JosPZm04R/PKpBlF8oEzAnpCagwSMTMCcEJqDB+i6qTofUUlF/eQ+1H2hGdI6d9SkG7VSkASg0WMej0v1+NqlxgSnROfZCH2PoN4UGaxDqGM5QQVm1H2COHar9ABspNFhDUT9Gn/Q7lm3wHFuagr9H59jPlyNYaLB2QK3H7rXVa2/g8/i/TLI1xgSUJkwm4CTgZ3i3UbsnskATcFl0jl1xp3QqygAUGqx9URv8vulzKC8Do6Jz7N/6HMeAKDRYh6HO80u676uic+wRgnqeUmiwIsAqVBnhMNFdfL3Rh9dbqGzZxgl+L2AP9B+RlcaYgNKEyQQcCqxFldX2k0eB8dE59m0+xyFKRRiAQoM1BKhHlVz1swPb28ASYG50jr3exzjKptBgLUEdlZTkrOgc+3phTU8pNFhnAZfi71OJYdsYE1CaMJmAwagjo3NQJcf95DdAbXSO/YzPcYgQagNQTFefjapp7+WxkZ64CfXB+KfPcYhQaLBqUGfT9xSUDe1+gM0pNFj7oJaY/M40GUoTdhMwDNXNrupNAEChwYqi0vFj8adWx0Y2Pui1ROfY3T7GUTahNQCFButLwDJUvXA/eQSVGrrd5zjEKTRY3wTxftqPAEOjc4K5i70/FBqsk1GfwU/5HYuhV4wJKE2oTABAocE6AFW59BSfQ3kFmAZcF51jh3IiDZ0BKDRYewHzgB/i79rkf1Fu9IpK3ByykUKDtQzluCW5FTgtOsd+V1jXcwoN1s7AFGAqsLPP4Rh6xpiA0oTOBAAUGqwTUU/in/Y5lPuAcdE5thcljEUJjQEo1Fs7A7WoH1o/W+u+h1oDnhmdG67CLAOhUG/tiKpM93lh6RuAs6Jzw+mct6ZQb+2LWhY4ze9YDD2iTMDckJqAeo9MwNyQmYB6a3tUWemZQMzHUFzgRmBKdK79oo9x9ItQGIBCvXUGsBD4hM+h/AmYGJ1rh6rGfbkU6q1PoXoFRISll0bn2hOENX2lUG8djao9EZQCQoZNGBNQmlCaAIBCvZUEmoEL8K92AKh9TvOAtuhc+y0f4+gTgTYAhXrrMFSb3rTPoTyJmvh/73McvlGot84Efq5Belp0rj1Pg66vFOqtNMoIWH7HYtgCYwJKE1oTAFCotw5FZeKO8zmUfwG10bn2L32OoySBNACFems31JGP8yndG1x7KKgf8eXRueFfry6XQr11KTBag/Tw6Fz7ag26vlOot76C+gxJFlYylIcxAaUJtQkAKNRb3wLagH19DiUDjIvOtR/yOY4eCZQBKNRbO6DWc2bg73rO+8BVQH2YvwTSFOqtnVC9uj8nLL0B+HZ0buU24SjUW8egzNPpwI4+hxMGXkAVI9KFMQGlqQQTsBOqNkw9MMTHUN4HVgMNQbufgTEAhXrrJNTRDr93dNoox/agz3EEkkK9tR9qP4B0IZw3gROic+0OYd1AUai39kB1XBwJ7ONzOEHjDeCXwOroXNsp1FszUJu7dGFMQGlCbwIACvXWR1C1Ys7B35NjBVRjuhVBySj7bgAK060DUEc5TvY1ELVmUxdtsX/hcxyBpzDd+h6qX700ecCKttiPaNAOFIXp1mDUZ/5C4AT8LWziNw+gnpBujLbYhc3/j8J0j0xAS0hNwHSPTEBLuE0AQGG6dSRqT9nRPofyBDAh2mL/0ec4/DMAhemBqeq0addmS/B3bQaFwnTrMtRTrDQvAcdEW+xnNWgHksJ0Kw58AzgD+CrVsUTwFHAzcEO0xf57qT9oTEBpjAnoH4Xp1g+A+ehdYuoLfwAmRlvsJ/wKwHMDUHzyGQ7Mxd+6zi7qLPrUaEt4zm0GhcJ0a2fgbvQ06XgJOLEaMgFbUzTGpwFnojIDlVJcaAOqnsQtwM39/dEzJqA0xgT0j8J060OoAl51wC4+hvIusByYvXX2yws8NQCF6ZaFSsEc7tmgPXMvMC7aYt/tcxyhprh8cxeQ0CCfB06LtlT2noBSFE3WUGBY8fVF/G121V+eQX0+/gz8Idpid5YjZkxAaYwJ6D+F6dbHgQXAd30O5TWgAVjt5efPEwNQmG7tg7rJ39E+WGleRlUSXBttqYwKdH5TmG4dDfwFPT86bwLfi7ZU7umA/lA0BF9CmYGhwGdQLXuDwHpUSdS7UZP+3TomCmMCSmNMwMAoTLeOQT2cHuFzKA+iHk5tLwbTbgDy061a1DloP9Msb6NOGLTEWsLdpjeI5Kdbp6DaZG6vQX4DcEGspTLrBJRLXi0ZHAQcjDIEBwP7Ax9BvmT2BtRm2ac3ez2DWs9/MtbiTU+MvEcmIBZSE5D3yATEKswE5NXy9Lmo5ekP+xzOjcD5sRb7DZ2DaDMA+WnW9sBKVDEfP/k1UBtrrZ5NZX6Qn2adg/rh1HXMZlqstfIqBuokP80agjICHy7+8yNAErXpdntUydTtNvvfg4AuILfZK1/8ZxZ4IdYajONL+WkemYDWkJqAaR6ZgNbKMgEA+WlWBJWOH4e/G3LvBU7VeY+1GID8NGswarOPn0f7HgbGx1rtO3yMoarIT7PqUEs9ulgKTIy1muUbgzEB28KYgPLIT7P2AxYBX/cxjGeAdKxVz0Z1XWV2v4t/k/9/gVHAEWby95ZYq70QtdSii/HA2vw0q5rPzBuKxFrtWeg1AOcCq4sPNKEj1mq3A6egCizp4FDgtvw0y8/TXNqItdpPx1rtb6CO5v7DpzA+BTTqEhfPAOSnWYOAR1FrkV7yHrACmBVrrfw2vUGl+P6vAX6kcZhbgdNjrfbrGscwhIT8NKsJVWFNFyYTUJqKzgQA5KdZ26GKds1Gz6mnUrwD7KsjC6DD2Z6M95P/n4BDY632BDP5+0sxPX8uoLPK1deAu/LTLL/LRhsCQKzVno3qH6ILkwkoTUVnAgBirfaGWKt9KWqD7QrUA6dX7IjqkSOOjg/0ARo0e+MJ4JRYq31SrNVe5+G4hhLEWu33UFXtdNZZOBT4W36apTPTYAgJxgSUxpgAGWKtdjbWao9FFUD7i4dD76dDVP7D7LIbLmh+FXCZhMuhsVb7D+LXYCibWKv9Bi6n4vK4xs/BrriszU+1VuenWn4eMzUEgFirPRuXGRo/b+fisjo/NcQmwOUUXN7QdH8OxeW2/NTKNgEAsVb7sVirfQIuX8flaQ/mvKSO69DxQda5PvI+cAWwf2yevTg2LxhHkgw9E5tnd6LS9c9rHmo4cG9+qlkSqHZi8zzKBITVBMzzKBNQBSYAIDbPvgVVf6MOdYRWF1rmVR0f4pKNPcogAxwRm2ePjM2r3M0mlUZsnv08cAyge4nmEOBv+anWWZrHMQQcYwJKY0yALLF59juxeXYban/AatSDqjRa5lX5UwBTrSTwCnJV4Z4HJsbm2b8U0jP4QPFz8XtUPXvdXA2Mic2z3/RgLENAyU/16HTAvJCeDpjq0emAKntgy0+1PofaKCjZdvhrsXn2nwX1AA0ZgGLaV3JzRAG4SVDP4APFz8XxqBMbujkPtSRwkAdjGQKKyQSUxmQC9BCbZ/8dZX6keA24XVDvf+j64LYJah2COn9Z1eSnWjvkp1rbh/XHBiA2z34dVVXreg+GOwS4Lz/VGh3me2YoD2MCSmNMgDz5qdZhyJbAXxqbZ2s5dqivF8AU6ybgm0JyWWD/2Hw7K6QXCvJTrCSqg+IPgC+zqc7+C6j041Wx+fa/fApvwOSnWINQJnGiR0PeD4yKzbfv82g8Q8DIT/FoOWB+SJcDpni0HDC/8pcD8lOsdiAtJPcscHBsvv2WkN4W6DQA+wKPIde/fEVsvj1WSCvQ5KdYu6LaFtcCO5f4o+8Ds2Lz7dmeBCZMfoo1GZjv0XAbT5BMj823cx6NaQgQ+SlWI6qSmy6MCShNxZuA/BTrTODngpJnxObbvxLU2wKt7YDzU6xW1EQmwXvA4bH5tl81mbVTfDL+ITCP/vV5vxoYGZuvJ02kk/wU6xzUzlkdrYR74jXUkZ01sfmmqVC1YUxAafJTrDTwB4wJ6Df5KdYuwOPAPkKSd8Tm28cJafWI7nWruagTARJsDywR0goc+SnWUcBfgbX0b/IHtentOvGgPCA2374OtVSkte/1ZuwOXAvY+SnWIR6NaQgIsfl2M9CkcQi1J2BKSPcEzLczqHLuuvpsqD0BUypyT0AdcpP/BlTzM61ozQAA5KdYP0a5Yim+EZtv3yyo5yv5KdaeQCtwFpvW+AdKfWy+3VJ+VN6Tn2IdjWoh7WWjjfeAS4CZsfn2eg/HNfiMyQSUppgJ+D2wq6YhKioTkJ9ifQxV60Qqc3JZbL49SkirV7xwqdcBkpuvFuWnWDsK6vlCfoq1c36KNR3Vz+Bsyp/8Aebkp1hSGy89JTbf/iswFHjIw2G3ByYB6/JTrO8Ul2AMVYDJBJSmmAk4BZMJ6CsLkJv882hsAbw52jMAAPnJ1lBUeluKKbEF9gJBPU/JT7ZOBxYCn9Qgvx44OrbAljyH6hn5ydbOwFJgpA/DP4LKxvw8tsDe4MP4Bo/JT/YoE7AgpJmAyR5lAhaENxOQn2wdAziCkhNiC+ylgnq94okBAMhPtm5AHWeToBvYP7bA/o+QnifkJ1uHoSa3YZqHeg44KuRfqu+hdu3X+DD8U6jTCWtiC0y/iUrHmIDSGBPQO/nJ1mBUhvsIIcl1wKGxBd5s6PYyPTUFuY1eNUBo1rrzk63d85Oty4AH0D/5A3wC+FV+cniXSmIL7J+ivlS6ekuUYmNN72fyk62x+cmm02AlE1vg0XLA5JAuByzwaDlgciiXA76P3OQP6unfs9Ncnn0gYwvsF1DH26T4cX6y9XlBPXHyk60d8pOtCagnypF4a7hSwEoPxxMntsB+GrUvwK/r+BiwDHg2P9makp9s+ZGNMHiAMQGlMSagV84W1Pp9bIHtRan0/+HZEgBA8UlqHfBxIck7YwvsY4S0RMlPtk4GFgMH+hzK+NgC+xKfYyib/GTrTNRTecTHMHLAcuCS2ILqqkpZLZjlgNKY5YBN5CdbuwEvI1PD5F3gkNgC+0kBrT7jqQEAyE+2vgP8TFDyB7EF9k8E9coiP9n6NKpewYl+x1JkA3BKbIF9q9+BlEt+svUp1GfH78zPelS1r7VAJrbAFBSqJPKTrQagWeMQxgSUJhQmID/ZOg+4SkhuUWyBXSuk1Wc8NwAA+TrLRqWoJXge+HRsoe1VIZkeyddZMVTTkTF4V9Wur7wOfCW20L7b70DKJV9n7YjqIxCUstD/QjU3WhtbaD/hdzAGGfJ1HpmAhSE1AXUemYCFwTUB+TprJHCZgNSrwAGxhXZBQKtf+GUAPgf8Dbk18VmxhfZMIa1+ka+ztkN1fmoGdvMjhj6SB4bFFtpenrPXRr7O+iZwKbCn37Fsxr2orMBPYwvt//odjKE8jAkoTbWbgHyddQbwCwGpC2IL7SsFdPqNLwYAIF9nXQmMEJJ7E5UF+LeQXp/I11nHoo71fdbLccvgVSAVW+jtOpMu8nVWDWq9diywnc/hbM67wB+BNcDvYgvtt32OxzBAjAkoTTWbgHydNQy4o0yZvwNH+vX++2kA9kDtjpfa1PWz2EL7e0JaJcnXWfui0tDf8mI8YZ4HjvHaLOkkX2cdBqxCnRgIGjngV8CtwB2xhXanz/EY+okxAaWpVhOQr7N2QbXr/XAZMunYQtsWCqnf+GYAAPJ1Vi2qIp4UqdhCu0NQbwvyddYQYDqqj71Um2M/eAp1r0JVSKkU+TprEDAcddQ06XM4veECDwO3F192bKHd5W9Ihr5gTEBpqtgElDOH/Ty20P6uZDz9xW8DsCPwKKrwigQPAF+Q/hIVJ5ezUWViPyqp7SMPo/YE5PwORJJ8nZVEVfE7D5n+CjrZgNoLs9EQ3BlbaL/pb0iG3jAmoDTVaALyddauqCxAf+sXPA0M9XuvkK8GACBfa52K6gInxYhYmy11NIN8rTUU1THuC1KaAeIe4CuxtsrrhJevtY5GLQuEZX8GwDvAXah1xb+jGkU9E2vzrjKYoTT5Wo9MQFtITUCtRyagLUAmoNb6LGrPT183JP8XGBprs5/WF1Xf8N0AAORrrVuBE4TkXgX2j7WVl1rN11p7o54kpfoXDJRO4EbgIvRUErwdOCXWZr+lQdtX8rXWdsDFwCz86SkgwXvAP1EFtJ7Y/BWkH8FqwpiA0lSpCfg4ygQcvI0/ug44J9Zm36s/qm0TFANwEColLXV+vi3WZtcNMJZdgDpU7wKp9o4D4T3UMbdZsTY7l6+1LkQ90ergduAblZgJAMjXWnuiNm1+j+AvC/SHHJsMwdPFf+/e7LV+q3/vNtkEGYwJKE2VmoAhwJmo35nj2fJk0iPAXOAXQXpPA2EAAPK11iWopzUJ3gEOibXZT/Uzhu+gNnRIlSoeKLcCE2Jt9uOb/8d8rdWEeprVwT3ASbG2ytoTsDlFozkN1cAjaMWavOItNpmDHOqH6b6Nr1ibqWrYV/K1Vj0wR+MQxgSUJnAmYCP5Wmt34COodH9nrM1+x+eQeiRIBiCO2p0utYP7llib/fU+jn0E6jy/VHXCgfIUMDHWZv+utz+Qr7WWo6oN6uBh4IRYW+WcDuiJfK21LyrD82MgtB0TNXA7cF6szf6X34GEBWMCSlPNJiAMBMYAAORrrdGotLcUX4u12X8uMd6HUWmZc/G2U9/WdKHSicu25RTztdYg1J4AXTUPnkJtDKyYOgG9ka+19kIt95yPv8s9QaIbGB1rs6/3O5CwYExAaYwJCC7BMgCTrO2AB4FDhCQfAw6LLdpy3TM/ydoRGAc04G93ufdRX+7psUX2q339S/lJ1g7A75DbOLk1zwNfiS2qjIqB2yI/ydodmIDaaOnn5yEovAt8KbbIfsDvQMJCfpJHJmBRSE3AJI9MwCJjAvpDoAwAQH6SdTzwf4KS42KL7GWb6X8dWATsJzjGQOhAxTagH9n8JGtX4Dbgi6JRbeJV4ITYosroHdAX8pOsGKqs8DiCW0zIKx4FjowtMmWM+4oxAaUxJiB4BM4AAOQnWTcB3xSSy6EKDX0E1ab3q0K6A+XfwOTYIrvslsj5SVYScICDyo6qlyGAk2KLwt9FsD8UzdWFwHhgb5/D8ZNJsUX2Yr+DCBPGBJTGmIBgEUgDkJtk7YtK30uV230U+DT+7vx+A1gALIgvkqv2lptkfQy4E/iYlOZWvA6cHl9k36pJP7DkJlmDUcd5zgK+jb4fraDym/giO4z9Lnwl55EJiIfUBOQ8MgFxYwK2SSANAEBukjUPtVO7EvgpMDm+yH5eh3huknUQKhOgK229AZgUX2Rfokk/8OQmWUNQJuBs4Fj83TTqFc/HF9l+H4kNJcYElMaYgGAQZANQAzyJSt2HlfuBcfFF9p26B8pNso5CHePS+ZR6FTA6viiYZ1q9IjfJ2hv4IcoMbKvyV9hJxBdVbm0InRgTUBpjAvwnsAYAIDfR+jHqQx42/oPqGnhtfLF3X87cROsE1OmAHTQO4wCnxxebLxVAbqL1edQSwfeBPXwOR5o3gEh8sb3B70DCSm6iRybAw98ZSXITPTIB5veqR4JuAAYB9wJH+h1LH3kH1ThoTnyxP21ecxOt7wE3oDdF/Rzw9fhi+xGNY4SK3ERre+BEVGbgq1TGKYK/xhfbX/Y7iLBjTEBpjAnwj0AbAIDcROto1Ca3oHMLMDG+2P8OT0UTsAa9mYD1wFnxxfZvNI4RSorG9TDgONQmwhThbEa0PL7YlirPXdXkJlrTUUXHdBF2E2ABf8CYAE8JvAEAyE20bsD/rny98RgwIb6494qDflBcDvg1evcEuEBDfLHdonGM0FPMDnyBTYbgaOROuOjiHeBIk+WRw5iA0hgT4D1hMQB7ozqeBalcaw6YAayKLw5mh7XcROso1BdKdzr6RuCcoN6HoJGbaO2MMgHHo0zBkQSvOdH0+GK71e8gKg1jAkpjTIC3hMIAAOQmau2E1x82AJcDTfHFdqffwWyL3ETrIFR3QV11AjZydXyxPVzzGBVJbqJVgzIEBwMHbvb6qE8h2cBxZvOfHowJKI0xAd4RHgMwwdoFWIe/rXpvB8bHl4QrLZqbYH0MZQJ0VQzcyIz4Enu25jGqhtwEq4YtDcGBwAHFl45s2HtAK9AcX2K/q0HfUCQ3wSMTsCSkJmCCRyZgSXWbgNAYAIDcBOs7QNkldAfAP4Ha+BL7Jh/GFiE3wUqidtrq6h0AqrnRvvElpp2sTnITrEGoEsUbTcEeqE2GkR7+ufF/19D7ptCngfuARfEl9v1agzf8D2MCSmNMgH5CZQAAchMsG7Wr2gvWo76gS+JLwt8UJTfB2hW1MVBXF0FQT49NGvUNAyQ3wdqZLc3BzsC6+BJT6McvjAkojTEBegmjAfgc8Df0nnN3UcfopsWX2C9rHMdzchOsHVDX9j1NQ7wQX2Lr3m9gMFQMxgSUxpgAfYTOAADkJlhXAiM0yd8NjIsvse/VpO87xRTyMmCMpiG2jy8xG8gMhr5iTEBpjAnQQ1gbmtQD0pX2XkSVdD26kid/gPgS240vsceijjHqYEdNugZDRRJfYregftd0cS6wOjfBCuVvfnyJbQMno7qT6uBQ4LbcBGt3TfqBJJQZAIDceKsWWCgg9RawCGiNL7V1fbgCS268dSFwKbJmcEg13kuDoVxy461pgM7CWioTsDSkmYDxHmUCllZHJiDMBmBHoANVYW2g/BKoiy+1nxMJKqTkxlvLgLFCcvfGl9o6TxoYDBWNMQGlMSZAjlCmgwDiS+13g3qUeAAAHIpJREFUgFNRR/T6y0PAsPhS+0wz+VsxVCc7KdYKahkMVUd8qd2K6iaqC7UcMD6kywFLPVoOGF/5ywGh/ABsJL7UfhX1QeirU/svcCFwRHypndEWWLiYCewmpPUW8FMhLYOhajEmoDTGBMgQ2iWAzcmNt6KoFPYEINHDH3kK+AmwJL7UznsZW5DJjbcOAh5Grg79nPhSu1FIy2CoesxyQGnMckB5VIQB2EhuvDUE+Bqq+U0c2A74fXyp/ZCvgQWU3HjrT6j7JcGLwIFm85/BIIsxAaUxJmDgVJQBMPSd3LjUKcDvBCXPil/iXC+oZzAYiuTGpbwxAZc44TQB41LemIBLnIoyAaFc/zGUR25cagdgsaDk3cANgnoGg2Ez4pc43uwJGJcK5ZwQv8TxZk/AuFRF7QkI5ZttKJuLUR3lJHCBcfFLHJNKMhg0YkxAaYwJ6D9mCaDKyI1L7QE8CUSFJNfEL3HOEdIyGAzbwCwHlMYsB/SdUDo9Q1nMQW7yXw9ME9IyGAx9oJgJ0Pm9M5mA0lRMJiCUb7BhYOTGpQ4HhgtKtsYvcV4S1DMYDH0gfokzD2MCesWYgL4RyjfXMGAuQe49fxbZjYQGg6EfGBNQGmMCto3ZA1Al5C5OnQn8XFDyjPgy51eCegaDYQDkLk5NBVo1DqH2BCwL6Z6Aiz3aE7AsfHsCjAGoAnIXp3YG1gH7CEm2x5c5xwppGQyGMjEmoDTGBPRMKFM7hn5Th9zk/z4wXkjLYDAIEF/m0XLAxSFdDljm0XLAxeFaDjAZgAond3FqL+AJ5Jzv5fFlzoVCWtrIXZz6OHBQ8TUYuA94IL7MMaWKDT2Suzi1PXAIqsV4EvW9WQc8GV/mbPAztr5iMgGlMZmALTEGoMLJXZy6HvihkFwB2D/IH+7cxanPAgvoucfB+8BfgeuAn8eXOV1exmYIHsVJ/0Tgx6gnxF16+GOPA5PjyxzJ0tnaMCagNMYEbMIYgAomd3FqKHAnMEhIcmJ8mbNESEuc3MWpNlRHyL6kKd8EbkKZgf8L64+ZYWAUjeI5KHP84T7+tVuBb8WXOW9qC0wIYwJKY0yAwhiACiU3NjUIuAeVzpTgCeDQ+HLnXSE9UXJjU3WoJ/+B8AJwPXBtfLnzhFxUhiCRG5vaHfgBauL/3ABlfgWcGV8e/NLXubEemYDlITUBY1Mp4I/oNgHLg2sCjAGoUHJjU+cA1wpKnhJf7vxBUE+M3NjUN1BP8xKZjntQ9+2n8eVOXkDP4CO5sakdgFPYlOLfQUC2Jb7cqRfQ0Y4xAaWpdhNgDEAFkhubGoKq9/9RIck/xZc7JwlpiaLhWjfyDpABbgFuiS93nhPWN2giNzYVB04CTkOt78eEh9gAHBFf7jwsrKuF3NjUFGCexiGMCShNYE2AMQAVSG5sqgW5I0HvoVL/64T0RBG+1lI8QtEMAPeG9ceuUsmNTR2AmvBPA74MbK95yDviy53jNI8hhjEBpalWE2AMQIWRG5vaF3gM2ElIcml8uTNBSEsUDdfaV14Ffo8yA3+OLzdHC70mNza1PXAMcCpq0pdqb90fTo8vd37tw7gDwpiA0lSjCTAGoMLIjUn9GviWkNx/gf3jK4K5Fp4bk/oV8G2fw3gbcICO4uue+Apnvb8hVR65MakdUBv3jkE94R8LxH0NSvXDOCi+wnnb5zj6TG6MRyZgRUhNwBiPTMCKYJgAYwAqiNyY1HHAbYKSo+IrnMsE9cTIjUkdC9zudxw9sAF4EHX8sgPoiK9wXvY3pPCRG5OKAkNRk/0xwFHAh3wNqmfq4yucFr+D6A/GBJSmmkyAMQAVQnZMajvg76iSlBI8DByRWBG8CmjFa30A+KzfsfSRZ1Fm4E7gXuDxxArnLX9DCg7F93M/4PNsmvAPIRylytcDByZWhKstdtYjE5AIqQnIemQCEj6bAGMAKoTsmNQoYKWg5HGJFc4dgnpiZMekLgRW+R1HGWwA/gk8Wnz9o/jPJxMrgllnQYLsmNQg4JPAZ1AT/MZ/fhrv93FIsiaxwjnH7yD6izEBpakGE2AMQAWQHZOKA0+h6pdLcFNiheP32nqPZMekYqhr3c3vWDTwLupI40ZDcDfQHlZTkB2TOhIYxqaJ/mCCmcYvFxf4UmKFc6/fgfQXYwJKU+kmwBiACiA7JrUUGCck9zZwcGKF808hPVGyY1JLqK5uhHngd8D8xArnUb+D2RbZMandgAbU5syP+RyOl9wDDE2sCH6FwK0xJqA0lWwCjAEIOdmLUgeh1uulzj23Ji51pgtpiZK9KPVp1LVKVHMLG68DZycuDe6xs+xFqcOA3wCf8DkUvzg7camz1u8gBkL2Io9MwKUhNQEXpVKo3gFDNA2hTMCl3pqAMGyyMZRmCXKT/8tAkHc0L6Y6J39QTx+/zF6UGuN3ID2RvShloTY5fsLnUPxkXvailK6nRK0kLnXmA1M0DnEusDp7USqUc07iUsdBlZLWdcT3UOC27EWp3TXp90go3wyDIntR6hR6bns7UKYlLg3mGfbsRamTUeVdq5lBwILsRal9/A5kc7IXpXYALkdfijQs7Ik3VSm1kLjUWYAxAb1SiSYglG+E4X8/uosFJe8D1gjqiaHhWsPMLqisT5CYgNrJb4BJ2YtSn/A7iIFiTEBpKs0EhPJNMABwMbLlT8clLg3sBqYxwIF+BxEgvpW9KLWH30FsxoV+BxAgdgYW+h1EORgTUJpKMgGhfAOqneKPf6Og5I2JS527BPXEKH4JZghKPoQ6Zhd2DvM7AIDsRakI4V/3fxnZqpJnZC9KDRPU8xxjAkpTKSYglDffwBwgKqT1Bnq/6OXSjNy1vgOckbjUOQTYH5gM3IU6xx02Dvc7gCKHofYmhI2ngAXA0cBeqLbBTwjqLw3r5LYRYwJKUwkmwBwDDBnZ0anDgfuRM28zEiud2UJaomRHpw5DlfyVutYFiZXOB37QsqNTHwG+gWqidBzhOGmwNLHS/y6N2dGp7wI/9TuOPnI/cBPwm8RK5wNZoOzo1Emoo15SXJhY6VwuqOcL2dGpycB8jUOoI4IrQ3pEcLRHRwRXyh8RDKXzqnIuQe59+zfBXq9city1/geVOfkAiZXOK4mVzuWJlc6JwO7AD4FfoM/ZSxCUp+6gxNETG4A7UEWy9kmsdI5MrHTm9jT5AyRWOn9EFXyRojk7OiWVvfKNxEqPMgGjQ5oJWOlRJmC0fCYglDe8WsmOTp0JWIKSdYmVzpuCemJkR6dOR5WRlWJ6YqXTva0/lFjpFBIrnRsTK53voMoNnwZcBfjeucvQJ94EbkZNKh9OrHSOS6x0liVWOv/u49+fgCrJLIH0/hXfMCagNGE1AWYJICRkR6d2BtYBUmfAncRKR9JMiFG81sdQjWMkuB84qpwUY3Z0ajtUp7qNywSfAbaTCW9AXJJY6fheEjk7OvU94Cc+h/EcYAO/BW5NrHReL0csOzq1GGUEJHgXODSx0pHcX+AbZjmgNGFbDpCqIGfQTx1yk//7BLue/kTkJn+A8eX+oCRWOhtQk4wNkB2dGoLqUf+lzV6eVvGqUl4H/oZqlHQXcHdipfMf4TFmAT9C5v3cAVW34WQBLd9JrHQWZEenQJ8JOBcgOzoVShOQWOk42dGpk9FnAjZmAkRMgMkAhIDs6NReqC5xUp3UrkqsdEYIaYmSHZ3aE7UbW+rL89PESuf7QlolyY5OfYpNZmAoaoe8LpNdDRkAF7Vb/y7UhH838EjRjGklOzo1ErhMUPLk4h6DiiA7OlWHOkWhC5MJKI1IJsBkAMKAy3zkJv8uoF5ISx6XVuS+NG+ijvp5QmKl8wzwDHADQHZUahfg8ygzsNEY7OlVPJ4g+/xQQHXV2zjZ35NY5WRFR+grLlcCo5Crt7AkOyr1f4lV4WztvDWJlc7C7KgU6DMBKhMwKjUisSp8JiCx0nGyozzIBIxKHZ9YNXATYDIAASc7KjUU1WRFarf15MQqJ5A7/7OjUkehfvilrnVWYpUzU0hLhOyo1MdQKeZzy5S6JLEqABmAUSIZgHuA84DHE6uCU40yOyo1DHWKQIqJiVVO0Mo4l0V2lEeZgBCaAIDsKI8yAQM0AaHccVktZEelBqGO/UlNiE8X9QKHhmt9Hr0/TAMiscp5HrWcY9jEK4lVzmNBmvwBEqucduCXgpJN2VHednvTTfFhQmeWTZ0OGBXS0wGrPDodMMDPVShvahVxNvAFQb1JiVXOO4J6kvwQlSKXYkpilfOGoJ6hOqkD3hLSiqEqW1YUxgSUJsgmIJQ3tBrIXpgagksrLgi9/pJY5dzs9XX0heyFqV1xmSd4rXcmVjl+H03rHanrDAKVdC09kFjlPIfLIsHP5vnZC1OB6OMgSWKVsxCXyYL3aevXubiszl4YYhPgcjIu6zXdn0NxuS17Yf9MQChvZpVwMfBRIa33kDvXrIOpqHrsErioym8GgxStwEtCWoNRFS4rjsRlHmUCwmoCLvMoE9APExDKG1kl/EBQax3wiqCeGNkLU/sAtYKS1yYuc+4X1DNUOYnLnNdRJlWKYdkLU6cL6gUGYwJKUzQBJxEQExDKm1jpZEemPoPLZwTTQ4fg8lR2ZGpsdmQqWEc/XRbisrPQdXbjMt3za+gvlZQ2r6RrKYXL9bjcI/idbMuOTO3s9WV4QeIyj5YDRobWBHTgchK6lwNGbtsEhPIGVgGnadCMA8uAh7IjU1/VoN9vsiNTFnCmoOTcxOVOIDMdhnCTuNxxUUtLUnblE8AkIa3Akbjco0xAWE3A5U4HXmQCtmECQnnzqgCdz0QHA3/Ojkz9NjsytZ/GcUpS/OJKHkl8BlVy1WDQQuJy5x5graDktOzIVGUVhtqMogmo0ziEMQGlORS4OTsytVNvfyCUN67icclpTJ9tfH0dl39kL0jNz16QqvHu4oq4DMflcMHrmZS4PLBHHLekktLmlXQtfcFlmmDqVp1+qWASlzttuNRp/B1TywEXhNgE6F0O+BIul/c2fihvWhXQ6dE4O6LSdE9mL0idm70g5Ulv9+wFqQgwR1DytsQVzm8F9QyGHklc4byEOhUgxY+yF6S+KKgXOBJXOG14kQkIqwm4Qnsm4JzsBamJPf0fobxhVcCtgJc10D8CXA3cm70gdbQH4zUBewhpbSDYnQ0Nlcci4FkhrUHAJV6Zb78wJqA0HpiABdkLUl/b+j+G8mZVOokrnPW4LNGYNuvtdSQud2bPT92QPT8ldS5/C7Lnp/bH5WLBmC9PXOE8qiNWbVRS2rySrqWPJK5w3kY2rf1FXM7y+jq8JnGFR8sB54fYBOhbDtgOl+uz56cim48ZyhtVJSwHyu73PEB+ADyZPT/VkD1f/KjSYlSPdAlyqGyCweApiSudXyHbKKg1e35KV8OYwJC40qNMQFhNwJVaMwG7sdXJk1DepGogcaVTACzgOZ9C+BCqbvm67PmpMyQEs+enTgBOldAqMiNxpePVfgmDYWvGo5agJNgTmCakFWiMCSiNZhMwMXv+pqOBobxB1ULiSmcdLkfj8qDGtNm2Xvvg8ovsiFR7dsTAa5hnR6S2x2WpYFyP4bJqoPH4SiWlzSvpWvpJ4krnYVyuFPxMT8qOSH2ynJiyI1JfyI5ItWVHpH6dHZG6Ijsi1ZIdkfpOdkRqu3J0pUlc6dFywIgQmwA9ywFDcKnfOE4ob041kVjtvAwMBRqB130MJQ08kB2Ruiw7IrXbAP7+aOAgwXgmJFY77wnqGQwDoRHIC2ntBCzs71/KjkjtmB2Rqs2OSD0D3ItK834LOB+VVfgZsC47IjUiOyIltfxWNonVHmUCwmoCVmvLBFyYHZH6KBgDEAoSq523EqudOS4c6ML1Lrj6jHPJ12AXRrrwVOeI1PjOEX0rK9w5IpV0YaZgHLckVjt/7veNDAhS9yEIVNK1DITEaue/LswS/Gyf3jkidWxfx+8ckTrNhX+4sNCFfUvo7ufClS78pDNAE2JitdPmQp3G36xzXVgdpGvuD4nVTocLJ7mwXvCe7OTC18EYgFCRXO28mFztnIVaFrhX1zemD68Y6pTCI53DUyduM3CX2bjEhcZ+BzfkJVSl3ocgUEnXMlBcLsVlneD3a2nn8NIp+87hqYM6h6duxeVmXPbrh/bpuCySvPxySa72Zjmgc3g4TUBytZblgFPBGIBQkrzKuRv4EnAO8LKPoXwa+GPn8NTvOoenDujpD3QOTx0CjBQcc1nyKucpQT2DoSySVznvIttu+7Oo9P0H6ByeinUOTy0FHgZOGKD++M7hqbMHGpwOklc5bch2Bd2acyHEJuAq8eWA4zuHp3YJ5c0wQPIqx01e5awBDkBVJnvbx3BOAR7tHJ5q6xy+5TlTVO9zqQ1Ir6JOJhgMgSJ5lfMn4A+Cks2dw1Oxjf/SOTw1uHN4aiTwFKopUbldPSVNuQjJq5xFGBPQK0UT8CMhuV2A40N5IwybSF7lrE9e5UzH5SBcfq0xjbat1w64TMLlqc7zUsM7z0sN7jwv9Q1cjhccoz55ldMlfxc9Rup+BIFKupZycZmIy7tC92Q3XGYAdJ6XSuPyAC6XFf+7hP7QzvNSe+u9If0neZWzCJdajb9TajngvNCagN/icqPQvUiH8iYYPkjyaufZ5NXO6cBxqPSgX+wBrAbuQz39S/F3VLligyGQJK92nkAV8JLios7zUjcD7cCAj+D2wiDgG8KaIiSv9igTEFITAFyMyoaWy55hvQGGXkhe7dyByxG4jMLlvxqd9LZeR+DyCUG9ccmrnffl75gPSN2TIFBJ1yKB2vD6mtB92QGX0zR+R3ttE+s3yas9ygScGz4TkLza6cTlBoF78NHQXbxh2ySvcTYkr3EuA/YHLgHCfl7+58lrHMfvIAyGbZG8xikADX7H0UdyfgdQiuQ1HmUCQmgCgAcEND4Sxgs39JHkNU4+eY0zHjgU+JPf8QyQN1Etiw2GsLAaeNDvIPqAlx1HB4QxAb0iYQBMBqAaSF7jrEte45yEy6m4PKkxrabj1Za8xvmXplvjD1L3JghU0rUIkbzGeR+X8QH47pR6deMSiqxa8hqPlgN+HCIT4JITuO6dw3PBhrJJXuv8HjgEVSq04HM4feEFYJ7fQRgM/SV5rZMBful3HCVYmbzWCXwGYCPJaz3KBITHBBwuoPFKWC7WIETyWufd5LXOYtT+gCuAIG+sm5q81nnD7yAMhgFSB7zldxA98DoEqxpgXzAmYAs+J6BhDEC1krzWeS15rTMSl8/jkglASnLr11243Kj3LviE1D0KApV0LcIkr3Wew6UtAN+lzV9ZXE5MXuu8pvnytZC81qPlgHMCbgJcviZwrS8H+yIN2kle5zyYvM4ZBpwJPOdvNP/DBcYlr3MqdGowVBHzgBf9DqLIs8DRyeucDr8DKYfkdc4i0NoPRGUCAmoCOs9JnQdYAlLGABgUyeucX6La9frddhhgTfI65z6fYzAYyiZ5nfM6MNXnMDYAlwNfSF7nPOFzLCIkr3MWU4UmoPOc1N7AYiG5hwJ1cQZ/SV7nvJW8zpmD6x6I616P67q4Lh6/1uO60/y+F1qRuldBoJKuRReuewOue7cP3yVw3XZc94jkdc6FyeucTr9vhSTJ65zFuO4kjffuXFx3defZxwRinuw8+5ghuO7PcN2o0PX9PhAXZggWyTUdLybXdJwFHA3c6/Hwc5NrOvzscGgwiJJc0+GiGvh46XSeBc5Iruk4Nrmmw8/S4FpJrunwJhPgswnoPPuYIcAfUb/JEjyYXNPxojEAhl5Jrunwuu3wP4ElHoxjMHhKck3HvcBaD4Z6HagHDk6u6fiVB+P5TqWbgM0m/2MEZX8HYAyAoSTJNR1uck3HGlwOwKUFl7c17sCtTa7p8LOtsTdI3a8gUEnXohuXqbis1/TdcXFZi8sByTUdLck1HUE8fqiN5JqOxahupLp+m9TpgLO8NQGdZx0zBJc/4nKM8PXcAsYAGPpIcm3H+uTajnrURsFfaxji9uTajps06BoMgSC5tuNloEWD9D3A0OTajrOTazte0qAfCpJrPcoEeGQCOs/S8uQP4CTXdtwLxgAY+klybcezybUd0m2HNwDjhbQMhiCzGLU+L8FLwNmoyf8eIc1QUykmQOPkDzB94/8wBsAwIJJrOyTbDi9Oru14xIfL8IdKSptX0rV4QHJtx9vF78yGMu7XW7jMxeWA5NqOtcm1HVV0B7dNcq1HywE/0mMCOn+kLe0PLr9Pru34Xx0IYwAMAyZ5fceG5PUdG9sO/397dxMaRxnHcfwrWuy1Pg8oKJ4VpErFIDpQKohYq0lxc0i2F1EU9JQetEh7UBRvJiAIiiDCbF42ieKhVYuEin8vosFSfAG16qFIcacJemnwZTzMKpKmMbuZmWd29/eB55Jkd/47sHl+85+XZ4rulh1eJPx90iKlcbF9ADzV5csXgZtdbEddbKGf11FZLi6pE5BzCEgOFXrkn5JdIPovBQDZNhfbqottgs6XHf4YOORiq/J6BCK5c7G9BrzQwUtOA/tcbDUX24/FVNVf2iHgcIGbyDUEFDz5A7ziYjv93x8oAEhuXGzfuNjuJ+UBUpY2aXOeJeVRUu5x8WBdrQz0V9u8nz5LyVxsx9pt3pOb7JvPSHmclNtdbKcCltuTXGyTpBwu/HRAfXshIKkX2van/f/4ko7IVdspWmQjrmEngBNJPboWeBjYDawCK2T3+r/jGtbN6QKRvuIa9glwX1KPhoA7gF3tcR5YcA07G7K+fuAaNpnUI8jvEbrrPQKQ1KPHXKPzbmZSL/zI/3tgdKP/uQoAUhjXsPPAq6HrEKk617BPKf+pmwOjqiGghMn/N2DYNezCRr/UKQCRsvVT27yfPov0Ndco5XTA28l4dN1W6knGo1tIOVVg23+NlJpr2JeXq0EdAJHedGUyHu0MXQSwI3QBIlvlpm0yGS+0EzAM7E3Go6eBN9z0pbdoJuPR1cBR4BmK+/6sASNu2k5u9kdXpP2+EpdIxSRj0RHgpdB1VMi7bsZGQhchgyMZiyYoLgT84xywTHYHx0/ATcCtwB7gmgK3exE46Gbsf+/IUgdApGSK3CJhuRmbbI0V2gkAuL49HixwG+utAQf9FiZ/0DUAIiIygPyMTVLscwLKtgaMbHXyBwUAkfIVdxFS7w6RAPxM4RcGljXWSDub/EEBQEREBpif7flOQHbkP9vZ5A8KACIiMuDaIWAidB1d6HryBwUAkfKFbxdWb4gE5mdtipSJ4N+FTtv+XU7+oAAgIiICgJ+zKXqjE5Ad+c91P/mDAoBICIO3ANLmtD+kMnogBOQy+YMCgEj5Us5UoH1YpXFmm3tUJFd+rrKnA7K2fw6TPygAiISwHLqAivk8dAEi6/mmTQFPAL+HrqVtBdjvm/lM/qAAIFI637QV4LvQdVTEXygASEX5pr0O3Au0ApfyNTDkm7aU55sqAIiEkHKkAu3EKoyXfdN+2fb+FCmIb9pHpAwR7tTdcVLu9E3L/aBBAUAkAD9vi8B06DoC+4psVTSRSvPz9gNwF/AWWdeqDBeB54GH/Lz9WsQGtBqgSCCt0WgX8CHZ6mCD5mdgv5+3L0IXItKJ1mi0G3gROFDQJv4A3gSe8/N2rqBtAAoAIkG1atEOsqPgZxmc1TnngCf9gl0IXYhIt1q16G6yILA3p7f8E1gAjvkF+zan99yUAoBIBbRq0W3AMFk3YA9wQ9iKcrVCdufDMrDkF/K7ilkktFYtupGsG3AA2Afs7ODlq8D7wHHgPb9gSf4VXt7fVyfTvbOfKnYAAAAASUVORK5CYII=" alt="EmpowerTools" />
        <div className="brandBlock">
          <div className="brand"><span className="thin">AUTO POST</span> BUILDER</div>
          <div className="brandBy">by <b>EMPOWERTOOLS</b></div>
        </div>
      </div>
      <div className="topStoryStrip" aria-label="Story beats">
        {['Hook','Problem','Shift','Proof','Feature Stack','CTA','Comment Prompt'].map((b,i)=><button key={b} className={`storyChip ${i===activeIndex?'live':''}`} onClick={()=>jumpToBeat(Math.min(i, segments.length-1))}>{i===0?'🧲':i===1?'⚡':i===2?'💡':i===3?'✓':i===4?'▦':i===5?'→':'💬'} {b}</button>)}
      </div>
      <div className="topActions"><button className="btn" onClick={autoFrame}><Sparkles size={14}/> Auto Text</button><button className="btn gold" onClick={handleExport} disabled={exporting || !hasExportable} title={hasExportable ? 'Burn text + captions onto your clip (or background) and download the video' : 'Add a video, text, or a background first'}><Download size={15}/> {exporting ? `Exporting ${exportPct}%` : 'Export'}</button></div>
    </header>

    <main className="workspace">
      <aside className="panel reelRail">
        <div className="railHead"><span>Layers</span><button className="miniGold" onClick={() => { setShowEyebrow(false); setShowFocus(false); setShowSub(false); setShowCaptions(false); }}>Hide Text</button></div>
        <div className="railList">
          {layerRail.map((l) => <button key={l.key}
            draggable={!!l.media}
            className={`railRow ${l.on ? '' : 'dim'} ${l.media ? 'mediaLayerRow' : ''} ${draggingMediaLayer===l.key ? 'dragging' : ''} ${selectedLayer===l.key || (selectedLayer==='main' && l.key==='main') || (selectedLayer==='focus' && l.key==='focus') ? 'selected' : ''}`}
            onClick={l.action || undefined}
            onDragStart={l.media ? (e => { setDraggingMediaLayer(l.key); e.dataTransfer.effectAllowed='move'; e.dataTransfer.setData('text/plain', l.key); }) : undefined}
            onDragOver={l.media ? (e => { e.preventDefault(); e.dataTransfer.dropEffect='move'; }) : undefined}
            onDrop={l.media ? (e => { e.preventDefault(); const from=e.dataTransfer.getData('text/plain') || draggingMediaLayer; dropMediaLayer(from, l.key); setDraggingMediaLayer(null); }) : undefined}
            onDragEnd={l.media ? (() => setDraggingMediaLayer(null)) : undefined}>
            <span className="eye">{l.on ? '◉' : '○'}</span><span className="railIcon">{l.icon}</span><span className="railText"><b>{l.name}</b><em>{String(l.sub || '').slice(0, 28)}</em></span><span className="railDrag">{l.media ? '⠿' : '↕'}</span>
          </button>)}
        </div>
        <div className="railBeats"><div className="railHead smallHead">Beats</div><div className="beatGrid">{segments.map((s,i)=><button key={i} onClick={()=>jumpToBeat(i)} className={i===activeIndex?'live':''}>Beat {i+1}<small>{Math.max(0, Number(s.end)-Number(s.start)).toFixed(1)}s</small></button>)}<button onClick={addSegment}>＋</button></div><p>Drag the gold blocks on the timeline to make each beat longer or shorter.</p></div>
      </aside>
      <aside className="panel controls tabbedControls" data-active-tab={controlTab}>
        <div className="controlTabs" role="tablist" aria-label="Studio controls">
          {[
            ['story','Story'],
            ['text','Text Layers'],
            ['cinematic','Cinematic'],
            ['media','Media'],
            ['captions','Captions'],
            ['export','Export'],
          ].map(([id, label]) => (
            <button key={id} type="button" className={controlTab === id ? 'active' : ''} onClick={() => setControlTab(id)}>{label}</button>
          ))}
        </div>
        <section>
          <h2><Wand2 size={17}/> Automated Script Mode</h2>
          <p>Paste your beats. Each line drops into the next slot, top to bottom: <b>line 1 → eyebrow</b>, <b>line 2 → headline</b>, <b>line 3 → focus</b>, <b>line 4 → subline</b>. Leave a <b>blank line</b> to start a new beat. Fewer lines just leaves the lower slots empty.</p>
          <textarea value={script} onChange={e => setScript(e.target.value)} rows={9} />
          <button className="btn gold full" onClick={autoFrame} disabled={loading}><Sparkles size={16}/>{loading ? 'Framing…' : 'Auto Frame Script'}</button>
        </section>

        <section>
          <h2>Style</h2>
          <div className="selectedLayerEditor">
            <div className="layerEditorTitle">Editing: <b>{selectedLayer === 'main' ? 'Headline' : selectedLayer === 'sub' ? 'Sub Text' : selectedLayer === 'focus' ? 'Emphasis / Focus' : selectedLayer === 'eyebrow' ? 'Eyebrow' : selectedLayer === 'caption' ? 'Captions' : selectedLayer === 'handle' ? 'Handle / Watermark' : selectedLayer}</b></div>
            <div className="layerPills">
              {[['eyebrow','Eyebrow'],['main','Headline'],['focus','Focus'],['sub','Subline'],['caption','Captions'],['handle','Handle']].map(([id,label]) => <button type="button" key={id} className={selectedLayer===id?'active':''} onClick={()=>setSelectedLayer(id)}>{label}</button>)}
            </div>
            {selectedLayer === 'eyebrow' && <><label>Eyebrow Text<input value={active?.eyebrow || ''} onChange={e=>editActiveText('eyebrow', e.target.value)} placeholder="Small label above headline" /></label><label className="check"><input type="checkbox" checked={showEyebrow} onChange={e=>setShowEyebrow(e.target.checked)} /> Show eyebrow</label><ColorRow label="Eyebrow Color" value={focusColor} set={setFocusColor} /><div className="rangeRow"><span>Size</span><input type="range" min="0.5" max="2.1" step="0.02" value={fontSizes.eyebrow} onChange={e=>setFontSizes(f=>({...f, eyebrow:Number(e.target.value)}))} /></div></>}
            {selectedLayer === 'main' && <><label>Headline Text<textarea rows={3} value={active?.main || ''} onChange={e=>editActiveText('main', e.target.value)} placeholder="Main message" /></label><ColorRow label="Headline Color" value={mainColor} set={setMainColor} /><div className="rangeRow"><span>Size</span><input type="range" min="0.5" max="2.2" step="0.02" value={fontSizes.main} onChange={e=>setFontSizes(f=>({...f, main:Number(e.target.value)}))} /></div><label className="check"><input type="checkbox" checked={mainUpper} onChange={e=>setMainUpper(e.target.checked)} /> Headline ALL CAPS</label></>}
            {selectedLayer === 'focus' && <><label>Focus Text<input value={active?.focus || ''} onChange={e=>editActiveText('focus', e.target.value)} placeholder="Accent or emotional phrase" /></label><label className="check"><input type="checkbox" checked={showFocus} onChange={e=>setShowFocus(e.target.checked)} /> Show focus</label><ColorRow label="Focus Color" value={focusColor} set={setFocusColor} /><div className="rangeRow"><span>Size</span><input type="range" min="0.5" max="2.1" step="0.02" value={fontSizes.focus} onChange={e=>setFontSizes(f=>({...f, focus:Number(e.target.value)}))} /></div></>}
            {selectedLayer === 'sub' && <><label>Subline Text<input value={active?.sub || ''} onChange={e=>editActiveText('sub', e.target.value)} placeholder="Supporting line" /></label><label className="check"><input type="checkbox" checked={showSub} onChange={e=>setShowSub(e.target.checked)} /> Show subline</label><ColorRow label="Subline Color" value={subColor} set={setSubColor} /><div className="rangeRow"><span>Size</span><input type="range" min="0.5" max="2.1" step="0.02" value={fontSizes.sub} onChange={e=>setFontSizes(f=>({...f, sub:Number(e.target.value)}))} /></div></>}
            {selectedLayer === 'caption' && <><label>Caption Text<input value={active?.caption || ''} onChange={e=>editActiveText('caption', e.target.value)} placeholder="Spoken caption for this beat" /></label><label className="check"><input type="checkbox" checked={showCaptions} onChange={e=>setShowCaptions(e.target.checked)} /> Show captions</label><ColorRow label="Caption Highlight" value={captionColor} set={setCaptionColor} /><label className="check"><input type="checkbox" checked={captionBox} onChange={e=>setCaptionBox(e.target.checked)} /> Caption background box</label><div className="rangeRow"><span>Size</span><input type="range" min="0.5" max="2.1" step="0.02" value={fontSizes.caption} onChange={e=>setFontSizes(f=>({...f, caption:Number(e.target.value)}))} /></div></>}
            {selectedLayer === 'handle' && <><label>Handle / Watermark<input value={handleText} onChange={e=>setHandleText(e.target.value)} placeholder="@yourhandle" /></label><label className="check"><input type="checkbox" checked={showHandle} onChange={e=>setShowHandle(e.target.checked)} /> Show handle on video</label><label>Position<select value={handlePos} onChange={e=>setHandlePos(e.target.value)}>{Object.keys(HANDLE_ANCHORS).map(k=><option key={k} value={k}>{HANDLE_LABELS[k]}</option>)}</select></label><ColorRow label="Handle Color" value={handleColor} set={setHandleColor} /><div className="rangeRow"><span>Size</span><input type="range" min="0.5" max="2" step="0.02" value={handleSize} onChange={e=>setHandleSize(Number(e.target.value))} /></div><p className="small" style={{opacity:0.7}}>Stays on screen the whole video so reposts credit you. Burns into the export and PNG slides.</p></>}
          </div>
          <label>Font Pack<select value={fontPack} onChange={e => setFontPack(e.target.value)}>{Object.keys(FONT_PACKAGES).map(k => <option key={k}>{k}</option>)}</select></label>
          <label>Format<select value={format} onChange={e => setFormat(e.target.value)}>{Object.keys(FORMATS).map(k => <option key={k}>{k}</option>)}</select></label>
          <label>Safe Zone Guides<select value={safeZone} onChange={e => setSafeZone(e.target.value)}>{Object.keys(SAFE_ZONES).map(k => <option key={k}>{k}</option>)}</select></label>
          <div className="label" style={{ display: 'flex', justifyContent: 'space-between' }}>Text Block <button className="linklike" onClick={resetTextBlock}>reset</button></div>
          <div className="rangeRow"><span>Size</span><input type="range" min="0.5" max="2" step="0.02" value={textScale} onChange={e => setTextScale(Number(e.target.value))} /></div>
          <div className="rangeRow"><span>Left ↔</span><input type="range" min="-9" max="70" step="1" value={textPos.x} onChange={e => setTextPos(p => ({ ...p, x: Number(e.target.value) }))} /></div>
          <div className="rangeRow"><span>Up ↕</span><input type="range" min="-16" max="80" step="1" value={textPos.y} onChange={e => setTextPos(p => ({ ...p, y: Number(e.target.value) }))} /></div>
          <p className="small">Drag the text on the canvas to move it, or use these. Captions stay pinned at the bottom.</p>
          <div className="presets">
            {[['Top', 0, -14], ['Center', 0, 28], ['Lower third', 0, 56], ['Left', -6, null], ['Right', 30, null]].map(([lbl, x, y]) => (
              <button key={lbl} className="btn" onClick={() => setTextPos(p => ({ x: x == null ? p.x : x, y: y == null ? p.y : y }))}>{lbl}</button>
            ))}
          </div>
          <div className="label">Font Sizes</div>
          {['eyebrow', 'main', 'focus', 'sub', 'caption'].map(part => (
            <div className="rangeRow" key={part}>
              <span>{part}</span>
              <input type="range" min="0.5" max="1.8" step="0.02" value={fontSizes[part]} onChange={e => setFontSizes(f => ({ ...f, [part]: Number(e.target.value) }))} />
            </div>
          ))}
          <div className="layerTextCards">
            <div className="layerTextCard"><b>Eyebrow</b><em>{active?.eyebrow || 'small label'}</em><label className="check"><input type="checkbox" checked={showEyebrow} onChange={e => setShowEyebrow(e.target.checked)} /> show</label></div>
            <div className="layerTextCard hero"><b>Headline</b><em>{active?.main || 'main message'}</em><span>Main text stays editable per beat.</span></div>
            <div className="layerTextCard"><b>Focus</b><em>{active?.focus || 'accent line'}</em><label className="check"><input type="checkbox" checked={showFocus} onChange={e => setShowFocus(e.target.checked)} /> show</label></div>
            <div className="layerTextCard"><b>Subline</b><em>{active?.sub || 'supporting line'}</em><label className="check"><input type="checkbox" checked={showSub} onChange={e => setShowSub(e.target.checked)} /> show</label></div>
            <div className="layerTextCard"><b>Captions</b><em>{showCaptions ? 'spoken words on' : 'off'}</em><label className="check"><input type="checkbox" checked={showCaptions} onChange={e => setShowCaptions(e.target.checked)} /> show</label></div>
          </div>
          <label>Text Style<select value={textStyle} onChange={e => setTextStyle(e.target.value)}><option value="editorial">Editorial (hierarchy)</option><option value="stack">Stacked Paragraph (no background)</option><option value="highlight">Highlight (text on panel)</option><option value="oneword">One Word at a Time</option></select></label>
          {(textStyle === 'stack' || textStyle === 'highlight' || textStyle === 'oneword') && <label>Display Font<select value={blockFont} onChange={e => setBlockFont(e.target.value)}><option value="Anton">Anton (tall, heavy)</option><option value="Bebas Neue">Bebas Neue (condensed)</option><option value="Oswald">Oswald (medium)</option><option value="Open Sauce Sans">Open Sauce (clean sans)</option></select></label>}
          <label className="check"><input type="checkbox" checked={textBg} onChange={e => setTextBg(e.target.checked)} /> Background behind text</label>
          {textBg && <div className="swatches"><input type="color" value={textBgColor} onChange={e => setTextBgColor(e.target.value)} /><span className="small" style={{ margin: 0 }}>Panel color (use a solid color for the box look)</span></div>}
          {(textStyle === 'stack' || textStyle === 'highlight') && <label>Align<select value={stackAlign} onChange={e => setStackAlign(e.target.value)}><option value="left">Left</option><option value="center">Center</option></select></label>}
          {textStyle === 'highlight' && <ColorRow label="Panel Color" value={blockColor} set={setBlockColor} />}
          {textStyle === 'oneword' && <>
            <label className="check"><input type="checkbox" checked={panelBg} onChange={e => setPanelBg(e.target.checked)} /> Background panel behind word</label>
            {panelBg && <ColorRow label="Panel Color" value={blockColor} set={setBlockColor} />}
          </>}
          {(textStyle === 'stack' || textStyle === 'highlight') && <p className="small">White text. Wrap a word in *one* asterisk to color it, or **two** to color and enlarge it.</p>}
          <ColorRow label="Focus / Eyebrow" value={focusColor} set={setFocusColor} />
          <ColorRow label="Caption Highlight" value={captionColor} set={setCaptionColor} />
          <ColorRow label="Hook Color" value={hookColor} set={setHookColor} />
          <label>Hook Box<select value={hookMode} onChange={e => setHookMode(e.target.value)}><option value="filled">Filled (hook color)</option><option value="outline">Outline (hook color)</option><option value="off">Off</option></select></label>
          {textStyle === 'editorial' && <div className="showHide">
            <label className="check"><input type="checkbox" checked={showEyebrow} onChange={e => setShowEyebrow(e.target.checked)} /> Eyebrow</label>
            <label className="check"><input type="checkbox" checked={showFocus} onChange={e => setShowFocus(e.target.checked)} /> Focus</label>
            <label className="check"><input type="checkbox" checked={showSub} onChange={e => setShowSub(e.target.checked)} /> Subline</label>
            <label className="check"><input type="checkbox" checked={mainUpper} onChange={e => setMainUpper(e.target.checked)} /> Main ALL CAPS</label>
          </div>}
          <label className="check"><input type="checkbox" checked={staggerLines} onChange={e => setStaggerLines(e.target.checked)} /> Stagger lines in (enter at different times)</label>
          <p className="small">Tip: wrap a word in *asterisks* in the Main field to color it with the Focus color — e.g. <code>FORBIDDEN *MAGIC* BOOKS</code>.</p>
          <label>Text Animation<select value={motion} onChange={e => setMotion(e.target.value)}>{MOTIONS.map(m => <option key={m}>{m}</option>)}</select></label>
          <label>Sound Effect<select value={sfx} onChange={e => setSfx(e.target.value)}>{SFX.map(s => <option key={s}>{s}</option>)}</select></label>
          <div className="label">Sound Volume</div>
          {['Swoosh', 'Thud'].map(k => (
            <div className="rangeRow" key={k}>
              <span>{k}</span>
              <input type="range" min="0" max="1" step="0.05" value={sfxVol[k]} onChange={e => setSfxVol(v => ({ ...v, [k]: Number(e.target.value) }))} />
            </div>
          ))}
        </section>

        <section className="cinematicControls">
          <h2>✦ Cinematic Pass</h2>
          <p>Finish the reel after the story is working. These are the Reel Builder-style looks, LUTs, grain, lighting, and motion controls.</p>

          <div className="cinematicBlock">
            <div className="label">One-click moods</div>
            <div className="moodGrid cinematicMoodGrid">
              {[
                "Debbie's Stack", 'Focused Clarity', 'Documentary', 'Editorial', 'Authority', 'Luxury Dark', 'Raw TikTok'
              ].map((label) => (
                <button key={label} type="button" className={label === "Debbie's Stack" ? 'debbiePreset' : ''} onClick={() => applyCinematicPreset(label)}>{label}</button>
              ))}
            </div>
          </div>

          <div className="cinematicBlock">
            <div className="label">Color grade / LUT</div>
            <div className="gradeGrid">
              {[
                ['debbie','Debbie’s Stack','gold clarity'], ['clarity','Focused Clarity','clean punch'], ['clean','Clean','No grade'], ['cinematic','Cinematic','dark + rich'], ['warm','Warm Skin','gentle lift'],
                ['vivid','Vivid','punchy'], ['cool','Cool Noir','blue shadow'], ['mono','Mono','desaturated'], ['punchy','Punchy','social pop']
              ].map(([id,name,note]) => <button key={id} type="button" className={cineGrade===id?'active':''} onClick={() => setCineGrade(id)}><b>{name}</b><span>{note}</span></button>)}
            </div>
          </div>

          <div className="cinematicBlock">
            <div className="label">Lighting mood</div>
            <div className="lightGrid">
              {[
                ['none','None'], ['spot','Spot'], ['top','Top'], ['bloom','Bloom'], ['vignette','Vignette'], ['bars','Bars'], ['dust','Dust']
              ].map(([id,name]) => <button key={id} type="button" className={cineLight===id?'active':''} onClick={() => setCineLight(id)}><span className={`lightThumb ${id}`}></span>{name}</button>)}
            </div>
            <div className="rangeRow bigRange"><span>Strength</span><input type="range" min="0" max="100" step="1" value={cineStrength} onChange={e => setCineStrength(Number(e.target.value))} /><b>{cineStrength}</b></div>
          </div>

          <div className="cinematicBlock">
            <div className="label">Film grain</div>
            <div className="grainRow">
              {['off','subtle','strong','extreme'].map(g => <button key={g} type="button" className={cineGrain===g?'active':''} onClick={() => setCineGrain(g)}>{g}</button>)}
            </div>
          </div>

          <label>Text Animation<select value={motion} onChange={e => setMotion(e.target.value)}>{MOTIONS.map(m => <option key={m}>{m}</option>)}</select></label>
          <label>Sound Effect<select value={sfx} onChange={e => setSfx(e.target.value)}>{SFX.map(s => <option key={s}>{s}</option>)}</select></label>
          <div className="label">Sound Volume</div>
          {['Swoosh', 'Thud'].map(k => (
            <div className="rangeRow" key={k}>
              <span>{k}</span>
              <input type="range" min="0" max="1" step="0.05" value={sfxVol[k]} onChange={e => setSfxVol(v => ({ ...v, [k]: Number(e.target.value) }))} />
            </div>
          ))}
          <button className="btn full" onClick={() => playSfx(sfx)}><Volume2 size={16}/> Test SFX</button>
          <div className="quickFinish">
            <button type="button" onClick={() => { setTextBg(true); setTextBgColor('#000000'); }}>Classy dark text box</button>
            <button type="button" onClick={() => { setCaptionBox(true); setCaptionStyle('dynamic'); }}>Classier caption box</button>
            <button type="button" onClick={() => { setStaggerLines(true); setMotion('Word Reveal'); }}>Staggered lines</button>
          </div>
        </section>

        <section>
          <h2><Upload size={17}/> Video</h2>
          <input type="file" accept="video/*" onChange={handleVideo}/>
          {videoUrl && <button className="btn full" onClick={clearVideo} style={{ marginTop: 6 }}>✕ Remove video</button>}
          <p className="small">Upload a vertical clip to preview text timing. Without a video, the stage still previews your text and layers.</p>
        </section>

        <section>
          <h2><Upload size={17}/> Background &amp; Layers</h2>
          <label>Editing</label>
          <select value={editTarget === 'global' ? 'global' : String(editTarget)} onChange={e => {
            const v = e.target.value;
            if (v === 'global') setEditTarget('global');
            else { const i = Number(v); setEditTarget(i); const s = segments[i]; if (s) scrubTo(Number(s.start) + 0.05); }
          }} style={{ marginBottom: 4 }}>
            <option value="global">Global — same layers on all beats</option>
            {segments.map((s, i) => <option key={i} value={i}>Beat {i + 1}{s.layers ? ' • custom' : ''}</option>)}
          </select>
          <p className="small">{editTarget === 'global' ? 'Editing the default layers used by every beat (unless a beat is customized below).' : (editSeg && editSeg.layers ? `Editing Beat ${editTarget + 1} only — its own look.` : `Beat ${editTarget + 1} currently follows the global layers.`)}</p>

          <button className="btn full" onClick={resetAllBeats} disabled={!segments.some(s => s.layers)} style={{ marginBottom: 4 }}>↺ Use one look for the whole reel</button>
          {!segments.some(s => s.layers) && <p className="small" style={{ margin: '0 0 6px', opacity: 0.7 }}>Every beat already shares the Global look. Pick a beat and change a layer to make it different.</p>}

          {editSeg && !editSeg.layers && (
            <p className="small" style={{ margin: '0 0 6px', color: '#c8a35f' }}>This beat follows Global. Change anything below and it becomes this beat&rsquo;s own look.</p>
          )}

          {(editTarget === 'global' || editSeg) && <>
            {editSeg && editSeg.layers && <button className="btn full" onClick={() => useGlobalForBeat(editTarget)}>↩ Reset this beat to global</button>}

            <label style={{ marginTop: 12 }}>What this beat shows (top = front)</label>
            {(() => {
              const shown = edit.layerOrder.slice().reverse().filter(type => type === 'video' ? (!!videoUrl && edit.videoBox.on !== false) : type === 'image' ? (edit.imgLayer.on && !!edit.imgLayer.src) : (edit.scroll.on && edit.scroll.images.length > 0)).map(type => type === 'video' ? 'Video' : type === 'image' ? 'Image' : 'Film-scroll');
              return <p className="small" style={{ marginTop: 0 }}>{shown.length ? `Showing: ${shown.join(' → ')}` : 'Nothing showing yet — switch a layer on below.'}</p>;
            })()}
            <div className="layerList">
              {edit.layerOrder.slice().reverse().map((type) => {
                const name = type === 'video' ? 'Video' : type === 'image' ? 'Image' : 'Film-scroll';
                const on = type === 'video' ? edit.videoBox.on !== false : type === 'image' ? edit.imgLayer.on : edit.scroll.on;
                const present = type === 'video' ? (!!videoUrl && edit.videoBox.on !== false) : type === 'image' ? (edit.imgLayer.on && !!edit.imgLayer.src) : (edit.scroll.on && edit.scroll.images.length > 0);
                return (
                  <div className={`layerRow${present ? '' : ' off'}`} key={type}>
                    <label className="layerToggle"><input type="checkbox" checked={on} onChange={() => toggleLayerVisible(type)} /> {name}</label>
                    <span className="layerBtns">
                      <button className="btn" title="Bring forward" onClick={() => moveLayer(type, 1)}>↑</button>
                      <button className="btn" title="Send back" onClick={() => moveLayer(type, -1)}>↓</button>
                    </span>
                  </div>
                );
              })}
            </div>

            <label style={{ marginTop: 16 }}>① Video {edit.videoBox.on === false ? '— off on this beat' : ''}</label>
            {edit.videoBox.on !== false && <>
              {edit.videoBox.full && <p className="small">Filling the whole frame — move a slider below to shrink it into a box.</p>}
              <div className="rangeRow"><span>Size</span><input type="range" min="0.2" max="1" step="0.02" value={edit.videoBox.scale} onChange={e => setVideoBox(p => ({ ...p, full: false, scale: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Across</span><input type="range" min="0" max="100" step="1" value={edit.videoBox.x} onChange={e => setVideoBox(p => ({ ...p, full: false, x: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Up/Down</span><input type="range" min="0" max="100" step="1" value={edit.videoBox.y} onChange={e => setVideoBox(p => ({ ...p, full: false, y: Number(e.target.value) }))} /></div>
              <button className="btn full" onClick={() => setVideoBox(p => ({ ...p, full: true }))}>Reset video to full frame</button>
            </>}

            <label style={{ marginTop: 16 }}>② Image</label>
            {edit.imgLayer.on && edit.imgLayer.src ? (
              <div className="selImg">
                <div className="selImgThumb" style={{ backgroundImage: `url(${edit.imgLayer.src})` }} />
                <span className="small" style={{ flex: 1 }}>{(library.find(it => it.src === edit.imgLayer.src) || {}).name || 'Selected image'}</span>
                <button className="btn" onClick={clearImageLayer}>Remove</button>
              </div>
            ) : <p className="small">No image on this beat.</p>}
            {library.length > 0 && <button className="btn full" onClick={() => setImgPickerOpen(o => !o)}>{imgPickerOpen ? 'Hide your media' : 'Choose from your images'}</button>}
            {imgPickerOpen && library.length > 0 && <div className="libGrid">
              <button className="libThumb none" onClick={() => { clearImageLayer(); setImgPickerOpen(false); }} title="No image">∅</button>
              {library.map(it => <span key={it.id} className="libCell">
                <button className={`libThumb${edit.imgLayer.src === it.src ? ' active' : ''}`} style={{ backgroundImage: `url(${it.src})` }} onClick={() => { pickImageForLayer(it.src); setImgPickerOpen(false); }} title={it.name} />
                <button className="libDel" title="Delete from your images" onClick={() => removeFromLibrary(it.id)}>×</button>
              </span>)}
            </div>}
            <input type="file" accept="image/*" onChange={handleImageLayer} />
            {edit.imgLayer.on && edit.imgLayer.src && <>
              <div className="rangeRow"><span>Size</span><input type="range" min="0.2" max="2.5" step="0.05" value={edit.imgLayer.scale} onChange={e => setImgLayer(p => ({ ...p, scale: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Fade</span><input type="range" min="0.1" max="1" step="0.05" value={edit.imgLayer.opacity ?? 1} onChange={e => setImgLayer(p => ({ ...p, opacity: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Across</span><input type="range" min="0" max="100" step="1" value={edit.imgLayer.x} onChange={e => setImgLayer(p => ({ ...p, x: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Up/Down</span><input type="range" min="0" max="100" step="1" value={edit.imgLayer.y} onChange={e => setImgLayer(p => ({ ...p, y: Number(e.target.value) }))} /></div>
              <p className="small">Or drag the image right on the preview to move it.</p>
            </>}

            <label style={{ marginTop: 16 }}>③ Film-scroll (up to 6 images/videos)</label>
            {edit.scroll.images.length > 0 ? (
              <div className="selScrollStrip">
                {edit.scroll.images.map((src, i) => <div key={i} className="selImgThumb sm" style={mediaKinds[src] === 'video' ? {} : { backgroundImage: `url(${src})` }}><b>{mediaKinds[src] === 'video' ? '▶ ' : ''}{i + 1}</b></div>)}
              </div>
            ) : <p className="small">No scroll media on this beat.</p>}
            {library.length > 0 && <button className="btn full" onClick={() => setScrollPickerOpen(o => !o)}>{scrollPickerOpen ? 'Hide your media' : 'Pick scroll media'}</button>}
            {scrollPickerOpen && library.length > 0 && <div className="libGrid">
              {library.map(it => { const idx = edit.scroll.images.indexOf(it.src); return <span key={it.id} className="libCell">
                <button className={`libThumb${idx >= 0 ? ' active' : ''}`} style={it.type === 'video' ? {} : { backgroundImage: `url(${it.src})` }} onClick={() => toggleScrollImage(it.src)} title={it.name}>{it.type === 'video' ? '▶' : ''}{idx >= 0 ? (idx + 1) : ''}</button>
                <button className="libDel" title="Delete from your images" onClick={() => removeFromLibrary(it.id)}>×</button>
              </span>; })}
            </div>}
            <input type="file" accept="image/*,video/*" multiple onChange={handleScrollImages} />
            {edit.scroll.images.length > 0 && <>
              <div className="rangeRow"><span>Size</span><input type="range" min="0.2" max="1" step="0.02" value={edit.scroll.width ?? 1} onChange={e => setScroll(p => ({ ...p, width: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Across</span><input type="range" min="0" max="100" step="1" value={edit.scroll.x ?? 50} onChange={e => setScroll(p => ({ ...p, x: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Opacity</span><input type="range" min="0.1" max="1" step="0.05" value={edit.scroll.opacity ?? 1} onChange={e => setScroll(p => ({ ...p, opacity: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Speed</span><input type="range" min="0.02" max="0.6" step="0.01" value={edit.scroll.speed} onChange={e => setScroll(p => ({ ...p, speed: Number(e.target.value) }))} /></div>
              <div className="rangeRow"><span>Gap</span><input type="range" min="0" max="12" step="0.5" value={edit.scroll.gap} onChange={e => setScroll(p => ({ ...p, gap: Number(e.target.value) }))} /></div>
              <label className="check"><input type="checkbox" checked={edit.scroll.loop} onChange={e => setScroll(p => ({ ...p, loop: e.target.checked }))} /> Loop forever</label>
              <button className="btn full" onClick={clearScroll}>Remove all scroll media</button>
            </>}

            <label style={{ marginTop: 16 }}>④ Background</label>
            <label className="check"><input type="checkbox" checked={edit.bgOn} onChange={e => setBgOn(e.target.checked)} /> Solid background color (behind everything)</label>
            {edit.bgOn && <div className="swatches" style={{ marginTop: 6 }}>
              {['#0A0806', '#FFFFFF', '#E8251A', '#C8A35F', '#1B3A2B', '#10243B'].map(c => <button key={c} style={{ background: c }} className={edit.bgColor === c ? 'active' : ''} onClick={() => setBgColor(c)} />)}
              <input type="color" value={edit.bgColor} onChange={e => setBgColor(e.target.value)} />
            </div>}

            <p className="small" style={{ marginTop: 14 }}>"Global" sets the look for the whole video; pick a Beat to give just that beat its own visual. Turn the video off on a beat to show only an image or the film-scroll there.</p>
            <button className="btn full" onClick={handleDownloadImage} style={{ marginTop: 6 }}>Download image (PNG) — carousel slide</button>
            <button className="btn full" onClick={resetLayers} style={{ marginTop: 6 }}>Reset {editTarget === 'global' ? 'all' : 'this beat\u2019s'} layers</button>
          </>}
        </section>

        <section>
          <h2><Volume2 size={17}/> Captions / Subtitles</h2>
          <p className="small">A separate layer from your creative text. Captions follow the spoken words for sound-off viewing and accessibility — they don't pull from your beats.</p>
          <label className="check"><input type="checkbox" checked={showCaptions} onChange={e => setShowCaptions(e.target.checked)} /> Show captions</label>
          <button className="btn gold full" onClick={transcribeAudio} disabled={transcribing || !videoFile}><Volume2 size={15}/>{transcribing ? 'Transcribing…' : 'Transcribe video audio'}</button>
          <div className="quality" style={{ marginTop: 8 }}>
            <span className="small" style={{ display: 'block', marginBottom: 4, opacity: 0.8 }}>Transcription quality</span>
            {Object.entries(TRANSCRIBE_MODELS).map(([k, m]) => (
              <label key={k} className="check"><input type="radio" name="tq" checked={transcribeQuality === k} disabled={transcribing} onChange={() => setTranscribeQuality(k)} /> {m.label}{k === 'max' ? ' (recommended)' : ''}</label>
            ))}
            <p className="small" style={{ marginTop: 4 }}>{TRANSCRIBE_MODELS[transcribeQuality].note}</p>
          </div>
          {transcribeStatus && <p className="small" style={{ marginTop: 8 }}>{transcribeStatus}</p>}
          {!videoFile && <p className="small">Upload a clip first, then transcribe — or add caption lines by hand below.</p>}
          <div className="capList">
            {captionTrack.length === 0 && <p className="small">No caption lines yet.</p>}
            {captionTrack.map((c, i) => (
              <div className="capRow" key={i}>
                <div className="capTimes">
                  <input type="number" step="0.1" value={c.start} onChange={e => updateCaption(i, { start: Number(e.target.value) })} />
                  <span>→</span>
                  <input type="number" step="0.1" value={c.end} onChange={e => updateCaption(i, { end: Number(e.target.value) })} />
                  <button onClick={() => removeCaption(i)} title="Delete"><Trash2 size={13}/></button>
                </div>
                <input value={c.text} placeholder="caption line" onChange={e => updateCaption(i, { text: e.target.value })} />
              </div>
            ))}
          </div>
          <div className="capActions">
            <button className="btn" onClick={addCaption}><Plus size={14}/> Add line</button>
            {captionTrack.length > 0 && <button className="btn" onClick={clearCaptions}>Clear all</button>}
          </div>
          <label>Caption Preset<select defaultValue="" onChange={e => { if (e.target.value) applyCaptionPreset(e.target.value); }}><option value="">Choose a preset…</option>{Object.keys(CAPTION_PRESETS).map(k => <option key={k} value={k}>{k}</option>)}</select></label>
          <label>Sync Mode<select value={captionMode} onChange={e => setCaptionMode(e.target.value)}><option value="karaoke">Karaoke — highlight each word</option><option value="phrase">Phrase — 3–5 words at a time</option><option value="full">Full — whole sentence</option></select></label>
          <label>Caption Style<select value={captionStyle} onChange={e => setCaptionStyle(e.target.value)}><option value="classic">Classic — white + black outline</option><option value="dynamic">Dynamic — bold + light word mix</option><option value="highlight">Highlight — color key word</option></select></label>
          <label className="check"><input type="checkbox" checked={captionHighlightOn} onChange={e => setCaptionHighlightOn(e.target.checked)} /> Color word box on</label>
          <label className="check"><input type="checkbox" checked={captionBox} onChange={e => setCaptionBox(e.target.checked)} /> Background box behind captions</label>
          <label className="check"><input type="checkbox" checked={captionUpper} onChange={e => setCaptionUpper(e.target.checked)} /> Uppercase captions</label>
          <label>Caption Size<input type="range" min="0.7" max="2.2" step="0.05" value={fontSizes.caption} onChange={e => setFontSizes(f => ({ ...f, caption: Number(e.target.value) }))} /></label>
          <label>Caption Line Height<input type="range" min="0.9" max="1.7" step="0.02" value={captionLH} onChange={e => setCaptionLH(Number(e.target.value))} /></label>
          <label>Caption Height<input type="range" min="0.05" max="0.45" step="0.01" value={captionPos} onChange={e => setCaptionPos(Number(e.target.value))} disabled={!!SAFE_ZONES[safeZone]} /></label>
          <p className="small">{SAFE_ZONES[safeZone] ? 'Using the safe-zone caption height. Set Safe Zone to “Off” to adjust manually.' : 'Distance from the bottom. Higher keeps captions out of the platform UI and your clip’s own lower-third.'}</p>
        </section>

        <section>
          <h2><Film size={17}/> Export Video</h2>
          <p>Burns the animated text and captions onto your clip and downloads a finished file.</p>
          <label className="label" style={{ marginTop: 4 }}>Quality</label>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <button className={`btn${exportQuality === 'source' ? ' gold' : ''}`} onClick={() => setExportQuality('source')} disabled={exporting}>Source Quality</button>
            <button className={`btn${exportQuality === 'stable' ? ' gold' : ''}`} onClick={() => setExportQuality('stable')} disabled={exporting}>Stable · 720p</button>
            <button className={`btn${exportQuality === 'full' ? ' gold' : ''}`} onClick={() => setExportQuality('full')} disabled={exporting}>Full HD · 1080p</button>
          </div>
          <label className="check"><input type="checkbox" checked={fullAudioOn} onChange={e => setFullAudioOn(e.target.checked)} /> Audio on full-video export</label>
          <label className="check"><input type="checkbox" checked={beatAudioDefault} onChange={e => { setBeatAudioDefault(e.target.checked); setSegments(prev => prev.map(seg => ({ ...seg, audioOn: e.target.checked }))); }} /> Audio on beat/carousel videos by default</label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn gold" onClick={() => handleExport(true)} disabled={exporting || !hasExportable}><Film size={16}/>{exporting ? `Exporting ${exportPct}%` : 'Export Full MP4'}</button>
            <button className="btn" onClick={() => handleExport(false)} disabled={exporting || !hasExportable}><Film size={16}/>{exporting ? `Exporting ${exportPct}%` : 'Export Full WebM'}</button>
            <button className="btn gold" onClick={() => handleExportBeatVideos(true)} disabled={exporting || !hasExportable}><Film size={16}/>Carousel MP4s ZIP</button>
            <button className="btn" onClick={handleExportCarouselImages} disabled={exporting || !hasExportable}><Download size={16}/>Carousel PNGs ZIP</button>
            <button className="btn" onClick={() => handleExportBeatVideos(false)} disabled={exporting || !hasExportable}><Film size={16}/>Beat WebMs ZIP</button>
          </div>
          <p className="small" style={{ marginTop: 6 }}><b>Source Quality</b> uses the uploaded video dimensions when possible. <b>MP4</b> — makes a real MP4 in your browser; works best in <b>Chrome</b>, and on other browsers it saves as WebM. Either way, you can turn a WebM into an Instagram-ready MP4 free at <b>FreeConvert.com</b> or CloudConvert. If an export ever stalls or the tab crashes, switch <b>Quality</b> to <b>Stable</b> below.</p>
          {exporting && <div className="progress"><span style={{ width: `${exportPct}%` }} /></div>}
          {exportNote && <p className="small" style={{ marginTop: 8 }}>{exportNote}</p>}
          {/Chrome|Chromium|CriOS|Edg|OPR/.test(navigator.userAgent || '') && <p className="small" style={{ marginTop: 6, opacity: 0.8 }}>On <b>Chrome</b>, full-HD video export is memory-heavy and can crash the tab on longer clips. Keep <b>Quality: Stable</b> for reliable exports here, or use <b>Firefox</b> if you need Full HD.</p>}
          <p className="small" style={{ marginTop: 10 }}><button className="linklike" onClick={exportJson}>Save project (.json)</button> — a full backup of your script, beats, captions &amp; settings. Save it before switching browsers or computers.</p>
          <label className="small" style={{ display: 'block', marginTop: 6 }}>Load a saved project: <input type="file" accept="application/json,.json" onChange={e => { const f = e.target.files && e.target.files[0]; importJson(f); e.target.value = ''; }} /></label>
          <p className="small" style={{ marginTop: 6, opacity: 0.6 }}><button className="linklike" onClick={signOutLicense}>Remove license from this device</button></p>
        </section>
      </aside>

      <section className="stagePanel panel">
        <button className="helpBtn" onClick={() => setShowHelp(true)}>? How it works</button>
        {showHelp && <div className="helpPop" onClick={() => setShowHelp(false)}>
          <div className="helpCard" onClick={e => e.stopPropagation()}>
            <button className="helpClose" onClick={() => setShowHelp(false)} aria-label="Close">×</button>
            <h3>How it works</h3>
            <ol>
              <li><b>Beats</b> (right) are your on-screen text moments. Hit <b>Preview</b> on a beat to jump the playhead there.</li>
              <li><b>Layer order</b> (top of Background &amp; Layers): the top item shows in front, the ones below sit behind it. Use the ↑ ↓ arrows.</li>
              <li>Want the <b>same look the whole video?</b> Leave <b>Editing: Global</b>. Want a beat to look different? Pick that <b>Beat</b> → <b>Customize this beat</b>.</li>
              <li><b>Show the video</b> toggle: on = your clip plays through; turn it off on a beat and that beat shows only your image or film-scroll.</li>
              <li><b>Image &amp; Film-scroll:</b> add a picture once — it lands in your library — then click a thumbnail to place it. <b>Size / Across / Up-Down</b> move and resize it, or just drag it on the preview.</li>
              <li><b>Captions</b> are separate from beats — set them in the Captions / Subtitles panel.</li>
              <li>Happy with it? Hit <b>Export</b> up top to download the finished video.</li>
            </ol>
            <p className="small" style={{ marginTop: 4 }}>Tip: don't worry about getting colors or sizes perfect first — move one slider, watch the preview, adjust.</p>
          </div>
        </div>}
        <div className="stageHost" ref={stageHostRef} style={{ overflow: 'auto' }}>
          <div className={`stageWrap ${cineClass}`} style={{ width: stageBox.w * previewZoom, height: stageBox.h * previewZoom, flex: '0 0 auto', ['--cine-strength']: cineStrength / 100 }}>
            <div className="bgFill" style={{ position: 'absolute', inset: 0, background: bgOn ? bgColor : '#0A0806' }} />
            <div className="cineLightOverlay" />
            <div className="cineGrainOverlay" />
            {active && behindLine.on && (behindLine.text || '').trim() && (
              <div
                className={`freeText behindLine motion-${motion.replace(/\s+/g, '').toLowerCase()}`}
                style={{ position: 'absolute', left: `${behindLine.xN * 100}%`, top: `${behindLine.yN * 100}%`, transform: 'translate(-50%,-50%)', maxWidth: 'none', width: 'max-content', textAlign: behindLine.align || 'center', cursor: 'grab', pointerEvents: 'auto', color: behindLine.color, fontFamily: behindLine.font, fontWeight: behindLine.weight, fontStyle: behindLine.italic ? 'italic' : 'normal', textTransform: behindLine.upper ? 'uppercase' : 'none', fontSize: `${behindLine.sizeN * 100}cqh`, lineHeight: 1.05, textShadow: '0 2px 14px rgba(0,0,0,.45)', whiteSpace: 'pre', wordBreak: 'normal', zIndex: 5 }}
                onPointerDown={dragBehindLine}
                title="Drag to position behind the video"
              >
                <span>{behindLine.text}</span>
              </div>
            )}
            {layerOrder.map((type, mediaIndex) => {
              if (type === 'scroll') return scrollBlock ? React.cloneElement(scrollBlock, { key: 'scroll', style: { ...scrollBlock.props.style, zIndex: 10 + mediaIndex } }) : null;
              if (type === 'image') return (imgLayer.on && imgLayer.src)
                ? <img key="image" src={imgLayer.src} alt="" style={{ ...imgLayerStyle, zIndex: 10 + mediaIndex, pointerEvents: 'auto', cursor: 'grab' }} onPointerDown={e => dragLayer(e, 'image')} />
                : null;
              if (type === 'video') return videoUrl
                ? <video key="video" ref={videoRef} src={videoUrl} className="video" style={{ ...(videoBox.full ? {} : videoBoxStyle), zIndex: 10 + mediaIndex, cursor: videoBox.full ? 'default' : 'grab', opacity: videoBox.on === false ? 0 : 1, pointerEvents: (videoBox.full || videoBox.on === false) ? 'none' : 'auto' }} onPointerDown={(videoBox.full || videoBox.on === false) ? undefined : (e => dragLayer(e, 'video'))} onEnded={() => setPlaying(false)} onLoadedMetadata={e => { const d = e.target.duration || 0; setVideoDur(d); if (d && !didDistributeRef.current) { distributeTo(d); didDistributeRef.current = true; } }} />
                : null;
              return null;
            })}
            {active && (() => {
              // v92 — free-text pieces replace the eyebrow/main/focus/sub stack.
              const renderPiece = (p) => (
                <div key={p.id}
                  className={`freeText motion-${motion.replace(/\s+/g, '').toLowerCase()} ${selPieceId === p.id ? 'sel' : ''}`}
                  style={{ position: 'absolute', left: `${p.xN * 100}%`, top: `${p.yN * 100}%`, transform: 'translate(-50%,-50%)', maxWidth: 'none', width: 'max-content', textAlign: p.align || 'center', cursor: 'grab', pointerEvents: 'auto', color: p.color, fontFamily: p.font, fontWeight: p.weight, fontStyle: p.italic ? 'italic' : 'normal', textTransform: p.upper ? 'uppercase' : 'none', fontSize: `${p.sizeN * 100}cqh`, lineHeight: .92, textShadow: '0 2px 14px rgba(0,0,0,.45)', whiteSpace: 'pre', wordBreak: 'normal', display: 'flex', flexDirection: 'column', alignItems: p.align === 'left' ? 'flex-start' : p.align === 'right' ? 'flex-end' : 'center', gap: '.03em' }}
                  onPointerDown={(e) => dragPiece(e, p.id)}>
                  {String(p.text || ' ').split(/\r?\n/).map((line, i) => <span key={i} style={p.bgOn ? { display: 'block', width: 'max-content', background: p.bgColor, padding: '.06em .36em', borderRadius: '.16em', lineHeight: .92 } : { display: 'block', width: 'max-content', lineHeight: .92 }}>{line || ' '}</span>)}
                </div>
              );
              const behind = activeTexts.filter(p => p.layer === 'behind');
              const front = activeTexts.filter(p => p.layer !== 'behind');
              return (
                <React.Fragment key={`free-${activeIndex}-${motion}`}>
                  {behind.length > 0 && <div className="freeTextLayer behind" style={{ position: 'absolute', inset: 0, zIndex: 5, pointerEvents: 'none' }}>{behind.map(renderPiece)}</div>}
                  <div className="freeTextLayer front" style={{ position: 'absolute', inset: 0, zIndex: 30, pointerEvents: 'none' }}>{front.map(renderPiece)}</div>
                </React.Fragment>
              );
            })()}
            {showCaptions && cc && <CaptionLine caption={cc.text} highlight={cc.highlight} words={cc.words} now={currentTime} mode={captionMode} upper={captionUpper} styleMode={captionStyle} boxOn={captionHighlightOn} boxed={captionBox} lineHeight={captionLH} accent={captionColor} fontFamily={fp.caption} accentFamily={fp.focus} accentStyle={fp.focusStyle} bottom={capBottom} fontSize={`${TYPE_BASE.caption * fontSizes.caption}cqmin`} />}
            {showHandle && (handleText || '').trim() && (() => {
              const a = HANDLE_ANCHORS[handlePos] || HANDLE_ANCHORS.bottom;
              const tx = a.align === 'left' ? '0%' : a.align === 'right' ? '-100%' : '-50%';
              return <div className="handleMark" style={{ position:'absolute', left:`${a.x*100}%`, top:`${a.y*100}%`, transform:`translate(${tx}, -50%)`, color: handleColor, fontFamily: fp.caption, fontWeight: 600, fontSize:`${HANDLE_TYPE * handleSize}cqmin`, letterSpacing:'0.02em', whiteSpace:'nowrap', pointerEvents:'none', textShadow:'0 0.2cqmin 0.7cqmin rgba(0,0,0,0.6)', zIndex:50 }}>{handleText}</div>;
            })()}
            {SAFE_ZONES[safeZone] && <SafeZoneGuides zone={SAFE_ZONES[safeZone]} label={safeZone} />}
          </div>
        </div>
        <div className="transport">
          <button className="btn" onClick={togglePlay}>{playing ? <Pause size={16}/> : <Play size={16}/>} {playing ? 'Pause' : 'Play'}</button>
          <input type="range" min="0" max={(videoRef.current && videoRef.current.duration) || totalDur} step="0.05" value={currentTime} onChange={e => scrubTo(Number(e.target.value))} />
          <span>{currentTime.toFixed(1)}s</span>
          <button className="btn" onClick={() => playSfx(sfx)}><Volume2 size={16}/> Test SFX</button>
        </div>
        <div className="previewBar">
          <span className="pvLabel">Preview</span>
          <select value={previewZoom} onChange={e => setPreviewZoom(Number(e.target.value))}>
            {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map(z => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}
          </select>
          <button className="btn" onClick={() => { setPreviewZoom(1); setFitTick(t => t + 1); }}>Fit</button>
          <button className="btn" onClick={() => { setPreviewZoom(1); setFitTick(t => t + 1); const h = stageHostRef.current; if (h) { h.scrollTop = 0; h.scrollLeft = 0; } }}>Reset View</button>
          <span className="pvHint">Ctrl+0 to fit</span>
        </div>
        <Timeline segments={segments} total={timelineTotal} current={currentTime} activeIndex={activeIndex} onChange={(i, patch) => setSegments(prev => enforceNoOverlap(prev.map((s, idx) => idx === i ? cleanSegmentTiming({ ...s, ...patch }) : cleanSegmentTiming(s)), i))} onScrub={scrubTo} />
      </section>

      <aside className="panel segmentPanel">
        <div className="segHead"><h2>Creative Overlay Text</h2><div className="segHeadBtns"><button className="btn" onClick={autoHighlightAll} title="Auto-pick the strongest word to color in each beat"><Sparkles size={13}/> Auto-highlight</button><button className="btn" onClick={addSegment}><Plus size={14}/> Add</button></div></div>
        <p className="small beatNote">Your authored message — hook, headline, focus, subline. Each beat is one on-screen text moment. {videoUrl ? 'Using your video length.' : 'No video loaded — using a default timeline.'} Edit Start/End to retime a beat. Click <b>Preview</b> on any beat to jump the playhead there. Captions are separate — set them in the Captions / Subtitles panel.</p>
        {active && <div className="tpWrap">
          <div className="behindLinePanel">
            <div className="tpBgRow">
              <div>
                <h2 style={{ margin: 0 }}>Behind Video Text</h2>
                <div className="small" style={{ marginTop: 3 }}>One optional line that always stays under the video and other media.</div>
              </div>
              <button className={`tpSwitch ${behindLine.on ? 'on' : ''}`} onClick={() => updateBehindLine({ on: !behindLine.on })} aria-label="Behind video text on/off" />
            </div>
            {behindLine.on && <div className="tpInsp" style={{ marginTop: 10 }}>
              <label className="label">Text</label>
              <input type="text" value={behindLine.text} onChange={e => updateBehindLine({ text: e.target.value })} placeholder="Type one line" />
              <div className="small" style={{ marginTop: 6 }}>Drag it directly on the preview to position it.</div>
              <ColorRow label="Text color" value={behindLine.color} set={(v) => updateBehindLine({ color: v })} />
              <div className="rangeRow"><span>Size</span><input type="range" min="0.02" max="0.18" step="0.005" value={behindLine.sizeN} onChange={e => updateBehindLine({ sizeN: Number(e.target.value) })} /></div>
              <label className="check"><input type="checkbox" checked={!!behindLine.upper} onChange={e => updateBehindLine({ upper: e.target.checked })} /> ALL CAPS</label>
            </div>}
          </div>
          <div className="tpHead"><h2>Text Pieces</h2><span className="tpCount">{activeTexts.length} / {MAX_TEXTS} · Beat {activeIndex + 1}</span></div>
          <button className="tpAdd" onClick={addPiece} disabled={activeTexts.length >= MAX_TEXTS}>+ Add Text</button>
          <div className="tpList">
            {activeTexts.length === 0 && <div className="tpEmpty">No text on this beat yet. Hit “+ Add Text”, or paste a script in Auto Frame.</div>}
            {activeTexts.map(p => (
              <div key={p.id} className={`tpRow ${selPieceId === p.id ? 'sel' : ''}`} onClick={() => setSelPieceId(p.id)}>
                <b>{p.text || '(empty)'}</b>
                <span className={`tpTag ${p.layer === 'behind' ? 'behind' : ''}`}>{p.layer === 'behind' ? 'behind' : 'front'}</span>
                <button className="tpDel" title="Delete" onClick={(e) => { e.stopPropagation(); deletePiece(p.id); }}>✕</button>
              </div>
            ))}
          </div>
          {selPiece && <div className="tpInsp">
            <label className="label">Text</label>
            <textarea rows={2} value={selPiece.text} onChange={e => updatePiece(selPiece.id, { text: e.target.value })} placeholder="Type, then drag it on the preview" />
            <label className="label">Layer — relative to the video</label>
            <div className="seg">
              <button className={selPiece.layer !== 'behind' ? 'active' : ''} onClick={() => updatePiece(selPiece.id, { layer: 'front' })}>In front</button>
              <button className={selPiece.layer === 'behind' ? 'active' : ''} onClick={() => updatePiece(selPiece.id, { layer: 'behind' })}>Behind</button>
            </div>
            <div className="tpBgRow"><span style={{ fontSize: 12, color: '#cfc9dd' }}>Background box</span>
              <button className={`tpSwitch ${selPiece.bgOn ? 'on' : ''}`} onClick={() => updatePiece(selPiece.id, { bgOn: !selPiece.bgOn })} aria-label="Background on/off" /></div>
            {selPiece.bgOn && <ColorRow label="Box color" value={selPiece.bgColor} set={(v) => updatePiece(selPiece.id, { bgColor: v })} />}
            <ColorRow label="Text color" value={selPiece.color} set={(v) => updatePiece(selPiece.id, { color: v })} />
            <div className="rangeRow"><span>Size</span><input type="range" min="0.02" max="0.18" step="0.005" value={selPiece.sizeN} onChange={e => updatePiece(selPiece.id, { sizeN: Number(e.target.value) })} /></div>
            <label className="label">Font</label>
            <select value={selPiece.font} onChange={e => updatePiece(selPiece.id, { font: e.target.value })}>
              {['Montserrat', 'Oswald', 'Anton', 'Bebas Neue', 'Open Sauce Sans', 'Playfair Display', 'Newsreader', 'Inter', 'Fraunces', 'DM Serif Display'].map(f => <option key={f} value={f}>{f}</option>)}
            </select>
            <label className="check"><input type="checkbox" checked={!!selPiece.upper} onChange={e => updatePiece(selPiece.id, { upper: e.target.checked })} /> ALL CAPS</label>
            <label className="check"><input type="checkbox" checked={!!selPiece.italic} onChange={e => updatePiece(selPiece.id, { italic: e.target.checked })} /> Italic</label>
          </div>}
        </div>}
        <p className="small" style={{ opacity: 0.7 }}>✓ Your text, beats &amp; captions save automatically in this browser. Re-open and they'll be here (you'll just re-pick the video). <button className="linklike" onClick={() => { if (window.confirm('Clear all text, beats, and captions and start blank? Your video stays loaded.')) startFresh(); }}>Start fresh</button></p>
        <button className="btn full" onClick={distributeAcrossVideo}>Fit beats evenly across the {videoUrl ? 'video' : 'reel'}</button>
        <div className="cinematicMini">
          <h2>✦ Cinematic Pass</h2>
          <p>Story locked. Now make each beat feel intentional. These controls are beat-aware through the left Background & Layers editor.</p>
          <div className="moodGrid">
            {["Debbie's Stack",'Focused Clarity','Documentary','Editorial','Authority','Luxury Dark','Raw TikTok'].map(m => <button key={m} onClick={() => applyCinematicPreset(m)}>{m}</button>)}
          </div>
        </div>
        <div className="segments">
          {segments.map((s, i) => <div className={`segment ${i === activeIndex ? 'live' : ''}`} key={i}>
            <div className="segTop"><b>Beat {i + 1}</b><button className="beatPrev" title="Jump the preview to this beat" onClick={() => scrubTo(Number(s.start) + 0.05)}><Play size={12}/> Preview</button><label><input type="checkbox" checked={!!s.hook} onChange={e => updateSegment(i, 'hook', e.target.checked)} /> Hook</label><label><input type="checkbox" checked={s.audioOn !== false} onChange={e => updateSegment(i, 'audioOn', e.target.checked)} /> Audio</label><button onClick={() => deleteSegment(i)}><Trash2 size={14}/></button></div>
            <div className="timeGrid3">
              <label className="mini">Start<input value={s.start} onChange={e => updateSegment(i, 'start', e.target.value)} /></label>
              <label className="mini">End<input value={s.end} onChange={e => updateSegment(i, 'end', e.target.value)} /></label>
              <label className="mini">Length<input value={(Math.max(0, Number(s.end) - Number(s.start)) || 0).toFixed(1)} readOnly className="ro" /></label>
            </div>
            <input value={s.eyebrow} onChange={e => updateSegment(i, 'eyebrow', e.target.value)} placeholder="Eyebrow" />
            <textarea value={s.main} onChange={e => updateSegment(i, 'main', e.target.value)} placeholder="Main — Enter for a line break · *word* colors it · **word** colors + enlarges" rows={2} />
            <input value={s.focus} onChange={e => updateSegment(i, 'focus', e.target.value)} placeholder="Focus" />
            <input value={s.sub} onChange={e => updateSegment(i, 'sub', e.target.value)} placeholder="Subline" />
          </div>)}
        </div>
      </aside>
    </main>
  </div>;
}

function Timeline({ segments, total, current, activeIndex, onChange, onScrub }) {
  const ref = useRef(null);
  const T = Math.max(Number(total) || 0, 0.1);
  function px2t(clientX) {
    const r = ref.current.getBoundingClientRect();
    return Math.max(0, Math.min(T, ((clientX - r.left) / Math.max(1, r.width)) * T));
  }
  function startDrag(e, i, mode) {
    e.preventDefault(); e.stopPropagation();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch (_err) {}
    const s = segments[i];
    const t0 = px2t(e.clientX);
    const base = { start: Number(s.start) || 0, end: Number(s.end) || 0 };
    const len = Math.max(0.3, base.end - base.start);
    let didMove = false;
    const move = (ev) => {
      didMove = true;
      ev.preventDefault?.();
      const dt = px2t(ev.clientX) - t0;
      if (mode === 'move') {
        let ns = Math.max(0, base.start + dt); let ne = ns + len;
        if (ne > T) { ne = T; ns = Math.max(0, ne - len); }
        onChange(i, { start: Number(ns.toFixed(2)), end: Number(ne.toFixed(2)) });
      } else if (mode === 'end') {
        // Right gold edge: can stretch all the way to the end of the reel.
        const ne = Math.max(base.start + 0.3, Math.min(T, base.end + dt));
        onChange(i, { end: Number(ne.toFixed(2)) });
      } else if (mode === 'start') {
        // Left gold edge: can stretch all the way back to 0.
        const ns = Math.max(0, Math.min(base.end - 0.3, base.start + dt));
        onChange(i, { start: Number(ns.toFixed(2)) });
      }
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!didMove && mode === 'move') onScrub(Number(s.start) + 0.05);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up, { once: true });
  }
  return <div className="timeline">
    <div className="tlTrack" ref={ref} onPointerDown={e => { if (e.target === e.currentTarget) onScrub(px2t(e.clientX)); }}>
      {segments.map((s, i) => {
        const left = (Number(s.start) / T) * 100;
        const w = Math.max(2.4, ((Number(s.end) - Number(s.start)) / T) * 100);
        return <div key={i} className={`tlBlock ${i === activeIndex ? 'live' : ''}`} style={{ left: left + '%', width: w + '%' }}
          onPointerDown={e => startDrag(e, i, 'move')} title={`Beat ${i + 1} · drag middle to move · drag gold edges to resize`}>
          <span className="tlGrip tlGripL" onPointerDown={e => startDrag(e, i, 'start')} title="Drag left edge" />
          <span className="tlLabel">{i + 1}</span>
          <span className="tlGrip tlGripR" onPointerDown={e => startDrag(e, i, 'end')} title="Drag right edge" />
        </div>;
      })}
      <div className="tlPlayhead" style={{ left: (Math.min(current, T) / T) * 100 + '%' }} />
    </div>
    <div className="tlScale"><span>0s</span><span>drag gold edges to resize · drag middle to move</span><span>{T.toFixed(1)}s</span></div>
  </div>;
}

function ColorRow({ label, value, set }) {
  return <div className="colorRow">
    <div className="label" style={{ margin: '8px 0 4px' }}>{label}</div>
    <div className="swatches">
      {COLORS.map(c => <button key={c} className={value === c ? 'active' : ''} style={{ background: c }} onClick={() => set(c)} />)}
      <input type="color" value={value} onChange={e => set(e.target.value)} />
    </div>
  </div>;
}


// v91 — robust cue picker. Mirrored EXACTLY in export.js (pickActiveCueExport).
// Picks the LATEST cue that has started, clamped so it never shows past the next
// cue's start, so a single corrupted/overlong cue can't freeze and shadow the rest.
function pickActiveCue(list, now) {
  const cues = (Array.isArray(list) ? list : [])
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

function getActiveCaption({ cues, now, styleMode, highlightOn }) {
  const c = pickActiveCue(cues, now);
  if (!c || !c.text) return null;
  const hl = ((styleMode === 'highlight' || styleMode === 'dynamic') && highlightOn) ? bestHighlight(c.text, '', '') : '';
  return { text: c.text, highlight: hl, words: c.words || null };
}

function CaptionLine({ caption, highlight, words, now, mode, upper, styleMode, boxOn, boxed, lineHeight, accent, fontFamily, accentFamily, accentStyle, bottom = 0.07, fontSize }) {
  const cased = (val) => upper ? String(val || '').toUpperCase() : String(val || '');
  const text = cased(caption || '').replace(/\s+/g, ' ').trim();
  const key = String(highlight || '').trim();
  const style = { fontFamily, bottom: `${bottom * 100}%`, fontSize, lineHeight: Number(lineHeight) || undefined };
  const boxCls = boxed ? ' cap-boxed' : '';
  if (!text) return null;

  const cleanWord = (w) => String(w || '').replace(/[^A-Za-z0-9'’]/g, '').toLowerCase();
  const isActiveWord = (wd) => words && Number.isFinite(Number(wd.start)) && Number.isFinite(Number(wd.end)) && now >= Number(wd.start) && now < Number(wd.end);

  // Captions App style: short rolling phrases with a strong light/bold contrast.
  // This intentionally looks more like modern caption apps: small helper words,
  // large bold focus words, white type, black outline/shadow, no heavy box.
  if (styleMode === 'dynamic') {
    const source = (words && words.length)
      ? words.map(w => ({ raw: cased(w.w), active: isActiveWord(w) }))
      : text.split(/\s+/).filter(Boolean).map(w => ({ raw: w, active: false }));

    const meaningful = source
      .map((item, i) => ({ ...item, i, clean: cleanWord(item.raw) }))
      .filter(item => item.clean && !STOPWORDS.has(item.clean));
    const activeClean = source.find(item => item.active)?.raw ? cleanWord(source.find(item => item.active).raw) : '';
    const longest = meaningful.slice().sort((a, b) => b.clean.length - a.clean.length)[0]?.clean || '';
    const second = meaningful.slice().sort((a, b) => b.clean.length - a.clean.length)[1]?.clean || '';
    const keyClean = cleanWord(key);

    return <div className={`caption caption-dynamic caption-app caption-app-focus${boxCls}`} style={{ ...style, fontFamily: `'${fontFamily}', sans-serif` }}>
      {source.map((item, i) => {
        const clean = cleanWord(item.raw);
        const isKey = boxOn && keyClean && clean === keyClean;
        const isFocus = item.active || isKey || clean === activeClean || clean === longest || clean === second || (clean.length >= 6 && !STOPWORDS.has(clean));
        return <span key={i} className={`${isFocus ? 'cap-strong' : 'cap-soft'} ${item.active ? 'cap-active' : ''}`} style={isFocus && accentFamily ? { fontFamily: `'${accentFamily}', serif`, fontStyle: accentStyle || 'normal' } : undefined}>{item.raw}{i < source.length - 1 ? ' ' : ''}</span>;
      })}
    </div>;
  }

  // Highlight word box takes precedence over karaoke timing.
  if (styleMode === 'highlight' && boxOn && key) {
    const escaped = cased(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const parts = text.split(new RegExp(`(${escaped})`, 'ig'));
    return <div className={`caption caption-highlight caption-app${boxCls}`} style={style}>
      {parts.map((part, i) => part.toLowerCase() === cased(key).toLowerCase() ? <span key={i} className="caption-word-box" style={{ backgroundColor: accent }}>{part}</span> : <span key={i}>{part}</span>)}
    </div>;
  }

  // Karaoke: the current spoken word is emphasized.
  if (mode === 'karaoke' && words && words.length) {
    return <div className={`caption caption-karaoke caption-app${boxCls}`} style={style}>
      {words.map((wd, i) => {
        const active = isActiveWord(wd);
        const passed = now >= Number(wd.end);
        return <span key={i} className={`kw ${active ? 'kw-active' : passed ? 'kw-passed' : 'kw-future'}`} style={active ? { color: accent } : undefined}>{cased(wd.w)}{i < words.length - 1 ? ' ' : ''}</span>;
      })}
    </div>;
  }

  return <div className={`caption caption-classic caption-app${boxCls}`} style={style}>{text}</div>;
}

function SafeZoneGuides({ zone, label }) {
  return <div className="safezones" aria-hidden="true">
    <div className="sz-band sz-top" style={{ height: `${zone.top * 100}%` }} />
    <div className="sz-band sz-bottom" style={{ height: `${zone.bottom * 100}%` }} />
    <div className="sz-rail sz-left" style={{ width: `${zone.left * 100}%` }} />
    <div className="sz-rail sz-right" style={{ width: `${zone.right * 100}%` }} />
    <div className="sz-label">{label} safe area</div>
  </div>;
}

function makeNoise(ac, dur) {
  const len = Math.max(1, Math.floor(ac.sampleRate * dur));
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

// Single typewriter keystroke: broadband noise click + a small mechanical tick.
function keyClick(ac, t, dest) {
  const out = dest || ac.destination;
  const dur = 0.03;
  const src = ac.createBufferSource(); src.buffer = makeNoise(ac, dur);
  const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1600 + Math.random() * 1400;
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2400 + Math.random() * 1600; bp.Q.value = 0.6;
  const g = ac.createGain();
  const v = 0.16 * (0.7 + Math.random() * 0.6);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(v, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(hp); hp.connect(bp); bp.connect(g); g.connect(out);
  src.start(t); src.stop(t + dur + 0.01);
  const o = ac.createOscillator(); const og = ac.createGain();
  o.type = 'square'; o.frequency.value = 170 + Math.random() * 80;
  og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(v * 0.3, t + 0.001); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.018);
  o.connect(og); og.connect(out); o.start(t); o.stop(t + 0.03);
}

// Short blast of wind: noise through a bandpass that sweeps up then back down.
function windGust(ac, t, dest) {
  const out = dest || ac.destination;
  const dur = 0.42;
  const src = ac.createBufferSource(); src.buffer = makeNoise(ac, dur + 0.1);
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.8;
  bp.frequency.setValueAtTime(260, t);
  bp.frequency.exponentialRampToValueAtTime(2300, t + dur * 0.55);
  bp.frequency.exponentialRampToValueAtTime(520, t + dur);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(0.34, t + dur * 0.42);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(bp); bp.connect(g); g.connect(out);
  src.start(t); src.stop(t + dur + 0.05);
}

// Heavy thump: low body with a fast pitch drop + a low impact transient.
function bigThud(ac, t, dest) {
  const out = dest || ac.destination;
  const o = ac.createOscillator(); const g = ac.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(135, t);
  o.frequency.exponentialRampToValueAtTime(42, t + 0.16);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.95, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
  o.connect(g); g.connect(out); o.start(t); o.stop(t + 0.46);
  const src = ac.createBufferSource(); src.buffer = makeNoise(ac, 0.09);
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380;
  const ng = ac.createGain();
  ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(0.6, t + 0.005); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
  src.connect(lp); lp.connect(ng); ng.connect(out); src.start(t); src.stop(t + 0.11);
}

// Black or white text for legibility on a given hex background.
function pickContrast(hex) {
  const h = String(hex || '').replace('#', '');
  if (h.length < 6) return '#fff';
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#0a0a0a' : '#fff';
}

// Split the MAIN line into display lines. Honors explicit <br> or newlines first;
// otherwise auto-balances a long multi-word phrase onto two lines at a word boundary.
// Never splits inside a word.
function splitMainLines(text) {
  const t = String(text || '');
  if (/<br\s*\/?>/i.test(t) || /\n/.test(t)) {
    return t.split(/<br\s*\/?>|\n/).map(s => s.trim()).filter(Boolean);
  }
  const words = t.trim().split(/\s+/).filter(Boolean);
  if (t.length > 12 && words.length >= 2) {
    let best = 1, bestDiff = Infinity, acc = 0;
    for (let i = 0; i < words.length - 1; i++) {
      acc += words[i].length + 1;
      const diff = Math.abs(acc - t.length / 2);
      if (diff < bestDiff) { bestDiff = diff; best = i + 1; }
    }
    return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
  }
  return [t];
}

// *word* = focus color · **word** = focus color + larger
function parseHighlights(text) {
  const out = []; const s = String(text || '');
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*)/g; let last = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), hi: false, big: false });
    if (m[2] !== undefined) out.push({ text: m[2], hi: true, big: true });
    else out.push({ text: m[3], hi: true, big: false });
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ text: s.slice(last), hi: false, big: false });
  return out.length ? out : [{ text: s, hi: false, big: false }];
}

// Re-derive even word timings for an edited caption cue (keeps karaoke/dynamic in sync).
function splitWordsEven(text, start, end) {
  const toks = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return [];
  const s = Number(start) || 0; let e = Number(end); if (!Number.isFinite(e) || e <= s) e = s + Math.max(0.6, toks.length * 0.32);
  const step = (e - s) / toks.length;
  return toks.map((w, i) => ({ w, start: +(s + i * step).toFixed(2), end: +(s + (i + 1) * step).toFixed(2) }));
}

// Turn word-level timestamps into small, synced caption cues.
// mode: 'phrase' (~4 words), 'karaoke' (~4 words, word highlight), 'full' (sentence-ish)
function buildCues(words, mode) {
  if (!words || !words.length) return [];
  const MAXW = mode === 'full' ? 9 : 6;
  const MAXD = mode === 'full' ? 4.2 : 1.7;
  const GAP = mode === 'full' ? 0.9 : 0.55;
  const cues = [];
  let cur = null;
  for (const wd of words) {
    if (!cur) { cur = { start: wd.start, end: wd.end, words: [wd] }; continue; }
    const gap = wd.start - cur.end;
    const dur = wd.end - cur.start;
    const endsSentence = /[.!?]$/.test(cur.words[cur.words.length - 1].w);
    if (cur.words.length >= MAXW || dur > MAXD || gap > GAP || (mode === 'full' && endsSentence)) {
      cues.push(cur); cur = { start: wd.start, end: wd.end, words: [wd] };
    } else { cur.words.push(wd); cur.end = wd.end; }
  }
  if (cur) cues.push(cur);
  return cues.map(c => ({ start: +c.start.toFixed(2), end: +c.end.toFixed(2), text: c.words.map(w => w.w).join(' ').replace(/\s+/g, ' ').trim(), words: c.words }));
}

// Normalize ASR output into a flat word list with timestamps (handles word- or chunk-level).
function asrToWords(out, fallbackDur) {
  const words = [];
  (out.chunks || []).forEach(c => {
    const t0 = +(c.timestamp?.[0] ?? 0);
    const t1 = +(c.timestamp?.[1] ?? t0 + 0.4);
    const toks = String(c.text || '').trim().split(/\s+/).filter(Boolean);
    if (toks.length <= 1) { if (toks[0]) words.push({ w: toks[0], start: t0, end: t1 }); }
    else { const step = (t1 - t0) / toks.length; toks.forEach((tok, i) => words.push({ w: tok, start: t0 + i * step, end: t0 + (i + 1) * step })); }
  });
  if (!words.length && out.text) {
    const toks = String(out.text).trim().split(/\s+/).filter(Boolean);
    const dur = fallbackDur || toks.length * 0.4; const step = dur / Math.max(1, toks.length);
    toks.forEach((tok, i) => words.push({ w: tok, start: i * step, end: (i + 1) * step }));
  }
  return words;
}


function wordsWithMarks(text) {
  const out = [];
  parseHighlights(text).forEach(sg => String(sg.text).split(/\s+/).filter(Boolean).forEach(w => out.push({ w, hi: sg.hi, big: sg.big })));
  return out;
}

function renderMain(text, motion, focusColor, baseDelay = 0, step = 0) {
  const lines = splitMainLines(text);
  let gi = 0;
  const styleFor = (sg) => ({ color: sg.hi ? focusColor : undefined, fontSize: sg.big ? '1.34em' : undefined });
  return lines.map((line, li) => {
    const segs = parseHighlights(line);
    let content;
    if (motion === 'Word Reveal' || motion === 'Word Drop') {
      content = [];
      segs.forEach((sg, si) => String(sg.text).split(/(\s+)/).forEach((w, wi) => {
        if (/\s+/.test(w)) content.push('\u00A0');
        else if (w) content.push(<span key={si + '-' + wi} style={{ animationDelay: `${(gi++) * 0.09}s`, ...styleFor(sg) }}>{w}</span>);
      }));
    } else {
      content = segs.map((sg, si) => <span key={si} style={styleFor(sg)}>{sg.text}</span>);
    }
    return <span key={li} className="mline" style={{ display: 'block', animationDelay: `${baseDelay + li * step}s` }}>{content}</span>;
  });
}



function LicenseGate({ onSubmit, checking, error, buyUrl }) {
  const [key, setKey] = useState('');
  return (
    <div className="licenseGate">
      <div className="licenseCard">
        <div className="brand">IN ONE GLANCE <span>CREATOR STUDIO</span></div>
        <h1>Enter your license key</h1>
        <p>This studio is for license holders. Paste the key from your purchase confirmation to unlock it on this device.</p>
        <input className="licenseInput" type="text" value={key}
          placeholder="XXXXXXXX-XXXXXXXX-XXXXXXXX-XXXXXXXX"
          onChange={e => setKey(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') onSubmit(key); }}
          disabled={checking} autoFocus />
        {error && <p className="licenseError">{error}</p>}
        <button className="btn gold full" onClick={() => onSubmit(key)} disabled={checking}>{checking ? 'Verifying…' : 'Unlock Studio'}</button>
        <p className="small" style={{ marginTop: 14 }}>Don't have a key yet? <a href={buyUrl} target="_blank" rel="noreferrer">Get access here</a>.</p>
        {FOUNDING_NOTE && <p className="small" style={{ marginTop: 4, color: 'var(--gold, #c8a35f)', fontWeight: 700 }}>{FOUNDING_NOTE}</p>}
      </div>
    </div>
  );
}

export default App;
