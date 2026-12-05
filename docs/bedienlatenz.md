# Bedienlatenz zwischen Master und Zero Trust vergleichen

Für die Messung müssen zwei lokale Installationen mit gebauten Webapps laufen: `master` und `draft/zerotrust`. Beide erhalten denselben fachlichen Beispieldatenbestand. Der Testbenutzer muss auf beiden Seiten dasselbe Projekt und Angebot sehen und den GAEB-Editor öffnen dürfen. Auf demselben Rechner messen, ohne gleichzeitig zu bauen oder Daten zu importieren.

Die Master-Referenz kann in einem neuen lokalen PostgreSQL-Cluster mit
temporärem Objektdienst geöffnet werden. Mit `SORTSYS_MASTER_SEED_BIN` auf das
`seed_dev`-Binary von `513058b` prüft `python3 scripts/seed-export-master.test.py`
diesen Aufbau. Der Test vergleicht die erneut exportierten Zeilen aller 40
Tabellen sowie die Bytes aller 304 Dateiobjekte und prüft beide Testkonten.
Er startet keine Webapp und misst noch keine Bedienlatenz.

1. `SORTSYS_LATENCY_MASTER_URL` und `SORTSYS_LATENCY_ZT_URL` auf die lokalen Webapp-URLs setzen. Die jeweiligen Testzugänge über `SORTSYS_LATENCY_MASTER_USER` / `SORTSYS_LATENCY_MASTER_PASSWORD` und `SORTSYS_LATENCY_ZT_USER` / `SORTSYS_LATENCY_ZT_PASSWORD` übergeben. Der Benutzername enthält den Mandanten, wie im Anmeldeformular. Keine Produktivzugänge verwenden.
2. Mit `SORTSYS_LATENCY_PROJECT` und `SORTSYS_LATENCY_OFFER` Titel angeben, die in beiden Installationen auf der ersten Seite der aktiven Projekt- bzw. Angebotsliste sichtbar sind. Das Angebot muss ein GAEB-Dokument haben. `SORTSYS_LATENCY_SEARCH` enthält einen Teil des Projekttitels, der in der Befehlspalette zum Projekt führt.
3. `node sortsys-webapp-v2/scripts/e2e/interaction-latency.mjs` ausführen. Optional kann `SORTSYS_E2E_CHROMIUM` auf ein vorhandenes Chromium zeigen. `SORTSYS_LATENCY_SAMPLES` bestimmt die Anzahl der Durchläufe pro Variante (Standard: zwölf).

Ohne zwei Webserver kann das Messskript beide gebauten SPAs selbst über den
gleichen lokalen Testproxy ausliefern. Dafür anstelle der beiden `*_URL`-Werte
jeweils `SORTSYS_LATENCY_{MASTER,ZT}_CLIENT_DIR` auf das gebaute Verzeichnis mit
`index.html` setzen und `SORTSYS_LATENCY_{MASTER,ZT}_API_URL` auf zwei getrennte
API-Endpunkte unter `http://127.0.0.1:<Port>/`. Beide APIs müssen aus demselben
Testlauf erreichbar sein. Das Skript beendet die Proxys nach der Messung;
APIs und Datenbestände verwaltet der aufrufende Testlauf. Die JSON-Ausgabe
kennzeichnet diese Variante als `shared-test-proxy`. Sie vergleicht beide
SPAs unter gleichen Auslieferungsbedingungen, nicht das Verhalten der
Produktionsproxies.

Der Proxy öffnet beide SPAs im Browser unter `localhost`, damit Master
seine API über den gleichen Ursprung anspricht. Bei manueller Einrichtung
von Master schaltet die Browseradresse `127.0.0.1` dagegen auf API-Port 3000.

## Vergleich mit frischem Musterbestand

`scripts/measure-seed-latency.py` richtet beide Bestände für einen Vergleich
ein. Im Standardlauf verwendet Zero Trust den `scripts/dev`-Seed mit der
Quelle `master`. Mit `--verify-data` prüft der Lauf den vollständigen Datenbestand
und bestätigt, dass die erneute Übernahme keine fachlichen Daten mehr ändert.
Der Browser misst anschließend auf diesem Mandanten; ein zweiter Erstimport
entfällt.

Das Skript startet die Master-API erst nach dem Zero-Trust-Import und meldet
auf beiden Seiten `john.doe@test` an. Die JSON-Auswertung enthält die SHA-256
der Master-Referenz und kennzeichnet, ob der vollständige Vergleich lief.
Unter `artifacts` stehen die vor dem Import berechneten Prüfsummen der
Programme, DuckDB-Erweiterungen und SPAs. Bei Verzeichnissen gehen relative
Dateinamen und Dateiinhalte in die Prüfsumme ein. Während des Laufs dürfen
diese Eingaben nicht neu gebaut oder ausgetauscht werden.
Die Auswertung wird nur nach einem erfolgreichen Browserlauf geschrieben.
Temporäre Dienste und Bestände werden anschließend entfernt.

Der Netzwerknamespace darf nur Loopback enthalten. Die unveränderte Master-API
bindet an alle Adressen; dieser Test darf sie nicht nach außen erreichbar machen.
Die Titel und den Suchbegriff wie oben setzen. Anschließend auf die fertig
gebauten SPAs und lokalen Testprogramme verweisen:

```sh
python3 scripts/measure-seed-latency.py \
  --master-seed /pfad/master/seed_dev --master-api /pfad/master/sortsys-api \
  --zt-api /pfad/zerotrust/isolated-api --zt-store /pfad/sortsys-duckdb \
  --extensions /pfad/duckdb/extensions \
  --master-client /pfad/master/client --zt-client /pfad/zerotrust/client \
  --output /pfad/vergleich.json
```

Für eine Einzelprobe kann `SORTSYS_LATENCY_SAMPLES=1` verwendet werden. Erst
mehrere abwechselnde Durchläufe liefern brauchbare Vergleichszahlen. Der Import
zählt nicht zur gemessenen Zeit und hat ein eigenes Zeitlimit (`--seed-timeout`).
Ohne `--verify-data` ersetzt die Messung den Daten- und Replayvergleich nicht.

## Messpunkte

