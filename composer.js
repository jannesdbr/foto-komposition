/* Komposition-Assistent
 * Sucht im Kamerabild 3:4-Ausschnitte, die ein schönes Foto ergeben könnten.
 *
 * Idee (läuft komplett auf dem Gerät):
 * 1. Bild auf ein kleines Raster (96×128) verkleinern.
 * 2. "Hingucker-Karte" (Saliency): Wo hebt sich etwas farblich/hell-dunkel
 *    von seiner Umgebung ab, wo gibt es Kanten/Struktur?
 * 3. Optional: KI-Objekterkennung (MediaPipe) findet Menschen, Tiere, Boote …
 *    und verstärkt diese Stellen stark.
 * 4. Viele mögliche 3:4-Rahmen durchprobieren und bewerten:
 *    + viel Interessantes im Rahmen
 *    + Schwerpunkt des Motivs auf einem Drittel-Punkt (Drittelregel)
 *    − Motiv wird vom Rahmenrand angeschnitten
 *    + erkannte Person/Objekt passt ganz und in guter Größe in den Rahmen
 * 5. Gewählten Spot per Bildvergleich (Template-Matching) verfolgen,
 *    während die Kamera geschwenkt wird.
 *
 * Alle Koordinaten nach außen: Anteile (0..1) der 3:4-Vorschau, {x, y, s}.
 */
'use strict';

