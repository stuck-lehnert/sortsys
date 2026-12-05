# Altdaten beim Anlegen eines Mandanten übernehmen

Ein Bauunternehmen kann seine bisherigen Projekte, Angebote, Aufmaße und
Stammdaten aus einer PostgreSQL-Sicherung in einen neuen Mandanten übernehmen.
Die Webapp liest und prüft die Sicherung im Browser und speichert die
übernommenen Daten verschlüsselt. Die bisherige Installation bleibt davon
unberührt. Ein PostgreSQL-Dienst wird im neuen Setup nicht benötigt.

## Den neuen Mandanten einrichten

Die Betreiberverwaltung erstellt einen Einrichtungslink für die neue
Organisation. Über diesen Link lässt sich entweder ein leerer Mandant anlegen
oder eine vorhandene Sicherung auswählen:

1. Unter **Vorhandene Sicherung übernehmen** die bisherige `.sql.gz`- oder
   `.sql`-Datei auswählen. Die lokale Prüfung kontrolliert Feldtypen,
   Pflichtfelder, eindeutige Schlüssel und Beziehungen zwischen den
   Geschäftstabellen.
2. Das bisherige Benutzerkonto für den ersten Administrator auswählen. Seine
   Kennung bleibt erhalten, damit Arbeitszeiten, Zuständigkeiten und historische
   Urheberangaben weiter zu derselben Person gehören.
3. Den zugehörigen Dateiordner auswählen, sofern die Sicherung auf Anhänge
   verweist. Objektpfade müssen erhalten bleiben; die Webapp akzeptiert den
   Objektpfad selbst oder `Bucket/Objektpfad` unter dem gewählten Ordner.
   Fehlende oder mehrdeutige Dateien stoppen die Prüfung vor der Registrierung.
4. Für den bisherigen Einleseverlauf zusätzlich unter **Einleseverlauf aus
   Verwaltungsdatenbank** die damalige Verwaltungsdatensicherung auswählen und
   darin ausdrücklich die bisherige Organisation wählen. Dieser Schritt ist
   optional; ein Einleseverlauf ist in der Mandantensicherung selbst nicht enthalten.
5. Ein neues Passwort festlegen und die erzeugte Wiederherstellungsphrase
   sichern. Das erste Konto erhält die Administratorrolle und die
   kryptografischen Zugriffe für die Einrichtung. Alte Passwörter, Sitzungen und
   Rollen werden nicht als Zugänge oder Freigaben übernommen.
6. Die Übernahme im Browser abschließen. Die Fachansichten bleiben bis dahin
   gesperrt. Weitere Benutzer erhalten anschließend neue Einladungen; ihre
   bisherigen Kennungen und archivierten beziehungsweise deaktivierten
   Kontozustände bleiben erhalten.

Der Browser muss während der Verarbeitung geöffnet bleiben. Nach einer
Unterbrechung lässt sich die Einrichtung fortsetzen: Bereits bestätigte
Zielobjekte werden geprüft und weiterverwendet. Sobald das verschlüsselte
Quellarchiv vollständig vorliegt, ist keine erneute Dateiauswahl nötig. Vor
dem ersten Blockupload speichert der Browser einen verschlüsselten Nachweis
für die SQL-Datei, die zugehörigen Dateien, das gewählte Benutzerkonto und
den optionalen Einleseverlauf. Beim Fortsetzen vergleicht er auch Dateien,
deren Upload noch nicht begonnen hatte. Weicht die Auswahl vom Nachweis ab,
führt die Webapp zurück zur Dateiauswahl.

## Datenbank und Dateien gehören zusammen

Die bisherige Mandantensicherung enthält Verweise auf Pläne, E-Mails,
GAEB-Dokumente, Druckanlagen und andere Anhänge. Die Dateien selbst liegen in
der separaten Objektablage und müssen ebenfalls gesichert sein. Sie werden über
unveränderliche verschlüsselte Blöcke übernommen; Dateinamen und Objektpfade
bleiben im verschlüsselten Archiv.

