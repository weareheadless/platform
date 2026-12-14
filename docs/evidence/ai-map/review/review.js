/*
 * AI map review harness — plain JS, no build step, no external dependencies.
 * Opens from file:// in a browser. Relative asset paths are resolved against
 * review.html; see review-config.json for image paths and crop presets.
 *
 * DEFAULT_CONFIG mirrors review-config.json so the harness still works when a
 * browser blocks local fetch() on file:// URLs. Served over http(s), or loaded
 * through the "Load config…" button, review-config.json is authoritative.
 */
'use strict';

(function () {
  // ---------------------------------------------------------------------------
  // Defaults (keep in sync with review-config.json)
  // ---------------------------------------------------------------------------

  const DEFAULT_CONFIG = {
    schema: 'ai-map-review-config/1',
    imageWidth: 1440,
    imageHeight: 833,
    images: {
      control: { label: 'Control', paths: ['../control/.work/01-app.png', '../control/01-app.png'] },
      A: { label: 'A · Enhanced miniature', paths: ['../candidate-A-enhanced.png'] },
      B: { label: 'B · Architectural illustration', paths: ['../candidate-B-illustration.png'] },
      C: { label: 'C · Cinematic world', paths: ['../candidate-C-cinematic.png'] }
    },
    candidateOrder: ['control', 'A', 'B', 'C'],
    wipe: { start: 0.5 },
    cropPresets: [
      { id: 'roof-edges', label: 'Roof edges', x: 0.30, y: 0.41, width: 0.16, height: 0.18 },
      { id: 'canopy', label: 'Canopy', x: 0.77, y: 0.21, width: 0.16, height: 0.18 },
      { id: 'street', label: 'Street', x: 0.78, y: 0.63, width: 0.16, height: 0.18 }
    ]
  };

  const AUTOSAVE_KEY = 'ai-map-review:landmarks:v1';
  const MAX_SCALE = 8; // CSS px per image px

  // ---------------------------------------------------------------------------
  // Dashboard veil: schematic Unfolded-style layout drawn in a 1440x833 viewBox.
  // Same geometry on every image. White fills stay between 0.25 and 0.55 opacity;
  // text placeholders are dark petrol (#0e2e38). Right 40% (x >= 864) stays clear.
  // ---------------------------------------------------------------------------

  const VEIL_SVG = [
    // thin top registration line (full width)
    '<rect x="0" y="0" width="1440" height="14" fill="#ffffff" fill-opacity="0.52"/>',
    '<line x1="0" y1="14.5" x2="1440" y2="14.5" stroke="#0e2e38" stroke-opacity="0.6" stroke-width="1"/>',
    '<line x1="40" y1="14" x2="40" y2="23" stroke="#0e2e38" stroke-opacity="0.6" stroke-width="1"/>',
    '<line x1="860" y1="14" x2="860" y2="21" stroke="#0e2e38" stroke-opacity="0.4" stroke-width="1"/>',
    '<text x="52" y="9.5" class="veil-t" font-size="7.5">SITE / MAP · LAYOUT VEIL</text>',
    '<text x="1388" y="9.5" class="veil-t" font-size="7.5" text-anchor="end">LEGIBILITY TEST</text>',

    // left translucent photo / data column (x 40..440, y 40..722)
    '<rect x="40" y="40" width="400" height="682" fill="#ffffff" fill-opacity="0.44"/>',
    '<rect x="40" y="40" width="400" height="682" fill="none" stroke="#0e2e38" stroke-opacity="0.35" stroke-width="1"/>',

    // left hairlines
    '<line x1="24" y1="28" x2="24" y2="734" stroke="#0e2e38" stroke-opacity="0.55" stroke-width="1"/>',
    '<line x1="24" y1="28" x2="40" y2="28" stroke="#0e2e38" stroke-opacity="0.55" stroke-width="1"/>',
    '<line x1="456" y1="28" x2="456" y2="722" stroke="#0e2e38" stroke-opacity="0.35" stroke-width="1"/>',
    '<line x1="456" y1="28" x2="440" y2="28" stroke="#0e2e38" stroke-opacity="0.35" stroke-width="1"/>',

    // photo placeholder inside column
    '<rect x="64" y="64" width="352" height="224" fill="#0e2e38" fill-opacity="0.10" stroke="#0e2e38" stroke-opacity="0.4" stroke-width="1"/>',
    '<line x1="64" y1="64" x2="416" y2="288" stroke="#0e2e38" stroke-opacity="0.16" stroke-width="1"/>',
    '<line x1="416" y1="64" x2="64" y2="288" stroke="#0e2e38" stroke-opacity="0.16" stroke-width="1"/>',
    '<rect x="192" y="160" width="96" height="24" fill="#ffffff" fill-opacity="0.55" stroke="#0e2e38" stroke-opacity="0.4" stroke-width="1"/>',
    '<text x="240" y="176" class="veil-t" font-size="9" text-anchor="middle">PHOTO</text>',

    // headline placeholders
    '<rect x="64" y="312" width="272" height="16" fill="#0e2e38" fill-opacity="0.82"/>',
    '<rect x="64" y="338" width="184" height="9" fill="#0e2e38" fill-opacity="0.45"/>',
    '<line x1="64" y1="366" x2="416" y2="366" stroke="#0e2e38" stroke-opacity="0.4" stroke-width="1"/>',

    // data rows: label (text) + value (bar)
    '<text x="64" y="398" class="veil-t" font-size="9">PRICE</text>',
    '<rect x="220" y="388" width="196" height="10" fill="#0e2e38" fill-opacity="0.78"/>',
    '<line x1="64" y1="414" x2="416" y2="414" stroke="#0e2e38" stroke-opacity="0.22" stroke-width="1"/>',
    '<text x="64" y="440" class="veil-t" font-size="9">BEDS · BATHS</text>',
    '<rect x="220" y="430" width="140" height="10" fill="#0e2e38" fill-opacity="0.72"/>',
    '<line x1="64" y1="456" x2="416" y2="456" stroke="#0e2e38" stroke-opacity="0.22" stroke-width="1"/>',
    '<text x="64" y="482" class="veil-t" font-size="9">INTERIOR</text>',
    '<rect x="220" y="472" width="168" height="10" fill="#0e2e38" fill-opacity="0.72"/>',
    '<line x1="64" y1="498" x2="416" y2="498" stroke="#0e2e38" stroke-opacity="0.22" stroke-width="1"/>',
    '<text x="64" y="524" class="veil-t" font-size="9">LOT</text>',
    '<rect x="220" y="514" width="112" height="10" fill="#0e2e38" fill-opacity="0.72"/>',
    '<line x1="64" y1="540" x2="416" y2="540" stroke="#0e2e38" stroke-opacity="0.4" stroke-width="1"/>',

    // description placeholder lines
    '<rect x="64" y="562" width="352" height="6" fill="#0e2e38" fill-opacity="0.28"/>',
    '<rect x="64" y="578" width="352" height="6" fill="#0e2e38" fill-opacity="0.28"/>',
    '<rect x="64" y="594" width="300" height="6" fill="#0e2e38" fill-opacity="0.28"/>',
    '<rect x="64" y="610" width="220" height="6" fill="#0e2e38" fill-opacity="0.28"/>',
    '<rect x="64" y="626" width="264" height="6" fill="#0e2e38" fill-opacity="0.28"/>',
    '<line x1="64" y1="648" x2="416" y2="648" stroke="#0e2e38" stroke-opacity="0.3" stroke-width="1"/>',

    // CTA placeholder
    '<rect x="64" y="668" width="168" height="32" fill="#ffffff" fill-opacity="0.35" stroke="#0e2e38" stroke-opacity="0.55" stroke-width="1"/>',
    '<text x="148" y="688" class="veil-t" font-size="9" text-anchor="middle">CONTACT</text>',

    // bottom market strip (x 40..824, y 742..806)
    '<rect x="40" y="742" width="784" height="64" fill="#ffffff" fill-opacity="0.40"/>',
    '<line x1="40" y1="742" x2="824" y2="742" stroke="#0e2e38" stroke-opacity="0.55" stroke-width="1"/>',
    '<line x1="40" y1="806" x2="824" y2="806" stroke="#0e2e38" stroke-opacity="0.35" stroke-width="1"/>',
    '<line x1="40" y1="742" x2="40" y2="806" stroke="#0e2e38" stroke-opacity="0.35" stroke-width="1"/>',
    '<line x1="824" y1="742" x2="824" y2="806" stroke="#0e2e38" stroke-opacity="0.35" stroke-width="1"/>',
    '<line x1="236" y1="754" x2="236" y2="794" stroke="#0e2e38" stroke-opacity="0.22" stroke-width="1"/>',
    '<line x1="432" y1="754" x2="432" y2="794" stroke="#0e2e38" stroke-opacity="0.22" stroke-width="1"/>',
    '<line x1="628" y1="754" x2="628" y2="794" stroke="#0e2e38" stroke-opacity="0.22" stroke-width="1"/>',
    '<text x="64" y="765" class="veil-t" font-size="8">MARKET</text>',
    '<rect x="64" y="776" width="104" height="9" fill="#0e2e38" fill-opacity="0.7"/>',
    '<text x="256" y="765" class="veil-t" font-size="8">AREA</text>',
    '<rect x="256" y="776" width="96" height="9" fill="#0e2e38" fill-opacity="0.65"/>',
    '<text x="452" y="765" class="veil-t" font-size="8">MEDIAN</text>',
    '<rect x="452" y="776" width="112" height="9" fill="#0e2e38" fill-opacity="0.65"/>',
    '<text x="648" y="765" class="veil-t" font-size="8">TREND</text>',
    '<rect x="648" y="776" width="88" height="9" fill="#0e2e38" fill-opacity="0.65"/>'
  ].join('');

  const WORLD_HTML =
    '<img class="world-img" alt="" draggable="false" hidden>' +
    '<div class="crop-guide" hidden><span class="crop-guide-label"></span></div>' +
    '<svg class="veil" viewBox="0 0 1440 833" preserveAspectRatio="none" aria-hidden="true">' + VEIL_SVG + '</svg>' +
    '<div class="lm-layer"></div>';

  // ---------------------------------------------------------------------------
  // Tiny helpers
  // ---------------------------------------------------------------------------

  const $ = (sel, root) => (root || document).querySelector(sel);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const round5 = (v) => Math.round(v * 1e5) / 1e5;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  const state = {
    candidate: 'control',       // 'control' | 'A' | 'B' | 'C'
    lastCandidate: 'A',         // last non-control key, used as wipe candidate when Control is selected
    mode: 'split',              // 'split' | 'wipe'
    view: { scale: 1, cx: 0.5, cy: 0.5, fit: true },
    veil: false,
    landmarks: true,
    edit: false,
    selectedId: null,
    wipeX: 0.5,
    cropId: null
  };

  let config = normalizeConfig(DEFAULT_CONFIG).config;
  let configSource = 'built-in defaults';

  let points = [];
  let landmarksSource = 'landmarks.json';
  let landmarksDirty = false;
  let landmarksRejected = 0;
  let landmarksNotes = [];

  const imageInfo = {}; // key -> { status: 'loading'|'ok'|'missing', src, tried, natural }

  // ---------------------------------------------------------------------------
  // DOM references (filled in bindEvents)
  // ---------------------------------------------------------------------------

  let stage, vpRef, vpCand, vpWipe, wipeRefWrap, wipeHandle, wipeCandTag;
  let zoomReadout, msgEl, statusImages, statusLandmarks, statusConfig;
  let editPanel, pointList, epSelected, selLabel, selX, selY, selNote;
  let candidateBtns = [];
  let cropBtns = [];

  const WORLDS = [
    { key: 'ref', vpSel: '#vpRef', sel: '[data-world="ref"]', imageKey: () => 'control' },
    { key: 'cand', vpSel: '#vpCand', sel: '[data-world="cand"]', imageKey: () => state.candidate },
    { key: 'wipeRef', vpSel: '#vpWipe', sel: '[data-world="wipeRef"]', imageKey: () => 'control' },
    { key: 'wipeCand', vpSel: '#vpWipe', sel: '[data-world="wipeCand"]', imageKey: () => wipeCandidateKey() }
  ];

  let msgTimer = 0;
  function setMessage(text) {
    if (!msgEl) return;
    msgEl.textContent = text || '';
    if (msgTimer) clearTimeout(msgTimer);
    if (text) msgTimer = setTimeout(() => { msgEl.textContent = ''; msgTimer = 0; }, 5000);
  }

  // ---------------------------------------------------------------------------
  // Config normalisation and validation
  // ---------------------------------------------------------------------------

  function normalizeConfig(raw) {
    const warnings = [];
    const out = {
      imageWidth: DEFAULT_CONFIG.imageWidth,
      imageHeight: DEFAULT_CONFIG.imageHeight,
      images: {},
      candidateOrder: [],
      wipeStart: 0.5,
      cropPresets: []
    };
    const src = raw && typeof raw === 'object' ? raw : {};

    if (Number.isFinite(src.imageWidth) && src.imageWidth > 0 && Number.isFinite(src.imageHeight) && src.imageHeight > 0) {
      out.imageWidth = src.imageWidth;
      out.imageHeight = src.imageHeight;
    } else {
      warnings.push('image size invalid, using 1440x833');
    }

    const srcImages = src.images && typeof src.images === 'object' ? src.images : {};
    for (const key of Object.keys(DEFAULT_CONFIG.images)) {
      const def = DEFAULT_CONFIG.images[key];
      const entry = srcImages[key];
      let label = def.label;
      let paths = null;
      if (entry && typeof entry === 'object') {
        if (typeof entry.label === 'string' && entry.label.trim()) label = entry.label.trim();
        if (Array.isArray(entry.paths)) paths = entry.paths.filter((p) => typeof p === 'string' && p.trim());
      }
      if (!paths || paths.length === 0) {
        paths = def.paths.slice();
        warnings.push(key + ': using default path');
      }
      out.images[key] = { label: label, paths: paths };
    }

    let order = Array.isArray(src.candidateOrder)
      ? src.candidateOrder.filter((k) => typeof k === 'string' && out.images[k])
      : DEFAULT_CONFIG.candidateOrder.slice();
    if (!order.includes('control')) order.unshift('control');
    if (order.length < 2) order = DEFAULT_CONFIG.candidateOrder.slice();
    out.candidateOrder = order;

    if (src.wipe && Number.isFinite(src.wipe.start)) out.wipeStart = clamp(src.wipe.start, 0.02, 0.98);

    const rawPresets = Array.isArray(src.cropPresets) ? src.cropPresets : DEFAULT_CONFIG.cropPresets;
    for (const p of rawPresets) {
      if (!p || typeof p !== 'object') continue;
      const nums = [p.x, p.y, p.width, p.height];
      if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n)) || p.width <= 0 || p.height <= 0) {
        warnings.push('crop "' + String(p.id || '?') + '" has invalid x/y/width/height');
        continue;
      }
      const x = clamp(p.x, 0, 1);
      const y = clamp(p.y, 0, 1);
      const width = Math.min(p.width, 1 - x);
      const height = Math.min(p.height, 1 - y);
      if (width <= 0 || height <= 0) {
        warnings.push('crop "' + String(p.id || '?') + '" lies outside the frame');
        continue;
      }
      out.cropPresets.push({
        id: String(p.id || ('crop-' + (out.cropPresets.length + 1))),
        label: String(p.label || p.id || 'Crop'),
        x: x, y: y, width: width, height: height
      });
    }
    if (out.cropPresets.length === 0) {
      out.cropPresets = DEFAULT_CONFIG.cropPresets.map((p) => Object.assign({}, p));
      warnings.push('no valid crop presets, using defaults');
    }
    return { config: out, warnings: warnings };
  }

  // Points must be finite numbers inside 0..1. Invalid entries are dropped and counted.
  function validateLandmarks(raw) {
    const result = { points: [], rejected: 0, notes: [] };
    if (raw && typeof raw === 'object' && !Array.isArray(raw.points)) result.notes.push('"points" is not an array');
    const list = raw && Array.isArray(raw.points) ? raw.points : [];
    const ids = new Set();
    let autoId = 1;
    for (const p of list) {
      if (!p || typeof p !== 'object') { result.rejected++; continue; }
      const x = p.x;
      const y = p.y;
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
        result.rejected++;
        continue;
      }
      let id = typeof p.id === 'string' && p.id.trim() ? p.id.trim() : '';
      if (!id || ids.has(id)) {
        while (ids.has('p' + autoId)) autoId++;
        id = 'p' + autoId;
      }
      ids.add(id);
      result.points.push({
        id: id,
        label: typeof p.label === 'string' && p.label.trim() ? p.label : 'Landmark ' + (result.points.length + 1),
        x: x,
        y: y,
        note: typeof p.note === 'string' ? p.note : ''
      });
    }
    return result;
  }

  async function loadJSON(url) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return { ok: false };
      return { ok: true, data: await res.json() };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  // ---------------------------------------------------------------------------
  // Image availability (paths from config, tried in order, then missing state)
  // ---------------------------------------------------------------------------

  function imageState(key) {
    return imageInfo[key] || { status: 'loading', src: null, tried: [], paths: (config.images[key] || {}).paths || [] };
  }

  function resolveImage(key) {
    const entry = config.images[key];
    const paths = entry && Array.isArray(entry.paths) ? entry.paths.slice() : [];
    const info = { status: paths.length ? 'loading' : 'missing', src: null, tried: [], natural: null, paths: paths };
    imageInfo[key] = info;
    return new Promise((resolve) => {
      let i = 0;
      const tryNext = () => {
        if (i >= paths.length) {
          info.status = 'missing';
          resolve(info);
          return;
        }
        const p = paths[i++];
        info.tried.push(p);
        const im = new Image();
        im.onload = () => {
          if (im.naturalWidth > 0 && im.naturalHeight > 0) {
            info.status = 'ok';
            info.src = p;
            info.natural = { width: im.naturalWidth, height: im.naturalHeight };
            resolve(info);
          } else {
            tryNext();
          }
        };
        im.onerror = () => tryNext();
        im.src = p;
      };
      tryNext();
    });
  }

  function resolveAllImages() {
    const keys = Object.keys(config.images);
    return Promise.all(keys.map((k) => resolveImage(k)));
  }

  // ---------------------------------------------------------------------------
  // Candidate labels and helpers
  // ---------------------------------------------------------------------------

  function candidateLabel(key) {
    const entry = config.images[key];
    return entry && entry.label ? entry.label : key;
  }

  function wipeCandidateKey() {
    if (state.candidate !== 'control') return state.candidate;
    const order = config.candidateOrder.filter((k) => k !== 'control');
    if (order.includes(state.lastCandidate)) return state.lastCandidate;
    return order[0] || 'A';
  }

  function worldForVp(vp) {
    if (vp === vpRef) return WORLDS[0];
    if (vp === vpCand) return WORLDS[1];
    if (vp === vpWipe) return WORLDS[3];
    return null;
  }
  function worldOfEl(el) {
    for (const w of WORLDS) if (w.el && w.el.contains(el)) return w;
    return null;
  }
  function visibleWorlds() {
    return state.mode === 'split' ? [WORLDS[0], WORLDS[1]] : [WORLDS[2], WORLDS[3]];
  }

  // ---------------------------------------------------------------------------
  // Transform math: state.view = absolute scale (CSS px per image px) + normalized centre
  // ---------------------------------------------------------------------------

  function fitScale() {
    const vp = state.mode === 'split' ? vpRef : vpWipe;
    if (!vp) return 0.5;
    const r = vp.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return 0.5;
    return Math.min(r.width / config.imageWidth, r.height / config.imageHeight);
  }

  // Keep the image covering the viewport: no empty strips beside the frame.
  function clampCenter(cx, cy, s, vw, vh) {
    const hx = vw / (2 * config.imageWidth * s);
    const hy = vh / (2 * config.imageHeight * s);
    cx = hx >= 0.5 ? 0.5 : clamp(cx, hx, 1 - hx);
    cy = hy >= 0.5 ? 0.5 : clamp(cy, hy, 1 - hy);
    return { cx: cx, cy: cy };
  }

  function applyTransforms() {
    const W = config.imageWidth;
    const H = config.imageHeight;
    const s = state.view.scale;
    const cx = state.view.cx;
    const cy = state.view.cy;
    for (const w of WORLDS) w.cur = null;
    for (const w of visibleWorlds()) {
      const r = w.vpEl.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const tx = r.width / 2 - cx * W * s;
      const ty = r.height / 2 - cy * H * s;
      w.el.style.transform = 'translate(' + tx + 'px, ' + ty + 'px) scale(' + s + ')';
      w.el.style.setProperty('--inv', String(1 / s));
      w.cur = {
        tx: tx, ty: ty, s: s, vw: r.width, vh: r.height,
        sf: Math.min(r.width / W, r.height / H),
        left: r.left, top: r.top
      };
    }
    if (state.mode === 'wipe' && vpWipe) {
      const r = vpWipe.getBoundingClientRect();
      const x = Math.round(state.wipeX * r.width);
      wipeHandle.style.left = x + 'px';
      wipeRefWrap.style.clipPath = 'inset(0 ' + Math.max(0, r.width - x) + 'px 0 0)';
      wipeHandle.setAttribute('aria-valuenow', String(Math.round(state.wipeX * 100)));
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function refreshImages() {
    for (const w of WORLDS) {
      const key = w.imageKey();
      const info = imageInfo[key];
      if (info && info.status === 'ok') {
        if (w.img.getAttribute('src') !== info.src) w.img.setAttribute('src', info.src);
        w.img.hidden = false;
        w.el.classList.remove('no-image');
        w.img.alt = key === 'control' ? 'Control capture' : 'Candidate ' + candidateLabel(key);
      } else {
        w.img.hidden = true;
        w.el.classList.add('no-image');
      }
    }
    updateMissingOverlays();
  }

  function renderMissingBlock(el, keys) {
    const states = keys.map((k) => ({ key: k, info: imageState(k) }));
    const loading = states.some((s) => s.info.status === 'loading');
    const missing = states.filter((s) => s.info.status === 'missing');
    if (loading && missing.length === 0) {
      el.className = 'pane-missing loading';
      el.innerHTML = '<div class="pm-title">Loading image…</div>';
      el.hidden = false;
      return;
    }
    if (missing.length === 0) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.className = 'pane-missing';
    const lines = missing.map((s) => {
      const key = s.key;
      const name = key === 'control' ? 'Control image' : 'Candidate ' + key + ' — ' + candidateLabel(key);
      const paths = (s.info.paths && s.info.paths.length) ? s.info.paths : ((config.images[key] || {}).paths || []);
      const tried = paths.map((p) => '<span class="pm-path">' + esc(p) + '</span>').join(' (fallback: ') + (paths.length > 1 ? ')' : '');
      return '<div><span class="pm-name">' + esc(name) + '</span><br>expected: ' + tried + '</div>';
    }).join('');
    el.innerHTML =
      '<div class="pm-title">Missing image</div>' +
      '<div class="pm-body">' + lines + '</div>' +
      '<div class="pm-hint">Place the file at the path above (relative to review.html) and reload, or load a config with different paths.</div>';
    el.hidden = false;
  }

  function updateMissingOverlays() {
    renderMissingBlock($('#missingRef'), ['control']);
    renderMissingBlock($('#missingCand'), [state.candidate]);
    const wk = wipeCandidateKey();
    const keys = wk === 'control' ? ['control'] : ['control', wk];
    renderMissingBlock($('#missingWipe'), keys);
  }

  function updateZoomReadout() {
    const s = state.view.scale;
    const pct = s * 100;
    let txt = 'Zoom ' + (pct >= 100 ? pct.toFixed(0) : pct.toFixed(1)) + '%';
    if (state.view.fit) txt += ' (fit)';
    if (Math.abs(s - 1) < 0.005) txt += ' · 1:1 px';
    zoomReadout.textContent = txt;
  }

  function render() {
    if (!stage) return;
    stage.dataset.mode = state.mode;
    stage.classList.toggle('veil-on', state.veil);
    stage.classList.toggle('lm-off', !state.landmarks);
    stage.classList.toggle('edit-on', state.edit);

    for (const b of candidateBtns) b.setAttribute('aria-pressed', String(b.dataset.candidate === state.candidate));
    $('#btnSplit').setAttribute('aria-pressed', String(state.mode === 'split'));
    $('#btnWipe').setAttribute('aria-pressed', String(state.mode === 'wipe'));
    for (const b of cropBtns) b.setAttribute('aria-pressed', String(b.dataset.crop === state.cropId));

    $('#chkVeil').checked = state.veil;
    $('#chkLandmarks').checked = state.landmarks;
    $('#chkEdit').checked = state.edit;
    $('#lblVeil').classList.toggle('on', state.veil);
    $('#lblLandmarks').classList.toggle('on', state.landmarks);
    $('#lblEdit').classList.toggle('on', state.edit);

    $('#refLabel').textContent = 'Control';
    $('#candLabel').textContent = state.candidate === 'control'
      ? 'Control — same as reference (choose A, B or C)'
      : candidateLabel(state.candidate);
    const wk = wipeCandidateKey();
    $('#wipeLabel').textContent = 'Control | ' + wk + (state.candidate === 'control' ? ' (choose A/B/C to change)' : '');
    wipeCandTag.textContent = wk === 'control' ? 'Control' : wk;

    const preset = state.cropId ? config.cropPresets.find((p) => p.id === state.cropId) : null;
    for (const w of WORLDS) {
      if (preset) {
        w.guide.hidden = false;
        w.guide.style.left = (preset.x * 100) + '%';
        w.guide.style.top = (preset.y * 100) + '%';
        w.guide.style.width = (preset.width * 100) + '%';
        w.guide.style.height = (preset.height * 100) + '%';
        w.guideLabel.textContent = preset.label + ' · crop region';
      } else {
        w.guide.hidden = true;
      }
    }

    if (editPanel) editPanel.hidden = !state.edit;
    applyTransforms();
    refreshImages();
    updateZoomReadout();
  }

  // ---------------------------------------------------------------------------
  // Landmarks: rendering, panel, editing
  // ---------------------------------------------------------------------------

  function fmtXY(p) {
    return p.x.toFixed(4) + ', ' + p.y.toFixed(4);
  }

  function renderLandmarks() {
    for (const w of WORLDS) {
      const layer = w.lmLayer;
      if (!layer) continue;
      layer.textContent = '';
      points.forEach((p, i) => {
        // Defensive validation: never draw a point outside 0..1.
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return;
        const m = document.createElement('div');
        m.className = 'marker' + (p.id === state.selectedId ? ' selected' : '');
        m.dataset.id = p.id;
        m.style.left = (p.x * 100) + '%';
        m.style.top = (p.y * 100) + '%';
        const pin = document.createElement('div');
        pin.className = 'pin';
        pin.dataset.id = p.id;
        pin.appendChild(document.createTextNode(String(i + 1)));
        const txt = document.createElement('span');
        txt.className = 'lm-text';
        txt.textContent = (i + 1) + ' · ' + p.label;
        pin.appendChild(txt);
        pin.title = markerTitle(p, i);
        m.appendChild(pin);
        layer.appendChild(m);
      });
    }
  }

  function markerTitle(p, i) {
    return '#' + (i + 1) + ' ' + p.label + ' (' + p.x.toFixed(4) + ', ' + p.y.toFixed(4) + ')' + (p.note ? ' — ' + p.note : '');
  }

  // Update existing marker elements in place (used while dragging or editing fields).
  function updatePointMarkers(p) {
    const i = points.findIndex((q) => q.id === p.id);
    if (i < 0) return;
    for (const w of WORLDS) {
      const markers = w.lmLayer ? w.lmLayer.children : [];
      for (const m of markers) {
        if (m.dataset.id !== p.id) continue;
        m.style.left = (p.x * 100) + '%';
        m.style.top = (p.y * 100) + '%';
        const pin = m.firstElementChild;
        if (!pin) continue;
        pin.title = markerTitle(p, i);
        const txt = pin.querySelector('.lm-text');
        if (txt) txt.textContent = (i + 1) + ' · ' + p.label;
      }
    }
  }

  function updateRowXY(p) {
    if (!pointList) return;
    const row = Array.prototype.find.call(pointList.children, (li) => li.dataset && li.dataset.id === p.id);
    if (!row) return;
    const xy = row.querySelector('.pt-xy');
    if (xy) xy.textContent = fmtXY(p);
  }

  function renderPointList() {
    if (!pointList) return;
    pointList.textContent = '';
    if (points.length === 0) {
      const li = document.createElement('li');
      li.className = 'ep-empty';
      li.textContent = 'No landmarks yet. Click the image to add the first point.';
      pointList.appendChild(li);
    }
    points.forEach((p, i) => {
      const li = document.createElement('li');
      li.className = 'pt-row' + (p.id === state.selectedId ? ' selected' : '');
      li.dataset.id = p.id;

      const num = document.createElement('button');
      num.type = 'button';
      num.className = 'pt-num';
      num.textContent = String(i + 1);
      num.title = 'Select landmark ' + (i + 1);
      num.addEventListener('click', () => selectPoint(p.id));

      const label = document.createElement('input');
      label.type = 'text';
      label.className = 'pt-label';
      label.value = p.label;
      label.setAttribute('aria-label', 'Landmark ' + (i + 1) + ' label');
      label.addEventListener('input', () => {
        p.label = label.value;
        landmarksDirty = true;
        updatePointMarkers(p);
        if (state.selectedId === p.id && selLabel && selLabel.value !== p.label) selLabel.value = p.label;
        syncSelectedTitle();
        autosave();
        updateStatus();
      });

      const xy = document.createElement('span');
      xy.className = 'pt-xy';
      xy.textContent = fmtXY(p);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'pt-del';
      del.textContent = 'Delete';
      del.title = 'Delete landmark ' + (i + 1);
      del.addEventListener('click', () => {
        state.selectedId = p.id;
        deleteSelected();
      });

      li.appendChild(num);
      li.appendChild(label);
      li.appendChild(xy);
      li.appendChild(del);
      pointList.appendChild(li);
    });
    syncSelection();
  }

  function selectedPoint() {
    return state.selectedId ? points.find((p) => p.id === state.selectedId) || null : null;
  }

  function syncSelectedTitle() {
    if (!epSelected) return;
    const idx = points.findIndex((p) => p.id === state.selectedId);
    if (idx < 0) {
      epSelected.textContent = 'No landmark selected';
    } else {
      epSelected.textContent = 'Selected #' + (idx + 1) + ' · ' + (points[idx].label || '(no label)');
    }
  }

  // Sync selection classes and the detail fields without rebuilding the list.
  function syncSelection() {
    for (const w of WORLDS) {
      if (!w.lmLayer) continue;
      for (const m of w.lmLayer.children) {
        m.classList.toggle('selected', m.dataset.id === state.selectedId);
      }
    }
    if (pointList) {
      for (const li of pointList.children) {
        if (li.dataset && li.dataset.id) li.classList.toggle('selected', li.dataset.id === state.selectedId);
      }
    }
    const p = selectedPoint();
    if (selLabel) {
      selLabel.disabled = !p;
      selLabel.value = p ? p.label : '';
    }
    if (selX) {
      selX.disabled = !p;
      selX.value = p ? p.x.toFixed(4) : '';
    }
    if (selY) {
      selY.disabled = !p;
      selY.value = p ? p.y.toFixed(4) : '';
    }
    if (selNote) {
      selNote.disabled = !p;
      selNote.value = p ? p.note : '';
    }
    syncSelectedTitle();
  }

  function selectPoint(id) {
    state.selectedId = points.some((p) => p.id === id) ? id : null;
    syncSelection();
  }

  function nextPointId() {
    const ids = new Set(points.map((p) => p.id));
    let n = 1;
    while (ids.has('p' + n)) n++;
    return 'p' + n;
  }

  function addLandmarkAtClient(vp, world, clientX, clientY) {
    const cur = world && world.cur;
    if (!cur) return;
    const r = vp.getBoundingClientRect();
    const x = (clientX - r.left - cur.tx) / cur.s / config.imageWidth;
    const y = (clientY - r.top - cur.ty) / cur.s / config.imageHeight;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
      setMessage('Ignored: click was outside the image frame (x=' + x.toFixed(3) + ', y=' + y.toFixed(3) + '). Points must stay inside 0..1.');
      return;
    }
    const p = { id: nextPointId(), label: 'Landmark ' + (points.length + 1), x: round5(x), y: round5(y), note: '' };
    points.push(p);
    state.selectedId = p.id;
    landmarksDirty = true;
    autosave();
    renderLandmarks();
    renderPointList();
    updateStatus();
    setMessage('Added landmark ' + points.length + ' at (' + p.x.toFixed(4) + ', ' + p.y.toFixed(4) + ')');
  }

  function deleteSelected() {
    const p = selectedPoint();
    if (!p) return;
    const idx = points.findIndex((q) => q.id === p.id);
    points = points.filter((q) => q.id !== p.id);
    state.selectedId = null;
    landmarksDirty = true;
    autosave();
    renderLandmarks();
    renderPointList();
    updateStatus();
    setMessage('Deleted landmark ' + (idx + 1) + ' (' + p.label + ')');
  }

  function onLmPointerDown(e) {
    if (!state.edit) return;
    const pin = e.target && e.target.closest ? e.target.closest('.pin') : null;
    if (!pin) return;
    const markerEl = pin.closest('.marker');
    const id = markerEl && markerEl.dataset.id;
    if (!id) return;
    const world = worldOfEl(markerEl);
    if (!world || !world.cur) return;
    const point = points.find((p) => p.id === id);
    if (!point) return;
    e.stopPropagation();
    e.preventDefault();
    selectPoint(id);

    const vp = world.vpEl;
    const startX = point.x;
    const startY = point.y;
    let moved = false;

    const onMove = (ev) => {
      const cur = world.cur;
      if (!cur) return;
      const r = vp.getBoundingClientRect();
      let nx = (ev.clientX - r.left - cur.tx) / cur.s / config.imageWidth;
      let ny = (ev.clientY - r.top - cur.ty) / cur.s / config.imageHeight;
      nx = clamp(nx, 0, 1);
      ny = clamp(ny, 0, 1);
      if (!moved) {
        const dpx = Math.abs(nx - startX) * config.imageWidth * cur.s + Math.abs(ny - startY) * config.imageHeight * cur.s;
        if (dpx < 2) return;
        moved = true;
      }
      point.x = round5(nx);
      point.y = round5(ny);
      landmarksDirty = true;
      updatePointMarkers(point);
      updateRowXY(point);
      if (state.selectedId === point.id) {
        if (selX) selX.value = point.x.toFixed(4);
        if (selY) selY.value = point.y.toFixed(4);
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (moved) {
        autosave();
        updateStatus();
        setMessage('Moved ' + point.label + ' to (' + point.x.toFixed(4) + ', ' + point.y.toFixed(4) + ')');
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // ---------------------------------------------------------------------------
  // Persistence + export
  // ---------------------------------------------------------------------------

  function autosave() {
    try {
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({
        imageWidth: config.imageWidth,
        imageHeight: config.imageHeight,
        points: exportPoints()
      }));
    } catch (err) { /* storage may be unavailable; export still works */ }
  }

  function readAutosave() {
    try {
      const raw = localStorage.getItem(AUTOSAVE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      return data && typeof data === 'object' ? data : null;
    } catch (err) {
      return null;
    }
  }

  function exportPoints() {
    return points.map((p) => ({ id: p.id, label: p.label, x: round5(p.x), y: round5(p.y), note: p.note || '' }));
  }

  function exportLandmarks() {
    const data = { imageWidth: config.imageWidth, imageHeight: config.imageHeight, points: exportPoints() };
    const text = JSON.stringify(data, null, 2) + '\n';
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'landmarks.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    landmarksDirty = false;
    updateStatus();
    setMessage('Exported landmarks.json (' + points.length + ' point' + (points.length === 1 ? '' : 's') + ') to your downloads folder. Move it next to review.html to replace the old file.');
  }

  function applyLandmarks(raw, source) {
    const v = validateLandmarks(raw);
    points = v.points;
    state.selectedId = null;
    landmarksRejected = v.rejected;
    landmarksNotes = v.notes;
    landmarksSource = source;
    landmarksDirty = false;
    renderLandmarks();
    renderPointList();
    updateStatus();
    if (landmarksRejected > 0) {
      setMessage('Rejected ' + landmarksRejected + ' landmark point' + (landmarksRejected === 1 ? '' : 's') + ' outside 0..1 or malformed while loading ' + source + '.');
    }
  }

  // ---------------------------------------------------------------------------
  // Status line
  // ---------------------------------------------------------------------------

  function updateStatus() {
    if (!statusImages) return;
    const parts = [];
    const keys = config.candidateOrder;
    for (const k of keys) {
      const info = imageState(k);
      const name = k === 'control' ? 'Control' : k;
      if (info.status === 'ok') parts.push('<span class="ok">' + esc(name) + ' ✓</span>');
      else if (info.status === 'missing') parts.push('<span class="miss">' + esc(name) + ' ✗ missing</span>');
      else parts.push('<span>' + esc(name) + ' …</span>');
    }
    statusImages.innerHTML = 'Images: ' + parts.join(' · ');

    let lmTxt = 'Landmarks: ' + esc(landmarksSource) + ' · ' + points.length + ' point' + (points.length === 1 ? '' : 's');
    if (landmarksDirty) lmTxt += ' · <span class="warn">edited, not yet exported</span>';
    if (landmarksRejected > 0) lmTxt += ' · <span class="miss">' + landmarksRejected + ' rejected (outside 0..1)</span>';
    if (landmarksNotes.length) lmTxt += ' · <span class="warn">' + esc(landmarksNotes.join('; ')) + '</span>';
    statusLandmarks.innerHTML = lmTxt;

    statusConfig.innerHTML = 'Config: ' + esc(configSource);
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  function selectCandidate(key) {
    if (!config.images[key]) return;
    state.candidate = key;
    if (key !== 'control') state.lastCandidate = key;
    render();
  }

  function cycleCandidate(dir) {
    const order = config.candidateOrder;
    const idx = order.indexOf(state.candidate);
    const next = order[(idx + dir + order.length) % order.length];
    selectCandidate(next);
    setMessage('Candidate: ' + candidateLabel(next));
  }

  function setMode(mode) {
    if (mode !== 'split' && mode !== 'wipe') return;
    if (state.mode === mode) return;
    state.mode = mode;
    stage.dataset.mode = mode; // apply layout before measuring
    if (state.view.fit) state.view.scale = fitScale();
    render();
  }

  function resetToFit() {
    const s = fitScale();
    state.view = { scale: s, cx: 0.5, cy: 0.5, fit: true };
    state.cropId = null;
    render();
    setMessage('Reset to fit (' + Math.round(s * 100) + '%)');
  }

  function setCrop(id) {
    const preset = config.cropPresets.find((p) => p.id === id);
    if (!preset) return;
    const vp = state.mode === 'split' ? vpRef : vpWipe;
    const r = vp.getBoundingClientRect();
    const vw = r.width || config.imageWidth;
    const vh = r.height || config.imageHeight;
    const c = clampCenter(preset.x + preset.width / 2, preset.y + preset.height / 2, 1, vw, vh);
    state.view = { scale: 1, cx: c.cx, cy: c.cy, fit: false };
    state.cropId = id;
    render();
    setMessage('Crop "' + preset.label + '": 1:1 pixel scale, centre (' + c.cx.toFixed(3) + ', ' + c.cy.toFixed(3) + ')');
  }

  function toggleVeil() {
    state.veil = !state.veil;
    render();
  }

  function toggleLandmarks() {
    state.landmarks = !state.landmarks;
    if (!state.landmarks && state.edit) state.edit = false;
    render();
  }

  function toggleEdit(on) {
    state.edit = typeof on === 'boolean' ? on : !state.edit;
    if (state.edit) state.landmarks = true;
    if (!state.edit) state.selectedId = null;
    render();
    syncSelection();
    if (state.edit) {
      renderPointList();
      setMessage('Edit mode: click the image to add a point, drag a marker or type X/Y to move it, Delete removes the selected point.');
    } else {
      setMessage('');
    }
  }

  // ---------------------------------------------------------------------------
  // Zoom / pan / wipe pointer handling
  // ---------------------------------------------------------------------------

  function onWheel(e) {
    const vp = e.currentTarget;
    const w = worldForVp(vp);
    if (!w || !w.cur) return;
    e.preventDefault();
    const cur = w.cur;
    const r = vp.getBoundingClientRect();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    const factor = Math.exp(-dy * 0.0015);
    const sf = Math.max(cur.sf || fitScale(), 0.01);
    const newS = clamp(cur.s * factor, sf, MAX_SCALE);
    if (Math.abs(newS - cur.s) < 1e-9) return;
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const imgX = (mx - cur.tx) / cur.s;
    const imgY = (my - cur.ty) / cur.s;
    const tx2 = mx - imgX * newS;
    const ty2 = my - imgY * newS;
    const c = clampCenter(
      (cur.vw / 2 - tx2) / (config.imageWidth * newS),
      (cur.vh / 2 - ty2) / (config.imageHeight * newS),
      newS, cur.vw, cur.vh
    );
    state.view = { scale: newS, cx: c.cx, cy: c.cy, fit: newS <= sf + 1e-6 && state.view.fit };
    state.cropId = null;
    render();
  }

  function onVpPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target && e.target.closest && (e.target.closest('.wipe-handle') || e.target.closest('.pin'))) return;
    const vp = e.currentTarget;
    const w = worldForVp(vp);
    if (!w || !w.cur) return;
    e.preventDefault();
    const drag = {
      vp: vp, world: w, pointerId: e.pointerId,
      lastX: e.clientX, lastY: e.clientY,
      startX: e.clientX, startY: e.clientY,
      moved: false
    };
    try { vp.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    vp.classList.add('dragging');

    const onMove = (ev) => {
      if (ev.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        const dist = Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY);
        if (dist < 4) return;
        drag.moved = true;
        drag.lastX = ev.clientX;
        drag.lastY = ev.clientY;
        return;
      }
      const cur = drag.world.cur;
      if (!cur) return;
      const dx = ev.clientX - drag.lastX;
      const dy = ev.clientY - drag.lastY;
      drag.lastX = ev.clientX;
      drag.lastY = ev.clientY;
      const tx = cur.tx + dx;
      const ty = cur.ty + dy;
      const c = clampCenter(
        (cur.vw / 2 - tx) / (config.imageWidth * cur.s),
        (cur.vh / 2 - ty) / (config.imageHeight * cur.s),
        cur.s, cur.vw, cur.vh
      );
      state.view = { scale: cur.s, cx: c.cx, cy: c.cy, fit: false };
      state.cropId = null;
      render();
    };

    const onUp = (ev) => {
      if (ev.pointerId !== drag.pointerId) return;
      vp.removeEventListener('pointermove', onMove);
      vp.removeEventListener('pointerup', onUp);
      vp.removeEventListener('pointercancel', onUp);
      vp.classList.remove('dragging');
      try { vp.releasePointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
      if (!drag.moved && ev.type === 'pointerup' && state.edit) {
        addLandmarkAtClient(vp, drag.world, ev.clientX, ev.clientY);
      }
    };

    vp.addEventListener('pointermove', onMove);
    vp.addEventListener('pointerup', onUp);
    vp.addEventListener('pointercancel', onUp);
  }

  function onHandlePointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const r = vpWipe.getBoundingClientRect();
    document.body.classList.add('wipe-dragging');
    const onMove = (ev) => {
      state.wipeX = clamp((ev.clientX - r.left) / Math.max(1, r.width), 0.02, 0.98);
      applyTransforms();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('wipe-dragging');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // ---------------------------------------------------------------------------
  // Resize handling
  // ---------------------------------------------------------------------------

  let lastResizeKey = '';
  function onResize() {
    if (!stage) return;
    const a = vpRef.getBoundingClientRect();
    const b = vpWipe.getBoundingClientRect();
    const key = [Math.round(a.width), Math.round(a.height), Math.round(b.width), Math.round(b.height), state.mode, state.view.fit].join('|');
    if (key === lastResizeKey) return;
    lastResizeKey = key;
    if (state.view.fit) state.view.scale = fitScale();
    render();
  }

  // ---------------------------------------------------------------------------
  // Config application + UI construction
  // ---------------------------------------------------------------------------

  function buildCandidateButtons() {
    const host = $('#candidateButtons');
    host.textContent = '';
    candidateBtns = [];
    for (const key of config.candidateOrder) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.candidate = key;
      b.textContent = candidateLabel(key);
      b.setAttribute('aria-pressed', String(key === state.candidate));
      b.addEventListener('click', () => { selectCandidate(key); b.blur(); });
      host.appendChild(b);
      candidateBtns.push(b);
    }
  }

  function buildCropButtons() {
    const host = $('#cropButtons');
    host.textContent = '';
    cropBtns = [];
    for (const preset of config.cropPresets) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.crop = preset.id;
      b.textContent = preset.label;
      b.title = 'Jump to 1:1 pixel scale on region x=' + preset.x + ', y=' + preset.y + ', w=' + preset.width + ', h=' + preset.height;
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => { setCrop(preset.id); b.blur(); });
      host.appendChild(b);
      cropBtns.push(b);
    }
  }

  function applyConfig(raw, source) {
    const norm = normalizeConfig(raw);
    config = norm.config;
    configSource = source + (norm.warnings.length ? ' (' + norm.warnings.join('; ') + ')' : '');

    state.cropId = null;
    if (!config.candidateOrder.includes(state.candidate)) state.candidate = config.candidateOrder[0] || 'control';
    const nonControl = config.candidateOrder.filter((k) => k !== 'control');
    if (!nonControl.includes(state.lastCandidate)) state.lastCandidate = nonControl[0] || state.candidate;
    state.wipeX = clamp(typeof config.wipeStart === 'number' ? config.wipeStart : 0.5, 0.02, 0.98);

    stage.style.setProperty('--iw', config.imageWidth + 'px');
    stage.style.setProperty('--ih', config.imageHeight + 'px');

    buildCandidateButtons();
    buildCropButtons();
    if (state.view.fit) state.view.scale = fitScale();

    // mark images pending so missing overlays show "Loading…" until resolution finishes
    for (const key of Object.keys(config.images)) {
      imageInfo[key] = { status: 'loading', src: null, tried: [], natural: null, paths: config.images[key].paths.slice() };
    }
    render();
    updateStatus();
    resolveAllImages().then(() => {
      render();
      updateStatus();
    });
  }

  function loadConfigFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const raw = JSON.parse(String(reader.result));
        state.view = { scale: state.view.scale, cx: state.view.cx, cy: state.view.cy, fit: true };
        applyConfig(raw, 'loaded file: ' + file.name);
        render();
        setMessage('Loaded config from ' + file.name);
      } catch (err) {
        setMessage('Could not parse ' + file.name + ': ' + err.message);
      }
    };
    reader.onerror = () => setMessage('Could not read ' + file.name);
    reader.readAsText(file);
  }

  function loadLandmarksFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const raw = JSON.parse(String(reader.result));
        applyLandmarks(raw, 'loaded file: ' + file.name);
        autosave();
        setMessage('Loaded ' + points.length + ' landmark point' + (points.length === 1 ? '' : 's') + ' from ' + file.name);
        render();
      } catch (err) {
        setMessage('Could not parse ' + file.name + ': ' + err.message);
      }
    };
    reader.onerror = () => setMessage('Could not read ' + file.name);
    reader.readAsText(file);
  }

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts (never while typing in a text field)
  // ---------------------------------------------------------------------------

  function isTextEntry(el) {
    if (!el || !(el instanceof Element)) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return ['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].indexOf(t) === -1;
    }
    return false;
  }

  function onKeyDown(e) {
    if (isTextEntry(e.target)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === 'ArrowRight' || k === 'ArrowLeft') {
      e.preventDefault();
      cycleCandidate(k === 'ArrowRight' ? 1 : -1);
      return;
    }
    if (k === ' ' || k === 'Spacebar' || e.code === 'Space') {
      e.preventDefault();
      toggleVeil();
      return;
    }
    if (k === 'l' || k === 'L') {
      e.preventDefault();
      toggleLandmarks();
      return;
    }
    if (k === '0') {
      e.preventDefault();
      resetToFit();
      return;
    }
    if ((k === 'Delete' || k === 'Backspace') && state.edit && state.selectedId) {
      e.preventDefault();
      deleteSelected();
      return;
    }
    if (k === 'Escape' && state.edit && state.selectedId) {
      state.selectedId = null;
      syncSelection();
    }
  }

  // ---------------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------------

  function bindEvents() {
    stage = $('#stage');
    vpRef = $('#vpRef');
    vpCand = $('#vpCand');
    vpWipe = $('#vpWipe');
    wipeRefWrap = $('#wipeRefWrap');
    wipeHandle = $('#wipeHandle');
    wipeCandTag = $('#wipeCandTag');
    zoomReadout = $('#zoomReadout');
    msgEl = $('#message');
    statusImages = $('#statusImages');
    statusLandmarks = $('#statusLandmarks');
    statusConfig = $('#statusConfig');
    editPanel = $('#editPanel');
    pointList = $('#pointList');
    epSelected = $('#epSelected');
    selLabel = $('#selLabel');
    selX = $('#selX');
    selY = $('#selY');
    selNote = $('#selNote');

    // worlds
    for (const w of WORLDS) {
      w.vpEl = $(w.vpSel);
      w.el = $(w.sel);
      w.el.innerHTML = WORLD_HTML;
      w.img = $('.world-img', w.el);
      w.guide = $('.crop-guide', w.el);
      w.guideLabel = $('.crop-guide-label', w.el);
      w.lmLayer = $('.lm-layer', w.el);
      w.cur = null;
      w.lmLayer.addEventListener('pointerdown', onLmPointerDown);
    }

    // mode buttons
    $('#btnSplit').addEventListener('click', (e) => { setMode('split'); e.currentTarget.blur(); });
    $('#btnWipe').addEventListener('click', (e) => { setMode('wipe'); e.currentTarget.blur(); });
    $('#btnReset').addEventListener('click', (e) => { resetToFit(); e.currentTarget.blur(); });

    // toggles
    $('#chkVeil').addEventListener('change', (e) => { state.veil = e.target.checked; render(); });
    $('#chkLandmarks').addEventListener('change', (e) => { state.landmarks = e.target.checked; if (!state.landmarks && state.edit) state.edit = false; render(); syncSelection(); });
    $('#chkEdit').addEventListener('change', (e) => { toggleEdit(e.target.checked); });

    // import / export
    $('#btnExport').addEventListener('click', (e) => { exportLandmarks(); e.currentTarget.blur(); });
    $('#btnLoadLandmarks').addEventListener('click', () => $('#fileLandmarks').click());
    $('#btnLoadConfig').addEventListener('click', () => $('#fileConfig').click());
    $('#fileLandmarks').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) loadLandmarksFile(f);
      e.target.value = '';
    });
    $('#fileConfig').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) loadConfigFile(f);
      e.target.value = '';
    });

    // pointer / wheel on viewports
    for (const vp of [vpRef, vpCand, vpWipe]) {
      vp.addEventListener('wheel', onWheel, { passive: false });
      vp.addEventListener('pointerdown', onVpPointerDown);
      vp.addEventListener('dragstart', (e) => e.preventDefault());
    }
    wipeHandle.addEventListener('pointerdown', onHandlePointerDown);

    // selected landmark fields
    selLabel.addEventListener('input', () => {
      const p = selectedPoint();
      if (!p) return;
      p.label = selLabel.value;
      landmarksDirty = true;
      updatePointMarkers(p);
      if (pointList) {
        const row = Array.prototype.find.call(pointList.children, (li) => li.dataset && li.dataset.id === p.id);
        const inp = row && row.querySelector('.pt-label');
        if (inp && inp.value !== p.label) inp.value = p.label;
      }
      syncSelectedTitle();
      autosave();
      updateStatus();
    });
    const onCoord = (which) => {
      const p = selectedPoint();
      const input = which === 'x' ? selX : selY;
      if (!p || !input) return;
      const v = Number(input.value);
      if (input.value.trim() === '' || !Number.isFinite(v) || v < 0 || v > 1) {
        setMessage('Invalid ' + which.toUpperCase() + ': must be a number between 0 and 1. Reverted.');
        input.value = p[which].toFixed(4);
        return;
      }
      p[which] = round5(v);
      landmarksDirty = true;
      updatePointMarkers(p);
      updateRowXY(p);
      autosave();
      updateStatus();
    };
    selX.addEventListener('change', () => onCoord('x'));
    selY.addEventListener('change', () => onCoord('y'));
    selNote.addEventListener('input', () => {
      const p = selectedPoint();
      if (!p) return;
      p.note = selNote.value;
      landmarksDirty = true;
      updatePointMarkers(p);
      autosave();
      updateStatus();
    });

    // keyboard
    document.addEventListener('keydown', onKeyDown);

    // resize
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(onResize);
      ro.observe(vpRef);
      ro.observe(vpCand);
      ro.observe(vpWipe);
    }
    window.addEventListener('resize', onResize);
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  async function boot() {
    bindEvents();

    const cfgRes = await loadJSON('review-config.json');
    let rawCfg = DEFAULT_CONFIG;
    let cfgSource = 'built-in defaults (review-config.json not readable via file://)';
    if (cfgRes.ok) {
      rawCfg = cfgRes.data;
      cfgSource = 'review-config.json';
    }

    const lmRes = await loadJSON('landmarks.json');
    let rawLm = null;
    let lmSource = 'empty (landmarks.json not readable via file://)';
    if (lmRes.ok) {
      rawLm = lmRes.data;
      lmSource = 'landmarks.json';
    } else {
      const saved = readAutosave();
      if (saved) {
        rawLm = saved;
        lmSource = 'browser autosave';
      } else {
        rawLm = { imageWidth: DEFAULT_CONFIG.imageWidth, imageHeight: DEFAULT_CONFIG.imageHeight, points: [] };
      }
    }

    applyConfig(rawCfg, cfgSource);
    applyLandmarks(rawLm, lmSource);
    render();
    syncSelection();
    updateStatus();

    // After first layout settles, fit once more.
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    if (state.view.fit) state.view.scale = fitScale();
    render();
    updateStatus();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
