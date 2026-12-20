# Foto-Komposition

Mobile Web-App (PWA) als Kamera-Prototyp fürs iPhone: Drittel-Gitter und **Rahmen-Zoom** – du ziehst einen gelben 3:4-Rahmen auf, beim Loslassen rastet er ein und die Vorschau zeigt nur noch diesen Ausschnitt (1x / 2x / 4x / 8x).

Kein Framework, kein Build-Step: `index.html`, `style.css`, `app.js`, `manifest.json` (+ Icons).

## Bedienung

| Element | Funktion |
|---|---|
| Gitter-Symbol (oben links) | Drittel-Gitter an/aus |
| **Rahmen** | Rahmen aufziehen: im freien Bereich ziehen = neuer Rahmen, im Rahmen ziehen = verschieben, zwei Finger = Größe, Eck-Griff unten rechts = Größe. Loslassen = einrasten |
| 1x 2x 4x 8x | Zoomstufen im eingerasteten Rahmen (1x = Rahmen selbst) |
| Pfeil im Kreis (oben rechts) | Rahmen aufheben |
| Auslöser | Foto aufnehmen → Teilen-Menü (dort „Bild sichern“) |
| Vorschaubild (unten links) | Letztes Foto erneut teilen/sichern |
| Kamera-Symbol (unten rechts) | Rück- / Selfie-Kamera |

Hinweis: Der Zoom ist digital. Gespeichert wird der Ausschnitt in der vollen Auflösung, die die Kamera dem Browser liefert – bei 8x auf einen kleinen Rahmen sind das entsprechend wenige Pixel.

## Zum Home-Bildschirm hinzufügen (iPhone)

1. Die App-Adresse (HTTPS) in **Safari** öffnen.
2. Kamerazugriff mit **Erlauben** bestätigen.
3. Unten auf **Teilen** tippen (Quadrat mit Pfeil nach oben).
4. Nach unten scrollen → **Zum Home-Bildschirm**.
5. Namen bestätigen → **Hinzufügen**.

Die App startet dann im Vollbild ohne Safari-Leisten. Falls die Kamera gesperrt ist: *Einstellungen › Apps › Safari › Kamera* auf „Erlauben“ bzw. „Fragen“ stellen.

## Lokal testen

Die Kamera braucht HTTPS (oder `localhost`):

```bash
python3 -m http.server 8000   # dann http://localhost:8000 im Desktop-Browser
```
