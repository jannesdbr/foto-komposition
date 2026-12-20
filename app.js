/* Foto-Komposition – Kamera-Assistent (Prototyp)
 * Kamera, Drittel-Gitter, manueller Rahmen-Zoom und Komposition-Assistent.
 * Bildanalyse: composer.js · KI-Erkennung: detector-worker.js
 * Kein Framework, kein Build-Step.
 *
 * Koordinaten: Rahmen und Spots werden in Anteilen (0..1) der 3:4-Vorschau
 * angegeben. Weil Vorschau UND Rahmen 3:4 sind, ist die Höhe als Anteil gleich
 * der Breite: frame = { x, y, s } → links, oben, Größe (Breite = Höhe = s).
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
const assistBtn = $('#assistBtn');
const rescanBtn = $('#rescanBtn');
const resetBtn = $('#resetBtn');
const zoomBar = $('#zoomBar');
const assistEl = $('#assist');
const spotsEl = $('#spots');
const diagEl = $('#diag');

const SVG = 'http://www.w3.org/2000/svg';
const GW = Composer.W, GH = Composer.H;   // Analyse-Raster (96×128)

const HINT_FRAME = 'Size the frame. It locks when you let go.';
const TICK_MS = 100;              // Analyse ca. 10× pro Sekunde
const SCAN_FRAMES = 6;            // so viele ruhige Bilder werden gemittelt
const AIM_RADIUS = 0.05;          // Spot-Mitte so nah am Fadenkreuz …
const AIM_HOLD_MS = 600;          // … und so lange → automatischer Zoom
const ZOOM_ANIM_MS = 450;
const LABELS = { group: 'Gruppe', person: 'Person', dog: 'Hund', cat: 'Katze', bird: 'Vogel', horse: 'Pferd', boat: 'Boot',
  bicycle: 'Fahrrad', car: 'Auto', motorcycle: 'Motorrad', surfboard: 'Surfbrett', bench: 'Bank', umbrella: 'Schirm' };
// Wie wichtig ist welche Objektart als Motiv?
const WEIGHTS = { person: 1, dog: 0.9, cat: 0.9, bird: 0.9, horse: 0.9, sheep: 0.8, cow: 0.8, boat: 0.7,
  bicycle: 0.6, motorcycle: 0.6, surfboard: 0.6, kite: 0.6, car: 0.45, bench: 0.4, umbrella: 0.4 };

const state = {
  stream: null,
  track: null,
  facing: 'environment',          // 'environment' = Rückkamera, 'user' = Selfie
  mode: 'live',                   // 'live' | 'sizing' | 'locked'
  frame: { x: 0.25, y: 0.25, s: 0.5 },
  zoom: 1,                        // 1x = Rahmen selbst
  zoomAnimStart: 0,
  lastFile: null,

  // Hardware-Zoom (Tele-Objektiv), falls die Kamera es anbietet
  hw: null,                       // { min, max, base } – Zoomwerte der Kamera
  hwRel: 1,                       // aktueller Hardware-Zoom relativ zur Grundeinstellung

  // Assistent
  assist: true,
  phase: 'scan',                  // 'scan' (still halten) | 'rate' (KI bewertet) | 'guide' (zum Rahmen führen)
  spots: [],                      // Spots in Szenen-Koordinaten (Rasterpunkte) {wx, wy, w, h, label}
  primary: 0,                     // (immer 0: es gibt genau einen Vorschlag)
  armed: false,                   // erst nach Bewegung automatisch zoomen
  moved: 0,                       // Bewegung seit dem Vorschlag (Rasterpunkte)
  scanId: 0,
  rating: null,                   // letzte Bewertung (für die Diagnose)
  nima: 'lädt',                   // Ästhetik-KI: 'lädt' | 'aktiv' | 'offline'
  nimaReason: '',
  aimStart: 0,
  steadyMs: 0,
  noSpotSince: 0,
  lastTick: 0,

  // KI-Erkennung
  ai: 'lädt',                     // 'lädt' | 'aktiv' | 'offline'
  worker: null,
  aiBusy: false,
  tileIndex: 0,
  tilesThisScan: 0,
  subjects: [],                   // erkannte Objekte in Szenen-Koordinaten
  aiMs: 0,

  diag: { fps: 0, cost: 0, frames: 0, since: 0 },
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

/** Kamera öffnen; Fehler werden als Meldung angezeigt. */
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
  const size = { width: { ideal: 4032 }, height: { ideal: 3024 } };
  try {
    state.stream = await openStream({ facingMode: { ideal: state.facing }, ...size });
    // Rückkamera: wenn möglich die Mehrfach-Kamera (Weitwinkel + Tele) nehmen,
    // damit beim Zoomen das Tele-Objektiv benutzt werden kann
    if (state.facing === 'environment') await preferMultiCamera(size);
    state.track = state.stream.getVideoTracks()[0];
    video.srcObject = state.stream;
    await video.play();
  } catch (err) {
    console.error(err);
    showMessage(cameraErrorText(err));
    return;
  }

  setupHardwareZoom();
  setupExposure();
  const mirror = state.facing === 'user';
  video.classList.toggle('mirror', mirror);
  zoomCanvas.classList.toggle('mirror', mirror);
  restartAssist();
}

async function openStream(constraints) {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
  } catch (err) {
    // Bei zu strengen Vorgaben mit Minimal-Einstellungen nochmal versuchen
    if (err.name !== 'OverconstrainedError') throw err;
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: state.facing }, audio: false });
  }
}

