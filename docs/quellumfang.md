# Quellumfang vergleichen

Der Umfang der gepflegten Quellen ist ein eigenes Ziel. Ein schnellerer
Seitenstart durch nachgeladene Module verkleinert die Quellen nicht. Umgekehrt
kann eine gemeinsame Implementierung weniger Quelltext benötigen, ohne das
erste Seitenpaket zu verändern. Die Paketgrößen und Laufzeiten stehen unter
[Bedienlatenz](bedienlatenz.md).

## Ausgangswerte

Die Messungen vom 21. bis 24. November 2026 zählen Codezeilen mit `cloc` 2.12,
einschließlich SQL-Migrationen. Getrennte Tests, Generatoren, generierte Vertragsdateien,
Fremdquellen und der alte Jobrunner bleiben außen vor. Tests innerhalb einer
Laufzeitdatei werden mitgezählt. Die Zahlen enthalten weder Dokumentation noch
das komprimierte Musterarchiv.

### Veröffentlichte Revisionen

Die Wiederholung vom 26. November zählt jede erfasste Datei einzeln und
setzt beim Einlesen keine Zeitgrenze. Zwischen den gemessenen Revisionen
ändern sich Zeilenzahlen nur in tatsächlich geänderten Git-Dateien.

| Revision | Dateien | Codezeilen |
| --- | ---: | ---: |
| Ausgangspunkt `149137d` | 891 | 219.532 |
| Administration `c0f50ab` | 937 | 221.733 |
| Dateiansichten `ba026d8` | 938 | 221.757 |
| Angebotsübersicht `9e26171` | 938 | 221.767 |
| Gemeinsamer RPC-Cache `d756dc2` | 935 | 221.577 |
| Regieexport `6a08555` | 938 | 221.400 |
| Entfall ungenutzter Einrichtungs- und Freigabeadapter `4ee5846` | 939 | 221.300 |
| Seitenauswertung im Änderungsverlauf `ce02248` | 939 | 221.271 |
| Nachgeladene Schnellaktionsformulare und gemeinsame Batch-Regel `fb9da18` | 940 | 221.340 |
| Werkzeugansicht `df43113` | 942 | 221.563 |
| Zugriffssnapshots und RPC-Diagnose `c7a7006` | 942 | 221.584 |

Der gemeinsame Cache entfernt 190 Laufzeitzeilen. In `6a08555` liegt der
Gesamtumfang noch 1.868 Codezeilen über dem Ausgangspunkt. Die Webapp ist
um 739 Zeilen kleiner, die API um 2.206 und das eigenständige Zero-Trust-Paket
um 404 Zeilen größer. GAEB ist um drei Zeilen kleiner.

`4ee5846` entfernt 133 Codezeilen aus den beiden Adapterdateien. Seit
`6a08555` sind insgesamt 100 Codezeilen entfallen; die Neuerungen der
Inventur erklären die Differenz. Der Gesamtumfang liegt noch 1.768
Codezeilen über dem Ausgangspunkt.

Auf `ce02248` sind es 1.739 Codezeilen über dem Ausgangspunkt. Gemeinsame
Lieferscheinpositionen sparen 55 Zeilen. Die beiden Änderungen am Verlauf
fügen zusammen 26 Zeilen hinzu: Bereits geprüfte Namensfacetten derselben
Seite werden wiederverwendet, und die Personennamen neuer Einträge werden
erst für die zurückgegebenen Einträge gelesen.

Die geänderten Laufzeitdateien zwischen `ce02248` und `fb9da18` ergeben
zusammen 69 zusätzliche Codezeilen. Das verzögerte Laden spart im
Client-Build statisches JavaScript beim Einstieg ins Dashboard und in die
Projektliste. Die Quellen waren bei `fb9da18` 1.808 Codezeilen umfangreicher
als am Ausgangspunkt. Bei `c7a7006` beträgt der Abstand 2.052 Codezeilen.
Die RPC-Diagnose selbst zählt nicht zum Produktumfang. Seit `df43113`
entfallen die 21 zusätzlichen Zeilen auf Zugriffssnapshots, Autorenprüfung
und geschützte Objekte.

