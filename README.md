# Foto-Komposition

Mobile Web-App (PWA) als Kamera-Assistent fürs iPhone: Die App sucht im Kamerabild selbst einen Ausschnitt, der ein schönes Foto ergeben könnte, und markiert ihn gelb. Schwenkst du das Fadenkreuz in diesen Rahmen, zoomt sie automatisch hinein. Dazu kommen ein Drittel-Gitter und ein manueller **Rahmen-Zoom** (1x / 2x / 4x / 8x).

Kein Framework, kein Build-Step: `index.html`, `style.css`, `app.js`, `composer.js` (Bildanalyse), `manifest.json` (+ Icons).

## So findet der Assistent einen Spot

1. Das Kamerabild wird auf 96×128 Punkte verkleinert und analysiert: Was hebt sich farblich oder in der Helligkeit von der Umgebung ab, wo gibt es Kanten und Struktur?
2. Eine KI-Objekterkennung (MediaPipe, EfficientDet-Lite0) findet Menschen, Tiere, Boote und Ähnliches, auch kleine Motive in der Ferne. Ohne Internet läuft die Basis-Analyse weiter.
3. Tausende mögliche 3:4-Rahmen werden bewertet: Ist viel Interessantes drin? Liegt das Motiv auf einem Drittel-Punkt? Wird etwas am Rand angeschnitten? Passt eine Person ganz und in guter Größe hinein?
4. Der beste Rahmen wird beim Schwenken mitverfolgt, indem die App die Bewegung des ganzen Bildes misst.

Das ist eine Heuristik aus Gestaltungsregeln, kein trainiertes „Ästhetik-Modell“.

## Bedienung

| Element | Funktion |
|---|---|
| Gitter-Symbol (oben links) | Drittel-Gitter an/aus |
| **✦ Assistent** | Schlägt einen gelben Spot vor. Fadenkreuz hineinschwenken und kurz ruhig halten = automatischer Zoom. Spot antippen = sofort zoomen |
| Pfeile (oben rechts) | Nächster Spot-Vorschlag |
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
