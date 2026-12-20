/* Foto-Komposition – Kamera-Prototyp
 * Kamera, Drittel-Gitter, Rahmen-Zoom und Komposition-Assistent
 * (Bildanalyse in composer.js). Kein Framework, kein Build-Step.
 *
 * Koordinaten: Der Rahmen wird in Anteilen (0..1) der 3:4-Vorschau gespeichert.
 * Weil Vorschau UND Rahmen 3:4 sind, ist die Höhe als Anteil gleich der Breite:
 * frame = { x, y, s } → links, oben, Größe (Breite = Höhe = s).
 */
'use strict';

const $ = (sel) => document.querySelector(sel);
const video = $('#video');
const view = $('#view');
const zoomCanvas = $('#zoomCanvas');
const zoomCtx = zoomCanvas.getContext('2d');
const touch = $('#touch');
const frameEl = $('#frame');
const hint = $('#hint');
const toastEl = $('#toast');
const flashEl = $('#flash');
const thumb = $('#thumb');
const shutter = $('#shutter');
const gridBtn = $('#gridBtn');
const frameBtn = $('#frameBtn');
const resetBtn = $('#resetBtn');
const zoomBar = $('#zoomBar');
const assistBtn = $('#assistBtn');
const nextBtn = $('#nextBtn');
const assistEl = $('#assist');
const spotRect = $('#spotRect');

const HINT_FRAME = 'Size the frame. It locks when you let go.';
const AIM_RADIUS = 0.06;          // so nah muss der Spot-Mittelpunkt am Fadenkreuz sein
const AIM_HOLD_MS = 700;          // … und so lange ruhig bleiben, dann wird gezoomt
const ZOOM_ANIM_MS = 450;

const MIN_SIZE = 0.12;            // kleinster Rahmen (Anteil der Vorschau)
const DEFAULT_FRAME = { x: 0.25, y: 0.25, s: 0.5 };

const state = {
  stream: null,
  facing: 'environment',          // 'environment' = Rückkamera, 'user' = Selfie
  mode: 'live',                   // 'live' | 'sizing' | 'locked'
  frame: { ...DEFAULT_FRAME },
  zoom: 1,                        // 1x = Rahmen selbst
  lastFile: null,                 // letztes Foto (File) zum erneuten Teilen
  assist: true,                   // Komposition-Assistent an?
  spots: [],                      // Vorschläge des Assistenten
  spotIndex: 0,                   // welcher Vorschlag gerade gezeigt wird
  target: null,                   // aktuell verfolgter Spot {x, y, s}
  aimStart: 0,                    // seit wann der Spot im Fadenkreuz liegt
  lastAssist: 0,
  lastSearch: 0,
  assistSince: 0,                 // Startzeit (Kamera braucht kurz für Belichtung)
  zoomAnimStart: 0,               // Start der Zoom-Animation beim Einrasten
};

/* ================= Kamera ================= */

/** Übersetzt Kamerafehler in verständliche deutsche Meldungen. */
function cameraErrorText(err) {
  switch (err && err.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Kamerazugriff verweigert. Erlaube die Kamera unter Einstellungen › Apps › Safari › Kamera (oder über „aA“ in der Adressleiste › Website-Einstellungen) und tippe dann auf „Kamera starten“.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Keine Kamera gefunden.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Die Kamera wird gerade von einer anderen App benutzt. Schließe sie und versuche es erneut.';
    case 'OverconstrainedError':
      return 'Diese Kamera unterstützt die gewünschten Einstellungen nicht.';
    case 'SecurityError':
      return 'Die Kamera ist nur über eine sichere Verbindung (HTTPS) verfügbar.';
    default:
      return 'Die Kamera konnte nicht gestartet werden' + (err && err.message ? ` (${err.message}).` : '.');
  }
}

function showMessage(text) {
  $('#msgText').textContent = text;
  $('#msg').hidden = false;
}

