/* Ästhetik-Bewertung mit NIMA (Neural Image Assessment, Google Research)
 * Modell: MobileNet, trainiert auf dem AVA-Datensatz (~250.000 Fotos mit
 * Bewertungen von Fotografen). Gewichte: idealo/image-quality-assessment
 * (Apache-2.0), umgewandelt in model/nima.bin (float16, BatchNorm eingerechnet).
 *
 * score(bilder) → durchschnittliche Ästhetik-Note 1..10 je Bild.
 * Läuft mit TensorFlow.js auf der Grafikkarte (WebGL).
 */
'use strict';

const Aesthetic = (() => {
  const TFJS = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
  const SIZE = 224;
  let net = null;                       // [{name, kind, stride, k, b}]
  let loading = null;
  let backend = '';

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('TensorFlow.js konnte nicht geladen werden'));
      document.head.appendChild(s);
    });
  }

  /** float16 → float32 (Float16Array gibt es noch nicht überall). */
  function f16ToF32(u16) {
    const out = new Float32Array(u16.length);
    for (let i = 0; i < u16.length; i++) {
      const h = u16[i];
      const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
      out[i] = e === 0 ? s * Math.pow(2, -14) * (m / 1024)
        : e === 31 ? (m ? NaN : s * Infinity)
          : s * Math.pow(2, e - 15) * (1 + m / 1024);
    }
    return out;
  }

  async function load() {
    if (net) return;
    if (loading) return loading;
    loading = (async () => {
      if (!window.tf) await loadScript(TFJS);
      try { await tf.setBackend('webgl'); } catch (_) { await tf.setBackend('cpu'); }
      await tf.ready();
      backend = tf.getBackend();
      const [manifest, buf] = await Promise.all([
        fetch('model/nima.json?v=4').then((r) => r.json()),
        fetch('model/nima.bin?v=4').then((r) => { if (!r.ok) throw new Error('Modell fehlt'); return r.arrayBuffer(); }),
      ]);
      const layers = {};
      for (const m of manifest) {
        const data = f16ToF32(new Uint16Array(buf, m.offset, m.length));
        const L = layers[m.name] || (layers[m.name] = { name: m.name, kind: m.kind, stride: m.stride });
        L[m.part] = tf.tensor(data, m.shape);
      }
      net = Object.values(layers);
      // Einmal "aufwärmen", damit die erste echte Bewertung schnell ist
      tf.tidy(() => forward(tf.zeros([1, SIZE, SIZE, 3])).dataSync());
    })();
    try { await loading; } catch (err) { loading = null; throw err; }
  }

  const relu6 = (x) => tf.clipByValue(x, 0, 6);
  const padBR = (x) => tf.pad(x, [[0, 0], [0, 1], [0, 1], [0, 0]]);   // wie Keras-MobileNet

  /** MobileNet + NIMA-Kopf: x [n,224,224,3] (Werte −1..1) → mittlere Note [n]. */
  function forward(x) {
    for (const L of net) {
      if (L.kind === 'conv' && L.stride === 2) x = relu6(tf.conv2d(padBR(x), L.k, 2, 'valid').add(L.b));
      else if (L.kind === 'conv') x = relu6(tf.conv2d(x, L.k, 1, 'valid').add(L.b));
      else if (L.kind === 'dw' && L.stride === 2) x = relu6(tf.depthwiseConv2d(padBR(x), L.k, 2, 'valid').add(L.b));
      else if (L.kind === 'dw') x = relu6(tf.depthwiseConv2d(x, L.k, 1, 'same').add(L.b));
      else if (L.kind === 'dense') {
        const p = tf.softmax(tf.matMul(tf.mean(x, [1, 2]), L.k).add(L.b));
        return tf.sum(p.mul(tf.range(1, 11)), 1);
      }
    }
    throw new Error('Modell unvollständig');
  }

  /**
   * Bewertet Bilder (Canvas/ImageData, beliebige Größe → 224×224).
   * @returns Promise<number[]> Noten 1..10
   */
  async function score(images) {
    await load();
    const out = [];
    for (let i = 0; i < images.length; i += 8) {           // in kleinen Paketen
      const batch = images.slice(i, i + 8);
      const t = tf.tidy(() => {
        const x = tf.stack(batch.map((im) => {
          let px = tf.browser.fromPixels(im);
          if (px.shape[0] !== SIZE || px.shape[1] !== SIZE) px = tf.image.resizeBilinear(px, [SIZE, SIZE]);
          return px.toFloat().div(127.5).sub(1);
        }));
        return forward(x);
      });
      out.push(...(await t.data()));
      t.dispose();
      await new Promise((r) => setTimeout(r, 0));          // Oberfläche zwischendurch atmen lassen
    }
    return out;
  }

  return { load, score, get ready() { return !!net; }, get backend() { return backend; } };
})();
