# Foto-Komposition

Mobile Web-App (PWA) als Kamera-Assistent fürs iPhone: Die App scannt das Kamerabild, schlägt bis zu drei schöne Bildausschnitte vor und führt dich mit einem Fadenkreuz dorthin. Liegt das Fadenkreuz im gelben Rahmen, zoomt sie automatisch hinein, wenn möglich mit dem Tele-Objektiv. Dazu kommen ein Drittel-Gitter und ein manueller Rahmen-Zoom.

Kein Framework, kein Build-Step: `index.html`, `style.css`, `app.js`, `composer.js` (Bildanalyse), `detector-worker.js` (KI im Hintergrund-Thread), `manifest.json` (+ Icons).

## Ablauf des Assistenten

1. **Scannen:** Kamera ca. 2 Sekunden ruhig halten. Der Ring am Fadenkreuz zeigt den Fortschritt.
2. **Vorschläge:** Der gelbe Rahmen ist das Ziel, gestrichelte Rahmen sind Alternativen (antippen = neues Ziel). Die Beschriftung zeigt Motiv und Zoomstufe, z. B. „Person · 2.8×“.
3. **Hinschwenken:** Linie bzw. Pfeil am Rand zeigen den Weg. Die Rahmen bleiben beim Schwenken an ihrer Stelle in der Szene.
4. **Zoom:** Fadenkreuz im gelben Rahmen kurz ruhig halten, oder den Rahmen antippen.

## So findet der Assistent gute Ausschnitte

Angelehnt an Verfahren aus der Bildzuschnitt-Forschung (erst Motive finden, dann Kandidaten nach Gestaltungsregeln bewerten):

- **Motive:** KI-Objekterkennung (MediaPipe EfficientDet-Lite0, im Web Worker, auf dem ganzen Bild und 4 Vierteln, damit auch kleine Personen in der Ferne erkannt werden), Personengruppen und auffällige Bereiche einer über mehrere Bilder gemittelten Hingucker-Karte.
- **Rahmen pro Motiv:** Personen bekommen Ganzkörper-, Halbkörper- und Porträt-Ausschnitte mit dem Kopf auf der oberen Drittel-Linie. Andere Motive werden auf die Drittel-Punkte oder in die Mitte gesetzt.
- **Bewertung:** Platzierung, nichts anschneiden (vor allem keine Personen), ruhige Ränder, sinnvolle Größe, interessanter Inhalt.
- **Tracking:** Die Kamerabewegung wird aus den Kanten des Bildes gemessen (Grob-/Feinsuche, Genauigkeit unter einem halben Rasterpunkt).
- **Ohne Internet:** Ohne KI arbeitet der Assistent nur mit der Hingucker-Karte.

Das sind Gestaltungsregeln, kein trainiertes „Geschmacks-Modell“.

## Diagnose

Das kleine „i“ unten rechts in der Vorschau zeigt Kamera, Auflösung, Hardware-Zoom, KI-Status und Tracking. Bei Problemen hilft ein Screenshot davon.

## Bedienung

| Element | Funktion |
|---|---|
| Gitter-Symbol (oben links) | Drittel-Gitter an/aus |
| **✦ Assistent** | Assistent an/aus (siehe oben) |
| Scan-Symbol (oben rechts) | Neu scannen |
| **Rahmen** | Rahmen aufziehen: im freien Bereich ziehen = neuer Rahmen, im Rahmen ziehen = verschieben, zwei Finger = Größe, Eck-Griff unten rechts = Größe. Loslassen = einrasten |
| 1x 2x 4x 8x | Zoomstufen im eingerasteten Rahmen (1x = Rahmen selbst) |
| Pfeil im Kreis (oben rechts) | Rahmen aufheben |
| Auslöser | Foto aufnehmen → Teilen-Menü (dort „Bild sichern“) |
| Vorschaubild (unten links) | Letztes Foto erneut teilen/sichern |
| Kamera-Symbol (unten rechts) | Rück- / Selfie-Kamera |

Hinweis zum Zoom: Bietet Safari für die Kamera echten Zoom an, nutzt die App ihn, also auch das Tele-Objektiv. Den Rest zoomt sie digital. Gespeichert wird der Ausschnitt in der vollen Auflösung, die die Kamera dem Browser liefert.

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