Die folgende frühere Messreihe vom 24. und 25. November hatte für
`149137d` einen um 645 Zeilen niedrigeren Ausgangswert. Sie dient nur zur
Einordnung der damaligen Änderungen, nicht als heutiger Nettovergleich.

| Revision | Dateien | Codezeilen |
| --- | ---: | ---: |
| Ausgangspunkt `149137d` | 891 | 218.887 |
| `draft/zerotrust` bei `3de5fb1` | 914 | 218.758 |
| `draft/zerotrust` bei `ca28fb5` | 918 | 219.054 |
| `draft/zerotrust` bei `250228a` | 918 | 218.786 |
| `draft/zerotrust` bei `9b15b05` | 918 | 218.774 |
| `draft/zerotrust` bei `473b668` und `8716336` | 918 | 218.694 |
| `draft/zerotrust` bei `7a48dcf` | 918 | 218.708 |
| `draft/zerotrust` bei `51078d8` | 919 | 218.707 |
| `draft/zerotrust` bei `b6de4dc` | 920 | 218.739 |
| `draft/zerotrust` bei `589f5ad` | 922 | 218.763 |
| `draft/zerotrust` bei `fa0d597` | 922 | 218.757 |
| `draft/zerotrust` bei `2c1d440` | 922 | 218.534 |
| `draft/zerotrust` bei `a12722b` | 922 | 218.547 |
| `draft/zerotrust` bei `efdeb01` | 922 | 218.531 |
| `draft/zerotrust` bei `53b08ee` | 922 | 218.560 |
| `draft/zerotrust` bei `e670ffd` | 934 | 221.646 |
| `draft/zerotrust` bei `ca0e1e0` | 934 | 221.647 |
| `draft/zerotrust` bei `e8776d4` | 935 | 221.731 |
| `draft/zerotrust` bei `b080bda` | 934 | 221.723 |
| `draft/zerotrust` bei `dc65f5c` | 935 | 221.738 |
| `draft/zerotrust` bei `5f17327` | 935 | 221.747 |
| `draft/zerotrust` bei `8ca7689` | 936 | 221.769 |
| `draft/zerotrust` bei `4b32d6b` | 936 | 221.751 |
| `draft/zerotrust` bei `444c4b7` | 936 | 221.720 |
| `draft/zerotrust` bei `bac60c9` | 937 | 221.734 |
| `draft/zerotrust` bei `c0f50ab` | 937 | 221.733 |

Der Stand `c0f50ab` liegt 2.846 Codezeilen über dem Ausgangspunkt. Die
gemeinsame Auswahlregel der Administration spart eine Codezeile und lässt
noch nicht besuchte Formulare ungeladen. Die Trennung von Skriptausführung
und Konsole fügte zuvor 14 Codezeilen hinzu. In Chromium wurde der
Ausführungschunk mit 27.714 Bytes erst beim Starten eines Skripts abgerufen;
daraus folgt kein gemessener Latenzgewinn gegenüber Master.
Die gemeinsame Produktmaske verkleinerte ihre Produktdatei zuvor von 402 auf
371 Codezeilen. Der gemeinsame Decoder für Tagesberichte, Regie,
Lieferscheine und Planung verringerte den Umfang seiner fünf Produktdateien
von 1.287 auf 1.269 Codezeilen. Getrennte Testdateien zählen nicht mit.

Bei `3de5fb1` war die Webapp um 509 Zeilen kleiner und das Zero-Trust-Paket
um 380 Zeilen größer; zusammen waren es 129 Zeilen weniger als zu
Zweigbeginn. Nach Einführung der mandantenweiten Angebotsnummern in
`ca28fb5` waren es 167 Zeilen mehr. Der Stand nach der Kostenansicht und
der gemeinsamen Warteschlange für Fachadapter lag 113 Zeilen unter dem
Ausgangswert. Die gemeinsamen Aktivitätsverläufe entfernen weitere 80
Zeilen. Für diesen Wert wurden die vier geänderten Produktdateipfade vor
und nach dem Umbau gezählt und die alte Seite gegen das Vollinventar aus
`9b15b05` abgeglichen. Die Browserprüfungen in `8716336` ändern keine vom
Filter erfasste Datei. Der getrennte Abruf von Besuchen und Schnellaktionen
kostet 14 Codezeilen; die anschließende Trennung von Projekt- und
Angebotsaktionen spart eine davon. Hier wurden die beiden geänderten
Produktdateipfade gezählt und ihre Ausgangswerte gegen `8716336` abgeglichen.

