# Foto-Komposition

Mobile Web-App (PWA) als Kamera-Assistent fürs iPhone: Die App analysiert das Kamerabild einmal, wählt mit einer Ästhetik-KI den schönsten Bildausschnitt aus und führt dich mit einem Fadenkreuz dorthin. Liegt das Fadenkreuz im gelben Rahmen, zoomt sie automatisch hinein, wenn möglich mit dem Tele-Objektiv. Dazu kommen ein Drittel-Gitter und ein manueller Rahmen-Zoom.

Kein Framework, kein Build-Step: `index.html`, `style.css`, `app.js`, `composer.js` (Bildanalyse & Tracking), `aesthetic.js` (Ästhetik-KI), `detector-worker.js` (Objekterkennung im Hintergrund-Thread), `model/` (Ästhetik-Modell), `manifest.json` (+ Icons).

## Ablauf des Assistenten

1. **Scannen:** Kamera ca. 2 Sekunden ruhig halten. Der Ring am Fadenkreuz zeigt den Fortschritt.
2. **Bewerten:** „Bewerte Bildausschnitte …“: etwa 14 Kandidaten werden von der Ästhetik-KI benotet.
3. **Ein Vorschlag:** Es erscheint genau **ein** gelber Rahmen. Die Beschriftung zeigt Motiv und Zoomstufe, z. B. „Person · 2.8×“. Er bleibt, bis du ein Foto gemacht oder selbst neu gescannt hast.
4. **Hinschwenken:** Linie bzw. Pfeil am Rand zeigen den Weg. Der Rahmen bleibt beim Schwenken an seiner Stelle in der Szene. Verliert die App kurz die Spur (Wackler, Hand vor der Linse), sucht sie die Szene wieder, statt neu zu scannen.
5. **Zoom:** Fadenkreuz in den gelben Rahmen und kurz ruhig halten, oder den Rahmen antippen.

## So findet der Assistent gute Ausschnitte

Angelehnt an Verfahren aus der Bildzuschnitt-Forschung (erst Motive finden, dann Kandidaten nach Gestaltungsregeln bewerten):

- **Motive:** KI-Objekterkennung (MediaPipe EfficientDet-Lite0, im Web Worker, auf dem ganzen Bild und 4 Vierteln, damit auch kleine Personen in der Ferne erkannt werden), Personengruppen und auffällige Bereiche einer über mehrere Bilder gemittelten Hingucker-Karte.
- **Rahmen pro Motiv:** Personen bekommen Ganzkörper-, Halbkörper- und Porträt-Ausschnitte mit dem Kopf auf der oberen Drittel-Linie. Andere Motive werden auf die Drittel-Punkte oder in die Mitte gesetzt.
- **Szenen-Ausschnitte:** Zusätzlich gibt es Rahmen ohne bestimmtes Motiv (Landschaft, Architektur).
- **Fotoregeln:** Platzierung, nichts anschneiden (vor allem keine Personen), ruhige Ränder, sinnvolle Größe, interessanter Inhalt.
- **Ästhetik-KI:** Die besten Kandidaten werden in voller Auflösung ausgeschnitten und von **NIMA** benotet (Neural Image Assessment, Google Research). NIMA wurde auf ~250.000 von Fotografen bewerteten Bildern (AVA-Datensatz) trainiert. Note und Fotoregeln zusammen bestimmen den einen Vorschlag. Das Modell läuft mit TensorFlow.js direkt auf dem iPhone, es werden keine Bilder hochgeladen.
- **Tracking:** Die Kamerabewegung wird aus den Kanten des Bildes gemessen (Grob-/Feinsuche, Genauigkeit unter einem halben Rasterpunkt).
- **Ohne Internet:** Ohne KI arbeitet der Assistent nur mit Hingucker-Karte und Fotoregeln.

Ehrlich gesagt: Auch die KI hat keinen perfekten Geschmack. Sie liegt meist richtig, aber nicht immer. Gefällt dir der Vorschlag nicht, tippe auf das Scan-Symbol.

## Belichtung

Die App misst ~3× pro Sekunde, wie viel vom Bild fast weiß (überstrahlt) ist.

- Bietet Safari die **Belichtungskorrektur** der Kamera an, regelt die App sie schrittweise herunter, bis kaum noch etwas überstrahlt, ohne das Bild zu dunkel zu machen.
- Sonst greift beim Foto ein **Lichter-Schutz**: Sehr helle Stellen werden sanft abgedunkelt. Bereiche, die schon reines Weiß sind, lassen sich so aber nicht zurückholen.

Was aktiv ist, steht in der Diagnose („i“).

## Diagnose

Das kleine „i“ unten rechts in der Vorschau zeigt Kamera, Auflösung, Hardware-Zoom, KI-Status, Tracking, die Noten der besten Ausschnitte und die Belichtung. Bei Problemen hilft ein Screenshot davon.

## Bedienung

| Element | Funktion |
|---|---|
| Gitter-Symbol (oben links) | Drittel-Gitter an/aus |
| **✦ Assistent** | Assistent an/aus (siehe oben) |
| Scan-Symbol (oben rechts) | Neuer Vorschlag (neu scannen) |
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

## Lizenzen

Ästhetik-Modell: NIMA (MobileNet), Gewichte von [idealo/image-quality-assessment](https://github.com/idealo/image-quality-assessment), Apache-2.0. Objekterkennung: MediaPipe Tasks (Apache-2.0). TensorFlow.js (Apache-2.0).

## Lokal testen

Die Kamera braucht HTTPS (oder `localhost`):

```bash
python3 -m http.server 8000   # dann http://localhost:8000 im Desktop-Browser
```
