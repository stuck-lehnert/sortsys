# Funktionsstand der verschlüsselten Anwendung

Die API speichert verschlüsselte Geschäftsdaten und prüft öffentliche
Zugriffsnachweise. Suche, Berechnungen und fachliche Inhaltsprüfungen laufen
im Browser. Es gibt weder
eine Trusted Execution Environment noch eine vorübergehende Entschlüsselung
durch die API. Die [Architektur](verschluesselung-und-berechtigungen.md) und die
[Grenzen der Datenprüfung](verschluesselung-datenpruefung.md) erläutern diese
Entscheidung.

Ein implementierter Adapter belegt noch keinen vollständig geprüften
Arbeitsablauf. Die folgenden Abschnitte unterscheiden deshalb zwischen
vorhandenen Funktionen, nativen Mehrinstanztests und noch offenen Prüfungen.
Vergleichbare Suchergebnisse oder eine bestimmte Geschwindigkeit werden nicht
allein aus der Wahl von DuckDB abgeleitet.

Maßstab sind die Arbeitsabläufe: Aufgaben müssen mit den nötigen Daten und
Freigaben erledigt werden können. Technische Unterschiede zu `master` sind
kein Mangel, solange sie den Ablauf oder sein Ergebnis nicht wesentlich ändern.
Client-Skripte können die neue Schnittstelle direkt verwenden; die alte API
muss dafür nicht nachgebildet werden. Der Entwicklungs-Musterbestand wird
dagegen weiterhin auf identische Daten geprüft.

[Bedienlatenz](bedienlatenz.md) und [Quellumfang](quellumfang.md) werden getrennt
vom Funktionsabgleich gemessen.

Der Browserlauf vom 19. November hat den bisherigen nativen Musterbestand
mit zwei getrennten API-Prozessen und einem gemeinsamen DuckDB-Dienst angelegt.
Er hat beide Beispielkonten und 50 Geschäftsvorgänge geprüft. Ein zweiter
Start des Seedings hat manuelle Änderungen am Bestand erhalten. Die Übernahme
des [Master-Musterbestands](../sortsys-webapp-v2/scripts/development/master-seed.md)
wird getrennt geprüft.

Die 25 Browserabläufe dieses Durchlaufs umfassen Anmeldung, GAEB-Autosave,
gemeinsame Bearbeitung, Projektanhänge, Dokumentensuche und gesperrte
Direktlinks. Dazu kommen kontenübergreifende Prüfungen für Werkzeuge,
Rechnungen, Freigaben und Stellvertretungen sowie Sicherung und Diagnose
in der Betreiberverwaltung. Für spätere Änderungen gelten die
Funktionsprüfungen in den jeweiligen Abschnitten.

## Zugang und Freigaben

**Anmeldung und eigener Passwortwechsel.** Die Passwortanmeldung richtet das
persönliche Konto automatisch mit demselben Passwort ein; spätere Änderungen
verschlüsseln dessen Zugang im Browser neu. PRF-fähige Passkeys öffnen den
bestehenden Kontospeicher auch auf einem neuen Gerät direkt im Browser. Ohne PRF
benötigt ein neues Gerät das gewöhnliche Passwort; ein bereits geschützter
Gerätespeicher bleibt verwendbar.

Ein nativer Chromium-Test verwendet die echten Passkey-Endpunkte zweier
API-Instanzen und einen virtuellen Authenticator. Er prüft das Öffnen nach dem
Leeren des lokalen Schlüsselspeichers, Passwortwechsel und Umbenennung über den
Personalworkflow. Unsignierte oder veränderte Einrichtungen, fremde Herkünfte,
mandantenübergreifende Credential-Kopien und wiederholte Antworten werden
abgewiesen. Gleichzeitige Antworten mit Zählerstand null erzeugen genau eine
Sitzung. Löschung und Seed-Recovery sperren auch frisch signierte Anmeldungen.
Der Browsermodus der nativen API-Tests führt diesen Ablauf mit aus; Screenshot
und Protokolle bleiben als Testartefakte erhalten. Die Framework-Prüfungen
decken außerdem fehlerhafte CBOR-Pakete, Kurvenpunkte und Authenticator-Flags ab.

**Benutzer anlegen und deren Passwort zurücksetzen.** Die Benutzeranlage
speichert persönliche Profile verschlüsselt und legt nur technische
Kontometadaten an der API an. Nach einer Einladung registriert das neue Mitglied
sein Passwort im Browser über OPAQUE. Identitäten werden vor der
Bereichsfreigabe bestätigt. Ein vorhandener Passkey ermöglicht den anschließenden eigenen Passwortwechsel. Fehlt jeder
lokale Zugang, kann die aktuelle Seed-Phrase bei der mandantenweiten Recovery
zusätzlich ein Mitarbeiterkonto wiederherstellen. Benutzerkennung,
Personalprofil und historische Signaturen bleiben erhalten. Das Konto bekommt
neue private Schlüssel und zunächst keine Fachdatenfreigaben; nach erneuter
Einladung sind auch seine bisherigen Inhalte wieder lesbar. Der isolierte
Admin-Reset ohne Phrase bleibt gesperrt; der Anbieter erhält keinen
Wiederherstellungszugang. Siehe [Benutzerzugang](benutzerfreigaben.md).