Die Trennung von Anmeldung und Anwendungsoberfläche fügt 24 Codezeilen
hinzu. Durch die gemeinsame Paketaufteilung in fünf Fachadaptern entfallen
sechs davon. In den beiden Lieferschein-Dateien entfallen weitere 223
Codezeilen durch gemeinsame Formularfelder und die Wiederverwendung von
Mengenspalten, Links und Excel-Abschnitten. `2c1d440` liegt damit 353
Codezeilen unter dem Ausgangspunkt.

Der gemeinsame Leseweg für Regieberichte und ihre Exportaktionen fügt
13 Codezeilen hinzu. Die anschließenden Restore-Prüfungen ändern nur
Testdateien. `a12722b` liegt damit 340 Zeilen unter dem Ausgangspunkt.

Die gemeinsame Revisionsprüfung für Tages- und Regieberichte und der
gemeinsame Zeilencodec für Berichte und Finanzen sparen 16 Codezeilen.
`efdeb01` liegt 356 Zeilen unter dem Ausgangspunkt. Die gemeinsame
begrenzte Abfrage für Lieferscheinexporte fügt 29 Codezeilen hinzu.
`53b08ee` liegt 327 Zeilen unter dem Ausgangspunkt.

Nach der Angebotslöschung mit Freigabe- und Verknüpfungsprüfung liegt
`e670ffd` um 2.759 Zeilen über dem Ausgangspunkt. Die bisher entfernten
Dopplungen reichen für eine Netto-Verkleinerung nicht aus. Die Messung
zählt auch eingebettete Tests, aber keine getrennten Testmodule.

Tages- und Regieberichtslisten bereiten nur die ausgewählte Seite für die
Anzeige auf. Die drei betroffenen Produktdateien zählen zusammen 32
Codezeilen mehr als die beiden bisherigen Dateien. Damit liegt `b6de4dc`
148 Zeilen unter dem Ausgangswert. Unveröffentlichte Änderungen sind
nicht enthalten.

### Ältere Messreihe mit lokalen Zwischenständen