const Composer = (() => {
  const W = 96, H = 128, N = W * H;

  const cvs = document.createElement('canvas');
  cvs.width = W; cvs.height = H;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });

  // Größeres Bild für die KI-Erkennung
  const detCvs = document.createElement('canvas');
  detCvs.width = 240; detCvs.height = 320;
  const detCtx = detCvs.getContext('2d');

  const L = new Float32Array(N), A = new Float32Array(N), B = new Float32Array(N);
  const Lc = new Float32Array(N), Ac = new Float32Array(N), Bc = new Float32Array(N);
  const Ls = new Float32Array(N), As = new Float32Array(N), Bs = new Float32Array(N);
  const S = new Float32Array(N), tmp = new Float32Array(N);
  const I = new Float64Array((W + 1) * (H + 1));   // Integralbilder für schnelle Summen
  const IX = new Float64Array((W + 1) * (H + 1));
  const IY = new Float64Array((W + 1) * (H + 1));
  let globalMean = 0;

  let detector = null;
  let subjects = [];                 // erkannte Objekte {x, y, w, h, weight, label, t} (Anteile)
  let lastDetect = 0;
  let tileIndex = 0;

  // Erkennung läuft reihum auf dem ganzen Bild und auf 4 überlappenden Vierteln
  // (Ausschnitte 60 %) – so werden auch kleine, weit entfernte Personen gefunden.
  const TILES = [
    { x: 0, y: 0, s: 1 },
    { x: 0, y: 0, s: 0.6 }, { x: 0.4, y: 0, s: 0.6 },
    { x: 0, y: 0.4, s: 0.6 }, { x: 0.4, y: 0.4, s: 0.6 },
  ];
  const SUBJECT_TTL = 2500;          // ms, danach gilt ein Treffer als veraltet

  /* ---------- Hilfsfunktionen ---------- */

  /** Box-Weichzeichner mit Radius r (getrennt nach Zeilen/Spalten, gleitende Summe). */
  function blur(src, dst, r) {
    for (let y = 0; y < H; y++) {
      let acc = 0;
      for (let x = -r; x <= r; x++) acc += src[y * W + Math.min(W - 1, Math.max(0, x))];
      for (let x = 0; x < W; x++) {
        tmp[y * W + x] = acc / (2 * r + 1);
        acc += src[y * W + Math.min(W - 1, x + r + 1)] - src[y * W + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
      for (let y = 0; y < H; y++) {
        dst[y * W + x] = acc / (2 * r + 1);
        acc += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
      }
    }
  }

  /** Summe eines Rechtecks [x, x+w) × [y, y+h) aus einem Integralbild. */
  const rect = (T, x, y, w, h) => {
    const a = y * (W + 1) + x, b = (y + h) * (W + 1) + x;
    return T[b + w] - T[b] - T[a + w] + T[a];
  };

  /* ---------- 1–3: Bild einlesen & Hingucker-Karte ---------- */

  /**
   * Neues Kamerabild analysieren.
   * @param video  Video-Element
   * @param base   3:4-Ausschnitt in Video-Pixeln {x, y, w, h} (= sichtbare Vorschau)
   * @param mirror Selfie-Kamera → Bild spiegeln, damit Koordinaten zur Vorschau passen
   */
  function update(video, base, mirror) {
    ctx.save();
    if (mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
    ctx.drawImage(video, base.x, base.y, base.w, base.h, 0, 0, W, H);
    ctx.restore();
    const px = ctx.getImageData(0, 0, W, H).data;

    // Gegenfarben-Raum: Helligkeit, Rot-Grün, Gelb-Blau
    for (let i = 0; i < N; i++) {
      const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
      L[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      A[i] = r - g;
      B[i] = (r + g) / 2 - b;
    }
    blur(L, Lc, 1); blur(A, Ac, 1); blur(B, Bc, 1);      // "Zentrum"
    blur(L, Ls, 12); blur(A, As, 12); blur(B, Bs, 12);   // "Umgebung"

    // Kontrast zur Umgebung + Kanten
    let sum = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const dL = Lc[i] - Ls[i], dA = Ac[i] - As[i], dB = Bc[i] - Bs[i];
        let s = Math.sqrt(0.5 * dL * dL + dA * dA + dB * dB);
        if (x > 0 && x < W - 1 && y > 0 && y < H - 1) {
          const gx = Lc[i + 1] - Lc[i - 1], gy = Lc[i + W] - Lc[i - W];
          s += 0.5 * Math.hypot(gx, gy);
        }
        if (Lc[i] > 240) s *= 0.25;          // Sonne/Überstrahlung ist kein Motiv
        S[i] = s;
        sum += s;
      }
    }
    // Durchschnittliches Rauschen abziehen → ruhiger Hintergrund wird 0
    const mean = sum / N;
    let max = 1e-6;
    for (let i = 0; i < N; i++) { S[i] = Math.max(0, S[i] - mean); if (S[i] > max) max = S[i]; }
    for (let i = 0; i < N; i++) S[i] /= max;
    blur(S, S, 1);

    // KI-Treffer verstärken (Menschen etc. sind fast immer das Motiv)
    detect(video, base, mirror);
    for (const o of subjects) {
      const x0 = Math.floor(o.x * W), y0 = Math.floor(o.y * H);
      const x1 = Math.ceil((o.x + o.w) * W), y1 = Math.ceil((o.y + o.h) * H);
      for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
        for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) S[y * W + x] += 1.5 * o.weight;
    }

    // Integralbilder
    sum = 0;
    for (let y = 0; y < H; y++) {
      let row = 0, rowX = 0, rowY = 0;
      for (let x = 0; x < W; x++) {
        const v = S[y * W + x];
        row += v; rowX += v * x; rowY += v * y;
        const j = (y + 1) * (W + 1) + x + 1;
        I[j] = I[j - W - 1] + row;
        IX[j] = IX[j - W - 1] + rowX;
        IY[j] = IY[j - W - 1] + rowY;
      }
      sum += row;
    }
    globalMean = sum / N;
  }

  /* ---------- KI-Objekterkennung (optional) ---------- */

  // Wie wichtig ist welche Objektart als Motiv?
  const WEIGHTS = { person: 1, dog: 0.9, cat: 0.9, bird: 0.9, horse: 0.9, sheep: 0.8, cow: 0.8,
    boat: 0.7, bicycle: 0.6, motorcycle: 0.6, car: 0.5, surfboard: 0.6, kite: 0.6, umbrella: 0.4 };

  async function initDetector() {
    const V = '1.5.0';
    const mp = await import(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${V}/vision_bundle.mjs`);
    const fileset = await mp.FilesetResolver.forVisionTasks(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${V}/wasm`);
    const options = (delegate) => ({
      baseOptions: {
        modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite',
        delegate,
      },
      runningMode: 'IMAGE',
      scoreThreshold: 0.35,
      maxResults: 6,
    });
    try {
      detector = await mp.ObjectDetector.createFromOptions(fileset, options('GPU'));
    } catch (e) {
      detector = await mp.ObjectDetector.createFromOptions(fileset, options('CPU'));
    }
  }

  function detect(video, base, mirror) {
    const now = performance.now();
    subjects = subjects.filter((o) => now - o.t < SUBJECT_TTL);
    if (!detector || now - lastDetect < 350) return;
    lastDetect = now;

    const tile = TILES[tileIndex];
    tileIndex = (tileIndex + 1) % TILES.length;
    // Kachel in Vorschau-Anteilen → Video-Pixel (bei Spiegelung x umdrehen)
    const tx = mirror ? 1 - tile.x - tile.s : tile.x;
    detCtx.save();
    if (mirror) { detCtx.translate(240, 0); detCtx.scale(-1, 1); }
    detCtx.drawImage(video, base.x + tx * base.w, base.y + tile.y * base.h, tile.s * base.w, tile.s * base.h, 0, 0, 240, 320);
    detCtx.restore();

    let found;
    try {
      found = detector.detect(detCvs).detections;
    } catch (e) {
      console.warn('Erkennung fehlgeschlagen', e);
      return;
    }
    // Alte Treffer dieser Kachel ersetzen
    subjects = subjects.filter((o) => o.tile !== tile);
    for (const d of found) {
      const c = d.categories[0];
      const b = d.boundingBox;
      const o = {
        x: tile.x + (b.originX / 240) * tile.s,
        y: tile.y + (b.originY / 320) * tile.s,
        w: (b.width / 240) * tile.s,
        h: (b.height / 320) * tile.s,
        weight: (WEIGHTS[c.categoryName] || 0.3) * c.score,
        label: c.categoryName,
        tile,
        t: now,
      };
      if (o.w > 0.9 || o.h > 0.9) continue;          // bildfüllende Treffer helfen nicht
      // Doppelte Treffer (ganzes Bild + Kachel) zusammenfassen
      const dup = subjects.find((p) => p.label === o.label && Math.abs(p.x - o.x) < 0.04 && Math.abs(p.y - o.y) < 0.04);
      if (dup) Object.assign(dup, { ...o, weight: Math.max(dup.weight, o.weight) });
      else subjects.push(o);
    }
  }

  /* ---------- 4: Rahmen bewerten ---------- */

  const THIRDS = [[1 / 3, 1 / 3], [2 / 3, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 2 / 3]];

  /** Bewertet einen Rahmen im Raster (x, y, Breite cw; Höhe = cw·4/3). Höher = besser. */
  function score(x, y, cw, ch) {
    const area = cw * ch;
    const sum = rect(I, x, y, cw, ch);
    if (sum < 1e-3) return -Infinity;
    const mean = sum / area;

    // a) Dichte: Wie viel interessanter als der Bilddurchschnitt?
    const density = Math.log((mean + 1e-3) / (globalMean + 1e-3));

    // b) Drittelregel: Schwerpunkt des Motivs nahe einem Drittel-Punkt?
    const u = (rect(IX, x, y, cw, ch) / sum - x) / cw;
    const v = (rect(IY, x, y, cw, ch) / sum - y) / ch;
    let d = Infinity;
    for (const [px, py] of THIRDS) d = Math.min(d, Math.hypot(u - px, v - py));
    const thirds = Math.exp(-(d * d) / (2 * 0.09 * 0.09));

    // c) Anschnitt: Wie viel Motiv liegt genau auf dem Rand?
    const b = Math.max(1, Math.round(cw * 0.07));
    const inner = rect(I, x + b, y + b, cw - 2 * b, ch - 2 * b);
    const ringMean = (sum - inner) / (area - (cw - 2 * b) * (ch - 2 * b));
    const border = ringMean / (mean + 1e-3);

    // d) Erkannte Objekte: ganz drin und gut gefüllt?
    let fit = 0;
    const fx = x / W, fy = y / H, fs = cw / W;
    for (const o of subjects) {
      const ix = Math.max(0, Math.min(fx + fs, o.x + o.w) - Math.max(fx, o.x));
      const iy = Math.max(0, Math.min(fy + fs, o.y + o.h) - Math.max(fy, o.y));
      const inside = (ix * iy) / (o.w * o.h);
      const fill = (o.w * o.h) / (fs * fs);
      if (inside > 0.92) {
        // ganz drin: gute Größe + Person auf einem Drittel-Punkt?
        const su = (o.x + o.w / 2 - fx) / fs, sv = (o.y + o.h / 2 - fy) / fs;
        let sd = Infinity;
        for (const [px, py] of THIRDS) sd = Math.min(sd, Math.hypot(su - px, sv - py));
        fit += o.weight * ((fill > 0.02 && fill < 0.4 ? 1 : 0.3) + Math.exp(-(sd * sd) / (2 * 0.12 * 0.12)));
      }
      else if (inside > 0.1) fit -= o.weight;        // Person angeschnitten = schlecht
    }

    // e) Leichte Vorliebe für "Spot"-Größe (ca. 3× Zoom)
    const size = -Math.abs(fs - 0.33) * 1.2;

    return 1.2 * density + 1.0 * thirds - 1.3 * border + 2.5 * fit + size;
  }

  const iou = (a, b) => {
    const ix = Math.max(0, Math.min(a.x + a.s, b.x + b.s) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.s, b.y + b.s) - Math.max(a.y, b.y));
    const inter = ix * iy;
    return inter / (a.s * a.s + b.s * b.s - inter);
  };

  /** Liefert bis zu 5 gute, sich nicht überlappende Spots, bester zuerst. */
  function findSpots() {
    const all = [];
    for (const s of [0.2, 0.26, 0.33, 0.42, 0.55]) {
      const cw = Math.round(s * W), ch = Math.round(s * H);
      const step = Math.max(2, Math.round(cw / 8));
      for (let y = 0; y + ch <= H; y += step)
        for (let x = 0; x + cw <= W; x += step) {
          const sc = score(x, y, cw, ch);
          if (sc > -Infinity) all.push({ x: x / W, y: y / H, s: cw / W, score: sc });
        }
    }
    all.sort((a, b) => b.score - a.score);
    const picked = [];
    for (const c of all) {
      if (picked.every((p) => iou(p, c) < 0.2)) picked.push(c);
      if (picked.length === 5) break;
    }
    return picked;
  }

  /* ---------- 5: Spot verfolgen ---------- */

  // Verglichen wird mit einem Referenzbild (nicht nur mit dem vorigen Bild),
  // damit sich auch langsame Schwenks unter einem Rasterpunkt aufsummieren.
  const refL = new Float32Array(N);
  let ref = null;                    // { spot, sx, sy } Spot im Referenzbild + letzte Verschiebung
  let lastOut = null;

  const SHIFT_MARGIN = 22;           // größte messbare Verschiebung je Referenzbild

  /** Mittlerer Helligkeitsunterschied bei Verschiebung (dx, dy). */
  function shiftCost(dx, dy) {
    const k = 3, m = SHIFT_MARGIN;
    let cost = 0, n = 0;
    for (let y = m; y < H - m; y += k)
      for (let x = m; x < W - m; x += k) {
        cost += Math.abs(Lc[(y + dy) * W + x + dx] - refL[y * W + x]);
        n++;
      }
    return cost / n;
  }

  /** Verschiebung (in Rasterpunkten, mit Nachkommastellen) zum Referenzbild suchen. */
  function shiftFromRef(cx, cy) {
    const R = 6, lim = SHIFT_MARGIN - 2;
    cx = Math.round(cx); cy = Math.round(cy);
    let best = Infinity, bx = cx, by = cy;
    for (let dy = cy - R; dy <= cy + R; dy++)
      for (let dx = cx - R; dx <= cx + R; dx++) {
        if (Math.abs(dx) > lim || Math.abs(dy) > lim) continue;
        const c = shiftCost(dx, dy);
        if (c < best) { best = c; bx = dx; by = dy; }
      }
    // Feinmessung: Parabel durch die Nachbarwerte → Bruchteile eines Rasterpunkts
    const sub = (a, c) => { const d = a - 2 * best + c; return d > 1e-6 ? (a - c) / (2 * d) : 0; };
    const fx = sub(shiftCost(bx - 1, by), shiftCost(bx + 1, by));
    const fy = sub(shiftCost(bx, by - 1), shiftCost(bx, by + 1));
    return { dx: bx + Math.max(-0.5, Math.min(0.5, fx)), dy: by + Math.max(-0.5, Math.min(0.5, fy)), cost: best };
  }

  /**
   * Spot mit der Kamerabewegung mitschieben.
   * @returns verschobener Spot oder null, wenn er verloren ging
   */
  function track(spot) {
    if (spot !== lastOut || !ref) {                  // neuer Spot → Referenz setzen
      refL.set(Lc);
      ref = { spot, sx: 0, sy: 0 };
    }
    const m = shiftFromRef(ref.sx, ref.sy);
    if (m.cost > 30) { lastOut = null; return null; } // Bild hat sich zu stark verändert
    const next = { ...ref.spot, x: ref.spot.x + m.dx / W, y: ref.spot.y + m.dy / H };
    ref.sx = m.dx; ref.sy = m.dy;
    // Weit verschoben → neues Referenzbild
    if (Math.abs(m.dx) > 10 || Math.abs(m.dy) > 10) { refL.set(Lc); ref = { spot: next, sx: 0, sy: 0 }; }
    // Spot ganz aus dem Bild gewandert → neu suchen
    if (next.x + next.s < 0 || next.x > 1 || next.y + next.s < 0 || next.y > 1) { lastOut = null; return null; }
    lastOut = next;
    return next;
  }

  /** Aktuelle Bewertung eines (verfolgten) Spots. */
  function rescore(spot) {
    const cw = Math.round(spot.s * W), ch = Math.round(spot.s * H);
    const x = Math.min(W - cw, Math.max(0, Math.round(spot.x * W)));
    const y = Math.min(H - ch, Math.max(0, Math.round(spot.y * H)));
    return score(x, y, cw, ch);
  }

  return { update, findSpots, track, rescore, initDetector, get subjects() { return subjects; } };
})();