Mitarbeiter können in den Passworteinstellungen eine Anfrage für den
[Signaturschlüsselwechsel](benutzerfreigaben.md#signaturschlüssel-erneuern)
erstellen. Die Organisationsverwaltung bestätigt sie unter **Datenschutz**.
Der Kontotresor schützt den neuen privaten Schlüssel im Anfragecode. Ein
nativer Mehrinstanztest prüft gefälschte und fehlende Nachweise, verlorene
Antworten sowie die Ablehnung des alten Schlüssels bei neuen Schreibvorgängen.
Historische Zertifikate und Inhalte bleiben auch nach einer Seed-Recovery
prüfbar. Chromium prüft die beiden Dialoge über getrennte API-Instanzen und
löst die Bestätigung in einem neu geöffneten Browserkontext ein.

**Administrationszugang nach Passwortverlust.** Die aktuelle Seed-Phrase kann
das primäre Administratorkonto unter derselben Benutzerkennung
wiederherstellen. Passwort, private Schlüssel und Phrase wechseln; frühere
Signaturen bleiben prüfbar. Ein Mehrinstanztest prüft zwei Wiederherstellungen
desselben Kontos, den Erhalt verschlüsselter Inhalte und die Ablehnung alter
Passwörter und Phrasen. Vorbereitete Pläne scheitern auch nach einem parallelen
Passwort- oder Namenswechsel. Gelöschte und gesperrte Konten werden nicht
reaktiviert; die Oberfläche bietet ausdrücklich ein neues Konto als Alternative
an. Optional lässt sich in derselben Transaktion ein gewöhnliches Mitglied
wiederherstellen. Ein eigener Mehrinstanztest prüft dessen unveränderte
Benutzerkennung, fehlende Administratorrechte, den Erhalt seines persönlichen
Assistentenverlaufs nach erneuter Freigabe und konkurrierende Passwortwechsel.

**Fein abgestufte Lese- und Schreibrechte.** Getrennte Schlüssel schützen
Teilinhalte; signierte Regeln begrenzen technische Schreibaktionen. Die
gemeinsame Rechteauswahl für Stammdaten, Projekte, Personal und Werkzeuge erlaubt
Lesen, Anlegen, Bearbeiten und Löschen einzeln. Einzelne Änderungen erhalten andere
aktuelle Rechte; mehrere Bereiche werden gemeinsam signiert. Fachliche
Bedingungen über Geheimwerte prüft der Client. Die unabhängige Löschung von
Unterzeilen benötigt teils noch feiner aufgeteilte Objekte.

Im Projektzugriff bündelt eine Vorlage die Rechte für Baustellendokumentation
oder Bauleitung. Die Verwaltung prüft den Entwurf vor dem Speichern. Die
signierte Zuweisung gilt für ein Konto und ein Projekt. Ein Vorlagenwechsel
entfernt dessen bisherige Vorlagenrechte. Eigene Freigaben und Sperren
gelten unabhängig davon. Im Chromium-Test mit zwei API-Instanzen konnte ein
Mitarbeiter nach der Freigabe einen Bautagesbericht samt Foto öffnen und
den Bericht bearbeiten. Die Löschaktion blieb gesperrt. Nach dem Entzug
des Berichtszugriffs verschwand der Bericht aus der laufenden Sitzung.
Nach dem Wechsel und Entzug der Vorlage konnte das Konto das separat
freigegebene Foto weiterhin in der Projektablage öffnen. Siehe
[Projektfreigaben](menues-und-datenfreigaben.md#freigabevorlagen-für-projekte).

Die Rollen Büro und Einkauf decken gemeinsame Kataloge ab. Die Verwaltung
kann sie mit der Einladung vergeben oder später ändern. Ihre Zuordnung
ist Teil der signierten Regel. Im Chromium-Test blieb der Produktkatalog
nach dem Entzug von Einkauf über Büro erreichbar. Eine ausdrückliche
Produktsperre blendete den Katalog auch bei aktiver Bürorolle aus. Nach der
Rückkehr zur Rollenfreigabe war er wieder sichtbar und verschwand beim
anschließenden Entzug von Büro.
Mandantenweite Rollen für Projekte und Personal stehen aus. Siehe
[Fachrollen](menues-und-datenfreigaben.md#fachrollen-für-büro-und-einkauf).

Das Framework und die API unterstützen außerdem bereichsgebundene
Verwaltungsrechte mit dem eigenen Signaturschlüssel des beauftragten Nutzers.
Die Hauptadministration gibt diesen Nutzern keinen privaten Mandantenschlüssel.
Ein nativer Test mit vier Konten und zwei API-Instanzen prüft Lese- und
Schreibfreigaben, historische Schlüsselkopien, Schlüsselwechsel, unzulässige
Empfänger und Inhaltsbereiche sowie konkurrierende Änderungen. Ein bereits
signierter Schreibauftrag wird nach dem Rechteentzug abgewiesen. Nach dem
Widerruf der Verwaltungsbefugnis bleiben unabhängig vergebene Mitarbeiterrechte
erhalten; weitere Schlüsselveröffentlichungen des Verwalters werden abgewiesen.
Die gemeinsame Rechtefunktion und eine eigene Freigabenansicht verwenden diese
delegierte Verteilung. Die Hauptadministration vergibt das Verwaltungsrecht in
der bisherigen Rechteauswahl. Anlagenachweise gewähren Bearbeitungsrechte für
das neue Objekt, aber keine Freigabenverwaltung. Diese Befugnis wird gesondert
von der Hauptadministration vergeben.

Der native Browsertest prüft die fertige Webapp mit drei getrennten Sitzungen
gegen zwei API-Instanzen. Eine Katalogfreigabe macht die Produkte beim Empfänger
sichtbar; ihr Entzug entfernt die Inhalte und den Menüeintrag wieder. Auch das
Entziehen und erneute Vergeben des Verwaltungsrechts wird in der Oberfläche
geprüft. Unzulässige Verwaltungsaktionen bleiben ausgeblendet. Der vorhandene
Browsermodus der API-Tests führt diesen Ablauf mit aus und sichert Screenshots
und Ablaufprotokolle als CI-Artefakte.

Historische Schlüsselkopien und neue Schlüsselgenerationen werden gemeinsam in
begrenzten Stapeln veröffentlicht. Die Nachprüfung liest nur die bearbeiteten
Bereiche. Im echten Zwei-Nutzer-Browsertest mit dem Musterbestand werden zwei
Werkzeugbereiche in einer Transaktion freigegeben; auch der spätere Rechteentzug
und die erneute Vergabe bleiben innerhalb der normalen Wartezeit von 20 Sekunden.
Das belegt keine feste Antwortzeit für größere Mandanten oder lange
Schlüsselhistorien. Überschreitet eine Änderung die Stapelgrenze, besteht sie aus
mehreren einzeln atomaren Transaktionen.

**Menüs und Aktionsschaltflächen.** Die bereits verschlüsselten Stammdaten und
Projektaktionen verwenden verifizierte Inhaltsfreigaben. Angebots- und
Projektanlage bleiben getrennt; zertifizierte Anlagenachweise werden
berücksichtigt. Konto- und Rechtewechsel verwerfen alte Menüstände. Weitere
Fachbereiche und einzelne Editoraktionen benötigen noch Anschlüsse. Siehe
[Menüs und Datenfreigaben](menues-und-datenfreigaben.md).

**Personalprofile und interne Stundensätze.** Bestandsübernahme, Anlage, Listen,
lokale Suche und Profiländerungen verwenden getrennte Bereiche je Person für
Namen, Personalangaben und Stundensätze. Formulare verbergen nicht freigegebene
Werte und überschreiben sie beim Speichern nicht. Werkzeugauswahl und
Namensanzeigen sind angeschlossen. Die Organisationsverwaltung kann die drei
Bereiche einzeln freigeben. Aktivierung, Deaktivierung und Archivierung
verbinden Profil, Kontostatus und signierte Zugriffssperre atomar. Umbenennen
speichert Namensindex und Profil gemeinsam. Löschen entfernt alle drei
Profilbereiche und sperrt das Konto dauerhaft; historische Signaturen bleiben
prüfbar. Ein nativer Mehrinstanztest prüft auch manipulierte und unvollständige
Befehle, konkurrierende Änderungen, verlorene Antworten, einen gültig signierten
Wiederanlegeversuch und die Kontosperre nach Seed-Recovery. Direkte und
Standardvorgesetztenzuordnungen müssen vor der Löschung geändert werden.
Browsertests prüfen Sichtbarkeit und Bestätigungsdialog. Die Verwaltung ändert
Fachrollen über die Freigaben des Kontos. Abwesenheiten haben einen eigenen Adapter.
Vorgesetzten- und Vertragswechsel verbinden die Personaländerung mit ihren
automatisch abgeleiteten Freigaben. Der native Fachadapterlauf prüft
Profiländerungen und zwei Recoveries über getrennte API-Instanzen. Vollständige
Textsuchparität steht aus. Siehe
[Personaldaten](verschluesselte-personaldaten.md).

**Abwesenheiten und Urlaub.** Bestandsübernahme, eigene Anträge, Entscheidungen,
Rücknahmen und Jahreskontingente sind angeschlossen. Antrag und Entscheidung
werden getrennt verschlüsselt; die Entscheidung gilt nur für die exakte
Antragssignatur. Formulare behalten Datum, Vorgangskennung und angezeigte
Version bei. Einladungen erhalten eigene Antragsrechte. Entscheidungen können in
den Personalfreigaben einzeln erlaubt werden. Eigene Antragsrechte, automatische
Genehmigung für externe Kräfte oder Personen ohne Vorgesetzten und
Entscheidungen entlang aller Vorgesetztenebenen sind angeschlossen.
Vorgesetztenwechsel erhalten manuelle Ausnahmen und sichern Personal und Rechte
gemeinsam ab. Der native Fachadapterlauf prüft Bestandsübernahme, Anträge,
konkurrierende Entscheidungen, Rücknahmen und Zeitnachweise über zwei getrennte
API-Instanzen. Zwei Recoveries erhalten die Daten. Ein weiterer Test wechselt
die Leitung über den zweiten API-Prozess. Er prüft abgeleitete Rechte über zwei
Vorgesetztenebenen, manuelle Ausnahmen, vier Schlüsselwechsel und den Zugriff
mit einem zuvor gespeicherten Schlüssel. Siehe
[Abwesenheiten](abwesenheiten-protokoll.md).

## Angebote, Projekte und Baustellenabläufe

**Direkte Projektanlage und Angebotsnummern.** Projektübersicht und
Befehlspalette öffnen die verschlüsselte Projektanlage für Konten mit
`create:project`. Dabei entsteht kein Angebot. Eine isolierte API-Prüfung hat
das Projekt bei aktivem Ereigniskanal angelegt und nach einer neuen Anmeldung
unter derselben Kennung mit demselben Titel gelesen. Der Chromium-Test mit der
gebauten Webapp bestätigte die Navigation zum neuen Projekt, den Titel nach
dem Neuladen und die erneute Anmeldeaufforderung beim Aufruf derselben Route
nach dem Abmelden. Dieser Durchlauf mit einer API prüft die Funktion, nicht
die [Bedienlatenz gegenüber `master`](bedienlatenz.md).

Neue Haupt- und Nebenangebote
verwenden einen gemeinsamen Zähler. Die Einstellung und die separate Freigabe
stehen unter [Organisation](verschluesselte-organisation.md). Nummer,
Reservierung und Vorgang werden gemeinsam gespeichert. Am 21. November 2026
hat eine isolierte Prüfung mit zwei API-Prozessen am selben DuckDB-Dienst
einen absichtlich veralteten Speicherversuch abgewiesen. Danach haben ein
Haupt- und ein Nebenangebot dieselbe Zählerversion gelesen; genau eines
musste nach einem Konflikt neu ansetzen. Die drei gespeicherten Nummern
`9007199254741000` bis `9007199254741002` kamen auf der zweiten API exakt an.
Das belegt die Vergabe im geprüften Stand, nicht die Bedienlatenz. Der
anschließende Browserstart scheiterte an der Threadgrenze der Test-VM.

Die spätere isolierte HTTP-Prüfung
`offer_numbering_is_atomic_across_independent_api_instances` hat denselben
Vergabeablauf erfolgreich wiederholt. Sie hat vor der gleichzeitigen Anlage
auch ein Paket im älteren Format geschrieben, einen Nachweis für die falsche
Paketfassung abgewiesen und den korrekten Nachweis auf der zweiten API
ergänzt. Die Wiederholung auf der ersten API ließ das verschlüsselte Paket
unverändert. Die Prüfung führte keine Angebotslöschung aus.

**Löschen eigenständiger Angebote.** Eine Prüfung der sichtbaren Vorgangsliste
genügt nicht: Auch nicht freigegebene
Kindvorgänge, Projektzuordnungen, Finanzeinträge und Dokumente, die ein
Quelldokument aus dem Angebot verwenden, können die Löschung verhindern. Die
Prüfung muss denselben Speicherstand wie die Löschung verwenden. Generische
Objekt-Grabsteine sind für Vorgangsdaten daher gesperrt; sonst blieben
Dokumentregistrierungen ohne zugehörigen Vorgang erreichbar. Eine Löschung
darf keine Angebotsnummer erneut verfügbar machen.

Beim Schreiben der Vorgangsstammdaten erzeugt der Browser einen signierten
Nachweis für die genaue verschlüsselte Fassung. Er enthält nur die Kennung des
übergeordneten Vorgangs, die Dokumentkennungen und ihre Quellen sowie die
Angabe, ob der Vorgang ein eigenständiges Angebot ist. Auch Dokumente ohne
Editor-Kopf zählen. Bei projektbezogenen Finanzzeilen enthält der Nachweis nur
die optionale Vorgangskennung aus der Zeile, nicht Beträge oder Kommentare.
Die Kennung des Finanzeintrags ist kein Ersatz für diese Zuordnung. Die
verschlüsselten Projektregister für Angebotspreise und Beschaffung haben einen
eigenen Nachweis: Er nennt die Vorgänge aus Hauptangebot, Bestandszeilen und
Vergaben, nicht die Preise oder die vergebenen Positionen.

Die API speichert den Nachweis in derselben Transaktion wie die verschlüsselten
Daten und bindet ihn an die genaue Speicherreferenz. Bei einem neuen Paket
ohne Nachweis verliert der frühere Nachweis seine Gültigkeit. Fehlt der
Nachweis zur aktuellen Speicherreferenz, ist nicht bekannt, welche
Beziehungen das Paket enthält.

Unter **Verwaltung → Datenschutz → Beziehungen in älteren Angeboten prüfen**
können Administratoren die Nachweise für lesbare Vorgänge, Finanzzeilen und
Projektregister ergänzen. Der Browser bildet die Nachweise aus den verifizierten
und entschlüsselten Paketen, signiert sie mit der Mandantenautorität und speichert
bis zu acht Nachweise pro Anfrage. Die API prüft zusätzlich die Anmeldung, die
Administratorrolle, das Leserecht für den Bereich und die genaue Speicherreferenz.
Ein abweichender vorhandener Nachweis wird nicht ersetzt. Auch unveränderliche
Rechnungsfassungen können so einen Nachweis erhalten, ohne dass sich ein Vorgang
oder seine Historie ändert. Der Zähler meldet geprüfte Pakete, keine vollständige
Abdeckung. Nicht freigegebene oder während des Laufs veränderte Pakete können
weiter fehlen. Der wiederholbare Prüflauf in der Verwaltung gilt nur für den
aktiven Datenstand. Die Wiederherstellung ergänzt Nachweise separat aus der
geprüften vorbereiteten Ansicht. Der Nachweis ist an Bereich, Objektkennung
und Speicherreferenz gebunden; er ändert weder das vorbereitete Paket noch
dessen Siegel. Fehlende Leserechte ersetzen keinen Nachweis.

Die kleine Mehrinstanzprobe `tenant_restores_a_reviewed_legacy_offer_across_api_instances`
lässt sich mit `scripts/test-native-auth` einzeln ausführen. Dazu wird
`SORTSYS_NATIVE_AUTH_TEST_FILTER` auf den vollständigen Rust-Testnamen gesetzt:

```sh
SORTSYS_NATIVE_AUTH_TEST_FILTER=zerotrust::opaque::store_tests::content_views::tenant_restores_a_reviewed_legacy_offer_across_api_instances \
  scripts/test-native-auth
```

Die Probe legt nur ein Angebot an. Die zweite API öffnet den gesicherten
Stand, während die bearbeitete Fassung aktiv bleibt. Beide APIs prüfen
denselben Beziehungsnachweis für den gesicherten Stand. Erst nach der
Aktivierung muss die gesicherte Fassung wieder im Angebotsdetail stehen.
Der Ablauf bestand gegen zwei unabhängige API-Prozesse und denselben
temporären DuckDB-Speicher. Die Probe führt keine Löschung aus und ersetzt
nicht den Wiederherstellungstest mit Dokumenten und abhängigen Fachobjekten.

Eine interne Vorprüfung geht von den aktuellen Objektadressen aus, nicht von
der Liste vorhandener Nachweise. Sie prüft auch Objekte, die die anfragende
Person nicht öffnen darf. Ein fehlender Nachweis, eine abweichende
Speicherreferenz oder eine eingehende Beziehung verhindern die Freigabe. Die
Vorgangsliste muss auch zu den getrennt veröffentlichten Dokumentköpfen
passen. Ein nicht aufgeführter eigener oder ein eingefügter fremder
Dokumentkopf verhindert die Freigabe ebenfalls. Die
Prüfung bindet die gelesenen Seiten an die Speichertransaktion, gibt aber keine
Informationen über abhängige Objekte zurück.

Die interne Löschtransaktion markiert den Vorgang als gelöscht, entfernt seine
aktiven Dokumentköpfe, aktualisiert die betroffenen Bereichsstände und hält die
stillgelegten Kennungen im selben Commit fest. Sie gibt keine Nummern frei und
löscht keine gespeicherten Chiffrate. Das Verzeichnis für stillgelegte Kennungen
belegt einen Speichervorbehalt pro Gruppe. Ein Projektregister mit vielen
Verweisen benötigt dadurch nicht für jeden Vorgang einen eigenen Vorbehalt.
Jeder neue Stand eines erfassten Pakets benötigt einen Nachweis ohne Verweise
auf stillgelegte Kennungen.
Neue Dokumentköpfe und ihre verschlüsselten Teile prüfen die Kennungen von
Vorgang und Dokument in ihrer eigenen Speichertransaktion. So können sie eine
gleichzeitig gespeicherte Stilllegung nicht übergehen.

Die Einträge zur Stilllegung erhalten dauerhafte Speicheranker. Auch eine
vorbereitete Wiederherstellung liest damit die aktuellen Sperren, statt sie
durch ältere Einträge aus der Sicherung zu ersetzen. Sobald Stilllegungen
vorliegen, prüft der Server beim Abschluss der Vorschau und erneut im Commit
zur Aktivierung die aktiven Pakete und Dokumentköpfe der Sicherung. Eine
stillgelegte Kennung, ein Verweis darauf oder ein fehlender Nachweis zur
gespeicherten Fassung verhindert die Aktivierung. Bereits gelöschte Pakete mit
einem verbliebenen Adresseintrag zählen nicht als Verweis. Der Server entfernt
keine Beziehungen stillschweigend aus der Sicherung.

Dokumentköpfe, ihre früheren Fassungen, Registrierungen, Live-Kanäle und die
Objektabfragen prüfen dieselben Kennungen in der jeweils gewählten Datensicht.
Die Prüfung entscheidet vor dem Öffnen des verschlüsselten Inhalts. Sie
entzieht keine Daten, die ein berechtigtes Gerät zuvor schon entschlüsselt hat.

Das Angebotsdetail zeigt **Angebot löschen**, wenn das angemeldete Konto alle
neun Löschrechte für den Vorgang besitzt. Anlagerechte reichen nicht aus. Der
Mandanteninhaber kann **Löschung für dieses Angebot freigeben** wählen. Das
ändert nur die eigenen Löschrechte für diesen Vorgang; der Klick löscht noch
nichts. Erst die Bestätigung mit der Bezeichnung aus dem aktuellen
verschlüsselten Paket sendet den signierten Auftrag an
`zerotrust.commercial.removeOffer`. Eingehende Beziehungen oder unvollständige
Nachweise können die Löschung weiterhin verhindern.

Die Mehrinstanzproben mit der internen Testregistrierung haben beide
Reihenfolgen gewechselt: Ein vorbereiteter Stand konnte ein gelöschtes Angebot
mit X83 nicht zurückbringen. Wurde der Stand zuerst aktiviert, konnte der alte
Löschauftrag das wiederhergestellte Angebot nicht entfernen. Nach Entzug eines
der neun Löschrechte wies die API sowohl einen bereits signierten Auftrag als
auch die Wiederholung eines zuvor ausgeführten Auftrags ab. Beide Reihenfolgen
bestanden auch mit ausdrücklicher Eigentümerfreigabe und dem Produktendpunkt.
Am Produktendpunkt blieb das Paket nach dem Entzug unverändert. Nach der
erneuten Freigabe war der alte Auftrag veraltet; ein frisch signierter
Auftrag und dessen exakte Wiederholung waren zulässig. Nach einem weiteren
Entzug lehnte die API auch diese Wiederholung ab.

Eine weitere Speicherprobe entfernte 1.025 zugehörige Dokumentköpfe in einer
Transaktion. Die zweite Repository-Instanz sah genau ein Ereignis, den
gelöschten Vorgang und den unveränderten Kopf eines anderen Vorgangs. Neben den
seitenweisen Inventarlesevorgängen benötigte die Transaktion höchstens zwei
gezielte HTTP-Leseaufrufe für Dokumentköpfe. Die Probe misst nicht den Aufwand
für das Inventar vieler abhängiger Vorgänge.

Der Chromium-Lauf `scripts/test-auth-browser.py --scenario offer-retirement`
bestand mit der gebauten Webapp und den isolierten API- und Speicherprogrammen.
Im Testmandanten mit einem Angebot sendeten Freigabe und Abbruch keinen
Löschauftrag. Die Bestätigung sendete genau einen. Die Angebotsübersicht
blieb nach dem Neuladen leer; nach der Abmeldung war die Anmeldung wieder
erforderlich. Der Lauf ist kein Latenzvergleich mit `master`.

**Vorgangsverlauf und Autor.** Der Verlauf zeigt Zeit und Aktion aus dem
verschlüsselten Vorgang. Erst beim Öffnen des Verlaufs liest die Webapp die
Namen der Autoren aus den freigegebenen Personalstammdaten. Fehlt der Zugriff
auf einen Namen, bleibt das Ereignis sichtbar. Tests prüfen die Auswahl der
lesbaren Bereiche und den Abbruch bei einem Entzug während des Ladens.
Ein weiterer Chromium-Lauf mit gebautem Client und isolierter API zeigte den
Namen aus den Personalstammdaten beim Eintrag „Vorgang angelegt“. Er prüfte
danach auch Löschung, Neuladen und Abmeldung. Der Autorabruf lief online ohne
Service Worker; ein Live-Test des Namensabrufs nach Entzug steht noch aus.

**GAEB bearbeiten, D-/P-Dateien lesen, X-Dateien speichern.** Projektdateien und
Vorgangsdokumente verwenden verschlüsselte Speicher. Projektanhänge verwenden
den Schlüssel für Projektdateien. In Vorgangsdokumenten haben Mengen, Preise und
Texte getrennte Schlüssel; unbekannte Inhalte bleiben verlustfrei erhalten. Der
Vorgangsdialog öffnet Teilansichten und erlaubt Textänderungen ohne
Preisschlüssel. Preisänderungen sind mit lesbaren Mengen und unterstützten
Berechnungsregeln möglich, auch ohne vertrauliche Erweiterungen. Eine X84 kann
ihre Mengen aus einer separat freigegebenen X83 beziehen. Statuswechsel,
angenommene Angebote als neue Projekte und Bestandsaufträge aus X84–X87 samt
D-/P-Varianten sind angeschlossen. Die
[Abrechnung](verschluesselte-abrechnung.md) unterstützt Entwürfe, Festschreibung
und Zahlungen; Bestandsübernahme und getrennte Mitarbeiterfreigaben sind über
zwei API-Instanzen geprüft. Ein Browserdurchlauf mit Mitarbeiterkonto prüft
Ausstellung, Zahlungen und Rechteentzug einschließlich der anschließenden
Lesefreigabe. Siehe
[Vorgangsadapter](verschluesselte-vorgaenge.md). Vollständige XML-Dateien prüft
der Client gegen das XSD; Teilansichten erhalten eine begrenzte Struktur- und
Änderungsprüfung. Die API kann gültig signierte Geschäftsinhalte nicht fachlich
zurückweisen.

**Automatisches Speichern und gemeinsame Bearbeitung.** Stammdaten, Vorgänge,
Dateien und KI-Verläufe erhalten technische Änderungshinweise über mehrere
API-Instanzen. GAEB-Dateien lesen gespeicherte Stände verschlüsselt nach. Der
[Nachrichtenweg](verschluesselte-gaeb-zusammenarbeit.md) überträgt
Textänderungen und Präsenz verschlüsselt; Yjs führt Texte im Browser zusammen.
Browserzustände, Nachrichtenabrufe und Speicherbestätigungen folgen getrennten
Inhaltsbereichen. Signierte Bestätigungen binden deren Stand atomar an das
gespeicherte Dokument. Endgültige Sperren entfernen alte Live-Überlagerungen;
noch offene lokale Texte bleiben als Entwurf verfügbar. Text- und
Preisänderungen mit Teilfreigaben sind angeschlossen. Der Druck prüft die
dargestellten Inhalte und benötigt keine verborgenen internen Notizen. Zwei
Browser mit demselben Konto sind gegen getrennte API-Instanzen geprüft,
einschließlich Textabgleich vor der XML-Veröffentlichung und erneutem Öffnen
nach dem Speichern. Mit John und Frank ist auch die gemeinsame Änderung des
Feldes „Bauvorhaben“ ohne Preisfreigabe über zwei API-Instanzen geprüft, ebenso
Rechteentzug und erneute Nur-Lesen-Freigabe. Ein eigener Browserfall prüft zwei
gleichzeitig bearbeitete Absätze einer X83-Position. Bei Vorgangsdokumenten und
GAEB-Projektanhängen kann ein signierter, verschlüsselter Wiederanlaufpunkt das
Nachlesen auf die neueren Nachrichten begrenzen. Teilentwürfe lassen sich für
dasselbe bearbeitbare Dokument unter den aktuellen Freigaben zusammenführen.
Ein separater HTTP-Test hat den gespeicherten GAEB-Zwischenstand über die
zweite API-Instanz erneut bestätigt. Ein ausgetauschtes Manifest wurde
abgewiesen. Das prüft die Wiederholung des Speicherns, nicht die Bedienlatenz
oder den Gesamtablauf der Wiederherstellung.

**Projektgrunddaten und Projektkontakte.** Getrennte Bereiche je Projekt,
Grunddaten, Kontaktbezeichnungen und Statuswechsel sind angeschlossen.
Projektfreigaben öffnen keine Kalkulationsschlüssel. Mitarbeiter können mit
begrenzter Freigabe neue Projekte anlegen; Pflichtempfänger und Recovery werden
dabei berücksichtigt. Auftragswerte, die Belegung bei Weitervergaben und die
einzelnen Berichtsarten haben unabhängige Projektbereiche. Ein nativer Test
erteilt und entzieht für alle 14 Bereiche einzeln Leserechte über zwei
API-Prozesse. Beim Entzug bestätigt er den Schlüsselwechsel, bei der erneuten
Freigabe den Zugriff auf bisherige und neue Stände. Weitere abhängige
Fachbereiche sowie vollständige Such- und Aktivitätsparität fehlen noch. Siehe
[Projektadapter](verschluesselte-projekte.md).

**Bautagesberichte und Arbeitszeiten.** Bestandsübernahme, Listen, Datumsfilter,
Anlage, Bearbeitung, Löschung und Fotobezüge verwenden den verschlüsselten
Datenkern. Berichte samt Stunden und interne Kosten haben getrennte
Projektfreigaben; beide sind von Regiestunden unabhängig. Formulare behalten
Zeilenkennungen und Versionen bei. Kryptografische Modell- und Browsertests
liegen vor. Der native Kostenvergleich übernimmt vorhandene Berichte und erhält
ihre Kosten nach zwei Recoveries. Der
[native Fachablauf](../sortsys-webapp-v2/scripts/test-native-business-workflows.ts)
prüft außerdem Anlage, Stundenänderung, historische Stundensätze, veraltete
Formulare und verlorene oder falsche Speicherantworten über zwei API-Instanzen.
Der [Recovery-Test](../sortsys-webapp-v2/scripts/test-native-existing-recovery.ts)
bearbeitet einen Bericht mit Foto und prüft nach zwei Recoveries den Bericht,
die Zuordnung und die exakten Dateibytes von Original und Vorschaubild. Für
die Vorschau braucht das Konto Leserechte für den Bericht und die
Projektdateien. Im Browser wird der Bericht nach Entzug der Dateifreigabe
weiter angezeigt, und die geöffnete Fotovorschau schließt sich. Für persönliche
Abwesenheiten und die Einsatzplanung bestehen eigene Adapter. Die
Projektkostenübersicht verwendet die erfassten Stunden und Stundensätze.

**Regieberichte.** Bestandsübernahme, Liste, Datumsfilter, Bearbeitung und
Materialkosten verwenden verschlüsselte Projektbereiche und die lokale
Datenlaufzeit. Stunden sind vom Material getrennt freigegeben. Eigene
Schlüsselbereiche trennen Regieberichte von Lieferscheinen und Tagesberichten.
Formulare erhalten Zeilenkennungen und Kommentare; gesperrte Teile werden
ausgelassen. PDF und Excel kennzeichnen nicht freigegebene Stunden. Der native
Fachablauf prüft Anlage und Stundenänderung über zwei API-Instanzen, stabile
Zeilenkennungen, unveränderte Sonderposten, Versionskonflikte und eine verlorene
Speicherantwort. Der Vergleich übernommener Berichte mit den früheren
API-Ergebnissen und ihre anschließende Recovery sind weiterhin nicht
nachgewiesen.

**Werkzeuge, Buchungen und Inventuren.** Eigene verschlüsselte Bereiche je
Werkzeug und Buchung; Kosten sind getrennt. Bestandsübernahme, lokale Suche,
Filter, Stammdatenänderungen, Ausgabe, Rückgabe, Inventuren und Umbuchungen sind
an den gemeinsamen Datenkern angeschlossen. Historische Kosten bleiben erhalten;
Ausgaben und Umbuchungen werden für die gesamte Auswahl atomar veröffentlicht.
Die beim Auswählen bekannte aktive Buchung wird beim Speichern mitgeprüft.
Verschlüsselte Bestätigungen verhindern doppelte Ausgaben beim Wiederholen
nach einer verlorenen Antwort. Der native Mehrinstanztest prüft konkurrierende
Buchungen, Ablehnungen und die Wiederholung nach einer Rückgabe. Die
Personalauswahl verwendet verschlüsselte Profile. Freigaben für Werkzeuge und
einzelne Buchungen lassen sich beim Benutzerkonto getrennt nach Stammdaten,
Kosten, Inventuren und Umbuchungsanfragen verwalten.
Die Aktionen der Detailansicht prüfen das jeweilige Werkzeug und seine Buchung.
Neue Buchungen gewähren dem zugewiesenen, kryptografisch registrierten Mitarbeiter
automatisch Leserechte ohne Kostenfreigabe. Rückgabe und Umbuchung beenden dieses
abgeleitete Recht. Ein nativer Test mit zwei API-Instanzen prüft die Freigabe,
abgewiesene Schreibversuche, den Entzug und den administrativen Schlüsselwechsel.
Ein weiterer nativer Ablauf prüft diese Buchungen über zwei Recoveries hinweg:
historische Inhalte und Kosten bleiben erhalten, alte Schlüssel öffnen keine
späteren Änderungen. Alte Mitarbeiterzertifikate bleiben gesperrt. Nach einer
erneut bestätigten Einladung erhält der Verantwortliche Leserechte für seine
aktive Buchung, während abgeschlossene Buchungen und Kosten verborgen bleiben.
Der aktuelle Administrator bestätigt dafür den bestehenden Buchungsbereich
mit einem an die genaue Ausgangsrevision gebundenen Nachweis. Hatte die offene
Buchung bereits einen Rückgabeschlüssel, ersetzt ihn der Browser gemeinsam mit
den Nachweisen im Werkzeugstatus und in der Projektsicht. Ein alter
Rückgabeschlüssel bleibt auch mit einer gültigen neuen Anmeldung gesperrt.
Die Bestätigung einer späteren Einladung richtet für offene Bestandsbuchungen
die Lesefreigabe und bei Bedarf den ersten Rückgabeschlüssel ein. Der
Mehrinstanztest verwendet dafür auch eine aus einem früheren PostgreSQL-Archiv
übernommene Buchung. Das Werkzeug wird in der Buchungsliste zurückgegeben und
die Projektkosten behalten ihren ursprünglichen Tagessatz. Die Werkzeugansicht
bindet eine Rückgabe an die ausgewählte Buchung.
Ein berechtigter Benutzer mit bereichsbezogener Schlüsselzuständigkeit kann den
Schlüsselwechsel ohne globale Administratorrolle ausführen. Für andere Bereiche
bleibt der Wechsel vorgemerkt. Für neue Buchungen an registrierte Mitarbeiter
ermöglicht ein buchungseigener Schlüssel die Rückgabe direkt aus der Liste.
Werkzeugstatus und Projektkosten berücksichtigen den bestätigten Abschluss.
Bis zur Einladungsbestätigung können offene Buchungen über die
Werkzeugverwaltung abgeschlossen werden. Die eigenständige Umbuchung mit
ausschließlich abgeleitetem Leserecht steht noch aus.
Ausgabe und Umbuchung funktionieren mit getrennten Buchungs- und Kostenrechten.
Ein Test mit getrennten Konten und zwei API-Prozessen prüft den gesperrten
Preiszugriff und die Übernahme der ursprünglichen Sätze trotz späterer
Preisänderungen. Chromium prüft den Hinweis in der Kostenübersicht, die
anschließende Projektsumme und die Werkzeugansicht des Buchungskontos.
Der vollständige Vergleich der Textsuche steht aus. Siehe
[Werkzeugverwaltung](verschluesselte-werkzeuge.md).

**Einsatzplanung und Baustellensperren.** Bestandsübernahme, Listen, Anlage,
Änderungen, Löschen und atomare Projektwechsel verwenden einen eigenen
Schlüsselbereich je Projekt und die gemeinsame Datenlaufzeit. Die Oberfläche
erhält aktualisierte Listen über verschlüsselte Ereignisse. Eigene Einsätze
verwenden zusätzliche Schlüsselpakete je Datensatzrevision; dafür wird kein
Bereichsschlüssel verteilt. Ein weiterer nativer Test prüft zwei Benutzerkonten,
die Einladungsfreigabe bestehender Einsätze, verweigerte Fremdzugriffe,
ausdrückliche Lesesperren und den Signaturschlüsselwechsel. Änderungen über die
erste API erreichen die Eigenansicht am WebSocket des zweiten API-Prozesses.
Zwei Recoveries erhalten Einsätze, Benutzerkennungen und Baustellensperren.
Alte Zugänge, Phrasen und Schlüssel werden abgewiesen. Nach erneuter Einladung
ist die Eigenansicht wieder lesbar. Der Browsertest prüft danach die Sichtbarkeit
eigener Einsätze, fehlende Planungsaktionen für das Mitglied sowie automatische
Aktualisierung, Löschung und Neuladen. Das berechtigte Konto sieht die
wiederhergestellte Sperre einschließlich Anfangs- und Endtag. Dafür prüft der
Test getrennte Sitzungen in den Zeitzonen Berlin und Los Angeles. Die Eigenansicht
zeigt auch nach einer Umbenennung die aktuelle Projektbezeichnung. Sie erhält
die Bezeichnung verschlüsselt zusammen mit den eigenen Einsätzen. Persönliche
Abwesenheiten kommen aus dem eigenen verschlüsselten Adapter. Atomare
Baustellenwechsel, Wiederholungen, veraltete Formulare und verlorene oder
falsche Speicherantworten sind über zwei echte API-Instanzen geprüft. Siehe
[Einsatzplanung](verschluesselte-einsatzplanung.md).

Die Projekt- und Mitarbeitendenansicht zeigen belegte Zeilen mit den Titeln
aus den Einsätzen, bevor die Projektliste geladen ist. Unbelegte Projektzeilen und
der Excel-Export warten weiterhin auf die vollständige Liste. Der Kalender
bleibt nach dem Speichern sichtbar, bis die aktualisierten Einsätze eintreffen.
Eine verspätete Vorbelegung überschreibt keine Auswahl im Formular. Diese
Abläufe und die Projektauswahl für Einsätze und Sperren sind mit verzögerten
Antworten in Chromium geprüft.

Die Projektauswahl der Einsatzplanung sortiert nach Aktivität. In Zero Trust
zählen dafür bisher nur Anlage und Änderung des Projektstamms. In `master`
zählt auch der jüngste sichtbare Verlaufseintrag zum Projekt, etwa für einen
Bericht oder eine Datei. Die Reihenfolge kann deshalb abweichen. Für den
Abgleich muss auch geprüft werden, dass ein nicht freigegebenes Ereignis die
Sortierung nicht verändert.

Für in Zero Trust entstandene Ereignisse schlägt die Aktivitätsliste
Autorennamen erst für die angezeigte Seite nach. Ausgefilterte Ereignisse
lösen keinen Namensabruf aus. Übernommene Ereignisse beziehen den Namen
weiterhin aus ihrem eigens freigegebenen Verlaufsteil. Ein Test zählt die
Namensabrufe und prüft, dass die Liste bei unverändertem Verlauf keinen
weiteren Abruf startet und nach Entzug der Lesefreigabe keinen Namen anzeigt.

## Katalog, Kontakte und Kosten

**Produkte einschließlich Beschreibung suchen.** Listen, Suche, Anlegen,
Bearbeiten und Kategorien sind verbunden; Preisaufzeichnungen verwenden einen
eigenen Schlüssel. Produktlöschung entfernt Kategorien und abhängige Preise. Der
Preislistenimport veröffentlicht neue Produkte und Preise gemeinsam über
vorbereitete verschlüsselte Pakete. Weitere Produktverweise in noch nicht
umgestellten Fachbereichen und der vollständige Suchvergleich fehlen noch.

**Lieferanten und Preisaufzeichnungen.** Lieferantensuche über
Namen/Beschreibung, Anlage, Änderungen und Löschung sowie Preisänderungen und
signierte Löschungen sind angeschlossen. Öffentliche signierte Beziehungen
erlauben die Prüfung vorhandener Ziele und das Aufheben einer
Lieferantenzuordnung ohne Preisschlüssel. Freigaben für Lieferanten und Preise
bleiben getrennt. Siehe
[Lieferanten und Preise](verschluesselte-lieferanten-und-preise.md).

**Lieferscheine und Materialkosten.** Bestandsübernahme, Listen, Details,
Anlage, Bearbeitung und Kostenberechnung verwenden getrennte Mengen- und
Beschaffungsschlüssel je Projekt. Historische Preise werden im Browser
einschließlich Mikrosekunden und numerischer Kennungen ausgewählt. Anlagen sind
über mehrere Instanzen nummeriert und wiederholbar; Mengenänderungen erhalten
nicht lesbare Preise. Löschen erfordert ein eigenes Recht im Mengenbereich und
entfernt auch die Preise aus aktuellen Abfragen, ohne deren Schlüssel zu öffnen.
Verschlüsselte historische Fassungen und die vergebenen Nummern bleiben erhalten.
Beim Projektwechsel verschlüsselt der Browser Mengen und Preise für das
Zielprojekt. Die Zuordnung und beide Pakete werden gemeinsam bestätigt.
Eine physische Bereinigung der Historie steht aus.
Siehe [Lieferscheine](verschluesselte-lieferscheine.md).

**Kunden und Ansprechpartner.** Getrennte Schlüsselbereiche mit lokaler Suche,
Bearbeitung und Zuordnungen sind angeschlossen. Detailansichten laden den
ausgewählten Eintrag ohne das ganze Adressbuch; ein Test prüft die Abrufe und
weist fehlende und gelöschte Einträge ab. Beim Speichern werden zusätzlich
gelesene Bestände auf zwischenzeitliche Änderungen geprüft. Die Löschung
verwendet Markierungen. Eine physische Bereinigung steht noch aus. Siehe
[Kunden und Kontakte](verschluesselte-kunden-und-kontakte.md).

**Gemeinkostensätze und Stichtage.** Verschlüsselte Einzelobjekte, eigene
Benutzerfreigaben und atomisches Speichern aller drei Sätze sind angeschlossen.
Bestandsübernahme, Mehrinstanzbetrieb und zwei Seed-Recoveries sind geprüft.
Siehe [Gemeinkosten](verschluesselte-gemeinkosten.md).

**Projektkosten, Deckungsbeiträge und historische Preise.** Detailberichte und
Übersicht rechnen lokal mit historischen Preisen und Gemeinkosten. Fehlende
Freigaben ergeben leere Beträge mit einer Erklärung. Rechnungswerte und
projektbezogene Werkzeugnutzung besitzen eigene Schlüsselbereiche. Übernommene
zugeordnete Rechnungswerte sind unveränderlich und von optionalen OTS-Belegen
unabhängig. Manuelle Finanzänderungen erscheinen im Projektverlauf.
Bestandsübernahme, sechs Vergleiche mit PostgreSQL, abgewiesene signierte
Änderungsversuche über zwei API-Instanzen und zwei Seed-Recoveries sind geprüft.
Neue Rechnungen werden zusammen mit Nummer und XML-Sperre im Projekt gebucht;
der ergänzende Mehrinstanztest prüft auch Zahlungen und Schlussabrechnungen.
Siehe [Projektkosten](verschluesselte-projektkosten.md).

## Abrechnung, Druck und Darstellung

**Rechnungen, Abschläge, Zahlungen und Statusübergänge.** Der Browseradapter
rechnet und prüft X89-Dokumente, vergibt Nummern und legt ausgestellte Werte und
Zahlungen unveränderlich ab. Mehrinstanzbetrieb, verlorene Bestätigungen und
zwei Recoveries sind geprüft. Der Mitarbeitertest prüft getrennte Rechte für
Rechnung, Auftrag, Projektbuchung und Nummernvergabe. Bei der Rücksicherung
behalten ausgestellte Abschläge ihre Nummer und ihre Zahlungen. Die API
garantiert keine fachliche Richtigkeit geheimer Beträge. Siehe
[Abrechnung](verschluesselte-abrechnung.md).

**Rechnungsnummern und technische Eindeutigkeit.** Berechtigte Clients leiten
geheime Belegungskennungen aus den Nummern ab. Die API erzwingt deren
Einmaligkeit und gemeinsame Veröffentlichung mit der Rechnung, ohne die Nummer
zu lesen. Ein bewusst veränderter Client könnte eine falsche Zuordnung
signieren; die fachliche Gleichheit geheimer Nummern bleibt deshalb eine
Clientprüfung.

**Typst-Druck mit Bildern und PDFs.** Vorlagen und Anlagenverzeichnis sind mit
einem eigenen Schlüsselbereich verbunden; Originale verwenden unveränderliche
verschlüsselte Dateiblöcke. Vorschau, Medienprüfung und Kompilierung bleiben im
Browser. Einladungen geben die Vorlage zum Drucken frei. Siehe
[Druckvorlagen](verschluesselte-druckvorlagen.md).

Das Projektdatenblatt lädt Kontakte, Bemerkungen und berechtigte Stammdaten
parallel. Der Browser bezieht den Typst-Compiler aus der Anwendung, nicht
von einem CDN. Chromium öffnet das Datenblatt als PDF auch bei blockierten
externen Anfragen.

**Unternehmensanschrift und Nummernschema.** Die vorhandenen Formulare lesen und
speichern verschlüsselt. Einladungen geben die Anschrift automatisch zum Lesen
frei; das Rechnungsnummernschema hat einen eigenen Schlüssel. Jede
Formularansicht prüft ihren eigenen Ausgangsstand und bestätigt Änderungen erst
nach erneutem Lesen. Weitere Organisationseinstellungen fehlen noch. Siehe
[Organisation](verschluesselte-organisation.md).

**Persönliche GAEB-Ansichtseinstellungen.** Die Einstellungen werden
verschlüsselt übernommen und automatisch je Konto gespeichert, unabhängig von
KI-Rechten. Andere normale Benutzer erhalten keinen Zugriff. Kontowechsel
verwerfen wartende Schreibvorgänge. Der native Fachadapterlauf prüft Speicherung
und zwei Recoveries über getrennte API-Instanzen. Siehe
[Ansichtseinstellungen](verschluesselte-ansichtseinstellungen.md).

**Oberflächensprache.** Deutsch und Englisch lassen sich je Konto wechseln, ohne
Schreibzugriff auf Personalprofile. Die technische Sprachkennung bleibt an der
API sichtbar. Ab Beginn der Bestandsübernahme wird sie getrennt von der
unveränderten Benutzerquelle gespeichert.
[Details](verschluesselte-ansichtseinstellungen.md#oberflächensprache).

## Dateien und lokale Suche

**Dokumentvolltext mit Sprachen, Ranking und Ausschnitten.** Dateinamen und
vorhandener extrahierter Text sind lokal durchsuchbar. Der Browser liest PDFs,
Office-Dateien und UTF-8-Text beim Hochladen und bei neuen Dateiversionen aus.
Bei EML und MSG erfasst derselbe Browserparser wie in der Vorschau Betreff,
Adressen und Nachrichtentext.
Ein Worker wertet deutsche und englische Wortformen, Phrasen und Ausschlüsse
aus, bewertet Treffer und erzeugt sichere Ausschnitte. Native Mehrinstanztests
prüfen Rechteentzug und Versionswechsel.
Der Browsertest sucht nach Text aus hochgeladenen PDF- und Office-Dateien.
Ein Gerät ohne geladenen Index und fehlender OCR-Text schränken die Suche ein.
Siehe
[Dokumentensuche](verschluesselte-dokumentensuche.md).

**Positionsdatenbank aus bisherigen GAEB-Dateien.** Die Suche liest freigegebene
Vorgangstexte und Projektdateien im Browser. Mengen und Preise aus Vorgängen
werden dafür nicht geöffnet. Der begrenzte RAM-Index wird aus aktuellen
signierten Quellen aufgebaut; Suchbegriffe bleiben lokal. Siehe
[Positionssuche](verschluesselte-positionssuche.md).

**PDF-, DWG-, MSG- und EML-Vorschau.** Dateiablage, Ordner und Uploads sind
angeschlossen; Originale und Vorschauen werden erst im Browser entschlüsselt.
PDF- und EML-Browsertests prüfen echte Darstellung und Bereinigung bei
Kontowechsel. Siehe [Projektdateien](verschluesselte-projektdateien.md).

**PDF-Text, OCR und Vorschaubilder ohne offenen Browser.** Kein gleichwertiger
Hintergrundbetrieb. Lokale Arbeiten können mit dem Tab enden. Die
LLM-/OCR-Ausnahme gilt nur für den ausdrücklich aufgerufenen Ablauf.

**EuroOffice/ONLYOFFICE.** Normale Dateidialoge verwenden CryptPads
Browsereditoren. Neben gemeinsamer Bearbeitung und Lesezugängen decken die
DOCX-Browsertests den Rechteentzug während einer Speicheranfrage über zwei
API-Instanzen ab. Nach der Herabstufung öffnet derselbe Link die Datei zum
Lesen. Die API weist den alten Schreibvorgang ab, und ein berechtigtes Konto
kann den Entwurf anschließend ausdrücklich übernehmen. Ein Chromium-Test
mit dem echten Dienst prüft die Wiederverbindung nach einem API- und
WebSocket-Abbruch und das automatische Speichern nach dem fehlgeschlagenen
Upload. Weitere Browserläufe prüfen bei XLSX eine blattübergreifende
Neuberechnung und bei PPTX zwei bearbeitete Folien mit einem lokal
eingefügten PNG. In beiden Fällen speichert der Editor automatisch in der
verschlüsselten Projektablage, und ein Lesekonto kann die Datei öffnen.
Die schreibgeschützte XLSX-Vorschau lädt außerdem eine zwischenzeitlich
ersetzte Datei unter demselben Link. Komplexere Tabellen und
Präsentationslayouts sind noch zu prüfen. Siehe
[Editorprüfungen](editoren-ohne-klartextserver.md).

**diagrams.net.** Diagramme verwenden denselben geschützten Editorablauf und
dieselbe verschlüsselte Projektablage wie Office-Dateien. Der echte Diensttest
prüft gleichzeitige Änderungen an zwei Formen und eingebettete PNG-Bilder auf
zwei Seiten. Der Browser lädt auch Bilder aus komprimierten Seiten separat
verschlüsselt hoch. Beim erneuten Öffnen mit Leserechten und beim Abruf eines
noch nicht als Projektdatei bestätigten Entwurfs enthält der native XML-Export
beide Bilder bytegenau. Komponententests prüfen den Rechteentzug und verspätete
Antworten beim Dateiewechsel für DOCX und Drawio. Weitere Bildformate und
größere Diagramme brauchen eigene Vergleiche. Siehe
[Editorprüfungen](editoren-ohne-klartextserver.md).

## Assistent, Verläufe und eigene Werkzeuge

**LLM-Chat, Einlesen und MCP-Katalogsuche.** Chat und Einlesen verwenden
Live-MCP und verschlüsselte Benutzerverläufe. Im Chat sind auch Projektdaten,
Bautagesberichte, Regieberichte und Lieferscheine mit eigener Lesefreigabe
abrufbar. Projektkostensuche und Einzelabfragen verwenden dieselbe Berechnung
wie die Kostenübersicht. Fehlt eine Kostenfreigabe, zählt das betreffende Projekt
auch bei einer Suche über mehrere Projekte nicht zur Summe. Vorschläge für
Produkte, Kunden, Ansprechpartner und bestehende Projekte nutzen dieselben
Schreibfunktionen wie die Formulare. Eine Bestätigung veröffentlicht die
Änderungen aller betroffenen Bereiche gemeinsam mit dem Ausführungsnachweis.
Bei einer Projektumbenennung gehört der verschlüsselte Titel für die
Einsatzempfänger zur selben Transaktion.
Die Werkzeugsuche unterscheidet Stammdaten, laufende Buchungen und Inventuren.
Eine Auskunft zum Inventurstand eines Geräts setzt lesbare Stammdaten und
Inventuren dieses Geräts voraus.
Kunden, Ansprechpartner, Projekte und Lieferanten sind über die lokale Suche
erreichbar. Fragen zu Verknüpfungen prüfen beide beteiligten Bereiche.
Die Chatübernahme aus einer alten Sicherung erhält die Benutzerzuordnung.
Historische Annahmen ohne Ergebnisprotokoll bleiben erkennbar und werden nicht
erneut ausgeführt. Frühere Einleseverläufe lassen sich bei der Ersteinrichtung
aus einer zusätzlich ausgewählten Verwaltungsdatensicherung übernehmen. Dabei
werden nur die ausdrücklich gewählte Organisation und bekannte Benutzer
berücksichtigt. Die Originaldatensätze bleiben verschlüsselt erhalten. Neue Anfragen brauchen die
signierten Rechte des persönlichen Assistentenbereichs; Katalogsuche,
Preiszugriff und Schreibwerkzeuge bleiben getrennt. Konten ohne technische
Rollen können mit den passenden Freigaben chatten und Dokumente einlesen. Ein
Mehrinstanztest prüft diese Adapter einschließlich Rechteentzug und erhaltenem
persönlichem Verlauf. Weitere Chat-Werkzeuge und die Übernahme in weitere
Fachabläufe sind noch zu ergänzen. Die Klartextausnahme bleibt auf den
freigegebenen Kontext der laufenden Anfrage begrenzt.

Im Chat kann eine einzelne Nachricht für die [Projektdateisuche](llm-im-browser.md#projektdateien-im-chat)
freigegeben werden. MCP liefert Suchausschnitte und Textseiten mit Quellenlinks.
Der Browser liest nur aktuelle Extraktionen und prüft vor jedem Abruf erneut die
Dateifreigabe. Der Einlesen-Dialog verwendet weiterhin ausschließlich die
Produktsuche.

**Laufende LLM-Anfragen beim Seitenwechsel.** Eine gemeinsame Laufzeitverwaltung
hält Anfragen im geöffneten Tab. Beim Einlesen bleibt der nicht schließbare
Dialog bis zum geprüften und verschlüsselt gespeicherten Ergebnis offen. Neue
Anfragen brauchen keine serverseitigen Hintergrundjobs. Übernommene frühere
Einlesevorgänge kennzeichnen wartende oder laufende Anfragen als unterbrochen.

**Listen, zuletzt geändert und zuletzt besucht.** Persönliche Besuche,
Aktionsverläufe und Dashboard-Fixierungen verwenden den verschlüsselten
Datenkern. Schnellaktionen und die Liste der letzten Besuche erscheinen
unabhängig voneinander, sobald ihre Daten geladen sind. Wenn nur einer der
Abrufe fehlschlägt, bleibt der andere Bereich benutzbar.

Gleichzeitig gespeicherte Einträge werden nach Versionskonflikten erneut
zusammengeführt. Fixierungen werden nach bestätigter Übernahme aus dem alten
Klartextspeicher entfernt. Der gemeinsame Änderungsverlauf wertet
angenommene signierte Stände aus und übernimmt vorhandene Einträge mit
ursprünglichen Urhebern und Zeitpunkten. Feldänderungen und historische Namen
folgen getrennten Inhaltsfreigaben. Einträge ohne eindeutige Zuordnung bleiben
vorerst in gesonderten Bereichen der Autorität; deren normale Rechteauswahl und
gemischte freie Beschreibungen fehlen noch. Der native Fachadapterlauf prüft
wiederholte Übernahme und zwei Recoveries über getrennte API-Instanzen. Siehe
[persönliche Verläufe](persoenliche-verlaeufe.md) und
[gemeinsamen Änderungsverlauf](gemeinsamer-aenderungsverlauf.md).

**Eigene Client-Skripte.** Skripttexte, Metadaten und Suche verwenden den
verschlüsselten Browseradapter. Eigene Schlüssel und getrennte Rechte für Lesen,
Anlegen, Bearbeiten und Löschen sind angeschlossen. Die ursprünglichen Skripte
werden mit ihren Urhebern übernommen. Ein nativer Test prüft zwei API-Instanzen,
Rechteentzug und zwei Recoveries. Die Ausführung bleibt auf die Datenfreigaben
des angemeldeten Kontos beschränkt. `sortsys-client` stellt Skripten keine
Methoden zum Anmelden oder Wechseln der Sitzung bereit. Im Chromium-Test
kodiert ein Skript Binärdaten im Worker und gibt das Ergebnis in der
Skriptkonsole aus. Eine separate Prüfung im Editor stellt sicher, dass nur die
aktuelle Fach-API angeboten wird.

## Sicherung und Schemaänderungen

**Sicherung und Wiederherstellung.** Die Betreiberverwaltung erstellt
geschlossene verschlüsselte Mandantendateien und bietet sie zum Download an. Die
unabhängige Kontrolldatei und die Office-Stände gehören zusätzlich zur
vollständigen Sicherung. Alte Recovery- und Rechtezustände werden
zurückgewiesen. Laufende Bereichsfreigaben, Schlüsselzuordnungen und
Anlagenachweise erhalten ebenfalls unabhängige Nachweise. Der veränderliche
Inhaltscursor bleibt davon getrennt. Die Organisationsverwaltung kann einen
älteren Fachstand prüfen und freigeben. Die Vorschau prüft die lesbaren
Projekte und Adressdaten samt Verknüpfungen sowie die Bezüge erhaltener
Werkzeugbuchungen, Auftragsbestätigungen und ausgestellter Rechnungen. Die
Vorschau prüft auch die Projekt- und Personalbezüge lesbarer Planungseinträge.
Bei lesbaren Abwesenheitsanträgen gleicht der Browser die Entscheidung mit
der Signatur des Antrags ab. Ein Test mit zwei API-Prozessen spielt eine
gültige Sicherung zurück und weist eine falsche Zuordnung auch dann zurück,
wenn der Antrag bereits zurückgezogen wurde. Chromium zeigt den Fehler in
der Vorschau und sperrt die Freigabe im Dialog.
Bei Lieferscheinen und Regieberichten prüft sie die Projekt- und Produktbezüge
mit den Nachweisen aus der Sicherung. Ein dort fehlendes Produkt bleibt in der
Vorschau als Hinweis sichtbar.
Bei Projektdateien prüft der Browser die Ordner, die Blöcke für Originale
und Vorschaubilder sowie die Fotoverknüpfungen aus Bautagesberichten.
Für das Organisationslogo und Dateien der Druckvorlage prüft er die
Dateieinträge und Blöcke gemeinsam. Beschädigte Blöcke sperren die Freigabe.
Fehlende Leserechte erscheinen in der Vorschau. Im Produktionsbrowser sind
Abbruch und Bestätigung über zwei getrennte API-Prozesse geprüft. Danach sind
ein wiederhergestelltes Bautagesberichtsfoto, die gesperrte Auftragsbestätigung
und der Zahlungsstand der vorhandenen Rechnung sichtbar. Der Test öffnet einen
wiederhergestellten Lieferschein mit seinem Produktbezug. Er öffnet auch
das wiederhergestellte Logo und erzeugt aus der Druckvorlage mit eingebundenem
Bild eine PDF-Vorschau. Ein vollständiger Abgleich aller verschlüsselten
Fachdaten steht noch aus.
Ein Test startet den Datendienst aus einem vollständigen DuckDB-Dateisatz neu
und prüft Anmeldung, ein Projekt, dessen Anhang und einen weiteren
Phrase-Wechsel. Die [Betriebsdokumentation](deployment.md#sicherungen-und-wiederanlauf)
beschreibt die getrennte Office-Ablage und die Aufbewahrung aktueller
Sicherheitsnachweise.

**Migrationen über Inhaltsfelder.** Berechtigte Clients migrieren Inhalte.
Servermigrationen betreffen nur öffentliche Hüllen und Referenzen.

Die Browser lesen Berechtigungsverzeichnisse inzwischen in geprüften Seiten
mit höchstens 128 Bereichen. Die Vertrauenskette und die signierten Regeln
werden nur mit der ersten Seite übertragen. Der gesamte Bestand ist auf 4.096
Inhaltsbereiche und 50.000 Schlüsselgenerationen begrenzt. Ein gegen Rücksetzen
geschützter Zähler erfasst neue Schlüsselgenerationen beim Veröffentlichen
und bei einer Recovery. Einzelne Schlüsseländerungen lassen Platz für eine
vollständige Rotation. Die Recovery kann diesen Platz nutzen. Der Browser
liest den Bestand seitenweise mit bis zu 256 Einträgen je Anfrage. Er überträgt
den Plan in hashgeprüften Teilen von höchstens 128 KiB. Die API aktiviert ihn erst
nach Erhalt aller Teile. Je Plan sind höchstens 512 Teile und 64 MiB zulässig.

Ein nativer Lasttest veröffentlicht 96 Bereiche mit je 105 Schlüsselgenerationen
über die regulären Endpunkte. Nach einer Seed-Recovery über eine zweite
API-Instanz bleiben die gespeicherten Inhalte aus der ersten und letzten
Generation lesbar. Der Zähler entspricht den 10.080 historischen Generationen
und den anschließend neu angelegten Schlüsseln.

Die Prüfung betrifft die heutigen Browseradapter für
[Produkte](../sortsys-webapp-v2/app/lib/data/products.ts),
[Projektkosten](../sortsys-webapp-v2/app/lib/data/projectCosts.ts) und
[Abrechnung](../sortsys-webapp-v2/app/lib/data/commercialBilling.ts) sowie
[verschlüsselte Dokumentnachrichten](../sortsys-api-v2/rust-api/src/zerotrust/document_messages/persistence.rs),
[Typst](../sortsys-gaeb/src/core/typstCompiler.ts),
[Editorfreigaben](../sortsys-api-v2/rust-api/src/editors.rs) und die
[Skriptlaufzeit](../sortsys-webapp-v2/app/lib/clientScriptRuntime.tsx). Die
früheren SQL-Handler und Klartext-Dokumentrouten sind aus der API entfernt.

## Office-Dokumente ohne Klartext-Dokumentserver

CryptPads
[Office-Anbindung](https://github.com/cryptpad/cryptpad/blob/86dc5ae80daa47f3b46487da9b33aeeb38846899/www/integration/main.js)
nimmt eine Datei als `Blob` im Browser entgegen und meldet gespeicherte Stände
ebenfalls als `Blob` zurück. Die
[Installation der Office-Komponenten](https://github.com/cryptpad/cryptpad/blob/86dc5ae80daa47f3b46487da9b33aeeb38846899/install-office.sh)
bindet auch die WASM-Konvertierung ein. Die normalen sortsys-Dateidialoge
verwenden inzwischen diesen Weg und einen eigenen Dienst für Editorcode und
verschlüsselte Sitzungsstände.

Der neue Browseradapter verwendet ausschließlich den Blob-Weg und prüft bei
`postMessage` das Absenderfenster und die genaue Origin. Er wartet vor dem
Öffnen auf die verschlüsselt gespeicherte Sitzungsfreigabe. Der Dateiadapter
bestätigt Speichervorgänge erst nach der verschlüsselten Ablage. Ein Leser
erhält keinen Bearbeitungszugang. Zwei unabhängige Browseranmeldungen haben in
einem echten Editorlauf gemeinsam ein DOCX geändert; ein dritter Browser konnte
den gemeinsamen Stand mit dem Leseschlüssel öffnen. Ein verzögerter Export aus
demselben Raum kann eine inzwischen bestätigte Dateiversion nicht ersetzen. Der
Browser prüft außerdem die Übernahme unbestätigter DOCX-Änderungen nach einem
Rechtewechsel. Weitere Dateifunktionen und Cache-Verhalten bei anderen Formaten
bleiben zu prüfen. Die
[Quellprüfung der Office- und Diagrammeditoren](editoren-ohne-klartextserver.md)
beschreibt die geprüften Wege und bisherigen Tests.

## Volltextsuche konkret erhalten

### Produktkatalog

Die Bestandsumstellung überführt geprüfte Produktzeilen samt Kategorien und
Preisaufzeichnungen jetzt in getrennte verschlüsselte Sammlungen. Ein
Katalogleser braucht den Preisschlüssel weder anzufordern noch zu öffnen.
Umgekehrt kann eine reine Preisfreigabe Preisaufzeichnungen öffnen, ohne den
Schlüssel für Produktbeschreibungen anzufordern. Die
[Browserkomponente](../sortsys-webapp-v2/app/lib/data/products.ts) prüft die
entschlüsselten Zeilen gegen das abgeleitete Fachdatenmodell in DuckDB. Exakte
Kennungen und Zeitstempel mit Mikrosekunden bleiben bei dieser Umwandlung
erhalten.

Die API liefert die verschlüsselten Objekte seitenweise. Jede Seite gehört zu
einem bestätigten Änderungsstand; Änderungen während des Abrufs erzwingen einen
Neustart. Der Leser veröffentlicht erst die vollständig geprüfte Sammlung. Der
Datendienst lädt die Ciphertexte einer Seite gemeinsam und prüft dabei ihre
Inhaltsadressen. Die API begrenzt Anzahl und Datenmenge pro Seite. Im Browser
laufen höchstens 16 Entschlüsselungen gleichzeitig; Zugriffe auf dieselbe
Schlüsselgeneration teilen sich eine bereits laufende Anfrage. Signaturen,
Mandantenbindung und Zeilenstruktur werden weiterhin für jedes Objekt geprüft.
Eine beschädigte Seite oder ein nachträglicher Kontowechsel liefert keinen
teilweise geprüften Katalog. Fehler beim Lesen des privaten JSON enthalten keine
Ausschnitte aus dem entschlüsselten Inhalt. Zusammengehörige Schreibpakete
verwenden eine gemeinsame Transaktion und Versionsprüfung im gemeinsamen
DuckDB-Dienst. Mehrere API-Instanzen vergleichen dabei die gelesenen Datensätze
und Katalogstände mit dem Stand beim Speichern. Geheime Produktinhalte werden
dafür nicht gelesen.

Fehlen die Schlüsselpakete in einer Objektseite, liest der Browser den
Bereichsnachweis und die eigene Schlüsselhülle gemeinsam unter derselben
Berechtigungsprüfung. Bereits mitgelieferte Pakete benötigen keinen weiteren
Abruf. Fehlerhafte oder fehlende Pakete werden abgewiesen; sie lösen keine
zusätzlichen Einzelabrufe aus.

Kennt der Browser die Objektkennungen bereits, ruft er bis zu 32 Objekte
zusammen ab. Die API fragt deren Speicherorte im DuckDB-Dienst ebenfalls
gemeinsam ab. Im Mehrinstanztest benötigen 320 ausgewählte Produkte zehn
Abfragen ihrer Speicherorte. Die Prüfung von Freigaben und Signaturen gilt
weiterhin für jedes einzelne Objekt.

Schreibanfragen nennen außerdem den vollständig geprüften Katalogstand. Zwei
reguläre Clients können dadurch nicht gleichzeitig dieselbe Artikelnummer für
verschiedene Produkte auf Grundlage eines veralteten Stands vergeben. Ein
berechtigter Client kann weiterhin absichtlich fachlich ungültige Inhalte
signieren; diese Grenze der Inhaltsprüfung bleibt bestehen.

Die lokale Suche berücksichtigt Beschreibung, Namen, Marke, Artikelnummer und
Regiebezeichnung. `WDVS-Sys` findet beispielsweise `WDVS-System`.
`WDVS Sys` findet auch getrennt stehende Wörter, unabhängig von ihrer
Reihenfolge. Der Suchbegriff bleibt im Browser. Die Produktoberfläche
verwendet den lokalen Zugriff für Listen, Suche, Anlegen, Bearbeiten,
Kategorien und Einheitenvorschläge. Abonnierte Listen
werden nach einer lokalen Änderung aktualisiert. Der
[Ereignisabgleich](verschluesselte-synchronisierung.md) aktualisiert sie auch
bei Änderungen über eine andere API-Instanz. Nach Verbindungsabbrüchen werden
Berechtigungen und Datenstand erneut geprüft.

Die Befehlspalette verwendet denselben Ereignisabgleich. Ändert sich eine
Produktbeschreibung während der Suche, aktualisiert sich die Trefferliste bei
derselben Eingabe. Die Palette liest die jeweils betroffenen Bereiche und zeigt
deren Treffer an, sobald sie verfügbar sind. Ein Wechsel der Suchbegriffe
beendet die vorherigen Abonnements. Beim Entzug des Katalogzugriffs schließt
sich eine gerade geöffnete Palette. Nach dem erneuten Öffnen erscheinen darin
keine Katalogtreffer mehr.

[Einladungen](benutzerfreigaben.md) stellen bestätigten Konten ausgewählte
Katalog- und Preiszugriffe bereit. Für diese Bereiche ist auch das Ändern
bestehender Freigaben angebunden. Änderungen am Leserkreis sperren neue
Schreibvorgänge bis zum automatischen Schlüsselwechsel. Ein unterbrochener
Wechsel lässt sich bei erneutem Öffnen der Verwaltung fortsetzen.
Preisänderungen und signierte Produkt-/Lieferantenlöschungen sind inzwischen
[angeschlossen](verschluesselte-lieferanten-und-preise.md). Die optionale
[Backupübernahme](bestandsumstellung.md) führt die angeschlossenen Fachadapter
bei der Einrichtung eines neuen Mandanten zusammen. Ein signierter Abschluss
bindet ihre Quellbelege und Zielstände. Die frühere Installation und ihre
Originaldateien bleiben dabei unverändert. Verbleibende Unterschiede sind bei
den jeweiligen Arbeitsabläufen aufgeführt.

Im [Chromium-Test](../sortsys-webapp-v2/scripts/e2e/development.browser.mjs)
wird eine Produktbeschreibung geändert und anschließend über ein Wort aus
dieser Beschreibung gefunden. Ein zweites Konto ohne Freigabe erhält keinen
Treffer. Die Rollenprüfung öffnet und sperrt den Katalog bei laufender Sitzung
über zwei API-Instanzen. Die Suche nach Produktkennungen, Wortanfängen und
zusammengesetzten Begriffen ist gegen
[Ergebnisse der früheren PostgreSQL-Abfrage](../sortsys-webapp-v2/app/lib/search/prefixQuery.test.mjs)
geprüft. Der [native Test für Preise und Lieferanten](../sortsys-webapp-v2/scripts/test-stock-store.ts)
prüft signierte Referenzen und konkurrierende Änderungen. Bereits bekannte
Schlüssel lassen sich nicht zurückholen. Neue Preisstände benötigen nach
einem Rechteentzug eine Schlüsselrotation.

Der gemeinsame Browser-Client führt Fachaufrufe lokal aus und verweigert einen
ungeprüften Netzwerkaufruf. Das gilt auch für dynamische Aufrufe und abonnierte
Listen: Ein serverseitiges Verbot allein würde nicht verhindern, dass
Suchbegriffe oder Formulareingaben bereits im HTTP-Request auftauchen.
API-Antworten bleiben im begrenzten RAM-Cache. Das unabhängige Setup verwendet
keinen bisherigen unverschlüsselten IndexedDB-Cache.

Der [Ablauf laufender LLM-Anfragen](llm-im-browser.md) beschreibt den
Fortschrittsdialog und den flüchtigen MCP-Transport. Die Webapp prüft neue
Einleseergebnisse und legt sie im verschlüsselten Benutzerbereich ab. Auch frühere
Einleseverläufe sind angeschlossen: Benutzereigentum, ursprüngliche Zeitpunkte
und verwendbare Ergebnisse bleiben erhalten. Unterbrochene oder fehlerhafte
Ergebnisse erhalten eine entsprechende Meldung; die vollständige Quelle bleibt
im Archiv. Alte Chatverläufe werden mit ihren ursprünglichen
Benutzerzuordnungen, Nachrichten und Entscheidungen übernommen. Fehlende
historische Ausführungsnachweise bleiben als fehlend erkennbar; die Übernahme
führt keine Vorschläge erneut aus. Der native Chat-Test prüft Rechteentzug und
zwei Recoveries samt erneuter Mitgliederfreigabe.

### Weitere Suchen und verbleibende Unterschiede

Die früheren PostgreSQL-Suchen hatten verschiedene Bedeutungen. Stamm- und
Produktdaten verwendeten `create_query` mit der Konfiguration `simple`,
verknüpften Wörtern und Präfixsuche. Die Positionssuche hatte eine eigene
Wortzerlegung und Präfixabfrage. Die Dokumentvolltextsuche verknüpfte deutsche
und englische `websearch_to_tsquery`-Abfragen mit einer einfachen Wortabfrage.
Sie erzeugte Ausschnitte über `ts_headline` und sortierte nach `ts_rank_cd`
sowie stabilen weiteren Kriterien. Kaufmännische Listen verwendeten dagegen auch
`ILIKE` über Bezeichnung, Referenz und Kundenname. Die verschlüsselte
Vorgangsliste prüft dieselben drei Felder lokal und filtert vor der
Seitenauswahl. `%` steht für beliebig viele Zeichen, `_` für ein Zeichen.
Randabstände bleiben bei nichtleeren Suchbegriffen erhalten. Ein Vergleich
von 3.332 Muster-Text-Paaren mit PostgreSQL (`C.UTF-8`) lieferte dieselben
Treffer. Eine verschlüsselte Testliste prüft, dass die Suche auch über
Seitengrenzen hinweg der Erstellungszeit mit Mikrosekunden und anschließend
der numerischen Kennung folgt. Der Vergleich deckt keine abweichenden
Datenbankkollationen ab.

Der lokale Präfixabgleich für Katalog, Lieferanten, Personal, Werkzeuge und
Skripte wurde anhand von 45 Suchfällen mit der früheren SQL-Abfrage in
PostgreSQL 18.6 verglichen. Weitere 24 Suchfälle vergleichen jeweils
Projekt-, Kunden- und Ansprechpartnerdaten. Darunter sind Bindestriche,
Artikelnummern, URLs, Dateipfade, Telefonnummern und E-Mail-Adressen. Seltene
Schreibweisen und länderspezifische Regeln des PostgreSQL-Textparsers sind nur
teilweise abgedeckt.

Ein Austausch gegen ein beliebiges JavaScript-`includes` oder die ungeprüfte
Standardsuche einer anderen Datenbank wäre daher keine Funktionsgleichheit. Auch
eine korrekte Suche in nur einem bereits geladenen Ausschnitt darf nicht als
Suche über alle berechtigten Daten dargestellt werden.

Die Browser-Datenbank ist DuckDB-Wasm. Die Dateisuche verwendet einen eigenen
Worker mit deutscher und englischer Wortstammverarbeitung. Verknüpfte Wörter,
Phrasen, Ausschlüsse und `OR` haben Vergleichstests. Dateinamentreffer,
Häufigkeit und Wortabstände bestimmen die Relevanz; Ausschnitte verwenden
Zeichenbereiche für die Hervorhebung. Die übrigen Fachsuchen behalten ihre
jeweils eigene Suchbedeutung. Die
[Dokumentensuche](verschluesselte-dokumentensuche.md) beschreibt den umgesetzten
Umfang.

Ein Vergleich mit PostgreSQL 18.3, dem Suchvektor aus
`260907130000_project_file_full_text.sql` und der Abfrage aus
`project_files.rs` (`master` bei `513058b`) liefert bei zwölf synthetischen
Anfragen dieselben Treffer in derselben Reihenfolge. Die wörtliche
Alternative entspricht in diesen Fällen `PLAINTO_TSQUERY('simple', …)`:
`"Stahl Tor"` findet auch „Stahl und Tor“, `Stahl -Beton` auch „Stahl und
Beton“. `Stah` findet auf beiden Seiten kein Dokument mit „Stahl“.
Mit den deutschen und englischen Stoppwortlisten stimmen auch fünf gesonderte
Testanfragen in Treffern und Rangfolge überein. `"Fenster und Halle"` findet
zum Beispiel „Fenstern der Halle“. Die Reihenfolge kann bei Ausschlüssen von
PostgreSQL abweichen. Diese Stichproben belegen keine Gleichheit für alle
Anfragen oder Bestände.

Der aktuelle Client baut seine Suchdatenbank im Arbeitsspeicher aus den
freigegebenen verschlüsselten Datensätzen auf. Die entschlüsselte DuckDB-Datei
wird weder in IndexedDB noch in OPFS abgelegt. Das vermeidet eine weitere
ungeschützte Datenkopie, kostet auf einem neuen Gerät aber Übertragungszeit und
Arbeitsspeicher. Ein Index, der nur einen geladenen Ausschnitt durchsucht, darf
nicht als vollständige Suche über alle berechtigten Daten erscheinen.

Zusätzliche verschlüsselte Suchsegmente könnten den ersten Abruf großer
Dokumentbestände verkürzen. Ein solcher persistenter Suchindex ist noch keine
zugesagte Funktion. Er müsste Quellversionen und Inhaltsfreigaben binden, damit
beispielsweise vertrauliche Preisnotizen nicht als allgemein lesbare Ausschnitte
erscheinen. Dateinamen, Trefferzahlen und Gleichheitsmerkmale gehören ebenfalls
zu diesem Schutz.

### Quack für die serverseitige Ablage

Der Dienst `duckdb` ist in beiden Compose-Dateien und in der
Entwicklungsumgebung enthalten. Er verwendet DuckDB 2.0 mit
[Quack](https://duckdb.org/docs/2.0/quack/overview). Nur dieser Dienst öffnet
die Dateien zum Schreiben. API-Instanzen verbinden sich über das interne
Netzwerk; Browser erhalten weder eine Quack-Verbindung noch das Dienstkennwort.

Jeder Mandant erhält `tenants/<technische-kennung>.duckdb`. Der Dateiname wird
aus der Mandantenkennung abgeleitet und enthält keine Firmenbezeichnung. Eine
separate `control.duckdb` gehört dem Datendienst. Chiffrate und ihre technischen
Verweise liegen gemeinsam in der Mandantendatei. Ein Paket wird zuerst dauerhaft
gespeichert, bevor der API-Vorgang seinen Verweis veröffentlicht. Bei einem
abgebrochenen Vorgang können unerreichbare verschlüsselte Pakete zurückbleiben;
ein teilweise veröffentlichter Fachstand wird dadurch vermieden.

Das neue Setup läuft unabhängig von der bisherigen Installation. Es gibt keinen
vorgesehenen Mischbetrieb und keine laufende Bestandsmigration. Ein altes
PostgreSQL-Backup wird ausschließlich im Browser bei der Einrichtung eines neuen
Mandanten gelesen; die [Bestandsübernahme](bestandsumstellung.md) beschreibt
diesen Weg und seine Grenzen.

Der Produktionsstart verwendet den eigenständigen DuckDB-Datendienst. Anmeldung,
Ersteinrichtung, Schlüsselregister, Objekt- und Dokumentstände,
Kataloglöschungen, Live-LLM-Sitzungen und die OpenTimestamps-Warteschlange
laufen über diesen Speicher. Der optionale Backupweg verwendet eine lokale
SQL-Quelle, keine laufende alte Datenbank. Der Datendienst verweigert inzwischen
eine Mandantendatei mit älteren Recovery- oder Sicherheitsnachweisen. Im
[Wiederanlauftest](mandanten-wiederherstellung.md#nachweise-vor-produktiver-nutzung)
bleibt ein zweiter Mandant in diesem Fall erreichbar. Für die Abrechnung prüft
der Test den GAEB-Auftrag, eine gesperrte Abschlagsrechnung, ihre Zahlungen und
die anschließende Schlussrechnung mit fortlaufender Nummer. Die Prüfung aller
Fachabläufe nach einem Wiederanlauf steht noch aus.

Die [Betreiberverwaltung](verschluesselte-sicherungen.md) erstellt mit
`COPY FROM DATABASE` eine eigene DuckDB-Datei und schließt sie vor der
Veröffentlichung. Erst nach dem Synchronisieren und atomaren Umbenennen lässt
sich diese Datei herunterladen. Sie kann unabhängig vom laufenden Dienst
geöffnet werden. Ein beliebiges Kopieren der aktiven Datei wäre unsicher:
Bestätigte Änderungen können noch im
[Write-ahead-Log](https://duckdb.org/docs/2.0/operations_manual/footprint_of_duckdb/files_created_by_duckdb)
liegen, und während des Kopierens könnten weitere Änderungen eintreffen. Der
aktuelle Recovery-Stand muss auch nach der Wiederherstellung einer älteren
Sicherung verhindern, dass eine bereits verbrauchte Phrase wieder gültig wird.

Quack stellt eine [SQL-Oberfläche](https://duckdb.org/docs/2.0/quack/security)
bereit. Der Dienst ist deshalb ausschließlich über das interne Datennetz
zugänglich und verlangt ein Dienstkennwort. Die API prüft weiterhin
Mandantenzugehörigkeit und Berechtigungen. In DuckDB werden die unveränderlichen
verschlüsselten Pakete über ihren Hash adressiert; ihre Klartexte oder
Entschlüsselungsschlüssel werden dort nicht benötigt.

Die Rust-Anbindung nutzt direkte C-API-Abfragen: Vorbereitete Anweisungen der
Rust-Bibliothek funktionieren derzeit nicht durchgängig mit `CONNECT`.
Konkurrierende Schreibtransaktionen verwenden Versionsprüfungen im gemeinsamen
Datendienst. Technische Metadaten und Objektverweise werden gemeinsam bestätigt.
Das Änderungsjournal enthält ausschließlich technische Kennungen und Hinweise,
keine entschlüsselten Fachinhalte. Die neue Übertragung wartet pro aktivem
Mandanten und API-Instanz auf Commits und verteilt die Hinweise an dessen
Browser. Sie übernimmt keine Rechteentscheidung des Clients: Die API prüft den
jeweils aktuellen Zugriff, bevor sie Hinweise auf einen geschützten Bereich
weitergibt.

Konfiguration und der Umfang der Netzwerkprüfungen stehen in der
[Anleitung zum Datendienst](../sortsys-store/README.md).

Sofortige vollständige Ergebnisse auf einem neuen Gerät werden nicht zugesagt.
Es gibt keinen privaten Suchdienst mit einer bereits vollständigen Indexkopie.
Die Oberfläche muss den Synchronisierungsstand erkennbar machen und
unvollständige Ergebnisse entsprechend kennzeichnen.

Ein Bereich mit Preisen darf keine Suchbegriffe oder Ausschnitte in einen weiter
lesbaren Leistungsindex einschleusen. Dasselbe gilt für Dateinamen,
Trefferzahlen und einen öffentlichen SHA-256-Fingerabdruck bekannter
Positionstexte. Die frühere Installation und ihre Klartextindizes gehören nicht
zum neuen Laufzeitbetrieb. Blindindizes sind keine vorausgesetzte Abkürzung: Sie
verändern Suchmöglichkeiten und offenbaren Gleichheiten beziehungsweise
Suchmuster.

Die lokale Suchkomponente führt Textabgleich, Rechteprüfung und Pagination aus.
Die Auswahloberfläche filtert ihre Ergebnisse nicht nochmals nach dem
Anzeigenamen.

## Vergleichsfälle und Freigabekriterien

Vergleichstests verwenden dieselben erlaubten Quellstände aus dem früheren
PostgreSQL-System und dem lokalen Suchweg. Verglichen werden Treffer,
Reihenfolge, Ausschnitte, Pagination und erkennbare Unvollständigkeit des
Indexstands. Nötig sind unter anderem:

- Ein Produkt wird ausschließlich über ein Wort in seiner Beschreibung gefunden;
  Namen und Artikelnummer enthalten das Wort nicht.
- Mehrere Suchwörter, Präfixe und Artikelnummern mit Satzzeichen behalten die
  bisherige Bedeutung. Umlaute, `ß`, Bindestriche, unterschiedliche
  Schreibweisen und sehr kurze Suchwörter werden gezielt verglichen.
- Deutsche und englische Dokumenttexte lassen sich mit denselben üblichen
  Suchanfragen finden. Wortfolgen und Ausschlüsse müssen sich für die Suche
  nach konkreten Unterlagen eignen. Andere Punktwerte oder Ausschnitte sind
  akzeptabel, solange die gesuchte Unterlage klar erkennbar und auffindbar bleibt.
- Ein Benutzer mit Teilrechten findet keine Treffer oder Ausschnitte aus
  verborgenen Preisen, Nachunterlagen oder fremden Projekten. Das gilt auch,
  wenn eine Suchanfrage Wörter aus mehreren Inhaltsbereichen kombiniert.
- Ein neues Gerät, ein gelöschter Browsercache und unterbrochene
  Synchronisierung erzeugen keine irreführend vollständige leere Ergebnisliste.
- Ein neuer PDF-Upload erhält Text und OCR-Ergebnisse einschließlich
  Aktualisierung des Index. Fehler, Wiederholungen und veraltete Ergebnisse nach
  einem Dateiwechsel werden korrekt behandelt.

Für Kosten und Rechnungen werden dieselben Eingaben einschließlich
Dezimalstellen, historischer Preise, Nachlässe, Steuer, Rundung und
Abschlagsketten verglichen. Gleichzeitige Änderungen benötigen aktuelle
Versionen und gültige Schreibrechte. Ungültige Felder, falsch typisierte Werte
und manipulierte CRDT-Pakete gehören zu den Negativfällen: Der berechtigte
Client darf sie nicht ungeprüft anwenden. Die API kann ihre fachliche
Ungültigkeit nicht erkennen.

Neben dem Ergebnis zählt der Arbeitsablauf: neue Anmeldung, erster Suchzugriff,
warmer Suchzugriff, schneller Text, gleichzeitige Bearbeitung und unterbrochene
Synchronisierung werden auf schwächeren Geräten gemessen. Die zusätzlichen
Kosten für Arbeitsspeicher, Indexspeicher und Datentransfer werden mit erfasst.
Für diese Gerätevergleiche liegen noch keine belastbaren Leistungswerte vor.

## Noch nicht gleichwertig zugesagte Funktionen

Der reine Browseransatz hat weiterhin keine vollständige serverseitige
Inhaltsprüfung und keine unabhängig von Endgeräten verfügbare Suche oder OCR.
Diese Einschränkungen werden für den ersten Ausbau bewusst akzeptiert. Es gibt
keinen stillschweigenden Ersatz durch einen Dienst mit
Entschlüsselungsschlüsseln.

Der neue Office-Weg verwendet CryptPads Browsereditoren. Seine bereits geprüften
Datei- und Zusammenarbeitsfunktionen ersetzen keinen vollständigen Vergleich
aller Office-Funktionen. Der frühere Klartext-Dokumentserver und Jobrunner
gehören nicht zum neuen Laufzeitbetrieb. Die LLM-Ausnahme erlaubt keinen
allgemeinen Hintergrundzugriff auf verschlüsselte Dateien.

Die noch offenen Arbeitsabläufe und die vergleichbare Bedienlatenz sind damit
nicht nachgewiesen. Ein produktiver Wechsel darf erst für die jeweils geprüften
Bereiche erfolgen.