Gemessen wird ab der Bedienaktion bis zur sichtbaren Antwort. Die Anmeldung
endet am sichtbaren Einstellungslink. Beim ersten Aufruf und bei der Rückkehr
zur Projektliste zählt die Projektzeile; im Detail zählt die Überschrift des
Projekts. Bei gesetztem `SORTSYS_LATENCY_PROJECT_CONTACTS` misst
`detailWithContacts` auch die Zeit vom Öffnen des Projekts bis zur
Ansprechpartner-Schaltfläche mit der erwarteten Anzahl. Für den
Master-Musterbestand beträgt diese Anzahl `1`. Die Suche wartet auf einen neu
erschienenen Projekttreffer mit genau diesem Titel. Bei der Angebotsliste
zählt die Angebotszeile in der fertig geladenen Liste.
Beim Blättern lädt die Angebotsübersicht Kundennamen nur für die Angebote der
angeforderten Seite. Bei einer Textsuche berücksichtigt sie auch lesbare Kunden
von Angeboten außerhalb der aktuellen Seite, ohne das gesamte Verzeichnis zu
öffnen. Ein Test prüft diesen Fall und den Entzug der Kundenfreigabe. Die Suche
über den Angebotstitel bleibt nach dem Entzug möglich.
Beim Nachladen fordert die Liste die ersten vier Seiten als jeweils ein
zusammenhängendes Fenster an. Für 250 sichtbare Angebote genügen zwei
Abfragen mit 200 und 50 Zeilen, statt fünf Abfragen zu je 50 Zeilen.
Das beschreibt die Anzahl der Übersichtsabfragen, noch keine gemessene Ladezeit.
Beim Wechsel einer Auswahl gehört der nächste sichtbare Stream-Wert erst zum
neuen Abruf. In einer kleinen Chromium-Probe zeigte der gemeinsame React-Hook
vor dem Umbau noch den Titel des ersten Projekts unter der zweiten Auswahl.
Nach dem Umbau zeigte dieselbe Probe bis zum zweiten Abruf den Ladezustand.
Der erste Stream war abgemeldet und ein später Wert änderte die Ansicht nicht.
Dieser Test prüft die Zustandswechsel, nicht ihre Dauer.

Beim Öffnen des Angebots zählt die sichtbare GAEB-Dokumentfläche. In Zero
Trust muss auch der freigegebene Dokumentinhalt vollständig geladen sein.
Die Projektkennung aus der Detailadresse und die Angebotsnummer aus der
Liste müssen in allen Runden auf beiden Seiten übereinstimmen. Der Test gibt
beide Kennungen aus und bricht bei einer Abweichung ab. Das ersetzt nicht den
Abgleich des Musterbestands.

Die Gruppe **Projektarbeit** wird nach der Anmeldung außerhalb der Messung
aufgeklappt, falls sie geschlossen ist. Jede Runde nutzt einen frischen
Browserkontext. Die Rückkehr zur Projektliste (`revisitedList`) und das
erneute Öffnen desselben Projekts (`revisitedDetail`, optional
`revisitedDetailWithContacts`) nutzen denselben Kontext. Das zeigt, was
beim direkten Wiederaufruf aus dem Browsercache nutzbar ist. Anschließend
folgen Suche, Angebotsliste und Editor. Die Server bleiben zwischen Runden
aktiv; ein Server-Kaltstart wird nicht gemessen. Das Zeitlimit pro
Browseraktion beträgt standardmäßig 30 Sekunden. `SORTSYS_LATENCY_ACTION_TIMEOUT_MS`
setzt ein anderes Limit in Millisekunden, ohne einen fehlgeschlagenen Lauf
als Messwert zu zählen.

Die Ausgabe enthält Einzelwerte und das 50. und 95. Perzentil in Millisekunden. `pairedDifference` fasst die Differenzen (Zero Trust minus Master) innerhalb derselben Messrunde zusammen. Ein positiver Wert bedeutet eine langsamere Antwort in Zero Trust. Fehlende Ansichten oder Treffer brechen die Messung ab, statt als schnelle Antworten zu zählen. Für verwertbare Ergebnisse neben der Ausgabe auch Commitstände, Seed-Stand, Hardware und Browser-Version festhalten. Messungen in einer CPU-emulierten VM zeigen nur das Verhalten in dieser Umgebung.

## RPC- und Kryptodiagnose

Ein separater Lauf mit `SORTSYS_LATENCY_DIAGNOSTICS=1` verwendet dieselben
Browseraktionen und sichtbaren Endpunkte. Pro Schritt zählt er HTTP-RPCs
zur jeweiligen Testinstallation. Eine durch Komma getrennte Prozedurenliste
steht für einen gemeinsamen HTTP-Aufruf. Die Diagnose zählt Aufrufe und
Abschlüsse sowie Transportfehler, ohne Parameter, Header oder Inhalte
auszugeben.

`elapsedMs` je HTTP-Route addiert die Dauer abgeschlossener Aufrufe.
`rpcTiming.coveredMs` zählt überlappende Zeiträume nur einmal;
`peakConcurrent` gibt die größte Anzahl gleichzeitig laufender Aufrufe an.
Beide Werte berücksichtigen nur Aufrufe mit Zeitmessung, die im selben Schritt
begonnen haben und bis zum Messpunkt ohne Transportfehler abgeschlossen wurden.
Sie zeigen, wann RPCs liefen, nicht, welche Antworten die Ansicht aufhielten.

Für WebCrypto zählt sie unter anderem Signaturprüfungen, Entschlüsselungen,
Schlüsselimporte und -ableitungen im Hauptfenster. Arbeit in Workern und
WebAssembly zählt nicht dazu. Bei WebCrypto können Aufrufe aus dem vorherigen
Schritt noch im aktuellen Schritt enden. `elapsedMs` summiert die Dauer der
erfassten Abschlüsse; parallele Aufrufe können sich dabei überlappen.
`detailWithContacts` schließt `detail` ein. Die Diagnose protokolliert keine
Schlüssel oder Klartexte und liefert keine Bedienlatenz-Perzentile. Die
Bedienlatenz wird ohne diese Instrumentierung gemessen.

Mit `SORTSYS_LATENCY_WAIT_DASHBOARD=1` wartet der Test nach dem sichtbaren
Einstellungslink zusätzlich auf das Dashboard ohne Ladeanzeigen für Verlauf
und Aktivitäten. `dashboardAfterLogin` erfasst diesen Abschnitt getrennt.
So lässt sich der erste Aufruf der Projektliste nach einem sichtbaren
Dashboard mit dem direkten Wechsel vergleichen. Die Wartebedingung betrifft
nur die sichtbaren Bereiche; Hintergrundarbeit kann weiterlaufen. Werte aus
den beiden Abläufen nicht als eine Stichprobe zusammenfassen.

Weniger Kryptografieaufrufe sind für sich genommen kein Nachweis für schnellere
Bedienung. Der verworfene Cache für Chiffrat-Signaturen sparte in einer
Chromium-Probe mit 32 synthetischen Datensätzen Signaturprüfungen (kalt
64 → 40, warm 64 → 16). Die Dauer des Ablaufs aus Autorensuche und Öffnen
sank dabei aber nicht: Erneutes Framing und Hashing kosten ebenfalls Zeit.
Die Probe lief in der CPU-emulierten VM und ersetzt keinen App-Vergleich.

Für einen frischen Musterbestand startet `scripts/measure-seed-latency.py`
mit `--diagnostics-output /pfad/diagnose.json` nach der Zeitmessung einen
zweiten Browserlauf gegen dieselben Testinstallationen. Es importiert die
Daten nicht erneut. Zeitmessung und Diagnose stehen in getrennten Dateien.

Isolierte UI-Fixtures prüfen die Bedienung mit vorgegebenen API-Antworten; sie ersetzen diese Messung nicht. `SORTSYS_WEBAPP_BUILD_DIR` legt für getrennte Builds ein eigenes Ausgabeverzeichnis fest. Ist nur die Client-Buildstufe abgeschlossen, kann `scripts/ui/build-fixtures.mjs` mit `SORTSYS_UI_CLIENT_MANIFEST=1` und `SORTSYS_UI_ASSETS=<Ausgabeverzeichnis>/client` laufen. Dann stammen die Styles aus dem gebauten Client-Manifest. HTML-Hülle, Service Worker und Verbindung zum echten Server bleiben ungeprüft.