| Stand | Dateien | Codezeilen |
| --- | ---: | ---: |
| `master` bei `513058b` | 475 | 129.023 |
| `draft/zerotrust` bei `149137d` | 891 | 219.532 |
| Lokaler Zwischenstand vom 21. November | 910 | 222.938 |
| Lokaler Zwischenstand vom 22. November | 910 | 223.081 |
| Lokaler Zwischenstand nach dem Umbau der Fachspeicher | 914 | 223.182 |
| Lokaler Zwischenstand nach den Such- und Kataloganpassungen | 915 | 223.123 |
| Lokaler Zwischenstand nach den Anpassungen für Personal und Projekte | 915 | 223.190 |
| Lokaler Zwischenstand nach Adresserkennung und gemeinsamer Zeilenerstellung | 916 | 223.161 |
| Lokaler Zwischenstand nach Vorgangssuche und Excel-Umbau | 920 | 223.128 |
| Lokaler Zwischenstand nach Excel-Kontextprüfung und Planungsgruppen | 921 | 223.129 |
| Lokaler Zwischenstand nach Dateiimport und Unicode-Suche | 922 | 223.137 |
| Lokaler Zwischenstand nach Inventarprüfung, Dateiübernahme in Gruppen und Chat-Kontextprüfung | 922 | 223.298 |
| Lokaler Zwischenstand nach Listenanpassungen und gemeinsamer Warteschlange | 926 | 223.325 |
| Lokaler Zwischenstand ohne den ungenutzten Editorstart | 925 | 223.222 |
| Lokaler Zwischenstand mit gemeinsamem Kontokontext | 925 | 223.204 |
| Lokaler Zwischenstand mit gemeinsamer Projektabfrage und PDF-Arbeitszeittabelle | 925 | 223.166 |
| Lokaler Zwischenstand mit schlanker Auftragsauswahl und gemeinsamem Lesehelfer | 925 | 223.174 |
| Lokaler Zwischenstand mit späterem Abruf für den Angebotsvergleich und vereinfachter Skriptlaufzeit | 925 | 223.166 |
| Lokaler Zwischenstand mit seitengenauen Kundenabrufen, gemeinsamem GAEB-Dialog und gemeinsamer Datumseingabe | 927 | 223.168 |
| Lokaler Zwischenstand mit gemeinsamem Modulverzeichnis für Skripteditor und Worker | 928 | 223.169 |
| Lokaler Zwischenstand mit gemeinsamem Regie-Excel-Export und früherer Mitarbeitendenansicht | 928 | 223.124 |
| Lokaler Zwischenstand mit gemeinsamer Navigation für Projekt, Produkte und Werkzeuge | 929 | 223.083 |
| Lokaler Zwischenstand mit gemeinsamen Adress- und Kontaktfeldern | 930 | 223.032 |
| Lokaler Zwischenstand mit gemeinsamen Mengenspalten | 931 | 222.975 |
| Lokaler Zwischenstand mit gemeinsamen Regiefeldern und verknüpften Ansprechpartnern | 931 | 222.925 |
| Lokaler Zwischenstand mit später geladenen Admin-Formularen und stabilerem Planungskalender | 931 | 222.915 |
| Lokaler Zwischenstand mit gemeinsamen Arbeitszeitspalten und Detailverweisen | 931 | 222.836 |
| Lokaler Zwischenstand mit gemeinsamem Excel-Abschnitt für Arbeitszeiten | 931 | 222.803 |
| Lokaler Zwischenstand mit früherem Kalenderaufbau und gemeinsamer Tages- und Wochenplanung | 931 | 222.773 |
| Lokaler Zwischenstand mit gemeinsamer Seitennavigation für Aktivitäten | 932 | 222.760 |
| Lokaler Zwischenstand mit gemeinsamen Arbeitszeitfeldern für Tages- und Regieberichte | 932 | 222.692 |
| Lokaler Zwischenstand mit getrennten Dashboard-Abrufen und gemeinsamen Listenfiltern | 933 | 222.653 |
| Lokaler Zwischenstand mit Abrufen pro Auswahl | 933 | 222.665 |
| Lokaler Zwischenstand mit stabiler Bildauswahl und ohne ungenutzte App-Helfer | 933 | 222.517 |
| Lokaler Zwischenstand mit gemeinsamer Skript-Speicherung und parallelen Datenblatt-Abrufen | 933 | 222.479 |
| Lokaler Zwischenstand mit gebündelten Rechnungsregistern und gemeinsamer Excel-Blattbenennung | 933 | 222.464 |
| Lokaler Zwischenstand am 24. November nach Berichts-Commit `89ebc48` | 933 | 222.496 |
| Lokaler Zwischenstand am 24. November auf `f5d3989`, einschließlich der noch nicht übernommenen Änderungen | 933 | 222.498 |