async function startCamera() {
  $('#msg').hidden = true;
  stopCamera();

  if (!window.isSecureContext) {
    showMessage('Die Kamera funktioniert nur über HTTPS. Öffne die GitHub-Pages-Adresse.');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showMessage('Dieser Browser unterstützt keinen Kamerazugriff. Bitte Safari verwenden.');
    return;
  }

  // Hohe Auflösung anfragen; der Browser liefert das Beste, was geht.
  const hiRes = {
    facingMode: { ideal: state.facing },
    width: { ideal: 4032 },
    height: { ideal: 3024 },
  };
  try {
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ video: hiRes, audio: false });
    } catch (err) {
      // Bei zu strengen Vorgaben einfach mit Minimal-Einstellungen nochmal versuchen
      if (err.name !== 'OverconstrainedError') throw err;
      state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: state.facing }, audio: false });
    }
    video.srcObject = state.stream;
    await video.play();
  } catch (err) {
    console.error(err);
    showMessage(cameraErrorText(err));
    return;
  }

  // Selfie-Vorschau spiegeln (wie die iPhone-Kamera)
  const mirror = state.facing === 'user';
  video.classList.toggle('mirror', mirror);
  zoomCanvas.classList.toggle('mirror', mirror);
  state.target = null;
  state.assistSince = performance.now();
}

function stopCamera() {
  if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
  state.stream = null;
}

/* ================= Ausschnitt-Berechnung ================= */

/**
 * Liefert den Bildausschnitt in Video-Pixeln, der gerade zu sehen ist:
 * ohne Rahmen den 3:4-Mittelausschnitt, mit Rahmen den gezoomten Rahmenbereich.
 */
/** 3:4-Ausschnitt des Videos wie bei object-fit: cover (= die ganze Vorschau). */
function baseRect() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  let w, h;
  if (vw / vh > 3 / 4) { h = vh; w = vh * 3 / 4; } else { w = vw; h = vw * 4 / 3; }
  return { x: (vw - w) / 2, y: (vh - h) / 2, w, h };
}

function cropRect(animated = false) {
  const { x: bx, y: by, w: bw, h: bh } = baseRect();
  if (state.mode !== 'locked') return { x: bx, y: by, w: bw, h: bh };

  const f = state.frame;
  // Bei gespiegelter Vorschau liegt der Rahmen im Video seitenverkehrt
  const fx = state.facing === 'user' ? 1 - f.x - f.s : f.x;
  const cx = bx + (fx + f.s / 2) * bw;
  const cy = by + (f.y + f.s / 2) * bh;
  const w = (f.s * bw) / state.zoom;
  const h = (f.s * bh) / state.zoom;
  const r = { x: cx - w / 2, y: cy - h / 2, w, h };

  // Beim Einrasten weich von der ganzen Vorschau in den Rahmen zoomen
  const t = (performance.now() - state.zoomAnimStart) / ZOOM_ANIM_MS;
  if (!animated || t >= 1) return r;
  const e = 1 - Math.pow(1 - Math.max(0, t), 3);   // easeOutCubic
  const lerp = (a, b) => a + (b - a) * e;
  return { x: lerp(bx, r.x), y: lerp(by, r.y), w: lerp(bw, r.w), h: lerp(bh, r.h) };
}

/* ================= Zoom-Vorschau (Canvas) ================= */

function renderLoop() {
  if (state.mode === 'locked' && video.readyState >= 2) {
    // Canvas-Auflösung an die Anzeigegröße anpassen (max. 2x Pixeldichte)
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(view.clientWidth * dpr);
    const h = Math.round(view.clientHeight * dpr);
    if (zoomCanvas.width !== w || zoomCanvas.height !== h) {
      zoomCanvas.width = w;
      zoomCanvas.height = h;
    }
    const r = cropRect(true);
    zoomCtx.imageSmoothingQuality = 'high';
    zoomCtx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, w, h);
  }
  assistTick();
  requestAnimationFrame(renderLoop);
}

/* ================= Komposition-Assistent ================= */

/**
 * Läuft ca. 10× pro Sekunde: Bild analysieren, Spot suchen bzw. verfolgen,
 * prüfen ob er im Fadenkreuz liegt → dann automatisch hineinzoomen.
 */
function assistTick() {
  const now = performance.now();
  const active = state.assist && state.mode === 'live' && state.stream && video.readyState >= 2;
  assistEl.toggleAttribute('hidden', !active);   // SVG kennt .hidden nicht
  if (!active || now - state.lastAssist < 100) return;
  state.lastAssist = now;

  try {
    Composer.update(video, baseRect(), state.facing === 'user');
  } catch (err) {
    console.error(err);
    return;
  }
  if (now - state.assistSince < 800) return;          // Belichtung einschwingen lassen

  // Spot verfolgen – ging er verloren, neu suchen
  if (state.target) state.target = Composer.track(state.target);
  if (!state.target) {
    pickSpot(Composer.findSpots());
  } else if (now - state.lastSearch > 1000 && movedSincePick(state.target) < 0.04) {
    // Solange noch nicht Richtung Spot geschwenkt wird: besseren Spot übernehmen
    // (z. B. wenn die KI inzwischen eine Person gefunden hat)
    state.lastSearch = now;
    const spots = Composer.findSpots();
    if (spots[0] && spots[0].score > Composer.rescore(state.target) + 0.4) pickSpot(spots);
  }
  drawAssist(now);
}