`python3 scripts/test-auth-browser.py <isolated-api> <sortsys-duckdb>
--extensions <DuckDB-Erweiterungen> --client <Ausgabeverzeichnis>/client`
prüft die gebaute Anwendung mit genau einer lokalen API und einem frischen
Testmandanten. Der Ablauf umfasst Anmeldung, Neuladen ohne Geräteschlüssel,
direkte Projektanlage und Abmeldung. Optional wählt `--chromium` eine
installierte Chromium-Datei. Der Funktionstest ist weder eine Messung noch
ein Ersatz für den Zwei-API-Test zur Nummernvergabe.

Mit `--scenario offer-retirement` prüft derselbe Runner die Freigabe und
Löschung eines eigenständigen Angebots. Die Variante `--revoke-on-peer`
startet eine zweite API am selben Testbestand. Sie entzieht die Löschfreigabe,
während Chromium den Bestätigungsdialog anzeigt. Der Dialog muss ohne
Seitenwechsel schließen. Das Angebot muss lesbar bleiben; der Browser darf
keinen Löschaufruf senden.

`SORTSYS_WEBAPP_MEASURE_BUNDLE=1` erhält das Vite-Manifest `client/.vite/manifest.json` auch nach einem erfolgreichen Build. Für ein Ausgabeverzeichnis außerhalb des Webapp-Verzeichnisses muss Node die Webapp-Abhängigkeiten auch von `<Ausgabeverzeichnis>/server` aus auflösen können. Für einen lokalen Vergleich kann vor dem Build `<Ausgabeverzeichnis>/node_modules` auf `sortsys-webapp-v2/node_modules` verweisen. React Router rendert dann die SPA-Hülle, bevor Workbox dieselbe Client-Ausgabe für den Service Worker einliest.

Bei einem Abbruch der SPA-Vorabdarstellung zuerst Import und Rendern getrennt prüfen. In der Test-VM dauerte der Import desselben Serverbundles rund 198 Sekunden mit Abhängigkeiten im freigegebenen Dateisystem und 3,4 Sekunden mit einer lokalen Kopie. Das Rendern nach dem Import dauerte rund 0,3 Sekunden. Diese Werte erklären das Überschreiten des Build-Limits in der VM; sie messen keine Browserinteraktion.

Ein getrennter Workbox-Test mit zwei kleinen Beispieldateien kam in derselben
VM auf 372 bzw. 387 Sekunden für den Modulimport. Danach dauerte die Erzeugung
des Service Workers in beiden Läufen rund neun Sekunden. Workbox sah im
ersten Lauf eine CPU und im zweiten 16. Das erzeugte JavaScript war bytegleich;
nur der temporäre Quellpfad in der Source Map des Service Workers wich ab.
Der Test grenzt den Zeitaufwand für diese Probe ein, ersetzt aber keinen
vollständigen Master-Build.

Mit vorgewärmten SSR-Imports erzeugte der unveränderte Master-Build von
`513058b` die SPA-Hülle in `build/client`. Alle 25 in der Hülle verlinkten
lokalen Ressourcen waren dort vorhanden. Das Master-Containerimage übernimmt
dieses Verzeichnis; der in `dist` erzeugte Service Worker gehört nicht dazu.
Für den Browservergleich wird deshalb `build/client` verwendet, ohne die
Ausgabe nachträglich zu ergänzen. Damit ist noch keine Bedienzeit gemessen.

## Zahlen in Tabellen formatieren

Mengen, Eurobeträge und Prozente verwenden pro Sprache je einen
`Intl.NumberFormat` wieder. Der Formatierer entsteht erst beim ersten Aufruf
in der jeweiligen Sprache. Tests vergleichen Präzision, negative Werte,
Null und Währungsanzeige mit der bisherigen Formatierung.

In einem Node-22-Mikrotest mit 25.000 Mengen je Sprache waren die Ergebnisse
identisch. `toLocaleString` mit Präzisionsoptionen benötigte rund 1.221 ms
für `de-DE` und 1.130 ms für `en-GB`; mit wiederverwendetem Formatierer
waren es 26 bzw. 25 ms. Das misst nur die Formatierung, nicht den Aufbau
einer Tabelle oder einen Seitenwechsel.

Die Angebotsliste und der kaufmännische Arbeitsbereich verwenden auch die
Währungsformatierer für Beträge und Einheitspreise erneut. Eine Stichprobe
mit 3.000 Beträgen in Euro, US-Dollar und Yen unter Bun in der emulierten VM
ergab dieselbe Anzeige. Die Formatierung dauerte rund 1.670 ms mit einem neuen
Formatierer pro Betrag und rund 110 ms mit Wiederverwendung. Das ist ebenfalls
kein Messwert für die Ansicht im Browser.

## Kostenzeilen chronologisch ordnen

Die Projektkosten berechnen Mikrosekunden und numerische Kennungen vor der
Sortierung je Zeile einmal. Ein Bun-Mikrotest mit synthetischen
Buchungszeilen verglich die vollständige Ausgabe mit der alten Berechnung.
Bei 400 Zeilen sank die Rechenzeit von rund 154 auf 50 ms, bei 4.000 Zeilen
von rund 674 auf 143 ms (je sechs abwechselnde Läufe in der emulierten VM;
der kleinere der beiden mittleren Werte). Dieser Test erfasst weder
Entschlüsselung noch Anzeige oder Bedienlatenz.

## Startpaket und Passwortanmeldung getrennt laden

Das frühere Client-Manifest enthielt die rund 413 kB große, base64-kodierte OPAQUE-WASM-Nutzlast schon in einem statischen Javascript-Import der Anmeldeseite. Auch Seiten, die lediglich öffentliche Schlüssel oder verschlüsselte Objekte prüfen, laden darüber dieselbe Bibliothek. Jetzt fordert erst der OPAQUE-Aufruf die Bibliothek an. Bei der normalen Passwortanmeldung läuft dieser Aufruf weiterhin im Browser-Worker. Die Parameter der Passwortableitung bleiben gleich.

Der Testclient für das wiederverwendbare Paket enthält im Browser-Einstieg 289 kB JavaScript ohne diese WASM-Nutzlast; der getrennte OPAQUE-Chunk enthält 430 kB. Diese Paketgrößen sind kein Vorher-Nachher-Vergleich der Webapp und keine Messung der Anmeldedauer.

Im Client-Manifest der Webapp vor dem Separieren des Archivimports ergab sich der folgende Vergleich. Pro Einstieg werden die Datei selbst und ihre statischen JavaScript-Imports jeweils einmal gezählt. CSS, Kompression und Dateien aus dynamischen Imports sind nicht enthalten.

| Einstieg | Vor dem Nachladen von OPAQUE | Danach |
| --- | ---: | ---: |
| App-Wurzel | 2.383.622 Byte | 1.962.088 Byte |
| Anmeldung | 2.295.132 Byte | 1.873.546 Byte |
| Projektliste | ca. 2,57 MB | 2.148.332 Byte |
| Angebotsliste | ca. 2,57 MB | 2.148.219 Byte |