Diese Messung belegt noch keine Verkleinerung: Der lokale Zwischenstand liegt
rund 72 Prozent über `master` und 2.966 Codezeilen (rund 1,4 Prozent) über dem
Ausgangsstand des Zweigs. Der letzte Tabellenwert enthält auch noch nicht
übernommene lokale Änderungen und beschreibt nicht den einzelnen Commit.
Ungenutzte interne Helfer für Einrichtung, Freigaben und Darstellung
wurden entfernt; die aufgerufenen Einrichtungspfade und Freigaben bleiben
erhalten. Code und Metadaten eines Client-Skripts durchlaufen dieselbe
Speicherfunktion. Nur der gespeicherte Teil übernimmt die Antwort; der andere
Entwurf bleibt bestehen. Die Excel-Exporte für Bauwochen- und Regieberichte
verwenden dieselbe Vergabe eindeutiger Blattnamen. Einzelblatt-Exporte
verwenden dieselbe Namensregel mit ihrem bisherigen Ersatznamen. Ein Test
öffnet die gespeicherte Arbeitsmappe erneut und prüft Sonderzeichen, gleiche
Namen und die Kürzung auf 31 Zeichen. Tages- und Regieberichte verwenden bei
Anlage und Bearbeitung dieselbe Datumsprüfung. Auch der Sammelbericht prüft
seine Tage gegen den lokalen Tageswechsel und nennt den betroffenen Wochentag.
Kunden- und Ansprechpartnerseiten sowie die zugehörigen Kacheln verwenden
dieselben Felder für Kartenlinks, E-Mail-Adressen und Telefonnummern.
Ein Rendertest prüft beschriftete Einträge und leere Abschnitte.
Projektkosten, Regieberichte und Lieferscheine verwenden dieselben beiden
Mengenspalten. Lieferscheine berücksichtigen weiterhin die erfasste Einheit.
Tests prüfen Verpackung, Basismenge und Einträge ohne lesbaren Produktstamm.
Produktliste, Werkzeugliste und Buchungshistorie verwenden dieselben
Schaltflächen zum Öffnen, Ändern und Abschalten ihrer Filter. Zwei Rendertests
prüfen, welche Aktionen mit und ohne aktiven Filter erscheinen. Die Formulare
und die Werte beim Zurücksetzen bleiben in den jeweiligen Listen. Dadurch
entfallen 21 Codezeilen.
Anlage und Bearbeitung eines Regieberichts teilen die Felder für Produkte und
Sonderposten. Nur die Bearbeitung belegt zuvor erfasste Werte vor. Die Prüfung,
ob Material oder Arbeitszeiten bearbeitet werden dürfen, bleibt getrennt.
Das Formular enthält nach dem Umbau 65 Codezeilen weniger.
Der Planungskalender verwendet nach dem Speichern den bestehenden Datenstrom
anstelle eines erneuten Abonnements. Der Umbau entfernt 17 Codezeilen aus der
Planungsseite. Eine Chromium-Kontrollprobe am vorigen Stand zeigt, dass der
Kalender bei verzögerter Rückmeldung vorübergehend verschwindet. Am neu
gebauten Stand bleibt er beim Nachladen und nach dem Speichern sichtbar.
Tages- und Wochenansicht verwenden dieselbe Auswahl der im Zeitfenster
sichtbaren Einsätze und Sperren. Die Wochenansicht berechnet Kalendergrenzen
einmal pro Spalte statt für jede Zelle. Zusammen mit dem früheren
Kalenderaufbau entfernt dieser Umbau netto 30 weitere Codezeilen. Ein Test
prüft, dass Einsätze an den sichtbaren Grenzen abgeschnitten werden und
angrenzende Einsätze nicht in der falschen Zelle erscheinen.
Die Projektkosten zeigen eigene Stunden und Nachunternehmerstunden weiterhin
in getrennten Tabellen, verwenden dafür aber dieselben Spalten. Für die
Verweise auf Projekte und Mitarbeitende nutzt die Lieferschein-Detailseite
dieselben Funktionen wie die Berichte. Zusammen enthalten die beiden Seiten
79 Codezeilen weniger. Im Excel-Export verwenden beide Stundengruppen dieselbe
Zeilenbildung und Zellformel. Die getrennten Tabellen und deren Summen bleiben
erhalten. Fünf lokale Vergleiche prüfen Zellen, Formeln und Tabellenbereiche
gegen den Ausgangsstand, auch bei leeren Gruppen und fehlenden Stundensätzen.
Dieser Umbau entfernt weitere 33 Codezeilen aus der Projektkostenseite.
Zwischen den ersten beiden lokalen Messungen ging die Webapp von 123.683 auf
123.642 Codezeilen zurück; die API stieg von 42.713 auf 42.879. Vier Formulare
zur Anlage und Bearbeitung von Lieferscheinen und Regieberichten verwenden
dieselben Felder für Produkt, Menge und Einheit.
In fünf Tages- und Regieberichtformularen sind Stundeneingabe, Bereichsprüfung
und Entfernen-Schaltfläche ebenfalls zusammengefasst. Die Tagesberichte
behalten den Fokuswechsel von der Mitarbeiterauswahl zur Stundeneingabe.
Anlage und Bearbeitung lesen dieselben Wetterfelder; Detailansicht und
PDF-Export verwenden dieselben formatierten Zeilen. Im Chromium-Test bleiben
vorbelegte Messwerte von null Grad und null Millimetern beim Speichern
erhalten. Die Detailansicht zeigt auch einen Wetterblock mit lauter Nullwerten.
Kostenübersicht und Tagesberichte verwenden die schon in Planung und Exporten
genutzte ISO-Kalenderwoche. Das entfernt zusammen 69 Codezeilen aus den beiden
Dateien. Im Tagesbericht ordnet der Wochenexport Stunden und Beschreibungen
nach Kalendertag zu, nicht nach abgerundeten 24-Stunden-Intervallen. Ein Test
prüft den Jahreswechsel und den Wochentag bei einer Sommerzeitumstellung.
Einsatzplanung, Abwesenheiten und der Regieberichtsexport teilen die Prüfung
und Formatierung von Datumseingaben. Ein Datum ohne Uhrzeit bezeichnet dort
einen lokalen Kalendertag. Tests in vier Zeitzonen prüfen Schaltjahre,
ungültige Eingaben und die Zuordnung zur Kalenderwoche beim Zeitwechsel.
Die PDF-Exporte der Projektkosten verwenden für Wochen und Gesamtzeitraum
dieselbe Arbeitszeittabelle statt vier Varianten. Ein Test prüft getrennte
Gruppen, Reihenfolge und unveränderte Ausgangsdaten. Die beiden geänderten
Exportdateien enthalten zusammen 43 Codezeilen weniger.
Der einzelne Regiebericht und der Projekt-Sammelexport verwenden dieselben
Excel-Tabellen für Material und Sonderposten. Tests prüfen die Umrechnung in
Verpackungseinheiten, Zahlenformate und die zusätzliche Kommentarspalte im
Sammelexport. Der Umbau entfernt netto 49 Codezeilen aus drei Dateien.
Projektübersicht, Projektdetail, Produkte und Werkzeuge teilen den Aufbau der
Reiter und den Fehlerrahmen für die Unterseite. Die Rechteprüfung bleibt bei
den jeweiligen Reitern. Bei einem Projektordner bleibt der Reiter **Anhänge**
ausgewählt. Der gemeinsame Aufbau spart netto 41 Codezeilen.
Die Dialoge zum Planen eines Einsatzes und zum Sperren einer Baustelle
nutzen dieselbe Projektauswahl mit unveränderten Freigaberegeln. Zwei
Chromium-Fixtures prüfen Suche, Auswahl und vorbelegte Datumsfelder.
Die Planung gruppiert Einsätze, Abwesenheiten und Sperren mit demselben
Baustein. Die Planungsroute enthält dadurch 25 Codezeilen weniger; der
Baustein zählt 13 Zeilen. Die Reihenfolge in den Gruppen bleibt erhalten.
Offene, genehmigte und abgelehnte Werkzeugumbuchungen teilen sich die
Tabellenspalten. Dadurch sank der Umfang der Umbuchungsseite von 344 auf 177
Codezeilen. Tagesbericht, Regiebericht und Berichtskachel verwenden dieselben
cachegestützten Projekt- und Mitarbeiterlinks. Das entfernt netto 82
Quelltextzeilen einschließlich Leerzeilen. Eine Chromium-Fixture prüft die
Linkziele im Tagesbericht und den fehlenden Link bei einem nicht lesbaren
Mitarbeiterdatensatz.

