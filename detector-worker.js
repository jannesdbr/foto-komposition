/* KI-Objekterkennung im Hintergrund-Thread (Web Worker)
 * Läuft getrennt von der Oberfläche, damit die Kamera-Vorschau nie ruckelt.
 *
 * Nachrichten:
 *   → { type: 'init' }                          Modell laden
 *   ← { type: 'ready' } | { type: 'error', message }
 *   → { type: 'detect', id, image: ImageData }  Bild prüfen
 *   ← { type: 'result', id, detections: [{x, y, w, h, label, score}] }  (Anteile 0..1)
 */
'use strict';

const VERSION = '1.5.0';
const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite';

let detector = null;

async function init() {
  // Das CommonJS-Paket erwartet "module/exports" → kurz bereitstellen
  self.exports = {};
  self.module = { exports: self.exports };
  importScripts(`${CDN}/vision_bundle.cjs`);
  const mp = self.module.exports;

  const fileset = await mp.FilesetResolver.forVisionTasks(`${CDN}/wasm`);
  // CPU statt GPU: auf iPhones deutlich zuverlässiger, im Worker ohnehin ohne Ruckeln
  detector = await mp.ObjectDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL, delegate: 'CPU' },
    runningMode: 'IMAGE',
    scoreThreshold: 0.3,
    maxResults: 8,
  });
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') {
      await init();
      self.postMessage({ type: 'ready' });
    } else if (msg.type === 'detect' && detector) {
      const { width, height } = msg.image;
      const res = detector.detect(msg.image);
      const detections = res.detections.map((d) => ({
        x: d.boundingBox.originX / width,
        y: d.boundingBox.originY / height,
        w: d.boundingBox.width / width,
        h: d.boundingBox.height / height,
        label: d.categories[0].categoryName,
        score: d.categories[0].score,
      }));
      self.postMessage({ type: 'result', id: msg.id, detections });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String((err && err.message) || err) });
  }
};