Keiner dieser Einstiege hat noch eine statische Abhängigkeit zum OPAQUE-Chunk (421.638 Byte). Die Messung belegt weniger JavaScript beim Einstieg, nicht eine kürzere Anmeldung. Für die gemeinsame Laufzeit mit Master ist weiterhin der Browservergleich auf demselben Datenbestand maßgeblich.

Die Einrichtung lädt den Archivimport erst, wenn ein ausstehender Archivimport vorliegt. Im regulär gebauten Client bleiben seine statischen Imports (zusammen 1.875.722 Byte, einschließlich auch anderswo genutzter Module) aus der App-Wurzel, Anmeldung, Projektliste und Angebotsliste heraus. Die statischen Einstiege umfassen 1.898.286, 1.873.603, 2.148.420 und 2.148.312 Byte. Das ist eine Messung der Importketten; der Archivimport selbst wurde nicht im Browser ausgeführt.

Die Anmeldung und die Fachanwendung verwenden denselben Transport und dieselbe Sitzung. Die Fachanwendung wird auf der Anmeldeseite noch nicht benötigt. Nach der Trennung umfassen die statischen Imports der App-Wurzel 921.790 Byte und die der Anmelderoute 1.214.668 Byte (jeweils unkomprimiert, gemeinsam genutzte Dateien in beiden Werten enthalten). Die Projekt- und Angebotslisten bleiben mit 2.152.612 und 2.152.872 Byte ungefähr gleich groß. Diese Werte messen weder den Wechsel in die Fachanwendung noch den Download durch den Service Worker.

Der Service Worker lädt unabhängig davon Dateien für spätere Aufrufe vor. Der reguläre Produktionsbuild enthält 425 Precache-Einträge mit insgesamt 15.180.461 Byte. Der 2,74 MB große Editor-Chunk liegt über Workbox' Standardgrenze und ist nicht im Precache. Chromium konnte nach der Aktivierung die Anmeldeseite offline öffnen; API- und PDF-Aufrufe erhielten keine Ersatzantwort aus der App-Hülle. Der Test verwendet keine Anmeldung am echten Server.

## Erste Aktivität auf dem Dashboard

Die kalte Aktivitätsabfrage liest den verschlüsselten Verlauf parallel zum
aktuellen Berechtigungsstand. Sie öffnet die Einträge erst nach der Prüfung.
Innerhalb derselben Seite öffnet sie identische, signierte Objektpakete nur
einmal. Ein verändertes Paket oder ein entzogener Zugriff darf das frühere
Ergebnis nicht wiederverwenden.

Ein Chromium-157-Vergleich in der emulierten VM prüfte die Produktionsbuilds
von `355e663` und `de869ef` auf demselben kleinen Zero-Trust-Testmandanten.
Nur der Aktivitätslesepfad unterscheidet die beiden Versionen. Jedes der zehn
Paare verwendete frische Browserkontexte und wechselte die Reihenfolge.
Beide Versionen zeigten dieselben drei Aktivitätseinträge.

| Messpunkt bis zum sichtbaren Eintrag | p50 vorher → nachher | Median der gepaarten Differenzen | Schnellere Paare |
| --- | ---: | ---: | ---: |
| Ab Dashboard-Adresse | 3.923 → 3.414 ms | −299 ms | 9 von 10 |
| Ab Klick auf Anmelden | 9.387 → 8.791 ms | −363 ms | 8 von 10 |

Der erste Messpunkt beginnt, sobald der Test die Dashboard-Adresse erkennt,
nicht zwingend beim ersten Request der Ansicht. Die Messung zeigt die Wirkung
beider Änderungen zusammen, keinen Geschwindigkeitsvergleich mit Master.
In zwei getrennten Diagnosepaaren blieben die WebCrypto-Zähler im Hauptfenster
gleich (je 53 Signaturprüfungen und 17 Entschlüsselungen). Die Beschleunigung
belegt daher für dieses kleine Beispiel nicht weniger Kryptografie.

Für eine Wiederholung in `sortsys-webapp-v2` die beiden `build/client`-Ordner
an `node scripts/e2e/activityLatency.browser.mjs` übergeben. Der Test erwartet
eine isolierte API und ein Testkonto (`SORTSYS_DISPOSABLE_AUTH_TEST=1`,
`SORTSYS_AUTH_E2E_API`, `SORTSYS_AUTH_E2E_USERNAME`, `SORTSYS_AUTH_E2E_PASSWORD`).
`SORTSYS_LATENCY_PROJECT` bezeichnet den erwarteten Aktivitätstitel. Für die
Messung `SORTSYS_LATENCY_SAMPLES` setzen; mit `SORTSYS_LATENCY_DIAGNOSTICS=1`
in einem getrennten Lauf nur RPC- und WebCrypto-Zähler ermitteln.

## Schlüsseldefinitionen nach der Veröffentlichung gemeinsam lesen

Beim Anlegen oder Rotieren von Schlüsseln prüft der Browser die tatsächlich gespeicherten Definitionen, auch wenn die Schreibantwort ausgeblieben ist. Bis zu acht Definitionen werden in einem Aufruf statt einzeln abgerufen. Die API prüft alle Leserechte und Definitionen gegen denselben Speicherstand und antwortet nicht teilweise, wenn ein Bereich fehlt oder nicht lesbar ist. Der Browser prüft Anzahl, Reihenfolge und vollständige signierte Inhalte. Das spart Aufrufe; wie viel Zeit der vollständige Einrichtungs- oder Rotationsablauf dadurch gewinnt, wurde noch nicht gemessen.

Die isolierte Projektanlage am 21. November 2026 öffnete den Ereigniskanal
vollständig und las das Projekt nach einer frischen Anmeldung zurück. In
diesem Lauf entfielen rund 79 Sekunden auf die Schlüsselveröffentlichung,
23 Sekunden auf die beiden Definitionsabfragen und 9 Sekunden auf die
Speicherung der Projektdaten. Die Werte stammen aus dem direkten API-Lauf
in der emulierten VM, ohne Chromium. Die Laufzeit lässt sich weder dem
Ereigniskanal allein zurechnen noch mit der Bedienlatenz von `master`
vergleichen.

Der Chromium-Lauf mit der gebauten Webapp (`r37xpNMLKjdOvJPJW`) wechselte nach
dem Speichern auf die neue Projektroute und zeigte den Titel auch nach dem
Neuladen. Nach dem Abmelden verlangte dieselbe Route erneut eine Anmeldung.
Vom Absenden bis zur Navigation vergingen in der emulierten Test-VM 294,176
Sekunden. Der Diagnoselauf erlaubte dafür bis zu 420 Sekunden; ein früherer
Lauf mit 240 Sekunden war noch in der Projektliste. Weder dieser Einzelwert
noch die unterschiedlichen Testlimits belegen eine Verbesserung. Ein
Vergleich mit `master` auf identischem Bestand steht aus.

## Projektliste der Einsatzplanung