Lieferscheine, Regieberichte, deren PDF-Export und die Projektkosten teilen
die Anzeige für Mengen und Basiseinheiten. Ein Basiseintrag bleibt `-`, wenn
die Einheiten nach Entfernen der Randabstände gleich sind. Die Änderung
umfasst auch die Wiederverwendung der Zahlenformatierer. Dateiliste und
Dateivorschauen teilen die Größenformatierung, behalten aber ihren jeweiligen
Platzhalter für eine unbekannte Größe.

PDF- und Excel-Exporte für Tages- und Regieberichte, Lieferscheine und
Projektkosten verwenden einen gemeinsamen Abruf für die benötigten Personen,
Produkte und Geräte. Der Abruf fragt jede referenzierte Kennung einmal über
den regulären Client ab und hält keine eigene Kopie zwischen Exporten. Nicht
lesbare Datensätze bleiben leer; die Beschriftung bleibt Aufgabe des Exports.

Projektkosten, Lieferscheine und Regieberichte verwenden in vier Excel-Exporten
denselben Baustein für Abschnittsüberschriften und Tabellen. Die einzelnen
Exporte behalten ihre Tabellennamen und Zahlenformate. Ein Test speichert die
Arbeitsmappe, liest sie erneut und prüft unter anderem den Zellbereich der
Summenformel. Der Umbau spart netto 76 Quelltextzeilen einschließlich Leerzeilen.