/** Wie weit ist der Spot seit seiner Wahl gewandert (= wurde schon geschwenkt)? */
const movedSincePick = (t) => Math.hypot(t.x - t.ox, t.y - t.oy);

function setTarget(spot) {
  state.target = spot ? { ...spot, ox: spot.x, oy: spot.y } : null;
  state.aimStart = 0;
}

function pickSpot(spots) {
  state.spots = spots;
  state.spotIndex = 0;
  setTarget(spots[0]);
  state.aimStart = 0;
  state.lastSearch = performance.now();
}

/** Spot-Rahmen, Linie und Fadenkreuz zeichnen; Zielen auswerten. */
function drawAssist(now) {
  const t = state.target;
  assistEl.classList.toggle('nospot', !t);
  hint.hidden = false;
  if (!t) {
    hint.textContent = 'Suche nach einem schönen Ausschnitt …';
    return;
  }
  const X = (v) => v * 300, Y = (v) => v * 400;
  spotRect.setAttribute('x', X(t.x));
  spotRect.setAttribute('y', Y(t.y));
  spotRect.setAttribute('width', X(t.s));
  spotRect.setAttribute('height', Y(t.s));
  $('#spotDot').setAttribute('cx', X(t.x + t.s));
  $('#spotDot').setAttribute('cy', Y(t.y + t.s));

  const cx = t.x + t.s / 2, cy = t.y + t.s / 2;
  $('#aimLine').setAttribute('x2', X(cx));
  $('#aimLine').setAttribute('y2', Y(cy));

  // Abstand Spot-Mitte ↔ Fadenkreuz (in Vorschau-Breiten)
  const d = Math.hypot(cx - 0.5, (cy - 0.5) * 4 / 3);
  // Erst "scharf", wenn der Spot einmal deutlich neben dem Fadenkreuz lag –
  // sonst würde ein zufällig mittiger Spot ohne Zutun sofort zoomen.
  if (d > AIM_RADIUS * 1.5) t.armed = true;
  const near = d < AIM_RADIUS && t.armed;
  assistEl.classList.toggle('near', near);
  if (!near) state.aimStart = 0;
  else if (!state.aimStart) state.aimStart = now;

  const progress = state.aimStart ? Math.min(1, (now - state.aimStart) / AIM_HOLD_MS) : 0;
  $('#aimRing').style.strokeDasharray = `${progress * 100} 100`;
  hint.textContent = near ? 'Ruhig halten …' : 'Schwenke das Fadenkreuz in den gelben Rahmen – oder tippe ihn an.';

  if (progress >= 1) lockOnSpot(t);
}

/** In einen Spot hineinzoomen (wie ein eingerasteter Rahmen). */
function lockOnSpot(spot) {
  state.frame = { x: spot.x, y: spot.y, s: spot.s };
  state.target = null;
  state.aimStart = 0;
  lockFrame();
}

/** Nächsten Vorschlag zeigen. */
function nextSpot() {
  if (!state.spots.length) state.spots = Composer.findSpots();
  if (!state.spots.length) return;
  state.spotIndex = (state.spotIndex + 1) % state.spots.length;
  setTarget(state.spots[state.spotIndex]);
}

spotRect.addEventListener('click', () => state.target && lockOnSpot(state.target));

/** KI-Motiverkennung im Hintergrund laden; ohne sie läuft die Basis-Analyse. */
async function loadDetector() {
  try {
    await Composer.initDetector();
    toast('KI-Motiverkennung aktiv');
  } catch (err) {
    console.warn('Motiverkennung nicht verfügbar', err);
    toast('Motiverkennung offline – Assistent nutzt die Basis-Analyse.');
  }
}

/* ================= Rahmen: Anzeigen & Gesten ================= */

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/** Rahmen innerhalb der Vorschau halten. */
function clampFrame(f) {
  const s = clamp(f.s, MIN_SIZE, 1);
  return { s, x: clamp(f.x, 0, 1 - s), y: clamp(f.y, 0, 1 - s) };
}