/** Wechselt auf die "Triple-/Dual-Kamera" der Rückseite, falls vorhanden. */
async function preferMultiCamera(size) {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const current = state.stream.getVideoTracks()[0].label;
    const multi = devices.find((d) => d.kind === 'videoinput' && /triple|dual/i.test(d.label) && !/front|vorder/i.test(d.label));
    if (!multi || multi.label === current) return;
    const s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: multi.deviceId }, ...size }, audio: false });
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = s;
  } catch (err) {
    console.warn('Mehrfach-Kamera nicht nutzbar, bleibe bei Standardkamera', err);
  }
}

function stopCamera() {
  if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
  state.stream = null;
  state.track = null;
}

/* ================= Hardware-Zoom ================= */

/** Prüft, ob die Kamera echten Zoom (Objektivwechsel) per applyConstraints kann. */
function setupHardwareZoom() {
  state.hw = null;
  state.hwRel = 1;
  try {
    const caps = state.track.getCapabilities ? state.track.getCapabilities() : {};
    if (!caps.zoom || !(caps.zoom.max > caps.zoom.min)) return;
    let base = state.track.getSettings().zoom || caps.zoom.min;
    // Bei Triple-/Dual-Weitwinkel-Kameras ist Zoom 1 oft das Ultraweitwinkel →
    // Grundeinstellung = Hauptkamera (Zoom 2), wie "1x" in der Kamera-App
    if (caps.zoom.min >= 1 && /triple|dual.?wide|dual.?weitwinkel/i.test(state.track.label) && caps.zoom.max >= 2) base = 2;
    state.hw = { min: caps.zoom.min, max: caps.zoom.max, base };
    if (state.track.getSettings().zoom !== base) applyHwZoom(1);
  } catch (err) {
    console.warn('Kein Hardware-Zoom', err);
  }
}

/** Setzt den Hardware-Zoom relativ zur Grundeinstellung (1 = normal). */
async function applyHwZoom(rel) {
  if (!state.hw || !state.track) return;
  const z = Math.min(state.hw.max, Math.max(state.hw.min, state.hw.base * rel));
  try {
    await state.track.applyConstraints({ advanced: [{ zoom: z }] });
    state.hwRel = (state.track.getSettings().zoom || z) / state.hw.base;
  } catch (err) {
    console.warn('Zoom nicht möglich', err);
  }
}

/**
 * Größter Hardware-Zoom, bei dem der Ausschnitt r (Anteile der ungezoomten
 * Vorschau) noch komplett im Bild bleibt. Der Rest wird digital gezoomt.
 */
function maxHwFor(r) {
  if (!state.hw) return 1;
  let k = Math.min(state.hw.max / state.hw.base, 1 / r.s);
  const lim = (lo, hi) => {
    if (lo < 0.5) k = Math.min(k, 0.5 / (0.5 - lo));
    if (hi > 0.5) k = Math.min(k, 0.5 / (hi - 0.5));
  };
  lim(r.x, r.x + r.s);
  lim(r.y, r.y + r.s);
  return Math.max(1, k * 0.97);   // kleiner Sicherheitsrand
}

/* ================= Ausschnitt-Berechnung ================= */

/** 3:4-Ausschnitt des Videos wie bei object-fit: cover (= die ganze Vorschau). */
function baseRect() {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  let w, h;
  if (vw / vh > 3 / 4) { h = vh; w = vh * 3 / 4; } else { w = vw; h = vw * 4 / 3; }
  return { x: (vw - w) / 2, y: (vh - h) / 2, w, h };
}

/** Gezoomter Ausschnitt in Anteilen der ungezoomten Vorschau. */
function zoomedFrame() {
  const f = state.frame;
  const s = f.s / state.zoom;
  return { x: f.x + (f.s - s) / 2, y: f.y + (f.s - s) / 2, s };
}

/**
 * Bildausschnitt in Video-Pixeln, der gerade zu sehen ist bzw. gespeichert wird.
 * Berücksichtigt Hardware-Zoom (Video zeigt dann schon nur die Bildmitte),
 * Spiegelung und – für die Anzeige – die Einzoom-Animation.
 */
function cropRect(animated = false) {
  const b = baseRect();
  if (state.mode !== 'locked') return b;

  // Rahmen → Koordinaten im (evtl. hardware-gezoomten) Video
  const z = zoomedFrame();
  const k = state.hwRel;
  let x = 0.5 + (z.x - 0.5) * k;
  const y = 0.5 + (z.y - 0.5) * k;
  const s = z.s * k;
  if (state.facing === 'user') x = 1 - x - s;   // gespiegelte Vorschau
  const r = { x: b.x + x * b.w, y: b.y + y * b.h, w: s * b.w, h: s * b.h };

  const t = (performance.now() - state.zoomAnimStart) / ZOOM_ANIM_MS;
  if (!animated || t >= 1) return r;
  const e = 1 - Math.pow(1 - Math.max(0, t), 3);   // weich einzoomen
  const lerp = (a, c) => a + (c - a) * e;
  return { x: lerp(b.x, r.x), y: lerp(b.y, r.y), w: lerp(b.w, r.w), h: lerp(b.h, r.h) };
}

/* ================= Haupt-Schleife ================= */