Beim erneuten Öffnen der Einsatzplanung kann die App die bereits geprüfte
Projektliste aus dem Arbeitsspeicher lesen. Dafür muss sie nicht auf einen
anderen laufenden Datenabruf warten. Ändert sich die Freigabe oder der
Datenstand, prüft die Datenlaufzeit die Liste erneut. Ein Regressionstest
hält einen anderen Abruf an und prüft, dass die Liste vorher zurückkehrt.
Auch der Kalender liest bereits geprüfte Einsätze und Nichtverfügbarkeiten,
ohne auf die gemeinsame Warteschlange zu warten. Der Test hält einen anderen
Abruf an und verlangt dieselben Kalendereinträge wie zuvor. Die Prüfungen bei
geändertem Datenstand oder Rechteentzug bleiben bestehen. Die Tests messen
nicht die Zeit bis zur sichtbaren Planung.

Die Reihenfolge weicht noch von Master ab: In Zero Trust zählen bisher nur
Anlage- und Änderungszeit des Projekts. Auf dem festen Musterbestand ergab die
Master-Abfrage für sichtbare Aktivitäten in einer lokalen PostgreSQL-Instanz
fünf andere offene Projekte als die Sortierung nach Projektzeitpunkten allein.
Mit Zugriff auf die Finanzhistorie liefern Projektbuchungen die fünf jüngsten
Zeitpunkte. Ohne diesen Zugriff zählen stattdessen ältere Vorgangsereignisse
derselben Projekte. Der Vergleich verwendet COPY-Daten und misst keine
Browserlatenz. Für dieselbe Reihenfolge muss der Zugriff auf Ereignis und
Projektkontext geprüft werden. Eine globale Verlaufsabfrage für jede
Projektliste würde auch Projekte ohne neue sichtbare Ereignisse ausbremsen.

## Projektansicht und Exporte

Die Detailansicht kann bereits geprüfte Projektstammdaten aus der Liste
anzeigen, ohne auf eine gleichzeitig laufende Aufbereitung anderer
Datenbereiche zu warten. Der Projekttest hält diese Arbeit absichtlich an und
prüft, dass Liste und Detail trotzdem die richtigen Stammdaten liefern.

Die Projektübersicht liest nur die zugeordneten Kontakte statt des gesamten
Adressbuchs. Im Master-Musterbestand hat jedes der 77 Projekte einen
zugeordneten Kontakt bei insgesamt zehn Adressen. Ein Test prüft den
gezielten Abruf, die Anzeigereihenfolge und die Bezeichnungen. Ändert sich
der Projektstand während des Abrufs, liefert die Abfrage keine alten
Zuordnungen. Die Änderung reduziert die Zahl der zu öffnenden Adressen;
eine Messung der Ladezeit auf identischem Bestand steht aus.

Beim Wechsel zu einem anderen Projekt zeigt die App einen Ladehinweis statt
der vorherigen Projektansicht. Die Regieberichtsliste und ihre Exportaktionen
verwenden dieselbe laufende Abfrage. Der Kosten-Tab öffnet den Lieferscheinexport
bei lesbaren Lieferscheindaten dieses Projekts. Erst nach Auswahl des Zeitraums
liest der Export die Lieferscheine. Gibt es für den Zeitraum keine Belege,
meldet das der Exportdialog. Die Anzahl der Abfragen ist damit kleiner; eine
Messung der sichtbaren Ladezeit steht aus. In Chromium prüfen nachgestellte
Antworten die Lade-, Fehler- und Leerzustände der Regieberichte. Der Test für
den Lieferscheinexport prüft außerdem, dass vor der Zeitraumwahl keine
Lieferscheine angefragt werden.

Beim Anlegen eines Aufmaßes, einer Preisanfrage oder einer Kalkulation liest
die Auftragsauswahl nur die geprüften Vorgangsköpfe. Auch ein Auftrag
außerhalb der ersten 200 Vorgänge bleibt auswählbar. Die Liste beginnt wie
bisher mit dem neuesten passenden Auftrag. Das GAEB-Dokument wird erst für
den gewählten Auftrag geöffnet. Die Weitervergabe lädt weiterhin die bereits
vergebenen Positionen für ihre Auswahlprüfung. Ein Adaptertest deckt Aufträge
jenseits der ersten Seite ab. Die Chromium-Tests für Preisanfrage und
Kalkulation prüfen, dass die Auftragsauswahl ohne Abruf der vollständigen
Vorgangsliste auskommt und ein bearbeitbares GAEB-Dokument entsteht.

## Seiten und historische Namen im Aktivitätsverlauf

Liefert eine Verlaufsseite neben einem übernommenen Ereignis auch dessen
Namensfacetten, prüft und öffnet der Client die verschlüsselten Pakete direkt.
Er ruft keinen Namen erneut ab, der bereits auf derselben Seite steht. Fehlt
die Facette auf der Seite, bleibt der Einzelabruf der ursprünglichen Revision.
Ein lokaler Test zeigt drei übernommene Änderungen ohne erneute
Namensabrufe. Ein zweiter prüft die ursprünglichen Namen an einer Seitengrenze.
Nach Rechteentzug verschwindet der historische Autorenname auch beim erneuten
Öffnen des Verlaufs.

Der Client führt geprüfte Seiten in der Reihenfolge des Journals zusammen.
Beim Nachladen sortiert und kopiert er nicht den gesamten bisherigen Verlauf.
Zusammengehörige Änderungen bleiben auch über eine Seitengrenze hinweg ein
Eintrag. Ein Test verteilt zwei Facetten derselben Änderung auf zwei Seiten
und prüft, dass die nächste Abfrage nach einer lokalen Änderung am angezeigten
Ergebnis wieder die ursprünglichen Daten liefert. Die Browserlatenz ist dafür
noch nicht gemessen.

## Musterbestände getrennt vom Bedienvergleich importieren

Bei der Übernahme von Personal, Projektstammdaten, Angebots- und
Werkzeugfacetten liest der Import bis zu 16 Bereiche gemeinsam vor. Fehlende Datensätze derselben
Seite werden in einem Vorgang gespeichert; höchstens vier Bereiche werden
gleichzeitig vorbereitet oder bestätigt. Der Schreibvorgang prüft weiterhin
den vorher gelesenen Stand jedes betroffenen Bereichs. Ein gemeinsamer Leselauf
prüft danach die exakten Paketsignaturen und bei vollständiger Kopie alle
Objekte des Bereichs. Beim Angebot prüft der Import gezielt das Objekt der
jeweiligen Facette; andere Objekte in diesem Bereich bleiben unverändert.
Schon identische Datensätze werden weder neu signiert noch erneut gespeichert.
Der Verweis auf die laufende Werkzeugbuchung teilt sich seinen Bereich mit
den Stammdaten des Werkzeugs. Der Import prüft beide Datensätze gegen
denselben Bereichsstand. Fehlen beide, werden sie gemeinsam veröffentlicht.
Die Listenabfragen ordnen freigegebene Kosten über den Schlüsselbereich zu,
ohne für jede Zeile die Liste aller Bereiche zu durchsuchen. Ein Test prüft,
dass dabei ein freigegebener Nullbetrag von nicht freigegebenen Kosten
unterscheidbar bleibt. Die Bedienlatenz wurde dafür noch nicht gemessen.