function drawFrame() {
  const f = state.frame;
  Object.assign(frameEl.style, {
    left: f.x * 100 + '%',
    top: f.y * 100 + '%',
    width: f.s * 100 + '%',
    height: f.s * 100 + '%',
  });
}

/** Bildschirmpunkt → Anteil der Vorschau (0..1). */
function toView(e) {
  const r = view.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}

const pointers = new Map();       // aktive Finger: pointerId → {x, y}
let gesture = null;               // aktuelle Geste
let prevFrame = null;             // Rahmen vor der Geste (zum Zurücksetzen)

function beginGesture(e) {
  const pts = [...pointers.values()];
  const f = state.frame;

  if (pts.length >= 2) {
    // Pinch: Größe um den Rahmen-Mittelpunkt ändern
    gesture = { type: 'pinch', dist0: dist(pts[0], pts[1]), s0: f.s, cx: f.x + f.s / 2, cy: f.y + f.s / 2 };
  } else if (e.target.closest('.handle')) {
    gesture = { type: 'resize' };                       // Eckgriff: Ecke oben links bleibt fix
  } else if (inside(pts[0], f)) {
    gesture = { type: 'move', dx: pts[0].x - f.x, dy: pts[0].y - f.y };
  } else {
    gesture = { type: 'draw', ax: pts[0].x, ay: pts[0].y }; // neuen Rahmen aufziehen
  }
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const inside = (p, f) => p.x >= f.x && p.x <= f.x + f.s && p.y >= f.y && p.y <= f.y + f.s;

function updateGesture() {
  const pts = [...pointers.values()];
  const p = pts[0];
  const f = state.frame;
  let next = f;

  switch (gesture.type) {
    case 'pinch': {
      if (pts.length < 2) return;
      const s = clamp(gesture.s0 * (dist(pts[0], pts[1]) / gesture.dist0), MIN_SIZE, 1);
      next = { s, x: gesture.cx - s / 2, y: gesture.cy - s / 2 };
      break;
    }
    case 'resize': {
      const s = Math.min(Math.max(p.x - f.x, p.y - f.y, MIN_SIZE), 1 - f.x, 1 - f.y);
      next = { ...f, s };
      break;
    }
    case 'move':
      next = { ...f, x: p.x - gesture.dx, y: p.y - gesture.dy };
      break;
    case 'draw': {
      // 3:4 ist fest → nur eine Größe; die größere Fingerstrecke gewinnt
      const dx = p.x - gesture.ax;
      const dy = p.y - gesture.ay;
      const s = Math.max(Math.abs(dx), Math.abs(dy));
      next = { s, x: dx < 0 ? gesture.ax - s : gesture.ax, y: dy < 0 ? gesture.ay - s : gesture.ay };
      gesture.size = s;
      break;
    }
  }
  state.frame = clampFrame(next);
  drawFrame();
}

touch.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  touch.setPointerCapture(e.pointerId);
  if (pointers.size === 0) prevFrame = { ...state.frame };
  pointers.set(e.pointerId, toView(e));
  beginGesture(e);                // bei 2. Finger wird daraus ein Pinch
});

touch.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !gesture) return;
  pointers.set(e.pointerId, toView(e));
  updateGesture();
});

function endPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pointers.size > 0) {
    // Ein Finger bleibt liegen → mit ihm verschieben statt pinchen
    const p = [...pointers.values()][0];
    gesture = { type: 'move', dx: p.x - state.frame.x, dy: p.y - state.frame.y };
    return;
  }
  // Nur angetippt statt aufgezogen → alten Rahmen behalten, weiter einstellen
  if (gesture && gesture.type === 'draw' && !(gesture.size > 0.05)) {
    state.frame = prevFrame;
    drawFrame();
    gesture = null;
    return;
  }
  gesture = null;
  lockFrame();                    // Loslassen = einrasten
}
touch.addEventListener('pointerup', endPointer);
touch.addEventListener('pointercancel', endPointer);

/* ================= Modi ================= */