Zwölf reguläre Fachspeicher teilen sich den Lebenszyklus der Adapter-Registry.
`businessClient.ts` sank in diesem Schritt von 2.182 auf 2.089 Zeilen
einschließlich Leerzeilen. Der Produktkatalog verwendet jetzt denselben
Baustein für das Öffnen und Schließen. Dadurch entfallen weitere zehn Zeilen.
Der Baustein prüft den Sitzungskontext, teilt parallele Öffnungen und schließt
verspätet geladene Speicher. Die verschlüsselten Fachregeln bleiben in den
Adaptern.

Die GAEB-Liveverbindung für gemeinsame Bearbeitung verwendet denselben
Baustein für den verschlüsselten Transport. Bei einem Kontrollwechsel
verwirft sie den geöffneten Transport und prüft beim nächsten Öffnen die
Zugriffsrechte erneut. Ein verspäteter Transport darf nicht an den Editor
gebunden werden. Ein Test mit simuliertem Speicher prüft zwei gleichzeitige
Abfragen, einen Kontrollwechsel und den Abbruch ohne weiteren Aufruf.
Der gemeinsame Baustein ersetzt 24 Quelltextzeilen im GAEB-Adapter, braucht
aber zusätzliche Prüfungen beim Aktivieren und synchronen Lesen eines
Transports. Damit ist keine Verkleinerung der Gesamtanwendung belegt.
Auch der Index für die GAEB-Positionssuche nutzt den Baustein. Die Webapp
öffnet den Index erst bei einer Suche. Ein Test hält die Zugriffsabfrage an,
meldet eine Änderung der Freigaben und prüft, dass die alte Suche kein
Ergebnis liefert.
Die Datensitzung bleibt dabei bestehen; die nächste Suche öffnet den Index
im neuen Editorkontext. Der Umbau entfernt netto elf Quelltextzeilen
einschließlich Leerzeilen aus `businessClient.ts`.

Die Chatliste verwendet dieselbe Prüfung des Editorkontexts wie der
GAEB-Positionsindex. Im Test trifft während einer laufenden Abfrage eine
Kontrollmeldung ein. Der Client verwirft die alte Antwort und lädt den
verschlüsselten Verlauf im neuen Kontext. Die Datensitzung bleibt bestehen;
die Chatabfrage braucht dafür keinen eigenen Lebenszyklus mehr.

Beim Anlegen von Berichten, Projekten, Dateien, Geräten und Rechnungszeilen
setzt ein gemeinsamer Baustein das Zeilenformat und die Schemakennung.
Er verwendet dieselbe Feldprüfung wie der Archivimport. Die Fachadapter
bestimmen weiterhin, welche Felder geschrieben werden und wer das darf.

Beim Archivimport teilen sich private Chatbereiche den Kopierpfad für kleine
und große Bereiche. Der Import prüft die Quellzeilen nur einmal und hält
die Pakete pro Konto getrennt. In der Wiederholungsprobe fragt der Client
den Zugriff einmal ab und schreibt keine Pakete. Der Umbau entfernt zehn
Quelltextzeilen einschließlich Leerzeilen.