Der Projektdateiimport verwendet denselben geprüften Zugriffskontext für die
Metadaten aller Projekte eines Laufs. Die Dateien behalten eigene Prüfungen
für die verschlüsselten Blöcke. Ein lokaler Test liest nach der Übernahme ein
Original und sein Vorschaubild bytegenau zurück. Die Wiederholung ruft genau
eine Zugriffssicht ab und liest oder schreibt keine Dateiblöcke erneut.

Die API speichert die geprüften Chiffrate einer gewöhnlichen Veröffentlichung
jetzt in Gruppen statt einzeln. Für eine Gruppe gelten weiterhin höchstens 64
Pakete und 24 MiB kodierte Daten. Erst wenn DuckDB deren Prüfsummen bestätigt
hat, kann der Schreibvorgang die Verweise gemeinsam sichtbar machen. Die
Zugriffs- und Versionsprüfung bleibt Teil desselben bedingten Schreibvorgangs.
Ein früher Vollimportversuch brach beim Abruf im Katalogabschnitt mit
HTTP 503 ab. Ein späterer Lauf erreichte die Projektdateien ohne beobachteten
Transportfehler, endete aber mit `SIGKILL` vor dem fachlichen Vollvergleich.

Beim Einrichten der Bereiche wird die signierte Zugriffsrichtlinie einmal pro
Aufruf ausgewertet. Zuvor wurde sie für jede angefragte Aktion erneut zerlegt.
Eine isolierte Probe in der Test-VM mit 500 Regeln und 501 Bereichen traf
dieselben Entscheidungen in rund 52 Millisekunden statt 43 Sekunden. Diese
Messung enthält weder Netzaufrufe noch Veröffentlichung oder Bestätigung der
Bereichsschlüssel.

Die gezielten Tests prüfen Gruppengröße, Bereichsstände, Quellbeleg und die
Ablehnung abweichender Zielinhalte. Der vollständige Musterimport und seine
Wiederholung müssen davon getrennt gegen die Master-Referenz geprüft werden.
Die Importdauer ersetzt keine Messung der Bedienlatenz.

In einer separaten Lagerprobe veröffentlichte die erste API-Instanz 320
signierte Produktpakete. Die zweite las sie in zehn Gruppen von je 32 Paketen
und prüfte jeden Lagerbeleg. In diesem seriellen Lauf trat der zuvor
beobachtete Zeitablauf bei `/metadata/validate` nicht auf. Ab dem Staging
wartete die längste der 38 Validierungen 1,35 Sekunden auf den Store; die
einzelnen Prüfschritte dauerten jeweils höchstens 0,36 Sekunden. Die Ursache
der früheren Ausfälle und das Verhalten unter Last bleiben offen.

Für den nächsten Importlauf zeichnet `SORTSYS_STORE_METADATA_TRACE=1` die
Phasen von punktuellen Metadatenabfragen und Inventarscans auf. Eine lokale
laufende Nummer verbindet den Eintritt in den Handler nach dem Einlesen der
Anfrage, die Übernahme der Datenbankverbindung und das Ende der Datenbankarbeit.
Die zweite Phase enthält die Wartezeit, die dritte die Bearbeitungszeit. Die
Zeit bis zu den HTTP-Antwortheadern eines fehlgeschlagenen Abrufs steht separat
im Protokoll der isolierten API (`SORTSYS_ISOLATED_API_QUACK_TRACE=1`). Diese
Protokolle enthalten keine Kennungen fachlicher Objekte oder Inhalte. Für
Validierungen bleibt `SORTSYS_STORE_VALIDATE_TRACE=1` zuständig. Keine dieser
Messungen ändert Zeitlimits oder Wiederholungen.

Im Gesamttest der vorbereiteten Veröffentlichungen bestanden der direkte
Paar-Commit und seine Wiederholung. Danach brach `zerotrust.objects.stage`
beim Vorbereiten von 320 Paketen mit HTTP 503 ab. Im Wiederholungslauf am
22. November identifizierte die API den Aufruf als `/metadata/validate`: Vor
den Antwortheadern vergingen 61,8 Sekunden. Das Store-Protokoll zeigt zu
Beginn dieses Zeitfensters eine Prüfung mit 1 ms Wartezeit und rund 324 ms
Bearbeitungszeit. Drei weitere Prüfungen erreichten den Datendienst erst
nach der Fehlermeldung. Für diese Messungen fehlen durchgehende Anfragemarker;
sie belegen weder eine 60 Sekunden dauernde Datenbankprüfung noch eine
bestimmte Ursache im HTTP-Pfad.

Die beiden In-Process-APIs dieses Tests geben mit
`RUST_LOG=sortsys_api::control=warn,sortsys_store::client=debug,sortsys_store::remote=debug`
zusätzlich technische Fehler aus dem Kontroll- und Chiffratpfad aus. Mit
`sortsys_api::zerotrust_test=debug` messen sie außerdem die Paketprüfung vor
dem HTTP-Aufruf und markieren Weiterleitung und Antwort im Testproxy. Eine
Einzelmessung desselben unoptimierten Kryptocodes unter QEMU benötigte für
64 Signaturprüfungen 7,5 Sekunden. Das ist ein Hinweis auf Arbeit im
gemeinsamen Testprozess, aber kein Nachweis für die Ursache des Timeouts
oder eine Aussage zur Produktionslatenz. Die neuen Marker sind nur im
Test-Build enthalten.

Mit diesen Markern ließ sich der Rückweg eingrenzen: Der Testproxy leitete
eine Validierung um 12:13:51,735 UTC weiter. Der Store bearbeitete sie, doch
der Proxy lieferte ihre Antwort erst nach den drei weiteren Prüfblöcken von
je 64 Paketen aus, rund 56 Sekunden später. Der Lauf bestand danach die
Veröffentlichung der 320 allgemeinen Objektpakete samt Wiederholung und
die gemeinsame Veröffentlichung von Daten und Richtlinie. Beim Lagerteil
trat die Verzögerung erneut auf: Eine um 12:33:50,305 UTC weitergeleitete
Validierung war im Store nach rund 0,22 Sekunden bearbeitet. Der Proxy
lieferte ihre Antwort erst nach rund 118 Sekunden aus. Zwei Aufrufe
meldeten einen Timeout vor den HTTP-Headern; die Lagerprobe brach ab.

Beide APIs und ihre Proxys teilen sich in diesem Test einen asynchronen
Ausführungsthread. Die Prüfung der Umschlagsignaturen je Staging-Teil
läuft deshalb jetzt in einer auf vier gleichzeitige Aufgaben begrenzten
Worker-Gruppe. Metadatenprüfung und Veröffentlichung behalten ihre
Berechtigungs- und Versionsprüfungen. Die Messung ist kein Nachweis für
das Verhalten außerhalb dieses Testaufbaus.