function renderLoop() {
  try {
    if (state.mode === 'locked' && video.readyState >= 2) drawZoomed();
    assistTick();
    meterExposure(performance.now());
  } catch (err) {
    console.error(err);           // ein Fehler darf die Schleife nie stoppen
  }
  requestAnimationFrame(renderLoop);
}

function drawZoomed() {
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

/* ================= Komposition-Assistent ================= */

/*
 * Ablauf:
 *  SCAN:  Handy kurz ruhig halten → Hingucker-Karte über 6 Bilder mitteln,
 *         KI-Objekterkennung prüft das Bild in 5 Kacheln.
 *  RATE:  Aus Motiven und Fotoregeln entstehen ~14 Rahmen-Kandidaten. Jeder
 *         wird in voller Auflösung ausgeschnitten und von der Ästhetik-KI
 *         (NIMA) benotet. Der beste wird zum EINEN Vorschlag.
 *  GUIDE: Der Rahmen bleibt an seiner Stelle in der Szene (Tracker) – auch
 *         wenn die Spur kurz verloren geht. Fadenkreuz in den Rahmen → Zoom.
 *         Neu gesucht wird nur auf Wunsch (Scan-Knopf) oder nach dem Foto.
 */

const CANDIDATES = 14;            // so viele Rahmen bewertet die Ästhetik-KI
const NIMA_WEIGHT = 3;            // Gewicht der KI-Note gegenüber den Fotoregeln

function restartAssist() {
  Composer.resetTracking();
  state.subjects = [];
  rescan();
}

function rescan() {
  Composer.resetAverage();
  state.scanId++;
  state.phase = 'scan';
  state.spots = [];
  state.tilesThisScan = 0;
  state.steadyMs = 0;
  state.aimStart = 0;
  state.noSpotSince = 0;
}

function assistTick() {
  const now = performance.now();
  const active = state.assist && state.mode === 'live' && state.stream && video.readyState >= 2 && video.videoWidth > 0;
  assistEl.toggleAttribute('hidden', !active);      // (SVG kennt .hidden nicht)
  if (!active || now - state.lastTick < TICK_MS) return;
  const dt = state.lastTick ? Math.min(300, now - state.lastTick) : TICK_MS;
  state.lastTick = now;

  const base = baseRect();
  const mirror = state.facing === 'user';
  const motion = Composer.grab(video, base, mirror);
  updateDiag(now, motion);
  if (motion.recovered) toast('Rahmen wiedergefunden', 1200);

  const speed = Math.hypot(motion.dx, motion.dy);  // Rasterpunkte pro Tick
  if (motion.ok && speed < 0.7) state.steadyMs += dt;
  else state.steadyMs = 0;

  if (state.phase === 'scan') scanStep(now, base, mirror, speed, motion);
  else if (state.phase === 'guide') guideStep(now, motion, speed);
  if (state.mode !== 'live') return;   // gerade eingezoomt → nichts mehr zeichnen
  drawAssist(now);
}

function scanStep(now, base, mirror, speed, motion) {
  // Beim Scannen soll das Handy ruhig sein; bei verlorener Spur von vorn beginnen
  if (!motion.ok) { restartAssist(); return; }
  if (state.steadyMs > 0) Composer.accumulate();
  else if (speed > 2) Composer.resetAverage();   // (KI-Treffer bleiben: sie sind in der Szene verankert)

  requestDetection(base, mirror);

  const aiDone = state.ai !== 'lädt' && (state.ai === 'offline' || state.tilesThisScan >= TILES.length);
  if (Composer.avgCount < SCAN_FRAMES || !aiDone || state.nima === 'lädt') return;

  const P = Composer.P;
  const subjects = state.subjects.map((o) => ({ ...o, x: o.wx - P.x, y: o.wy - P.y }));
  const minSize = state.hw && state.hw.max / state.hw.base >= 2 ? 0.22 : 0.28;
  const useNima = state.nima === 'aktiv';
  const found = Composer.findSpots(subjects, minSize, useNima ? CANDIDATES : 1);
  if (!found.length) {
    // Nichts Interessantes → weiter scannen
    if (!state.noSpotSince) state.noSpotSince = now;
    Composer.resetAverage();
    state.tilesThisScan = 0;
    return;
  }
  Composer.markKey();                       // Szene merken (zum Wiederfinden)
  const cands = found.map((s) => ({ wx: s.x + P.x, wy: s.y + P.y, w: s.w, h: s.h, label: s.label, rule: s.score, kind: s.kind }));
  state.noSpotSince = 0;
  if (!useNima) { showTarget(cands[0]); return; }

  // Kandidaten JETZT ausschneiden (Bild passt noch zu P), dann in Ruhe bewerten
  state.phase = 'rate';
  const id = state.scanId;
  const crops = cands.map((c) => cropForRating(c, base, mirror));
  const t0 = performance.now();
  Aesthetic.score(crops).then((notes) => {
    if (id !== state.scanId) return;        // inzwischen neu gestartet
    const mean = notes.reduce((a, b) => a + b, 0) / notes.length;
    cands.forEach((c, i) => { c.nima = notes[i]; c.total = c.rule + NIMA_WEIGHT * (notes[i] - mean); });
    cands.sort((a, b) => b.total - a.total);
    state.rating = { ms: Math.round(performance.now() - t0), list: cands };
    showTarget(cands[0]);
  }).catch((err) => {
    console.warn('Ästhetik-Bewertung fehlgeschlagen', err);
    if (id !== state.scanId) return;
    state.nima = 'offline';
    state.nimaReason = err.message;
    showTarget(cands[0]);                   // dann eben nach Fotoregeln
  });
}

/** Rahmen-Kandidat (Szenen-Koordinaten) aus dem Video schneiden → 224×224 für die KI. */
function cropForRating(c, base, mirror) {
  const v = spotInView(c);
  v.s = Math.min(v.s, 1);
  v.x = clamp(v.x, 0, 1 - v.s);             // (ragt er etwas über den Rand: so weit wie möglich drin)
  v.y = clamp(v.y, 0, 1 - v.s);
  if (mirror) v.x = 1 - v.x - v.s;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 224;               // NIMA wurde mit quadratisch gestauchten Bildern trainiert
  const cx = cv.getContext('2d');
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(video, base.x + v.x * base.w, base.y + v.y * base.h, v.s * base.w, v.s * base.h, 0, 0, 224, 224);
  return cv;
}

/** Den einen Vorschlag anzeigen und zum Ziel führen. */
function showTarget(c) {
  state.spots = [c];
  state.primary = 0;
  state.phase = 'guide';
  state.moved = 0;
  state.aimStart = 0;
  const sp = spotInView(c);
  // Liegt der Rahmen schon unter dem Fadenkreuz, erst nach einer Bewegung zoomen
  state.armed = !crossInside(sp);
}

/** Liegt das Fadenkreuz (Bildmitte) im Kern des Rahmens und ist der Rahmen ganz zu sehen? */
function crossInside(sp) {
  const tol = Math.max(0.04, sp.s * 0.25);
  const cx = sp.x + sp.s / 2, cy = sp.y + sp.s / 2;
  const visible = sp.x > -0.02 && sp.y > -0.02 && sp.x + sp.s < 1.02 && sp.y + sp.s < 1.02;
  return visible && Math.abs(cx - 0.5) < tol && Math.abs(cy - 0.5) < tol;
}

function guideStep(now, motion, speed) {
  // Spur verloren → Rahmen bleibt gespeichert, Tracker sucht die Szene wieder.
  // Es wird NICHT neu gescannt; das macht nur der Scan-Knopf.
  if (!motion.ok) { state.aimStart = 0; return; }

  state.moved += speed;
  const sp = spotInView(state.spots[0]);
  const inside = crossInside(sp);
  if (!inside && state.moved > 3) state.armed = true;
  if (!state.armed && state.moved > 6) state.armed = true;   // auch nach leichtem Bewegen
  const near = state.armed && inside && speed < 1.5;
  if (!near) state.aimStart = 0;
  else if (!state.aimStart) state.aimStart = now;
  if (state.aimStart && now - state.aimStart >= AIM_HOLD_MS) lockOnSpot(0);
}

/** Spot (Szenen-Koordinaten) → aktuelle Position in der Vorschau (Anteile). */
function spotInView(spot) {
  const P = Composer.P;
  return { x: (spot.wx - P.x) / GW, y: (spot.wy - P.y) / GH, s: spot.w / GW };
}

/** In einen Spot hineinzoomen. */
function lockOnSpot(i) {
  const sp = spotInView(state.spots[i]);
  // Teilweise außerhalb? → in die Vorschau schieben
  sp.s = Math.min(sp.s, 1);
  sp.x = Math.min(1 - sp.s, Math.max(0, sp.x));
  sp.y = Math.min(1 - sp.s, Math.max(0, sp.y));
  state.frame = sp;
  lockFrame();
}

/* ---------- Zeichnen ---------- */

function drawAssist(now) {
  const near = state.phase === 'guide' && !!state.aimStart;
  assistEl.classList.toggle('near', near);
  let progress = 0;
  hint.hidden = false;

  if (state.phase !== 'guide') {
    spotsEl.replaceChildren();
    $('#aimLine').style.display = 'none';
    $('#edgeArrow').style.display = 'none';
    const aiPart = state.ai === 'lädt' ? 0 : state.ai === 'offline' ? 1 : state.tilesThisScan / TILES.length;
    progress = Math.min(1, Composer.avgCount / SCAN_FRAMES) * 0.4 + Math.min(1, aiPart) * 0.4
      + (state.phase === 'rate' ? 0.2 : 0);
    if (state.phase === 'rate')
      hint.textContent = 'Bewerte Bildausschnitte …';
    else if (state.noSpotSince && now - state.noSpotSince > 2500)
      hint.textContent = 'Kein klares Motiv – richte die Kamera auf etwas Interessantes.';
    else if (state.steadyMs === 0)
      hint.textContent = 'Halte die Kamera kurz still …';
    else if (state.ai === 'lädt' || state.nima === 'lädt')
      hint.textContent = 'KI wird geladen … halte still';
    else
      hint.textContent = 'Analysiere das Bild …';
    $('#aimRing').classList.add('scan');
  } else {
    $('#aimRing').classList.remove('scan');
    drawSpots();
    if (near) progress = Math.min(1, (now - state.aimStart) / AIM_HOLD_MS);
  }
  $('#aimRing').style.strokeDasharray = `${progress * 100} 100`;
}

function drawSpots() {
  const X = (v) => v * 300, Y = (v) => v * 400;
  const line = $('#aimLine'), arrow = $('#edgeArrow');

  // Spur gerade verloren: Rahmen ausblenden (Position wäre unsicher)
  if (Composer.lost) {
    spotsEl.replaceChildren();
    line.style.display = 'none';
    arrow.style.display = 'none';
    hint.textContent = 'Spur verloren – schwenke zurück zur Szene oder tippe auf ⟳ für einen neuen Vorschlag.';
    return;
  }

  // Rahmen-Element einmal anlegen, danach nur verschieben
  if (!spotsEl.firstChild) {
    const g = document.createElementNS(SVG, 'g');
    g.setAttribute('class', 'spot primary');
    g.innerHTML = '<rect rx="9"/><circle r="5"/><text></text>';
    g.addEventListener('click', () => lockOnSpot(0));
    spotsEl.replaceChildren(g);
  }
  const spot = state.spots[0];
  const sp = spotInView(spot);
  const [r, dot, text] = spotsEl.firstChild.children;
  r.setAttribute('x', X(sp.x)); r.setAttribute('y', Y(sp.y));
  r.setAttribute('width', X(sp.s)); r.setAttribute('height', Y(sp.s));
  dot.setAttribute('cx', X(sp.x + sp.s)); dot.setAttribute('cy', Y(sp.y + sp.s));
  // Beschriftung über dem Rahmen – oder darin, wenn oben kein Platz ist
  text.setAttribute('x', X(Math.max(0, sp.x)) + 4);
  text.setAttribute('y', sp.y > 0.05 ? Y(sp.y) - 6 : Y(Math.max(0, sp.y)) + 15);
  const zoom = Math.round(10 / sp.s) / 10;
  text.textContent = `${LABELS[spot.label] ? LABELS[spot.label] + ' · ' : ''}${zoom}×`;

  // Linie vom Fadenkreuz zum Ziel; liegt das Ziel außerhalb: Pfeil am Rand
  const cx = sp.x + sp.s / 2, cy = sp.y + sp.s / 2;
  line.style.display = '';
  const visible = cx > 0.04 && cx < 0.96 && cy > 0.04 && cy < 0.96;
  let ex = cx, ey = cy;
  if (!visible) {
    // Richtung in "Breiten-Einheiten" (Vorschau ist 1 breit und 4/3 hoch);
    // Pfeil sitzt dort, wo diese Richtung den (eingerückten) Bildrand trifft
    const dx = cx - 0.5, dy = (cy - 0.5) * 4 / 3;
    const t = Math.min(0.42 / Math.max(Math.abs(dx), 1e-6), 0.58 / Math.max(Math.abs(dy), 1e-6));
    ex = 0.5 + dx * t;
    ey = 0.5 + (dy * t * 3) / 4;
    const ang = Math.atan2(dy, dx) * 180 / Math.PI;
    arrow.setAttribute('transform', `translate(${X(ex)} ${Y(ey)}) rotate(${ang})`);
    arrow.style.display = '';
  } else {
    arrow.style.display = 'none';
  }
  line.setAttribute('x2', X(ex));
  line.setAttribute('y2', Y(ey));

  if (state.aimStart) hint.textContent = 'Ruhig halten …';
  else if (!visible) hint.textContent = 'Folge dem Pfeil zum gelben Rahmen.';
  else if (!state.armed) hint.textContent = 'Bewege das Fadenkreuz in den gelben Rahmen – oder tippe ihn an.';
  else hint.textContent = 'Fadenkreuz in den gelben Rahmen – dann zoomt die Kamera hinein.';
}

/* ---------- Ästhetik-KI ---------- */

function startAesthetic() {
  state.nima = 'lädt';
  const timeout = setTimeout(() => {
    if (state.nima === 'lädt') { state.nima = 'offline'; state.nimaReason = 'Zeitüberschreitung'; }
  }, 30000);
  Aesthetic.load().then(() => {
    clearTimeout(timeout);
    if (state.nima === 'lädt') state.nima = 'aktiv';
  }).catch((err) => {
    clearTimeout(timeout);
    console.warn('Ästhetik-KI nicht verfügbar', err);
    state.nima = 'offline';
    state.nimaReason = err.message;
    toast('Ästhetik-KI nicht verfügbar – Vorschlag nach Fotoregeln.');
  });
}

/* ---------- KI-Erkennung (Web Worker) ---------- */

// Ganzes Bild + 4 überlappende Viertel (60 %) → auch kleine Personen in der Ferne
const TILES = [
  { x: 0, y: 0, s: 1 },
  { x: 0, y: 0, s: 0.6 }, { x: 0.4, y: 0, s: 0.6 },
  { x: 0, y: 0.4, s: 0.6 }, { x: 0.4, y: 0.4, s: 0.6 },
];
const SUBJECT_TTL = 6000;
let pendingTile = null;

function startWorker() {
  try {
    state.worker = new Worker('detector-worker.js?v=4');
  } catch (err) {
    console.warn(err);
    setAi('offline');
    return;
  }
  // Lädt die KI länger als 25 s (langsames Netz), ohne sie weitermachen
  const timeout = setTimeout(() => state.ai === 'lädt' && setAi('offline', 'Zeitüberschreitung'), 25000);
  state.worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { clearTimeout(timeout); if (state.ai === 'lädt') setAi('aktiv'); }
    else if (m.type === 'result') onDetections(m.detections);
    else if (m.type === 'error') {
      state.aiBusy = false;
      if (state.ai === 'lädt') { clearTimeout(timeout); setAi('offline', m.message); }
      else console.warn('KI-Fehler', m.message);
    }
  };
  state.worker.onerror = (e) => { clearTimeout(timeout); setAi('offline', e.message); };
  state.worker.postMessage({ type: 'init' });
}