function setMode(mode) {
  state.mode = mode;
  const sizing = mode === 'sizing';
  const locked = mode === 'locked';

  touch.hidden = !sizing;
  hint.hidden = !sizing;
  if (sizing) hint.textContent = HINT_FRAME;
  zoomCanvas.hidden = !locked;
  video.style.visibility = locked ? 'hidden' : 'visible';
  zoomBar.hidden = !locked;
  resetBtn.hidden = !locked;
  nextBtn.hidden = locked || !state.assist || sizing;
  $('.modes').hidden = locked;
  frameBtn.setAttribute('aria-pressed', String(sizing));
  assistBtn.setAttribute('aria-pressed', String(state.assist && !sizing));
  shutter.classList.toggle('zoomed', locked);
}

function startSizing() {
  state.frame = { ...DEFAULT_FRAME };
  drawFrame();
  setMode('sizing');
}

function lockFrame() {
  setZoom(1);
  state.zoomAnimStart = performance.now();
  setMode('locked');
  if (navigator.vibrate) navigator.vibrate(10);
}

function resetFrame() {
  setZoom(1);
  state.target = null;            // Assistent sucht neu
  setMode('live');
}

function setZoom(z) {
  state.zoom = z;
  zoomBar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', Number(b.dataset.zoom) === z));
}

/* ================= Aufnahme & Teilen ================= */

function toast(text, ms = 2500) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (toastEl.hidden = true), ms);
}

/** Data-URL synchron in eine Datei umwandeln (hält die Nutzer-Geste für navigator.share am Leben). */
function dataUrlToFile(dataUrl, name) {
  const [head, b64] = dataUrl.split(',');
  const mime = head.match(/:(.*?);/)[1];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], name, { type: mime });
}

function capture() {
  if (!state.stream || video.readyState < 2) {
    toast('Kamera ist noch nicht bereit.');
    return;
  }
  // Ausschnitt in voller Video-Auflösung (nicht in Anzeigegröße) zeichnen
  const r = cropRect();
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(r.w));
  canvas.height = Math.max(1, Math.round(r.h));
  const ctx = canvas.getContext('2d');
  if (state.facing === 'user') {   // gespiegelt speichern, wie in der Vorschau
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);

  flashEl.classList.remove('on');
  void flashEl.offsetWidth;        // Animation neu starten
  flashEl.classList.add('on');

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = dataUrlToFile(canvas.toDataURL('image/jpeg', 0.92), `komposition-${stamp}.jpg`);
  state.lastFile = file;

  // Vorschaubild unten links
  if (thumb.dataset.url) URL.revokeObjectURL(thumb.dataset.url);
  thumb.dataset.url = URL.createObjectURL(file);
  thumb.style.backgroundImage = `url(${thumb.dataset.url})`;
  thumb.disabled = false;

  shareFile(file);
}

/** Teilen-Menü öffnen (dort „Bild sichern“), sonst Download als Fallback. */
async function shareFile(file) {
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Foto' });
      return;
    }
  } catch (err) {
    if (err.name === 'AbortError') return;               // Nutzer hat abgebrochen
    if (err.name === 'NotAllowedError') {                // Geste abgelaufen
      toast('Tippe auf das Vorschaubild, um das Foto zu sichern.');
      return;
    }
    console.warn('Teilen fehlgeschlagen, lade herunter:', err);
  }
  download(file);
}

function download(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/* ================= Buttons ================= */

shutter.addEventListener('click', capture);
thumb.addEventListener('click', () => state.lastFile && shareFile(state.lastFile));

$('#switchBtn').addEventListener('click', () => {
  state.facing = state.facing === 'environment' ? 'user' : 'environment';
  resetFrame();                    // Rahmen gilt nur für die jeweilige Kamera
  startCamera();
});

gridBtn.addEventListener('click', () => {
  const on = $('#grid').hidden;
  $('#grid').hidden = !on;
  gridBtn.setAttribute('aria-pressed', String(on));
});

frameBtn.addEventListener('click', () => (state.mode === 'sizing' ? resetFrame() : startSizing()));
resetBtn.addEventListener('click', resetFrame);
nextBtn.addEventListener('click', nextSpot);
assistBtn.addEventListener('click', () => {
  state.assist = !state.assist || state.mode === 'sizing';
  state.target = null;
  resetFrame();
});
zoomBar.addEventListener('click', (e) => {
  const z = Number(e.target.dataset.zoom);
  if (z) setZoom(z);
});
$('#startBtn').addEventListener('click', startCamera);

// Kamera anhalten, wenn die App in den Hintergrund geht, und danach neu starten
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else startCamera();
});

/* ================= Start ================= */
setMode('live');
startCamera();
loadDetector();
requestAnimationFrame(renderLoop);