Ein Einzeltest bestätigt, dass der Worker gültige Pakete unverändert
zurückgibt und ein Paket mit manipulierter Signatur ablehnt. Im Vergleichslauf
mit Worker gab es bei 518 protokollierten Validierungen keinen Metadaten-Timeout.
Die zuvor blockierte Validierung im Lagerteil kam nach 0,25 statt 118 Sekunden
zurück. Der Peer las alle 320 Lagerpakete in zehn `getMany`-Aufrufen und
prüfte die einzelnen Lagerbelege. Anschließend bestand auch die GAEB-Probe
für gebündelte Leseaufrufe. Das äußere Zeitbudget der emulierten Probe lief
danach ab. Ein erneuter serieller Lauf bestand auch die abschließenden
Rust-Prüfungen (2.243 Sekunden unter QEMU, 648 protokollierte
Validierungsantworten ohne Timeout). Dazu gehören die gebündelte Auflösung
von Speicheradressen und Änderungsständen, zehn Abrufe mit je 32
Lageradressen sowie GAEB-Replay über die zweite API. Die Laufzeit des Tests
misst nicht die Bedienlatenz im Browser.

Der getrennte Wiederherstellungstest mit zwei API-Prozessen exportierte die
verschlüsselte Sicherung. Danach brach er bei der Geräterückgabe mit HTTP 409
ab. Der Test hatte die Rückgabe bereits vor der langen Vorbereitung des
Sicherungsstands signiert; die API akzeptiert einen neuen Rückgabeauftrag
nur innerhalb von fünf Minuten. Der Test löst die Rückgabe jetzt nach dem
Export über das Mitgliedskonto aus. Die API-Frist bleibt unverändert. Die
Aktivierung und ihre Wiederholung sind in diesem Lauf nicht belegt.

Im Wiederholungslauf bestand die Rückgabe nach dem Sicherungsexport. Danach
brach der Rust-Test nach rund 44 Minuten ab: Die Wartezeit für die Prüfung
der vorbereiteten Kopie war kürzer als die Frist des gesamten Testskripts.
Beide Seiten des Prüfschritts verwenden jetzt die Frist des Testskripts.
Im nächsten Lauf bestätigte die zweite API die vorbereitete Kopie, und das
Skript meldete die Freigabe zur Speicherprüfung. Nach 5.040 Sekunden lief
das Gesamttestbudget ab, bevor Speicherprüfung und Aktivierung nachgewiesen
waren. Für langsame emulierte Läufe kann `SORTSYS_NATIVE_TEST_TIMEOUT_FACTOR`
die äußere Testfrist nun bis zum 24-Fachen vergrößern. Ohne diese Einstellung
bleibt das Testlimit unverändert. Keine RPC-Frist wurde geändert.

Einige Bun-Fixtures für Kosten und Tagesberichte geben eine eigene Frist an,
die `bun test --timeout` nicht überschreibt. In einer emulierten Umgebung
skaliert `SORTSYS_FIXTURE_TIMEOUT_FACTOR` diese Frist explizit, höchstens auf
das 24-Fache. Ohne die Variable gelten dieselben Testfristen wie zuvor.

## Trefferreihenfolge getrennt prüfen

Die Präfixsuche im Katalog und die Teilstringsuche bei Vorgängen verwenden
dieselbe Groß-/Kleinschreibung wie die PostgreSQL-Referenz mit `C.UTF-8`.
Ein großes Sigma zählt als `σ`, nicht als `ς`; `İstanbul` wird auch mit
`istan` gefunden. Zehn Referenzfälle prüfen Treffer und Ausschlüsse,
einschließlich `_` als Platzhalter für genau ein Zeichen.
Die Dateisuche verwendet dieselbe Kleinschreibung für ihre Lexeme. Der
Dateivergleich liefert für `inventar` und `οσ` dieselben Treffer wie
PostgreSQL und schließt `ος` im Beispiel mit `ΟΣ` aus.

Für `bun scripts/e2e/document-search-parity.ts` in `sortsys-webapp-v2` muss `psql` über `PGHOST`, `PGPORT` und `PGDATABASE` eine lokale Testdatenbank erreichen. Der Vergleich verwendet ausschließlich synthetische Dateinamen und Texte. Er meldet Treffer-IDs in Rangreihenfolge für die PostgreSQL-Abfrage aus Master und die lokale Zero-Trust-Suche. Bei gleichem Rang verwenden Test und Anwendung das jüngste Änderungsdatum und danach die höchste numerische Dateikennung. `--require-parity` lässt den Lauf bei einer Abweichung fehlschlagen. Der Test misst weder Ladezeiten noch OCR oder Ausschnitte.

Mit PostgreSQL 18.3 stimmen zwölf von zwölf Abfragen in Treffern und
Reihenfolge überein, statt zunächst acht. Die wörtliche Alternative schließt
zusätzliche Treffer bei Phrasen und Ausschlüssen ein. Qualifizierte Begriffe
wie `Stahl.pdf` bleiben zusammen, und mehrere passende `OR`-Zweige zählen
zur Relevanz. Der Test prüft auch kombinierende Zeichen, Vollbreitenzeichen
und zwei Dateizeitpunkte innerhalb derselben Millisekunde. Er belegt weder
allgemeine Gleichwertigkeit der Relevanzberechnung noch Browserlatenz.

Der erweiterte Vergleich enthält sechs Adress- und Pfadabfragen. Er erreicht
jetzt 18 von 18 Übereinstimmungen statt 14. Bei einer Webadresse mit Pfad
erfasst die lokale Suche die Adresse, den Host und den Pfad getrennt. So
findet etwa die Suche nach dem Host auch eine Datei, in der nur die vollständige
Adresse steht. Die Suche behandelt das Protokoll nicht als eigenes Wort.

Mit E-Mail-Adressen im Dateinamen und im Dokumenttext prüft derselbe
Vergleich 23 Abfragen. Vor der Korrektur stimmten 20 Ergebnisse überein,
danach alle 23. Eine Adresse bleibt ein Suchwort: Weder ihr Host noch der
Teil vor dem `@` ist ein eigener Treffer. Ein Punkt am Satzende gehört
nicht zur Adresse. Ein separater Test prüft die Markierung im Ausschnitt.

Der Vergleich enthält außerdem gemischtsprachige Abfragen und einen
Ausschluss mit gebeugtem Wort. Die lokale Suche prüft einen `AND`-Zweig
jeweils mit den deutschen oder den englischen Suchstämmen. Sie kombiniert
nicht etwa den deutschen Stamm von `Mäuse` mit dem englischen Stamm von
`painted`, wenn in keiner der beiden Varianten alle Suchwörter passen.
Beide Varianten durchsuchen die Stämme aus beiden Textwörterbüchern.
Die Vergleichsfälle prüfen auch `Geländer-Anschluss` mit und ohne Anführungszeichen.
Die Suche erfasst das zusammengesetzte Wort und seine einzelnen Teile an
aufeinanderfolgenden Positionen. Dadurch ist `Geländer Anschluss` kein Ersatz
für das gesuchte Bindestrichwort. `Geländer - Anschluss` findet dieselben
Dateien wie Master; in der kleinen Gegenprobe sortiert Master aber die Datei
ohne „Anschluss“ zuerst, die lokale Suche zuletzt. Die allgemeine
Relevanzberechnung bleibt offen.
Insgesamt stimmen im Standardlauf 41 Abfragen in Treffern und Reihenfolge
überein. Dazu zählen Dateinamen mit Umlauten: Beide Suchpfade indexieren
`Mörtel.pdf` als zwei Wörter und `mörtel12.pdf` am Stück.
Auch `/planung/halle.dwg` bleibt nach einem Trennzeichen einschließlich
des führenden Schrägstrichs suchbar. Der Punkt am Satzende gehört nicht zum
Pfad. Die Suche nach `/halle.dwg` findet keinen bloßen Ausschnitt aus
`/vorentwurf-/halle.dwg`.