function setAi(status, reason) {
  state.ai = status;
  state.aiReason = reason || '';
  if (status === 'aktiv') toast('KI-Motiverkennung aktiv');
  if (status === 'offline') toast('KI nicht verfügbar – Assistent nutzt die Basis-Analyse.');
}

function requestDetection(base, mirror) {
  if (state.ai !== 'aktiv' || state.aiBusy || state.steadyMs === 0) return;
  const tile = TILES[state.tileIndex];
  state.tileIndex = (state.tileIndex + 1) % TILES.length;
  pendingTile = { tile, P: Composer.P, t: performance.now() };
  state.aiBusy = true;
  const image = Composer.detectionImage(video, base, mirror, tile);
  state.worker.postMessage({ type: 'detect', id: 1, image }, [image.data.buffer]);
}

function onDetections(dets) {
  state.aiBusy = false;
  if (!pendingTile) return;
  const { tile, P, t } = pendingTile;
  const now = performance.now();
  state.aiMs = Math.round(now - t);
  state.tilesThisScan++;
  state.subjects = state.subjects.filter((o) => now - o.t < SUBJECT_TTL);
  for (const d of dets) {
    if (d.w * tile.s > 0.95 && d.h * tile.s > 0.95) continue;  // bildfüllend hilft nicht
    // Unsichere Treffer weglassen (Personen ab 40 %, bekannte Motive ab 50 %, Rest ab 65 %)
    const minScore = d.label === 'person' ? 0.4 : WEIGHTS[d.label] ? 0.5 : 0.65;
    if (d.score < minScore) continue;
    const o = {
      wx: (tile.x + d.x * tile.s) * GW + P.x,
      wy: (tile.y + d.y * tile.s) * GH + P.y,
      w: d.w * tile.s * GW,
      h: d.h * tile.s * GH,
      label: d.label,
      weight: (WEIGHTS[d.label] || 0.3) * d.score,
      t: now,
    };
    // Gleiches Objekt aus Ganzbild und Kachel nur einmal
    const dup = state.subjects.find((p) => p.label === o.label && Math.abs(p.wx - o.wx) < 3 && Math.abs(p.wy - o.wy) < 3);
    if (dup) Object.assign(dup, o, { weight: Math.max(dup.weight, o.weight) });
    else state.subjects.push(o);
  }
}

