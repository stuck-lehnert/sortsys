# Dokumente finden

Unter **Dokumente** lassen sich Dateinamen und ausgelesene Texte aus freigegebenen
Projektanhängen gemeinsam durchsuchen. So findet etwa `Wand Fenster` einen
Ausführungsplan, in dem „Wände“ und „Fenster“ vorkommen. Die Suche berücksichtigt
deutsche und englische Wortformen. Ein abgeschnittener Begriff wie `Stah`
liefert keinen bloßen Wortanfangstreffer auf „Stahl“. Wie in Master prüft die
Suche neben den Suchoperatoren auch eine wörtliche Alternative: Sie verlangt
alle Wörter der Eingabe als indexierte Begriffe, ohne Reihenfolge oder
Ausschluss. Ein Dateiname wie `Anlage.pdf` zählt als zusammenhängender Begriff.

| Eingabe | Ergebnis |
| --- | --- |
| `Fenster abdichten` | Beide Begriffe kommen im Dateinamen oder Text vor. |
| `"rote Fenster"` | Die Phrasensuche berücksichtigt Wortformen; die wörtliche Alternative findet auch „rote alte Fenster“. |
| `Fenster OR Türen` | Mindestens einer der Begriffe kommt vor. |
| `Stahl -Beton` | Der Suchoperator findet Stahl ohne Beton. Die wörtliche Alternative findet auch Dokumente mit beiden Wörtern. |

Dateinamentreffer erhalten ein höheres Gewicht. Im Dokumenttext werden nahe
beieinanderliegende Suchwörter bevorzugt; häufige Wiederholungen erhöhen die
Bewertung nur begrenzt. Bei gleicher Bewertung entscheiden Änderungsdatum und
Kennung. Bei einer `OR`-Suche bestimmen die vollständig passenden Alternativen
den Rang. Der Ausschnitt zeigt die am besten passende Stelle im Dokumenttext
und hebt die Wörter der gewählten Alternative hervor. Ein Treffer allein im
Dateinamen erscheint ohne Textausschnitt. HTML und andere Zeichen aus dem
Dokument bleiben gewöhnlicher Text.

## Durchsuchbare Inhalte

Beim Hochladen und beim Speichern einer neuen Version liest der Browser den
eingebetteten Text von PDFs aus. Bei eingescannten Seiten erkennt er deutschen
und englischen Text lokal. So bleibt etwa ein gescannter Lieferschein auch über
eine Materialbezeichnung auffindbar. Seiten mit eingebettetem Text und Scans
können in derselben Datei vorkommen. Für die Texterkennung lädt der Browser die
Sprachmodelle bei Bedarf von derselben Anwendung. Seitenbilder und Text gehen
dabei nicht an einen externen Dienst. Bei Word-Dateien (`DOCX`) erfasst er den
Dokumenttext, bei PowerPoint-Dateien (`PPTX`) den Folientext. In Excel-Dateien
(`XLSX`) liest er gespeicherte Zellwerte. `TXT` und `CSV` sind bei UTF-8-Kodierung
ebenfalls durchsuchbar.

Bei E-Mails im Format `EML` oder `MSG` erfasst der Browser Betreff, Absender,
Empfänger und Nachrichtentext. So lässt sich eine Materialfreigabe auch finden,
wenn die Projektdatei nur „E-Mail.msg“ heißt. Externe Bilder werden nicht
geladen. Inhalte eingebetteter Anhänge
sind durchsuchbar, wenn diese Dateien separat als Projektanhänge abgelegt
werden und ein unterstütztes Textformat haben.

Der Browser verschlüsselt den Text mit den Metadaten der zugehörigen Version.
Nach dem Speichern einer neuen Fassung zeigt die Suche nur deren Text. Wenn die
lokale Texterkennung fehlschlägt, bleibt bereits ausgelesener PDF-Text erhalten.
Ältere Dateien werden nicht nachträglich im Hintergrund verarbeitet. Dateien
ohne ausgelesenen Text bleiben weiterhin über den Dateinamen auffindbar.

Eine Dateifreigabe öffnet keine Projektstammdaten. Fehlt deren Leserecht, erscheint
der Treffer ohne Projektbezeichnung. Ein Klick auf den Treffer öffnet die Datei
in der eingeschränkten Ansicht **Projektanhänge**. Dateien aus nicht
freigegebenen Bereichen liefern weder Treffer noch Ausschnitte.

Die API erhält verschlüsselte Datensätze und technische Kennungen. Suchbegriffe,
Dateinamen und Ausschnitte bleiben im Client. Die Seite hält die Suchanfrage
im Arbeitsspeicher. Nach dem Neuladen beginnt die Suche mit einem leeren Feld.
Bei der Suche in einem Projekt fordert der Browser den Berechtigungsnachweis
und die erste Dateiseite zusammen an.
Die Suche über mehrere Projekte lädt Dateisammlungen gebündelt. Treffen
Anfragen für Folgeseiten gleichzeitig ein, verarbeitet die API sie ebenfalls
in einem Sammelabruf. Für jede Seite prüft sie den Stand der zugehörigen
Sammlung. Bei einer Folgesuche kann die API bis zu 16 Sammlungsabfragen im
selben Schritt wie den bereits bekannten Berechtigungsstand prüfen. Hat sich
dieser geändert, erhält der Browser zuerst das aktuelle Verzeichnis der
Bereiche und wählt die Abfragen neu aus.

Hat sich eine bereits geladene Dateisammlung geändert, liefert die API ein
Verzeichnis mit den Objektkennungen und Hashes der aktuellen Chiffrate. Der
Browser lädt nur Fassungen mit einem neuen Hash und prüft die Signaturen
einschließlich der Löschsignaturen. Ändert sich der Sammlungsstand während
des Abrufs, liest der Browser die Sammlung aus einem neuen Stand vollständig
ein. Auch beim ersten Öffnen lädt er die freigegebenen Dateidaten vollständig.