Unternehmensanschrift und weitere Angaben aus der früheren Verwaltungsdatenbank
sind in einer reinen Mandantensicherung nicht enthalten. Die Anschrift muss
anschließend unter **Verwaltung → Organisation** ergänzt werden. Auch ein
Einleseverlauf braucht eine eigene Quelle. Die zusätzliche Dateiauswahl liest
dafür ausschließlich `public.__delivery_note_scans` und übernimmt nur die
gewählte Organisation. Einträge anderer Mandanten und Zugangsdaten aus der
Verwaltungsdatenbank werden nicht archiviert. Einträge mit unbekannter
Benutzerkennung stoppen die Übernahme, statt einen fremden Benutzerbereich
anzulegen.

Erfolgreiche Einleseergebnisse lassen sich anschließend wieder öffnen. Früher
wartende oder laufende Anfragen erscheinen als unterbrochen; sie werden nicht
erneut an ein Modell geschickt. Fehlerhafte Ergebnisse bleiben als solche
sichtbar. Die ausgewählten Originaldatensätze werden verschlüsselt archiviert,
einschließlich genauer Zeitpunkte und nicht verwendbarer Ergebnisse. Jeder
Verlauf bleibt dem ursprünglichen Benutzerkonto zugeordnet. Die Auswahl ist auf
20.000 Einträge und 64 MiB begrenzt.

Die Webapp übernimmt die Fachdaten über dieselben verschlüsselten Adapter wie
bei der normalen Bearbeitung. Dazu gehören Personal, Abwesenheiten, Produkte,
Kontakte, Werkzeuge, Projekte und deren Dokumente sowie die kaufmännischen
Vorgänge. GAEB-Dateien werden lokal zerlegt und können aus ihren geschützten
Bestandteilen wieder zusammengesetzt werden. Die verschlüsselte SQL-Quelle
bleibt als Nachweis erhalten, einschließlich Daten, die keine eigene Fachansicht
haben. Sie stellt keine zusätzliche Anmeldemöglichkeit bereit.

## Grenzen und technische Prüfung

Für die erste Zero-Trust-Auslieferung ist die PostgreSQL-Sicherung aus dem
Master-Stand das zu unterstützende Altformat. Frühere Zero-Trust-Entwurfsstände
benötigen keinen Importpfad. Laufende Importe und Wiederherstellungen innerhalb
des ausgelieferten Formats müssen weiterhin sicher fortgesetzt werden können.

Lesbar sind textuelle PostgreSQL-Sicherungen mit `COPY`-Datensätzen, auch
Gzip-komprimiert. Binäre `PGDMP`-Archive und nicht unterstützte ältere
Schemastände werden abgewiesen. Unbekannte Geschäftsfelder werden nicht
stillschweigend verworfen. SQL-Anweisungen, Funktionen und psql-Befehle aus der
Datei werden niemals ausgeführt.

Die Absicht zur Backupübernahme ist bereits an das signierte Mandantenzertifikat
gebunden. Ein zweiter Tab kann die Organisation daher nicht vorzeitig als leeren
Mandanten freigeben. Ein signierter Abschlussnachweis verbindet die Übernahme
mit ihrem Quellarchiv. Danach akzeptiert die API weder Änderungen am Archiv noch
neue historische Ursprungsnachweise. Diese Regeln gelten gemeinsam für alle
API-Instanzen.

Eine Signatur bestätigt die Urheberschaft des Nachweises. Sie beweist der API
keine fachliche Richtigkeit verschlüsselter Inhalte; diese prüfen die
entschlüsselnden Clients. Die Mehrinstanztests verwenden den echten
[Produktionsrouter](../sortsys-api-v2/AGENTS.md) und den DuckDB-Datendienst. Sie
prüfen unter anderem eine unterbrochene Übernahme, erhaltene Benutzer-IDs,
Kalkulationskosten, Beschreibungstreffer in der Produktsuche und die bytegenaue
Wiederherstellung einer statischen PDF-Datei. Chromium setzt eine angefangene
Übernahme aus dem verschlüsselten Archiv fort. Geht die Antwort auf den
Abschluss der Übernahme verloren, beendet der Browser die Einrichtung nach
erneuter Anmeldung über eine andere API-Instanz und öffnet das übernommene
Projekt. Der vollständige
[Funktionsabgleich](verschluesselung-funktionsabgleich.md) führt die weiterhin
offenen Punkte der Anwendung auf.