/* ================= Belichtung ================= */

/*
 * Ziel: helle Stellen (Himmel, Sonne auf Wasser, weiße Wände) sollen nicht
 * ausfressen. ~3× pro Sekunde wird das sichtbare Bild gemessen: Anteil fast
 * weißer Pixel ("überstrahlt") und mittlere Helligkeit (Median).
 *  - Bietet die Kamera Belichtungskorrektur an (exposureCompensation), wird sie
 *    schrittweise heruntergeregelt, bis kaum noch etwas überstrahlt – aber nicht
 *    so weit, dass das Bild zu dunkel wird.
 *  - Sonst: Beim Foto werden helle Stellen sanft abgedunkelt (Lichter-Schutz).
 *    Was schon reines Weiß ist, lässt sich so allerdings nicht zurückholen.
 */
const expo = { hw: null, ev: 0, clip: 0, mid: 0, last: 0, changed: 0, darkened: 0, busy: false, error: '' };
const meterCvs = document.createElement('canvas');
meterCvs.width = 48; meterCvs.height = 64;
const meterCtx = meterCvs.getContext('2d', { willReadFrequently: true });

function setupExposure() {
  expo.hw = null;
  expo.ev = 0;
  expo.error = '';
  try {
    const caps = state.track.getCapabilities ? state.track.getCapabilities() : {};
    const c = caps.exposureCompensation;
    if (!c || !(c.max > c.min)) return;
    const step = c.step > 0 ? Math.max(c.step, 1 / 3) : 1 / 3;
    expo.hw = { min: Math.max(c.min, -2), max: Math.min(c.max, 0), step };
    expo.ev = state.track.getSettings().exposureCompensation || 0;
  } catch (err) {
    console.warn('Keine Belichtungskorrektur', err);
  }
}

