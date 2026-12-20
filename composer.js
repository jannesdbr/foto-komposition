/* Komposition-Assistent – Bildanalyse
 *
 * Aufgaben:
 *  1. Kamerabild klein einlesen (96×128 Raster, = 3:4-Vorschau).
 *  2. Kamerabewegung messen (Tracker): Wie weit hat sich das Bild seit dem letzten
 *     Mal verschoben? Daraus entsteht eine "Kamera-Position" P. Spots werden in
 *     Szenen-Koordinaten (= Bildposition + P) gespeichert und bleiben so an
 *     ihrer Stelle in der Welt kleben, auch wenn das Handy geschwenkt wird.
 *  3. Hingucker-Karte (Saliency) über mehrere ruhige Bilder mitteln.
 *  4. Viele 3:4-Rahmen nach Fotoregeln bewerten (Inhalt, Drittelregel, Anschnitt,
 *     erkannte Personen/Objekte). Die besten gehen an die Ästhetik-KI (app.js).
 *
 * Einheiten: Rasterpunkte (0..W bzw. 0..H). Umrechnung in Vorschau-Anteile
 * macht app.js (x / W, y / H).
 */
'use strict';

const Composer = (() => {
  const W = 96, H = 128, N = W * H;
  const W2 = W / 2, H2 = H / 2;                    // halbe Auflösung für die Grobsuche

  const cvs = document.createElement('canvas');
  cvs.width = W; cvs.height = H;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });

  const L = new Float32Array(N), A = new Float32Array(N), B = new Float32Array(N);
  const Lc = new Float32Array(N), Ac = new Float32Array(N), Bc = new Float32Array(N);
  const Ls = new Float32Array(N), As = new Float32Array(N), Bs = new Float32Array(N);
  const tmp = new Float32Array(N);
  const S = new Float32Array(N);                    // Hingucker-Karte dieses Bildes
  const Savg = new Float32Array(N);                 // gemittelte Karte (beim Scannen)
  let avgCount = 0;

  // Tracker: aktuelles/voriges/Referenz-Bild (Helligkeit, mittelwertfrei)
  let cur = new Float32Array(N), prev = new Float32Array(N);
  const ref = new Float32Array(N);
  const cur2 = new Float32Array(W2 * H2), prev2 = new Float32Array(W2 * H2);
  let hasPrev = false;
  let refOffset = { x: 0, y: 0 };                   // Verschiebung Referenz → aktuelles Bild
  let refP = { x: 0, y: 0 };                        // Kamera-Position, als die Referenz entstand
  const P = { x: 0, y: 0 };                         // aktuelle Kamera-Position

  /* ---------- Hilfsfunktionen ---------- */

  /** Box-Weichzeichner (Radius r), getrennt nach Zeilen/Spalten. */
  function blur(src, dst, r) {
    const d = 2 * r + 1;
    for (let y = 0; y < H; y++) {
      const o = y * W;
      let acc = 0;
      for (let x = -r; x <= r; x++) acc += src[o + Math.min(W - 1, Math.max(0, x))];
      for (let x = 0; x < W; x++) {
        tmp[o + x] = acc / d;
        acc += src[o + Math.min(W - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
      for (let y = 0; y < H; y++) {
        dst[y * W + x] = acc / d;
        acc += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
      }
    }
  }

  /* ---------- 1: Bild einlesen ---------- */

  /**
   * Neues Kamerabild einlesen und Kamerabewegung messen.
   * @param base   sichtbarer 3:4-Ausschnitt des Videos in Video-Pixeln
   * @param mirror Selfie-Kamera → spiegeln, damit Koordinaten zur Vorschau passen
   * @returns Bewegung seit dem letzten Bild {dx, dy, ok}
   */
  function grab(video, base, mirror) {
    ctx.save();
    if (mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
    ctx.drawImage(video, base.x, base.y, base.w, base.h, 0, 0, W, H);
    ctx.restore();
    const px = ctx.getImageData(0, 0, W, H).data;

    for (let i = 0; i < N; i++) {
      const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
      L[i] = 0.299 * r + 0.587 * g + 0.114 * b;     // Helligkeit
      A[i] = r - g;                                 // Rot ↔ Grün
      B[i] = (r + g) / 2 - b;                       // Gelb ↔ Blau
    }
    blur(L, Lc, 1);

    // Für den Tracker: Kantenbild (Stärke der Helligkeitsänderung), normiert.
    // Flächen wie Himmel oder Sand zählen so kaum, Kanten bestimmen die Bewegung;
    // die Normierung gleicht Belichtungsänderungen aus.
    [prev, cur] = [cur, prev];
    let m = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const gx = x > 0 && x < W - 1 ? Lc[i + 1] - Lc[i - 1] : 0;
        const gy = y > 0 && y < H - 1 ? Lc[i + W] - Lc[i - W] : 0;
        const g = Math.abs(gx) + Math.abs(gy);
        cur[i] = g;
        m += g;
      }
    m = m / N + 1;
    for (let i = 0; i < N; i++) cur[i] = (cur[i] / m) * 20;
    prev2.set(cur2);
    for (let y = 0; y < H2; y++)
      for (let x = 0; x < W2; x++) {
        const i = 2 * y * W + 2 * x;
        cur2[y * W2 + x] = (cur[i] + cur[i + 1] + cur[i + W] + cur[i + W + 1]) / 4;
      }

    let motion = { dx: 0, dy: 0, ok: true, cost: 0 };
    if (hasPrev) motion = measureMotion();
    else ref.set(cur);
    hasPrev = true;
    return motion;
  }

  /* ---------- 2: Kamerabewegung (Tracker) ---------- */

  /** Mittlerer Unterschied, wenn img gegenüber base um (dx, dy) verschoben ist. */
  function cost(img, base, w, h, dx, dy, step) {
    let sum = 0, n = 0;
    const x0 = Math.max(0, -dx) + 2, x1 = Math.min(w, w - dx) - 2;
    const y0 = Math.max(0, -dy) + 2, y1 = Math.min(h, h - dy) - 2;
    for (let y = y0; y < y1; y += step)
      for (let x = x0; x < x1; x += step) {
        sum += Math.abs(img[(y + dy) * w + x + dx] - base[y * w + x]);
        n++;
      }
    return n > 60 ? sum / n : Infinity;            // zu wenig Überlappung → unzuverlässig
  }

  /** Beste ganzzahlige Verschiebung im Bereich center ± R. */
  function search(img, base, w, h, cx, cy, R, step) {
    let best = Infinity, bx = cx, by = cy;
    for (let dy = cy - R; dy <= cy + R; dy++)
      for (let dx = cx - R; dx <= cx + R; dx++) {
        const c = cost(img, base, w, h, dx, dy, step);
        if (c < best) { best = c; bx = dx; by = dy; }
      }
    return { dx: bx, dy: by, cost: best };
  }

  /** Feinmessung: Parabel durch die Nachbarwerte → Bruchteile eines Rasterpunkts. */
  function subpixel(img, base, r) {
    const c0 = r.cost;
    const f = (a, b) => {
      const d = a - 2 * c0 + b;
      return d > 1e-6 && isFinite(d) ? Math.max(-0.5, Math.min(0.5, (a - b) / (2 * d))) : 0;
    };
    return {
      x: r.dx + f(cost(img, base, W, H, r.dx - 1, r.dy, 2), cost(img, base, W, H, r.dx + 1, r.dy, 2)),
      y: r.dy + f(cost(img, base, W, H, r.dx, r.dy - 1, 2), cost(img, base, W, H, r.dx, r.dy + 1, 2)),
    };
  }

  /*
   * Spur-Verlust (Wackler, Hand vor der Linse, sehr schneller Schwenk):
   * Die Kamera-Position P bleibt dann stehen und es wird NICHT neu gescannt.
   * Stattdessen wird das aktuelle Bild in gespeicherten Schlüsselbildern der
   * Szene gesucht ("Wiederfinden"). Klappt das, stimmt P wieder und der
   * Rahmen erscheint an derselben Stelle in der Szene.
   */
  const keys = [];                                  // Schlüsselbilder {img, img2, P}
  const MAX_KEYS = 8;
  let lostFrames = 0;
  let okCost = 1;                                   // typische Kosten bei guter Spur
  let relocTurn = 0, relocLast = null;

  /** Aktuelles Bild als Schlüsselbild merken (force: auch wenn ein nahes existiert). */
  function addKey(force) {
    if (!force && keys.some((k) => Math.hypot(k.P.x - P.x, k.P.y - P.y) < 16)) return;
    if (keys.length >= MAX_KEYS) keys.splice(1, 1);  // das erste (Scan-Bild) bleibt immer
    keys.push({ img: Float32Array.from(cur), img2: Float32Array.from(cur2), P: { x: P.x, y: P.y } });
  }

  /** Neue Referenz = aktuelles Bild. */
  function rebase() {
    ref.set(cur);
    refP = { x: P.x, y: P.y };
    refOffset = { x: 0, y: 0 };
  }

  /**
   * 1. Grob: halbe Auflösung gegen das vorige Bild, ±14 (= ±28 Rasterpunkte)
   *    → auch schnelle Schwenks werden erfasst.
   * 2. Fein: volle Auflösung gegen das Referenzbild (damit sich langsame
   *    Bewegungen nicht wegrunden), plus Subpixel.
   */
  function measureMotion() {
    // Gemessen: ruhig ≈ 0,2–0,7 · Schwenk ≤ 4 · Sprung/Szenenwechsel ≥ 7.
    // Bei verrauschten Bildern (wenig Licht) liegt alles höher → Grenze passt sich an.
    const limit = Math.max(6.5, 4 * okCost);
    if (lostFrames > 0) return recover(limit);

    const coarse = search(cur2, prev2, W2, H2, 0, 0, 14, 2);
    const gx = Math.round(refOffset.x + coarse.dx * 2), gy = Math.round(refOffset.y + coarse.dy * 2);
    let fine = search(cur, ref, W, H, gx, gy, 4, 2);
    // Bester Wert am Rand des Suchfensters → dort noch einmal nachsehen
    for (let k = 0; k < 2 && (Math.abs(fine.dx - gx) === 4 || Math.abs(fine.dy - gy) === 4); k++) {
      const again = search(cur, ref, W, H, fine.dx, fine.dy, 4, 2);
      if (again.cost >= fine.cost) break;
      fine = again;
    }
    if (!(fine.cost < limit)) {
      lostFrames = 1;                               // P bleibt stehen, Referenz bleibt erhalten
      relocLast = null;
      return { dx: 0, dy: 0, ok: false, cost: fine.cost };
    }
    okCost += (Math.min(fine.cost, 3) - okCost) * 0.05;
    return accept(ref, refP, subpixel(cur, ref, fine), fine.cost);
  }

  /** Gemessene Verschiebung sp gegenüber base (aufgenommen bei Position baseP) übernehmen. */
  function accept(base, baseP, sp, c) {
    const before = { x: P.x, y: P.y };
    // Bildinhalt wandert um +d → Kamera hat sich um −d bewegt
    P.x = baseP.x - sp.x;
    P.y = baseP.y - sp.y;
    if (base === ref) refOffset = sp;
    if (base !== ref || Math.abs(sp.x) > 10 || Math.abs(sp.y) > 10) rebase();  // bessere Überlappung
    if (keys.length) addKey(false);
    return { dx: P.x - before.x, dy: P.y - before.y, ok: true, cost: c };
  }

  /**
   * Spur wiederfinden: Bild über einen großen Bereich (±60 %) in der letzten
   * Referenz bzw. einem Schlüsselbild suchen. Erst wenn zwei Bilder hintereinander
   * dieselbe Position ergeben, gilt die Spur als wiedergefunden (keine Fehltreffer).
   */
  function recover(limit) {
    lostFrames++;
    const cands = [{ img: ref, img2: null, P: refP, off: refOffset }, ...keys];
    const k = cands[relocTurn++ % cands.length];
    let img2 = k.img2;
    if (!img2) {                                    // Referenz auf halbe Auflösung bringen
      img2 = new Float32Array(W2 * H2);
      for (let y = 0; y < H2; y++)
        for (let x = 0; x < W2; x++) {
          const i = 2 * y * W + 2 * x;
          img2[y * W2 + x] = (k.img[i] + k.img[i + 1] + k.img[i + W] + k.img[i + W + 1]) / 4;
        }
    }
    const coarse = search(cur2, img2, W2, H2, 0, 0, 28, 2);
    let res = { dx: 0, dy: 0, ok: false, cost: coarse.cost };
    // Grob (halbe Auflösung) liegt auch der richtige Treffer oft bei 6–8, weil die
    // Verschiebung dort halbe Pixel hat → nur Offensichtliches aussortieren (Hand vor
    // der Linse ≈ 15), entscheiden muss die Feinsuche in voller Auflösung.
    if (coarse.cost < 1.6 * limit) {
      const fine = search(cur, k.img, W, H, coarse.dx * 2, coarse.dy * 2, 2, 2);
      if (fine.cost < Math.min(limit, 4.5)) {
        const sp = subpixel(cur, k.img, fine);
        const p = { x: k.P.x - sp.x, y: k.P.y - sp.y };
        if (relocLast && Math.hypot(p.x - relocLast.x, p.y - relocLast.y) < 2.5) {
          lostFrames = 0;
          relocLast = null;
          return { ...accept(k.img, k.P, sp, fine.cost), recovered: true };
        }
        relocLast = p;
        res.cost = fine.cost;
      }
    }
    return res;
  }

  /* ---------- 3: Hingucker-Karte ---------- */

  /** Hingucker-Karte des aktuellen Bildes berechnen und in den Mittelwert aufnehmen. */
  function accumulate() {
    blur(A, Ac, 1); blur(B, Bc, 1);
    blur(L, Ls, 12); blur(A, As, 12); blur(B, Bs, 12);

    let sum = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const dL = Lc[i] - Ls[i], dA = Ac[i] - As[i], dB = Bc[i] - Bs[i];
        // Farbkontrast zur Umgebung zählt mehr als reine Helligkeit
        let s = Math.sqrt(0.4 * dL * dL + 1.2 * dA * dA + 1.2 * dB * dB);
        if (x > 0 && x < W - 1 && y > 0 && y < H - 1)
          s += 0.35 * Math.hypot(Lc[i + 1] - Lc[i - 1], Lc[i + W] - Lc[i - W]);
        if (Lc[i] > 235) s *= 0.2;                 // Sonne / ausgefressene Stellen
        S[i] = s;
        sum += s;
      }
    // Durchschnitt abziehen → ruhiger Hintergrund (Himmel, Sand) wird 0
    const mean = sum / N;
    let max = 1e-6;
    for (let i = 0; i < N; i++) { S[i] = Math.max(0, S[i] - 1.1 * mean); if (S[i] > max) max = S[i]; }
    for (let i = 0; i < N; i++) S[i] /= max;

    avgCount++;
    const a = 1 / Math.min(avgCount, 6);
    for (let i = 0; i < N; i++) Savg[i] += (S[i] - Savg[i]) * a;
  }

  function resetAverage() {
    avgCount = 0;
    Savg.fill(0);
  }

  /* ---------- 4: Motive finden & Rahmen bauen ---------- */
  /*
   * Vorgehen wie bei Bildzuschnitt-Verfahren aus der Forschung:
   *  a) Motive sammeln: KI-Treffer (Personen, Tiere …), Personengruppen und
   *     auffällige Flecken der Hingucker-Karte.
   *  b) Für jedes Motiv gezielt Rahmen nach Fotoregeln erzeugen
   *     (Drittelregel, Kopf auf der oberen Drittel-Linie, sinnvolle Größe).
   *  c) Jeden Rahmen bewerten (Platzierung, nichts anschneiden, ruhige Ränder,
   *     Größe) und die besten, sich nicht überlappenden auswählen.
   */

  const I = new Float64Array((W + 1) * (H + 1));   // Integralbild der Karte
  const M = new Float32Array(N);                    // Karte inkl. Motiv-Verstärkung
  const rect = (x, y, w, h) => {
    const a = y * (W + 1) + x, b = (y + h) * (W + 1) + x;
    return I[b + w] - I[b] - I[a + w] + I[a];
  };
  const THIRDS = [[1 / 3, 1 / 3], [2 / 3, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 2 / 3]];
  const gauss = (d, sigma) => Math.exp(-(d * d) / (2 * sigma * sigma));
  const isPerson = (o) => o.label === 'person' || o.label === 'group';

  /** Anteil der Fläche von Box o, der im Rahmen c liegt. */
  function insideFrac(o, c) {
    const ix = Math.max(0, Math.min(c.x + c.w, o.x + o.w) - Math.max(c.x, o.x));
    const iy = Math.max(0, Math.min(c.y + c.h, o.y + o.h) - Math.max(c.y, o.y));
    return (ix * iy) / Math.max(1e-6, o.w * o.h);
  }

  /**
   * Auffällige Flecken der gemittelten Karte als Motive (für Szenen ohne KI-Treffer).
   * Mehrere Schwellen: große Flächen zerfallen bei höherer Schwelle in ihre "Kerne".
   */
  function saliencyBlobs() {
    const blobs = [];
    for (const thr of [0.3, 0.5, 0.7]) {
      for (const b of blobsAt(thr)) {
        // Fast deckungsgleich mit einem schon gefundenen Fleck → überspringen
        if (blobs.some((o) => insideFrac(b, o) > 0.8 && insideFrac(o, b) > 0.5)) continue;
        blobs.push(b);
      }
    }
    return blobs.sort((a, b) => b.mass - a.mass).slice(0, 6);
  }

  function blobsAt(thr) {
    const seen = new Uint8Array(N);
    const blobs = [];
    const stack = [];
    for (let start = 0; start < N; start++) {
      if (seen[start] || Savg[start] < thr) continue;
      let n = 0, sum = 0, lum = 0, chroma = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
      stack.push(start); seen[start] = 1;
      while (stack.length) {
        const i = stack.pop();
        const x = i % W, y = (i / W) | 0;
        n++; sum += Savg[i]; lum += Lc[i]; chroma += Math.hypot(A[i], B[i]);
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const j of [i - 1, i + 1, i - W, i + W]) {
          if (j < 0 || j >= N || seen[j] || Savg[j] < thr) continue;
          if ((j === i - 1 && x === 0) || (j === i + 1 && x === W - 1)) continue;
          seen[j] = 1; stack.push(j);
        }
      }
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      if (n < 8 || w > 0.6 * W || h > 0.6 * H) continue;   // zu klein oder zu groß (Streifen, Horizont)
      // Helle, farbige Flecken sind eher ein Motiv als dunkle Löcher/Schatten
      const look = Math.min(1, Math.max(0.3, (lum / n - 30) / 110)) * (0.75 + Math.min(0.25, chroma / n / 200));
      const mass = sum * look;
      blobs.push({ x: x0, y: y0, w, h, label: null, mass, weight: Math.min(0.8, 0.25 + mass / 120) });
    }
    return blobs;
  }

  /** Nahe beieinander stehende Personen zu einer Gruppe zusammenfassen. */
  function groups(people) {
    const out = [];
    const used = new Set();
    for (const a of people) {
      if (used.has(a)) continue;
      const members = [a];
      for (const b of people) {
        if (b === a || used.has(b)) continue;
        const gap = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
        const vOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (gap < 0.6 * Math.max(a.h, b.h) && vOverlap > 0.4 * Math.min(a.h, b.h)) members.push(b);
      }
      if (members.length < 2) continue;
      members.forEach((m) => used.add(m));
      const x = Math.min(...members.map((m) => m.x)), y = Math.min(...members.map((m) => m.y));
      const x1 = Math.max(...members.map((m) => m.x + m.w)), y1 = Math.max(...members.map((m) => m.y + m.h));
      const headH = Math.max(...members.map((m) => m.h));
      out.push({ x, y, w: x1 - x, h: y1 - y, label: 'group', members, headH,
        weight: Math.max(...members.map((m) => m.weight)) + 0.15 * (members.length - 1) });
    }
    return out;
  }

  /** Rahmen-Kandidaten für ein Motiv nach Fotoregeln erzeugen. */
  function candidatesFor(o, minSize) {
    const out = [];
    const add = (w, x, y, kind) => {
      // Kleine Motive bekommen den kleinsten erlaubten Rahmen (Platzierung bleibt)
      if (w < minSize * W) {
        const k = (minSize * W) / w;
        x -= (w * k - w) * ((cx - x) / w);
        y -= (w * k - w) * 4 / 3 * (((o.y + o.h / 2) - y) / (w * 4 / 3));
        w *= k;
      }
      // Zu große Rahmen bringen nichts (kaum Zoom) – bei Personen bis 90 %, sonst 70 %
      if (w / W > (isPerson(o) ? 0.9 : 0.7)) return;
      const h = w * 4 / 3;
      // Höchstens 25 % dürfen über den Bildrand ragen (man schwenkt ja dorthin)
      x = Math.min(W - 0.75 * w, Math.max(-0.25 * w, x));
      y = Math.min(H - 0.75 * h, Math.max(-0.25 * h, y));
      out.push({ x, y, w, h, main: o, kind });
    };
    const cx = o.x + o.w / 2;
    if (isPerson(o)) {
      const unitH = o.label === 'group' ? o.headH : o.h;          // Körpergröße einer Person
      const headY = o.y + 0.11 * unitH;
      // Ganzkörper (Person füllt ~55–70 % der Höhe)
      for (const fill of [0.7, 0.55]) {
        const h = o.h / fill, w = Math.max(h * 3 / 4, o.w / 0.85);
        for (const u of [1 / 3, 0.5, 2 / 3]) add(w, cx - u * w, o.y - (w * 4 / 3 - o.h) * 0.4, 'body');
      }
      // Halbkörper und Kopf-Schulter: Kopf auf der oberen Drittel-Linie
      if (o.label !== 'group') {
        for (const part of [0.75, 0.45]) {
          const h = unitH * part / (2 / 3) * 0.9, w = h * 3 / 4;
          for (const u of [1 / 3, 0.5, 2 / 3]) add(w, cx - u * w, headY - h / 3, part > 0.5 ? 'half' : 'portrait');
        }
      }
    } else {
      // Motiv füllt 45 % bzw. 62 % des Rahmens, Mitte auf Drittel-Punkten oder mittig
      const cy = o.y + o.h / 2;
      for (const fill of [0.45, 0.62]) {
        const w = Math.max(o.w, o.h * 3 / 4) / fill;
        for (const [u, v] of [...THIRDS, [0.5, 0.5]]) add(w, cx - u * w, cy - v * w * 4 / 3, 'object');
      }
    }
    return out;
  }

  /** Rahmen bewerten. Höher = besser; null = unbrauchbar. */
  function evaluate(c, all) {
    const o = c.main;
    // Sichtbarer Teil des Rahmens (für die Karte)
    const xi = Math.max(0, Math.round(c.x)), yi = Math.max(0, Math.round(c.y));
    const wi = Math.min(W, Math.round(c.x + c.w)) - xi, hi = Math.min(H, Math.round(c.y + c.h)) - yi;
    if (wi < 6 || hi < 6) return null;

    // 1) Hauptmotiv darf nicht angeschnitten werden
    //    (bei Halbkörper/Porträt muss nur der Kopfbereich ganz drin sein)
    const partial = c.kind === 'half' || c.kind === 'portrait';
    const headW = Math.min(o.w, 0.25 * o.h);
    const keep = partial ? { x: o.x + o.w / 2 - headW / 2, y: o.y, w: headW, h: o.h * 0.22 } : o;
    if (insideFrac(keep, c) < 0.95) return null;

    // 2) Platzierung nach Drittelregel
    const u = (o.x + o.w / 2 - c.x) / c.w;
    let placement;
    if (isPerson(o)) {
      const v = (o.y + 0.11 * (o.headH || o.h) - c.y) / c.h;    // Kopfhöhe
      const horiz = Math.max(gauss(Math.min(Math.abs(u - 1 / 3), Math.abs(u - 2 / 3)), 0.07), 0.85 * gauss(u - 0.5, 0.05));
      placement = horiz * (partial ? gauss(v - 1 / 3, 0.06) : gauss(Math.max(0, v - 0.4), 0.15));
    } else {
      const v = (o.y + o.h / 2 - c.y) / c.h;
      let dT = Infinity;
      for (const [px, py] of THIRDS) dT = Math.min(dT, Math.hypot(u - px, v - py));
      placement = Math.max(gauss(dT, 0.08), 0.8 * gauss(Math.hypot(u - 0.5, v - 0.5), 0.06));
    }

    // 3) Andere Motive: angeschnitten = schlecht, ganz drin = etwas Kontext
    let others = 0;
    for (const p of all) {
      if (p === o || (o.members && o.members.includes(p)) || (p.members && p.members.includes(o))) continue;
      const f = insideFrac(p, c);
      if (f > 0.9) others += 0.25 * p.weight;
      else if (f > 0.1) others -= (isPerson(p) ? 1.2 : 0.6) * p.weight;
    }

    // 4) Ruhige Ränder: viel Hingucker auf dem Rahmenrand = etwas angeschnitten
    const b = Math.max(1, Math.round(wi * 0.07));
    const sum = rect(xi, yi, wi, hi);
    const inner = rect(xi + b, yi + b, wi - 2 * b, hi - 2 * b);
    const ringArea = wi * hi - (wi - 2 * b) * (hi - 2 * b);
    const border = ((sum - inner) / ringArea) / (sum / (wi * hi) + 0.02);

    // 5) Größe: Motiv nicht winzig; Zoom zwischen ~1,5× und 3,5× bevorzugt
    const fill = (o.w * o.h) / (c.w * c.h);
    const fillScore = partial ? 0 : -Math.max(0, 0.06 - fill) * 10 - Math.max(0, fill - 0.6) * 3;
    const s = c.w / W;
    const size = -Math.max(0, 0.3 - s) * 2 - Math.max(0, s - 0.7) * 2;

    // 6) Inhalt: Ausschnitt deutlich interessanter als der Bilddurchschnitt?
    const density = Math.log((sum / (wi * hi) + 0.02) / (rect(0, 0, W, H) / N + 0.02));

    return 2 * o.weight + 1.6 * placement + others - 0.9 * Math.min(2, border) + fillScore + size
      + 0.5 * Math.max(-1, Math.min(1.5, density))
      + (o.label === 'group' ? 0.3 : 0);
  }

  /**
   * Szenen-Rahmen ohne bestimmtes Motiv (Landschaft, Architektur, Muster).
   * Die Regeln geben hier nur eine grobe Note – die Ästhetik-KI entscheidet.
   */
  function evaluateScene(c) {
    const xi = Math.round(c.x), yi = Math.round(c.y), wi = Math.round(c.w), hi = Math.min(H - yi, Math.round(c.h));
    const b = Math.max(1, Math.round(wi * 0.07));
    const sum = rect(xi, yi, wi, hi);
    const inner = rect(xi + b, yi + b, wi - 2 * b, hi - 2 * b);
    const ringArea = wi * hi - (wi - 2 * b) * (hi - 2 * b);
    const border = ((sum - inner) / ringArea) / (sum / (wi * hi) + 0.02);
    const density = Math.log((sum / (wi * hi) + 0.02) / (rect(0, 0, W, H) / N + 0.02));
    return 0.6 + 0.5 * Math.max(-1, Math.min(1.5, density)) - 0.9 * Math.min(2, border);
  }

  /**
   * Rahmen-Kandidaten im aktuellen Bild finden (bester zuerst).
   * Die endgültige Auswahl trifft app.js mit der Ästhetik-KI.
   * @param detections KI-Treffer in Rasterpunkten {x, y, w, h, weight, label}
   * @param minSize    kleinster Rahmen als Anteil der Bildbreite (begrenzt den Zoom)
   * @param maxN       höchstens so viele Kandidaten
   * @returns [{x, y, w, h, score, label, kind}] in Rasterpunkten
   */
  function findSpots(detections, minSize, maxN = 3) {
    const people = detections.filter((o) => o.label === 'person');
    const subjects = [...detections, ...groups(people), ...saliencyBlobs()
      .filter((b) => !detections.some((d) => insideFrac(b, d) > 0.5 || insideFrac(d, b) > 0.5))];

    // Karte + Motive → Integralbild (für "ruhige Ränder")
    M.set(Savg);
    for (const o of detections)
      for (let y = Math.max(0, Math.floor(o.y)); y < Math.min(H, Math.ceil(o.y + o.h)); y++)
        for (let x = Math.max(0, Math.floor(o.x)); x < Math.min(W, Math.ceil(o.x + o.w)); x++)
          M[y * W + x] += 0.8;
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += M[y * W + x];
        const j = (y + 1) * (W + 1) + x + 1;
        I[j] = I[j - W - 1] + row;
      }
    }

    const scored = [];
    for (const o of subjects)
      for (const c of candidatesFor(o, minSize)) {
        const sc = evaluate(c, subjects);
        if (sc !== null) scored.push({ ...c, score: sc });
      }
    scored.sort((a, b) => b.score - a.score);

    // Szenen-Rahmen (3×3 Positionen, 2 Größen) – höchstens 4 davon kommen weiter
    const scenes = [];
    for (const f of [Math.max(minSize, 0.5), 0.68]) {
      const w = f * W, h = w * 4 / 3;
      for (const v of [0, 0.5, 1])
        for (const u of [0, 0.5, 1]) {
          const c = { x: u * (W - w), y: v * (H - h), w, h, main: null, kind: 'scene' };
          scenes.push({ ...c, score: evaluateScene(c) });
        }
    }
    scenes.sort((a, b) => b.score - a.score);

    // Vielfalt: keine fast gleichen Rahmen doppelt
    const picked = [];
    const take = (list, n) => {
      let k = 0;
      for (const c of list) {
        if (k >= n || picked.length >= maxN) break;
        if (picked.some((p) => iou(p, c) > 0.6)) continue;
        if (list === scored && picked.length && c.score < picked[0].score - 3) break;   // deutlich schlechter → weg
        picked.push(c);
        k++;
      }
    };
    take(scored, maxN > 3 ? maxN - 4 : maxN);
    if (maxN > 3) take(scenes, 4);
    return picked.map((p) => ({ x: p.x, y: p.y, w: p.w, h: p.h, score: p.score, kind: p.kind,
      label: !p.main ? null : p.main.label === 'group' ? 'group' : p.main.label }));
  }

  function iou(a, b) {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return (ix * iy) / (a.w * a.h + b.w * b.h - ix * iy);
  }

  /* ---------- Bild für die KI ---------- */

  const detCvs = document.createElement('canvas');
  const detCtx = detCvs.getContext('2d', { willReadFrequently: true });

  /** Ausschnitt (Anteile der Vorschau) als 240×320-Bild für die KI-Erkennung. */
  function detectionImage(video, base, mirror, tile) {
    detCvs.width = 240; detCvs.height = 320;
    const tx = mirror ? 1 - tile.x - tile.s : tile.x;
    detCtx.save();
    if (mirror) { detCtx.translate(240, 0); detCtx.scale(-1, 1); }
    detCtx.drawImage(video, base.x + tx * base.w, base.y + tile.y * base.h, tile.s * base.w, tile.s * base.h, 0, 0, 240, 320);
    detCtx.restore();
    return detCtx.getImageData(0, 0, 240, 320);
  }

  function resetTracking() {
    hasPrev = false;
    keys.length = 0;
    lostFrames = 0;
    okCost = 1;
    relocLast = null;
    P.x = 0; P.y = 0;
    refP = { x: 0, y: 0 };
    refOffset = { x: 0, y: 0 };
  }

  return {
    W, H,
    grab, accumulate, resetAverage, findSpots, detectionImage, resetTracking,
    markKey: () => addKey(true),
    get lost() { return lostFrames > 0; },
    get P() { return { x: P.x, y: P.y }; },
    get avgCount() { return avgCount; },
  };
})();