Produkt- und Werkzeugliste teilen die Auswahlfelder für Hersteller bzw.
Marke und Kategorie. Jedes Feld lädt weiterhin seine eigene Werteliste und
sucht darin ohne Beachtung der Groß- und Kleinschreibung. Der Umbau spart
13 Quelltextzeilen einschließlich Leerzeilen.
Die Bezeichnungsspalten in Lieferscheinen, Projektkosten und Regieberichten
verwenden denselben Produktlink. Der Regiebericht behält die Bezeichnung
für Kunden, und nicht lesbare Produkte bleiben ohne Link. Dadurch entfallen
23 weitere Quelltextzeilen einschließlich Leerzeilen.

Die Fachlaufzeit, DuckDB, Projektdateien, Positionssuche und der Verlauf
verwenden dieselbe serielle Warteschlange. Sie benötigt keine Fachmodelle.
Ein Fehler erreicht den aufrufenden Vorgang, hält aber die übrigen nicht an.
Wo der Adapter einen aktiven Kontext verlangt, prüft die Warteschlange ihn
vor und nach der Arbeit. Der Test hält einen Vorgang an, beendet seinen
Kontext und prüft, dass weder die alte Antwort noch die wartende Arbeit
weiterkommt.

Die Webapp teilt doppelte laufende Leseaufrufe über den portablen Kern.
Wiederholte Aufrufer müssen die Eingabe nicht erneut kopieren. Abschlüsse
bleiben nicht gespeichert; die Anwendung verwirft die Zuordnung bei einem
Konto- oder Datenwechsel.

Der frühere Editorstart hatte in Zero Trust keine Aufrufer mehr. Ohne das
Modul entfallen 103 Codezeilen. `test:editors` prüft jetzt die geschützten
Office-Zugänge, die Wiederaufnahme von Entwürfen und die Inhalts- und
Druckprüfung im GAEB-Editor.

Lieferscheine und GAEB-Dokumente prüfen den beim Start eines Vorgangs
entsperrten Kontokontext gemeinsam. Die Prüfung verwirft einen begonnenen
Vorgang auch dann, wenn inzwischen dasselbe Konto erneut entsperrt wurde.
Ein separater Abbruch durch das aufrufende Formular behält seinen Grund.

Solche Zusammenfassungen und gemeinsame Bausteine wie der Nummernkreis
reichen bisher nicht aus, um den zusätzlichen Umsetzungs- und Prüfcode
auszugleichen. `node sortsys-zerotrust/scripts/test-portable.mjs --offline`
prüft den Kern außerhalb der sortsys-Webapp. Ein separates TypeScript-Paket
verwendet die gepackte Bibliothek für eine Notizanwendung. In Chromium liefen
der erneute Datenabruf, die Seitennavigation und die Signaturprüfung aus
diesem Paket. Der Browser forderte dabei den optionalen OPAQUE-Chunk nicht an.
Ein unabhängiges
Rust-Programm prüft unter anderem die vom Browser erzeugten Signaturen und
Delegationen. Der Pakettest belegt die Wiederverwendbarkeit des Kerns, nicht
die Verkleinerung der Gesamtanwendung.

## Messung wiederholen

Im Repository ausführen. Die dritte Messung umfasst auch neue, noch nicht von
Git verfolgte Dateien, sofern sie nicht ignoriert sind. Für den Vergleich eines
späteren Arbeitsstands zuerst die gemessenen Revisionen festhalten.

```sh
measure() {
  cloc --quiet --timeout=0 --skip-uniqueness --json --by-file --fullpath \
    --include-ext=rs,ts,tsx,js,mjs,cjs,go,css,scss,html,sql \
    --exclude-dir=scripts,scripts-archive,examples,tests,test,fixtures,node_modules,generated,vendor,dist,build,sortsys-v2-job_runner \
    --match-d='(^|/)sortsys-[^/]+/' --not-match-f='\.(test|spec|generated)\.' "$@" |
    jq -r '[to_entries[] | select(.key | test("^sortsys-[^/]+/") and
      (test("/(scripts|scripts-archive|examples|tests?|fixtures|node_modules|generated|vendor|dist|build)/|[.](test|spec|generated)[.]|_tests[./]|^sortsys-v2-job_runner/") | not)) |
      .value.code] | [length, add] | @tsv'
}

measure --git 513058b
measure --git 149137d
files=$(mktemp)
git ls-files --cached --others --exclude-standard > "$files"
measure --list-file="$files"
rm "$files"
```