function meterExposure(now) {
  if (now - expo.last < 330 || !state.stream || video.readyState < 2 || !video.videoWidth) return;
  expo.last = now;
  const r = cropRect();                      // gemessen wird, was auch fotografiert wird
  meterCtx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, 48, 64);
  const px = meterCtx.getImageData(0, 0, 48, 64).data;
  const hist = new Uint32Array(256);
  let clip = 0;
  const n = px.length / 4;
  for (let i = 0; i < px.length; i += 4) {
    const r8 = px[i], g8 = px[i + 1], b8 = px[i + 2];
    if (Math.max(r8, g8, b8) >= 250) clip++;
    hist[Math.round(0.299 * r8 + 0.587 * g8 + 0.114 * b8)]++;
  }
  let acc = 0, mid = 0;
  while (mid < 255 && (acc += hist[mid]) < n / 2) mid++;
  // Geglättet (≈1 s), damit einzelne Bilder den Regler nicht hin- und herspringen lassen
  expo.clip += (clip / n - expo.clip) * 0.35;
  expo.mid += (mid - expo.mid) * 0.35;

  // Kamera nachregeln (nur wenn möglich, nicht zu hektisch)
  if (!expo.hw || expo.busy || now - expo.changed < 700) return;
  let ev = expo.ev;
  if (expo.clip > 0.01 && expo.mid > 55) {                  // zu viel Licht → dunkler
    ev -= expo.hw.step;
    expo.darkened = now;
  } else if (expo.clip < 0.002 && expo.mid < 85 && ev < 0 && now - expo.darkened > 3000) {
    ev += expo.hw.step;                                      // Szene dunkler geworden → wieder heller
  }
  ev = clamp(ev, expo.hw.min, expo.hw.max);
  if (Math.abs(ev - expo.ev) < 1e-3) return;
  expo.busy = true;
  expo.changed = now;
  state.track.applyConstraints({ advanced: [{ exposureCompensation: ev }] })
    .then(() => { expo.ev = ev; })
    .catch((err) => { console.warn('Belichtung nicht einstellbar', err); expo.hw = null; expo.error = err.name; })
    .finally(() => { expo.busy = false; });
}

