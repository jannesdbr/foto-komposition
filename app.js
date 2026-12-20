/* Foto-Komposition – Kamera-Prototyp (Phase 1)
 * Kamera, Drittel-Gitter, Rahmen-Zoom. Kein Framework, kein Build-Step.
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

const MIN_SIZE = 0.12;            // kleinster Rahmen (Anteil der Vorschau)
const DEFAULT_FRAME = { x: 0.25, y: 0.25, s: 0.5 };

const state = {
  stream: null,
  facing: 'environment',          // 'environment' = Rückkamera, 'user' = Selfie
  mode: 'live',                   // 'live' | 'sizing' | 'locked'
  frame: { ...DEFAULT_FRAME },
  zoom: 1,                        // 1x = Rahmen selbst
  lastFile: null,                 // letztes Foto (File) zum erneuten Teilen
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
function cropRect() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;

  // 3:4-Ausschnitt wie bei object-fit: cover
  let bw, bh;
  if (vw / vh > 3 / 4) { bh = vh; bw = vh * 3 / 4; } else { bw = vw; bh = vw * 4 / 3; }
  const bx = (vw - bw) / 2;
  const by = (vh - bh) / 2;

  if (state.mode !== 'locked') return { x: bx, y: by, w: bw, h: bh };

  const f = state.frame;
  // Bei gespiegelter Vorschau liegt der Rahmen im Video seitenverkehrt
  const fx = state.facing === 'user' ? 1 - f.x - f.s : f.x;
  const cx = bx + (fx + f.s / 2) * bw;
  const cy = by + (f.y + f.s / 2) * bh;
  const w = (f.s * bw) / state.zoom;
  const h = (f.s * bh) / state.zoom;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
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
    const r = cropRect();
    zoomCtx.imageSmoothingQuality = 'high';
    zoomCtx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, w, h);
  }
  requestAnimationFrame(renderLoop);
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
  zoomCanvas.hidden = !locked;
  video.style.visibility = locked ? 'hidden' : 'visible';
  zoomBar.hidden = !locked;
  resetBtn.hidden = !locked;
  frameBtn.hidden = locked;
  frameBtn.setAttribute('aria-pressed', String(sizing));
  shutter.classList.toggle('zoomed', locked);
}

function startSizing() {
  state.frame = { ...DEFAULT_FRAME };
  drawFrame();
  setMode('sizing');
}

function lockFrame() {
  setZoom(1);
  setMode('locked');
  if (navigator.vibrate) navigator.vibrate(10);
}

function resetFrame() {
  setZoom(1);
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
requestAnimationFrame(renderLoop);