DuckDB prüft die Dateidaten und Ordnerbeziehungen in einer lokalen
Transaktion. Der Browser verwendet dieselbe
DuckDB-Instanz für weitere Prüfungen und rollt die Prüfdaten nach jeder
Transaktion zurück.
Ein Wechsel der Freigaberichtlinie oder das Sitzungsende schließt die Instanz.

Die Textauswertung läuft in einem eigenen Worker. Er hält Textblöcke,
Wortformen und Textpositionen des geprüften Bestands in einem begrenzten
Arbeitsspeicher. Beim Ändern der Suchbegriffe verwendet er bereits
übertragene Blöcke weiter. Für vollständig zerlegte Texte hält er eine
Wortliste bereit. Fehlt in jeder Suchalternative mindestens ein Pflichtbegriff,
muss der Worker den Text nicht noch einmal nach Wortpositionen durchsuchen.
Für mögliche Treffer prüft er weiterhin Phrasen, Ausschlüsse und Wortabstände.
Bei größeren Beständen werden Blöcke außerhalb des Caches für jede Suche
erneut übertragen und durchsucht. Eine neue Suchanfrage stoppt die alte nach
dem laufenden Block.

Nach einer Dateiänderung ersetzt der Browser die Texte des betroffenen
Projekts beim nächsten Suchlauf. Gecachte Texte anderer Projekte bleiben im
Worker. Bei einer eingeschränkten Suche gibt er Projekte außerhalb der
Auswahl frei. Ein Wechsel der Freigaben oder das Ende der Sitzung beendet
den Worker.

Der Browser liest die Projektbezeichnungen gebündelt für die angezeigten
Treffer. Vor der Ausgabe prüft er die Freigaben und Stände aller
durchsuchten Dateisammlungen erneut. Auch diese abschließende Prüfung lässt
sich mit dem Berechtigungsabruf verbinden.
Wird eine Datei während der Suche geändert oder gelöscht, wertet der Browser
den neuen Stand aus. Fortlaufende Änderungen können den Abruf mit einem
Hinweis auf die geänderten Daten beenden.

Auf einem neuen Gerät müssen zunächst alle freigegebenen Suchdaten geladen
werden. Originaldateien werden dafür nicht erneut heruntergeladen. Die
entschlüsselten Suchdaten liegen im Arbeitsspeicher, nicht in einer dauerhaften
Browserdatenbank.

## Vergleich mit der bisherigen Suche

Die Wortstammverarbeitung verwendet die deutschen und englischen Algorithmen aus
[@orama/stemmers](https://github.com/oramasearch/orama/tree/main/packages/stemmers).
Die Suchsyntax orientiert sich an
[PostgreSQLs Websuche](https://www.postgresql.org/docs/current/textsearch-controls.html#TEXTSEARCH-PARSING-QUERIES).
Ein Vergleich mit acht Beispieldateien und 28 Suchanfragen hat die frühere
Abfrage unter PostgreSQL 18.6 in PGlite nachgestellt. Bei 16 Abfragen stimmten
die Treffer überein, bei 14 auch ihre Reihenfolge. Beide Suchen fanden deutsche
und englische Wortformen. Die damalige Browsersuche hatte eine zusätzliche
Präfixregel. Ohne diese Regel liefern beide Suchen bei `Stah` keinen Treffer
auf „Stahl“. Die Präfixsuche in den Stammdaten bleibt davon unberührt.
Die Volltextsuche gleicht kombinierende Zeichen und Vollbreitenzeichen
vor der Wortstammbildung nicht an. Wie in der Referenz findet die Suche
nach `Übermaß` daher kein Wort, in dem das Ü als U mit nachfolgendem
Trema gespeichert ist. Der Ausschnitt zeigt die Originalschreibweise.
Bei gleichem Rang entscheidet wie in Master der Änderungszeitpunkt bis zur
Mikrosekunde, danach die numerische Dateikennung in absteigender Reihenfolge.
Der [Vergleich mit PostgreSQL](bedienlatenz.md#trefferreihenfolge-getrennt-prüfen)
prüft Treffer und Reihenfolge, auch bei E-Mail-Adressen, gemischtsprachigen
Abfragen und Bindestrichwörtern wie `Geländer-Anschluss`. Die vollständige
Tokenisierung, Stoppwortregeln, Relevanzformel und Ausschnitte sind damit
noch nicht als gleichwertig nachgewiesen.

Die [Vergleichsfälle](../sortsys-webapp-v2/app/lib/search/documentQuery.test.mjs)
prüfen Wortformen, Syntax, Bewertung und Ausschnitte. Der
[native Mehrinstanztest](../sortsys-webapp-v2/scripts/test-native-document-search.ts)
prüft gebündelte Folgeseiten, Versionswechsel, eine Löschung während der Suche
und den Entzug von Freigaben bei geöffnetem Client-Cache. Nach einem
Versionswechsel einer E-Mail lädt er nur deren neues Chiffrat und findet den
Text der aktuellen Fassung. Die API weist einen Abruf für den alten Stand ab.
Chromium zählt die wiederverwendeten Textblöcke beim Ändern der Suchbegriffe.
Bei einem Versionswechsel über den anderen API-Prozess tauscht der Worker
die Texte eines Projekts aus und behält die Blöcke des anderen im Speicher.
Bei einem Rechteentzug über einen anderen API-Prozess verschwinden der Treffer
und sein Worker aus der laufenden Sitzung. Weitere Browsertests suchen in
PDF-, Word-, Excel- und PowerPoint-Dateien sowie in EML- und MSG-Nachrichten.