/**
 * Lichter-Schutz fürs Foto: Pixel, die heller als 200 sind, werden sanft
 * zusammengedrückt (aus 255 wird ~238). Farben bleiben erhalten, weil alle
 * drei Kanäle mit demselben Faktor skaliert werden.
 */
const SHOULDER = (() => {
  const f = new Float32Array(256);
  for (let m = 0; m < 256; m++) {
    const t = Math.max(0, (m - 200) / 55);
    f[m] = m > 200 ? (200 + 55 * t * (1 - 0.3 * t)) / m : 1;
  }
  return f;
})();

function protectHighlights(ctx, w, h) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const m = Math.max(d[i], d[i + 1], d[i + 2]);
    if (m <= 200) continue;
    const f = SHOULDER[m];
    d[i] *= f; d[i + 1] *= f; d[i + 2] *= f;
  }
  ctx.putImageData(img, 0, 0);
}

/** Soll beim Foto der Lichter-Schutz greifen? (Kamera kann nicht nachregeln oder ist am Anschlag) */
function needsHighlightProtection() {
  const atLimit = expo.hw && expo.ev <= expo.hw.min + 1e-3;
  return expo.clip > 0.003 && (!expo.hw || atLimit);
}

/* ================= Rahmen: Anzeigen & Gesten (manuell) ================= */

const MIN_SIZE = 0.12;
const DEFAULT_FRAME = { x: 0.25, y: 0.25, s: 0.5 };
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function clampFrame(f) {
  const s = clamp(f.s, MIN_SIZE, 1);
  return { s, x: clamp(f.x, 0, 1 - s), y: clamp(f.y, 0, 1 - s) };
}

function drawFrame() {
  const f = state.frame;
  Object.assign(frameEl.style, {
    left: f.x * 100 + '%', top: f.y * 100 + '%', width: f.s * 100 + '%', height: f.s * 100 + '%',
  });
}

/** Bildschirmpunkt → Anteil der Vorschau (0..1). */
function toView(e) {
  const r = view.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
}

const pointers = new Map();
let gesture = null;
let prevFrame = null;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const inside = (p, f) => p.x >= f.x && p.x <= f.x + f.s && p.y >= f.y && p.y <= f.y + f.s;

function beginGesture(e) {
  const pts = [...pointers.values()];
  const f = state.frame;
  if (pts.length >= 2) {
    gesture = { type: 'pinch', dist0: dist(pts[0], pts[1]) || 0.01, s0: f.s, cx: f.x + f.s / 2, cy: f.y + f.s / 2 };
  } else if (e.target.closest('.handle')) {
    gesture = { type: 'resize' };
  } else if (inside(pts[0], f)) {
    gesture = { type: 'move', dx: pts[0].x - f.x, dy: pts[0].y - f.y };
  } else {
    gesture = { type: 'draw', ax: pts[0].x, ay: pts[0].y };
  }
}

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
    case 'resize':
      next = { ...f, s: Math.min(Math.max(p.x - f.x, p.y - f.y, MIN_SIZE), 1 - f.x, 1 - f.y) };
      break;
    case 'move':
      next = { ...f, x: p.x - gesture.dx, y: p.y - gesture.dy };
      break;
    case 'draw': {
      const dx = p.x - gesture.ax, dy = p.y - gesture.ay;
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
  try { touch.setPointerCapture(e.pointerId); } catch (_) { /* egal */ }
  if (pointers.size === 0) prevFrame = { ...state.frame };
  pointers.set(e.pointerId, toView(e));
  beginGesture(e);
});

touch.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId) || !gesture) return;
  pointers.set(e.pointerId, toView(e));
  updateGesture();
});

function endPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pointers.size > 0) {
    const p = [...pointers.values()][0];
    gesture = { type: 'move', dx: p.x - state.frame.x, dy: p.y - state.frame.y };
    return;
  }
  if (gesture && gesture.type === 'draw' && !(gesture.size > 0.05)) {
    state.frame = prevFrame;      // nur angetippt → alten Rahmen behalten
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
  rescanBtn.hidden = locked || sizing || !state.assist;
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
  state.zoom = 1;
  state.zoomAnimStart = performance.now();
  setMode('locked');
  updateZoomButtons();
  applyHwZoom(maxHwFor(zoomedFrame()));    // Tele-Objektiv nutzen, wenn möglich
}

function resetFrame() {
  state.zoom = 1;
  updateZoomButtons();
  applyHwZoom(1);
  setMode('live');
  if (state.assist) restartAssist();
}