Klammern, `!` und `&` trennen Suchwörter außerhalb von Anführungszeichen,
ohne selbst etwas auszuschließen oder zu gruppieren. `Geländer(-Anschluss)`
erkennt das Minus als Ausschluss; `Geländer!OR Anschluss` erkennt `OR` auch
ohne Leerzeichen nach dem Ausrufezeichen. Die literale Alternative bleibt
erhalten. `--probe-web-syntax` vergleicht 15 solcher Abfragen mit Master.
Alle 15 liefern dieselbe Treffermenge, zehn auch dieselbe Reihenfolge.
Bei fünf Ausschlussvarianten bleibt ein Rangunterschied. Bei
`Geländer OR_Anschluss` erscheinen jetzt auch lokal beide Treffer, weil
das englische Wörterbuch `or` als Stoppwort weglässt.
`--require-hit-parity` prüft nur die Treffermenge; `--require-parity`
prüft zusätzlich die Reihenfolge.

Eine separate Gegenprobe auf sieben synthetischen Dateien kombiniert `OR`
und Minuszeichen mit Satzzeichen. Nach dem Abgleich von `!` und `&`
unterschieden sich noch 133 von 1.024 Treffermengen, zuvor waren es 225. Die Probe
vergleicht keine Ränge und liefert keinen Messwert zur Bedienzeit.

`--probe-stop-words` prüft fünf Abfragen auf einem eigenen kleinen Bestand.
Mit den deutschen und englischen Listen aus PostgreSQL 18.3 stimmen alle
fünf Trefferlisten und Ränge überein, vorher waren es zwei. `und Geländer`
findet „Geländern“, `"Fenster und Halle"` findet „Fenstern der Halle“.
Ein Stoppwort im Inneren einer Phrase zählt für den Abstand, muss aber
nicht wörtlich im Text stehen. Am Rand bildet es keinen Anker. Die wörtliche
Suche im Dateinamen bleibt unverändert.

Die lokale Suche ordnet die Suchterme pro Abfrage nach ihrem letzten Lexem.
Pro Wortposition liest sie für Dateinamen höchstens eine und für den
Dokumenttext höchstens zwei Kandidatenlisten. Treffen beim selben Wort zwei
unterschiedliche Stämme zu, hält sie deren gemeinsame Liste in einem
begrenzten Zwischenspeicher. Die Wortpositionen für Phrasen und die Bewertung
werden weiterhin pro Treffer geprüft.

Eine Paarmessung unter QEMU mit 304 synthetischen Dokumenten verglich diese
Zuordnung mit dem bisherigen Durchlauf durch alle Suchterme. Nach einer
Aufwärmrunde wurden je sechs Durchläufe mit leerem und mit gefülltem
Token-Cache gemessen. Treffer, Ränge und Ausschnitte waren identisch.

| Abfrage | Leerer Cache, vorher → nachher | Gefüllter Cache, vorher → nachher |
| --- | ---: | ---: |
| Einzelwort | 699 → 673 ms | 218 → 212 ms |
| Phrase mit Alternative und Ausschluss | 946 → 841 ms | 430 → 359 ms |
| 50 Alternativen | 1.715 → 764 ms | 1.270 → 299 ms |

Das sind Medianwerte für die lokale Auswertung, keine Browser- oder
Netzwerklatenzen. Der Seed-Vollimport lief parallel auf anderen Kernen.

Eine CPU-Probe unter QEMU mit 304 synthetischen Dokumenten, einer
Aufwärmrunde und neun Durchläufen in wechselnder Reihenfolge ergab folgende
Medianwerte. „Erste Abfrage“ beginnt mit einem leeren Token-Cache. Die
Folgeabfragen nutzen denselben Token-Cache mit jeweils neuen Suchtermen.

| Stand | Erste Abfrage | Sechs Folgeabfragen |
| --- | ---: | ---: |
| Zwischencommit | 181 ms | 167 ms |
| Suchkorrekturen ohne Kandidaten-Cache | 199 ms | 173 ms |
| Suchkorrekturen mit Kandidaten-Cache | 181 ms | 132 ms |

Treffer, Ränge und Ausschnitte waren mit und ohne Kandidaten-Cache
identisch. Die isolierte Seed-Probe lief parallel auf anderen Kernen.
Ein Vergleich im Chromium mit demselben Bestand in beiden Anwendungen fehlt.

In einer weiteren Paarmessung kostete die Adresserkennung zunächst 206 statt
173 ms für die erste Abfrage und 144 statt 130 ms für sechs Folgeabfragen.
Mit eigenem Regex-Cursor pro Suche statt `matchAll` sank die Zeit gegenüber
derselben Adresserkennung in einem separaten Lauf von 223 auf 197 ms und
von 156 auf 135 ms. Treffer, Ränge und Ausschnitte blieben dabei gleich.
Die absoluten Werte schwanken zwischen den Läufen; sie taugen nicht als
Nachweis für die Bedienlatenz.

Eine Paarmessung nach der Korrektur für E-Mail-Adressen und Sprachvarianten
ergab 221 statt 234 ms für die erste Abfrage und 158 statt 166 ms für sechs
Folgeabfragen. In diesem Korpus blieben die Treffer-IDs gleich. Die Probe
vergleicht keine Ausschnitte und enthält keinen E-Mail-Text.

Eine lokale PostgreSQL-WASM-Instanz (PGlite 0.5.17) konnte die Master-Abfrage
ausführen, benötigte aber rund 15,7 MB unkomprimierte WASM- und Datendateien
sowie in zwei Proben 3,0 bis 3,5 Sekunden bis zur Bereitschaft. Mit 304
synthetischen Dateien kostete der Vektoraufbau weitere 0,6 Sekunden. Danach
dauerten Suchabfrage, Rangfolge und Ausschnitte für bis zu 25 Treffer 75 bis
142 ms. Der gesamte Node-Prozess belegte am Ende 471 MiB (RSS, kein Browserwert).

Im Chromium der Projekt-VM war PGlite auch für eine einzelne Abfrage nicht
einsatzbereit. Mit 64 MiB Anfangsspeicher blieb der Worker nach dem Laden der
WASM-Dateien im Start hängen. Mit einem vorinitialisierten, leeren 4,5-MB-Abbild
meldete PGlite `shmctl: no such segment 1`, danach stürzte die Browserseite ab.
Das bestimmt weder die Absturzursache noch die Laufzeit auf anderer Hardware.
PGlite wurde nicht als Anwendungsabhängigkeit hinzugefügt.