function setZoom(z) {
  state.zoom = z;
  updateZoomButtons();
  applyHwZoom(maxHwFor(zoomedFrame()));
}

function updateZoomButtons() {
  zoomBar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', Number(b.dataset.zoom) === state.zoom));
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
  try {
    // Ausschnitt in voller Video-Auflösung (nicht in Anzeigegröße) zeichnen
    const r = cropRect();
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(r.w));
    canvas.height = Math.max(1, Math.round(r.h));
    const ctx = canvas.getContext('2d');
    if (state.facing === 'user') { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
    if (needsHighlightProtection()) {
      try { protectHighlights(ctx, canvas.width, canvas.height); } catch (err) { console.warn('Lichter-Schutz übersprungen', err); }
    }

    flashEl.classList.remove('on');
    void flashEl.offsetWidth;
    flashEl.classList.add('on');

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = dataUrlToFile(canvas.toDataURL('image/jpeg', 0.92), `komposition-${stamp}.jpg`);
    state.lastFile = file;
    if (thumb.dataset.url) URL.revokeObjectURL(thumb.dataset.url);
    thumb.dataset.url = URL.createObjectURL(file);
    thumb.style.backgroundImage = `url(${thumb.dataset.url})`;
    thumb.disabled = false;
    shareFile(file);
  } catch (err) {
    console.error(err);
    toast('Foto konnte nicht erstellt werden.');
  }
}

/** Teilen-Menü öffnen (dort „Bild sichern“), sonst Download als Fallback. */
async function shareFile(file) {
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Foto' });
      return;
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (err.name === 'NotAllowedError') {
      toast('Tippe auf das Vorschaubild, um das Foto zu sichern.');
      return;
    }
    console.warn('Teilen fehlgeschlagen, lade herunter:', err);
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/* ================= Diagnose ================= */

function updateDiag(now, motion) {
  const d = state.diag;
  d.frames++;
  d.cost = motion.cost;
  if (now - d.since > 1000) { d.fps = Math.round((d.frames * 1000) / (now - d.since)); d.frames = 0; d.since = now; }
  if (diagEl.hidden) return;
  const s = state.track && state.track.getSettings ? state.track.getSettings() : {};
  const hw = state.hw ? `${state.hw.min}–${state.hw.max}, Basis ${state.hw.base}, jetzt ${state.hwRel.toFixed(2)}×` : 'nicht verfügbar';
  diagEl.textContent = [
    `Kamera: ${state.track ? state.track.label : '–'}`,
    `Video: ${video.videoWidth}×${video.videoHeight} @ ${Math.round(s.frameRate || 0)} fps`,
    `Hardware-Zoom: ${hw}`,
    `KI: ${state.ai}${state.aiReason ? ' (' + state.aiReason + ')' : ''}, ${state.aiMs} ms/Kachel`,
    `Analyse: ${d.fps}/s, Tracking ${motion.ok ? 'ok' : 'verloren'} (${isFinite(d.cost) ? d.cost.toFixed(1) : '∞'})`,
    `Ästhetik-KI: ${state.nima}${state.nimaReason ? ' (' + state.nimaReason + ')' : ''}${Aesthetic.backend ? ', ' + Aesthetic.backend : ''}`,
    `Phase: ${state.phase}, Objekte ${state.subjects.length}`,
    ...(state.rating ? [`Bewertung: ${state.rating.list.length} Ausschnitte in ${state.rating.ms} ms`,
      ...state.rating.list.slice(0, 3).map((c, i) => `  ${i + 1}. Note ${c.nima.toFixed(2)} · Regeln ${c.rule.toFixed(1)} · ${c.kind}`)] : []),
    `Belichtung: ${expo.hw ? 'Kamera ' + expo.ev.toFixed(1) + ' EV' : 'Software-Lichterschutz' + (expo.error ? ' (' + expo.error + ')' : '')}, überstrahlt ${(expo.clip * 100).toFixed(1)} %, Median ${Math.round(expo.mid)}`,
  ].join('\n');
}

/* ================= Buttons ================= */

shutter.addEventListener('click', capture);
thumb.addEventListener('click', () => state.lastFile && shareFile(state.lastFile));

$('#switchBtn').addEventListener('click', () => {
  state.facing = state.facing === 'environment' ? 'user' : 'environment';
  resetFrame();
  startCamera();
});

gridBtn.addEventListener('click', () => {
  const on = $('#grid').hidden;
  $('#grid').hidden = !on;
  gridBtn.setAttribute('aria-pressed', String(on));
});

frameBtn.addEventListener('click', () => (state.mode === 'sizing' ? resetFrame() : startSizing()));
resetBtn.addEventListener('click', resetFrame);
rescanBtn.addEventListener('click', rescan);
assistBtn.addEventListener('click', () => {
  state.assist = state.mode === 'sizing' ? true : !state.assist;
  resetFrame();
});
zoomBar.addEventListener('click', (e) => {
  const z = Number(e.target.dataset.zoom);
  if (z) setZoom(z);
});
$('#startBtn').addEventListener('click', startCamera);
$('#diagBtn').addEventListener('click', () => { diagEl.hidden = !diagEl.hidden; });

// Kamera anhalten, wenn die App in den Hintergrund geht, und danach neu starten
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else { resetFrame(); startCamera(); }
});

/* ================= Start ================= */
setMode('live');
startCamera();
startWorker();
startAesthetic();
requestAnimationFrame(renderLoop);
