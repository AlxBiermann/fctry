# Wie sich fctry dem Arbeitsstil anpassen kann

Stand 29. Dezember 2026 · Analyse der bisherigen Anwendung, Produktvergleich und lokaler Test

Die größte Einstiegshürde war die Reihenfolge der Entscheidungen. Wer einen Fehler melden wollte, musste zuerst wissen, auf welches Board er gehört. Wer schon eine Lösung im Kopf hatte, musste das Format einer Build-Spezifikation kennen. Und wer einen Agenten korrigieren wollte, musste unterscheiden, ob eine Notiz den laufenden Agenten überhaupt erreicht. Diese drei Stellen sind jetzt direkt in der Oberfläche bedienbar.

## Vom Anliegen zum nächsten Schritt

- **„Ich habe eine Idee.“** In **Home → New task → Plan an idea** reicht ein Titel. Ein Ticket kann den Kontext ergänzen. In Refine fragt der Agent standardmäßig einzeln nach. Mit **Ask independent questions together** kann er voneinander unabhängige Fragen bündeln. Du kannst seine Empfehlung übernehmen, ändern oder selbst antworten. Die fertige Spezifikation bleibt zur Freigabe bei dir.
- **„Etwas funktioniert nicht.“** **Fix a bug** nimmt Symptome und Reproduktionsschritte entgegen. Der Agent kann die Spezifikation nach der Untersuchung verfassen. Der Fehler liegt im Build-Board.
- **„Die Anforderungen stehen schon fest.“** **Build from a spec** nimmt Markdown oder über **Write with fields** Ziel, Umfang und mehrere Nachweise an. Ein unfertiger Entwurf darf in Ready liegen bleiben. Die vorhandene Prüfung entscheidet, ob die Spezifikation für den Start ausreicht. Das Formular bietet nur dann eine Rückübersetzung an, wenn Inhalt, Formatierung und Kennungen der Nachweise exakt erhalten bleiben.
- **„Das soll erst morgen losgehen.“** Bei aktivem Autostart hält **Skip automatic start for this task** genau diese Build-Aufgabe in Ready, auch nach einer späteren Ergänzung der Spezifikation. Die übrigen Aufgaben behalten die Projekteinstellungen. Der manuelle Start lässt die nachfolgenden Prüfungen und Rollenwechsel intakt.

Die Vorschau im Dialog liest die Phasen des gewählten Projekts und zeigt die nächste Aktion. Wechsel zwischen Idee, Fehler und Spezifikation erhalten die Eingaben, solange der Dialog offen ist. Entwürfe mit ausführbaren Prüfkommandos bleiben dem jeweiligen Prozess zugeordnet. Vor dem Anlegen wird auf zurückgelassene Entwürfe hingewiesen.

## Welche Eingabe erreicht wen?

| Situation                                                           | Bedienung                                                                        | Wirkung                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ein Team möchte immer zuerst die Tastaturbedienung prüfen.          | **Settings → Agents → Processes → Edit Build → Working preferences**             | Die Vorgabe gilt für den Prozess. Ein Projekt kann sie ersetzen oder durch Leeren wieder erben. Start und Fortsetzung liefern sie im Briefing.                                                                                                                                            |
| Für diesen Auftrag gilt eine Ausnahme.                              | **Start agent** oder **Resume agent** mit zusätzlicher Anweisung                 | Die Anweisung geht mit dem ersten Prompt dieses Starts an die gewählte Rolle. Konkrete Aufgabenanweisungen haben Vorrang vor den allgemeinen Präferenzen.                                                                                                                                 |
| Während der Arbeit ist etwas aufgefallen.                           | **Message agent** auf der Aufgabe                                                | Bei einem ruhenden Agenten beginnt eine neue Anfrage. Bei einem laufenden Agenten stehen je nach Laufzeit sofortige Steuerung und eine Folgenachricht zur Verfügung.                                                                                                                      |
| Mehrere Stellen im Diff gehören zusammen.                           | **Changes → Comment** oder das Plus an einer Änderung, danach **Review message** | Kommentare lassen sich auf der Aufgabenseite sammeln, ändern und gemeinsam absenden oder kopieren. Der Entwurf enthält Dateipfad, gegebenenfalls alte oder neue Zeilennummer und den eigenen Text. Der Code wird nicht automatisch angehängt. Es entsteht kein öffentlicher PR-Kommentar. |
| Eine fachliche Entscheidung soll am Ticket nachvollziehbar bleiben. | **Needs you → Decisions**                                                        | Die Antwort wird mit der Frage gespeichert. Der Agent kann auf das Ereignis warten und genau diese Entscheidung lesen. Der Tab erscheint auch bei Build und Fix, sobald es Entscheidungen gibt.                                                                                           |
| Der T3-Agent braucht eine Eingabe.                                  | **Needs you → Answer in Agents**                                                 | Die Antwort geht an die offene Frage im konkreten Lauf. Eine Berechtigung für einen Befehl oder eine Änderung erteilst du in T3 Code.                                                                                                                                                     |
| Ein Hinweis soll später wieder auftauchen.                          | **Add task feedback** in einer Agentenphase oder eine Notiz in **Activity**      | Offenes Feedback erreicht das nächste Briefing. Eine gewöhnliche Notiz bleibt ein Eintrag im Verlauf.                                                                                                                                                                                     |

Kommentare im Changes-Tab bleiben beim Tabwechsel erhalten. Beim Verlassen der Aufgabe geht ein ungesendeter Entwurf verloren. Eine geänderte Dateiversion oder ein anderer Lauf lösen beim Prüfen einen Hinweis aus. Ein geöffneter Nachrichtendialog bindet sich an den ursprünglichen Empfänger.

## Was andere Werkzeuge zeigen

Die folgenden Punkte beruhen auf den verlinkten Produktdokumentationen und auf einer Durchsicht von fctry. Die Einschätzung der Bedienbarkeit ist eine fachliche Bewertung. Es wurden keine Nutzerstudien oder Geschwindigkeitsvergleiche durchgeführt.

| Vergleich                                                                                                                       | Interessanter Ablauf                                                                                                                                                                                  | Konsequenz für fctry                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Kiro Quick Spec](https://kiro.dev/docs/specs/quick-spec/)                                                                      | Kiro klärt mehrere Fragen vorab und erzeugt anschließend Anforderungen, Design und Aufgaben in einem Durchgang.                                                                                       | Gruppierte Fragen senken den Aufwand bei bekannten Vorhaben. Abhängige Entscheidungen und die Freigabe der Spezifikation bleiben getrennt.                                                 |
| [Factory Droid](https://docs.factory.com/autonomy-and-safety/specification-mode)                                                | Arbeitsmodus und Berechtigungsniveau sind getrennte Entscheidungen.                                                                                                                                   | Die Art des Interviews, die automatische Ausführung und die Rechte des T3-Agenten sind unabhängig. Ein kürzeres Interview erlaubt keine zusätzlichen Aktionen.                             |
| [GitHub Copilot](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/kick-off-a-task)               | Aus einer Issue-Zuweisung entsteht ein Pull Request. Eine über einen Prompt gestartete Sitzung lässt sich vor der PR-Erstellung weiter steuern.                                                       | Der Einstieg folgt dem vorhandenen Material. Schon bei der Erstellung ist sichtbar, ob das Speichern Arbeit auslösen kann.                                                                 |
| [Devin Bots](https://docs.devin.ai/work-with-devin/bots)                                                                        | Eine gemeinsame Liste bündelt Freigaben, Entscheidungen und Reviews. Empfehlungen lassen sich durch eigene Antworten ersetzen.                                                                        | **Needs you** führt direkt zur passenden Aufgabe oder zum konkreten Agentenlauf. Eingaben und Freigaben haben getrennte Zuständigkeiten.                                                   |
| [Vibe Kanban](https://vibekanban.com/docs/reviewing-code)                                                                       | Kommentare an mehreren Diff-Zeilen gehen mit einer gemeinsamen Nachricht an den Agenten. Das Projekt wird laut [Ankündigung](https://vibekanban.com/blog/shutdown) als Community-Projekt fortgeführt. | Kommentare können lokal gesammelt und vor dem Senden bearbeitet werden. Der Benutzer entscheidet, ob und wann der Agent sie erhält.                                                        |
| [Linear](https://linear.app/docs/agents-in-linear) und [Agenten-Interaktionen](https://linear.app/developers/agent-interaction) | Ein Mensch bleibt für das Issue verantwortlich. Agenten können Anweisungen aus dem Arbeitsbereich und dem Team erhalten.                                                                              | Prozesspräferenzen vermeiden wiederholtes Erklären. Projektvorgaben überschreiben die Standardwerte. Die Freigabe bleibt beim Menschen.                                                    |
| [OpenAI Symphony](https://github.com/openai/symphony/blob/main/SPEC.md)                                                         | Die Spezifikation beschreibt versionierte Arbeitsanweisungen, getrennte Arbeitsverzeichnisse und begrenzte parallele Ausführung.                                                                      | fctry nutzt den vorhandenen Worktree und die Ausführungsgrenzen. Nach einem Verbindungsverlust prüft es zuerst die vorhandene Arbeit. Ein unbestätigter Start wird nicht blind wiederholt. |

## Agenten nach Bedarf aktivieren

Unter **Settings → Agents → Agent plugins** findest du T3 Code und herdr. Öffne bei der
gewünschten Integration **Review**, prüfe die Dateien und wähle **Approve and enable**.
Jede Freigabe gilt für den geprüften Stand des jeweiligen Plugins. Du kannst beide,
nur eines oder keines aktivieren. ACP und Pi bleiben verfügbar. Auch ohne Laufzeit
kannst du den Aufgaben-Prompt kopieren.

- Unter **Processes** legst du für jeden Prozess die Laufzeit von Worker und Reviewer fest.
  Du kannst beispielsweise in T3 Code arbeiten und die Prüfung in einem herdr-Terminal
  starten. Projekte können die Vorgabe überschreiben.
- Bei aktivem herdr wählst du unter **Settings → General** den Client. Mit **Use herdr for
  unassigned roles** nutzt du herdr zusätzlich für Rollen ohne eigene Auswahl.
- Beende offene Läufe vor dem Ausschalten. Die gespeicherten Zuordnungen bleiben erhalten.
  Ein deaktiviertes Plugin wird bei automatischen Starts übersprungen. Eine ausdrücklich
  zugewiesene Rolle wechselt dabei nie von selbst zu herdr.
- Nach dem Update brauchen auch bisherige Nutzer die einmalige Freigabe. Die T3-Anmeldung
  wird nach der Aktivierung aus der alten privaten Datei übernommen, sobald die neue
  Speicherung gelingt. Für eine neue Testumgebung meldest du dich gesondert an.

### Eigene Agenten über Plugins

Mit `fctry plugin scaffold lab --with agent` erzeugst du ein Beispiel für Pi inklusive
Modellfeld. Das Manifest beschreibt die Eingabefelder je Rolle. Der Server registriert
über `fctry.agents.register` wahlweise eine Befehlszeile aus einzelnen Argumenten für ACP
oder Pi oder eine eigene Laufzeit mit Status, Antworten und Abbruch. Zugangsdaten gehören
in den geschützten Plugin-Speicher. Wenn du lediglich eine Prüfaufgabe per Knopfdruck
starten möchtest, reicht eine Aktion mit `via: "agent"` und einer Prompt-Vorlage.
Vor dem Start siehst du die Rolle und die gewählte Laufzeit. Über **Steering prompt**
kannst du einen Hinweis für diesen einen Lauf ergänzen. Wechselt die Zuordnung vor der
Bestätigung, fragt fctry beim erneuten Öffnen mit der neuen Auswahl nach. Aufgabe, Rolle
und verfügbare Plätze werden wie beim normalen Start geprüft. Die [SDK-Anleitung](../plugins/core/skills/create-plugin/guide.md#812-agent-runtimes)
zeigt den vollständigen Einstieg.

## T3 Code lokal verbinden

Aktiviere zuerst das T3-Code-Plugin wie oben beschrieben.

1. Öffne denselben Git-Arbeitsordner in fctry und T3 Code. Zwei gleichnamige Repositories sind keine eindeutige Zuordnung. Der Abgleich erfolgt über den aufgelösten Pfad.
2. Kopiere in T3 Code unter **Settings → Sharing & access** die lokale MCP-Adresse. Bei installiertem T3-CLI liefert auch `t3 mcp url` die Adresse. Unterstützt sind lokale HTTP- oder HTTPS-Adressen mit `127.0.0.1`, `localhost` oder `[::1]` und dem Pfad `/mcp`.
3. Öffne in fctry **Settings → Agents → Connect T3 Code**, fordere einen Anmeldelink an und öffne ihn auf demselben Rechner. Wähle **Supervised**. Der Link gilt fünf Minuten. Der lokale Dienst speichert die Anmeldung in einer privaten Datei unter `FCTRY_HOME/secrets`.
4. Prüfe mit **Check projects and models** die Zuordnung und die verfügbaren Modelle. Diese Prüfung startet keinen Thread. Wähle unter **Processes** die gewünschte Rolle, etwa **Build → Worker → T3 Code**. Ohne Modellvorgabe im T3-Projekt müssen Provider-ID und Modell zusammen angegeben werden.
5. Starte die Aufgabe, öffne **Agents** und prüfe Rolle, Modell, Ausgaben und den Link zum Thread. Der Anbieter des in T3 gewählten Modells bekommt den Prompt und deine Nachrichten. Gib dort keine Zugangsdaten ein.

### Was über die Schnittstelle möglich ist

Die [externe Schnittstelle von T3 Code](https://t3.codes/docs/outside-agents) erlaubt das Starten, Beobachten, Ansprechen und Unterbrechen von Threads. fctry ordnet einer Aufgabe pro Rolle eine Unterhaltung zu. Eine Fortsetzung kann denselben Thread mit einer neuen Runde nutzen. Ein fctry-Neustart liest den vorhandenen Zustand und sendet den Arbeitsauftrag nicht erneut. Das Ende einer Modellantwort ist kein Nachweis für eine bestandene Prüfung oder eine abgeschlossene Aufgabe.

T3 reserviert `delegate_task` und `create_threads` für Agenten, die innerhalb von T3 laufen. Die externe Integration erzeugt daher keine eigenständigen T3-Unteraufgaben über diese internen Befehle. Ein T3-Agent kann intern delegieren, soweit seine Umgebung dies erlaubt. fctry beobachtet den zugeordneten Thread. Die Oberfläche bleibt auch ohne T3 über die bisherigen Laufzeiten oder einen kopierten Prompt benutzbar.

### Wenn die Verbindung unterbrochen wird

- Bei unbekanntem Status sperrt fctry den Nachrichteneingang für diesen Lauf und prüft die bestehende Zuordnung erneut. Bei abgelaufener Anmeldung denselben Server erneut verbinden.
- Eine lokal eingereihte Folgenachricht kann bei Abbruch, Neustart, Verbindungsverlust oder Rollenwechsel entfallen. Vor dem erneuten Senden den Thread prüfen. Bei unklarer Bestätigung des ersten Starts ebenfalls zuerst T3 prüfen.
- **Pause with handover** bittet den Agenten, eine Übergabe in fctry zu speichern. **Stop agent** beendet den Lauf. **Detach locally** ist nur für eine nicht erreichbare Verbindung gedacht. Der Agent kann in T3 weiterarbeiten. Vor neuen Änderungen im selben Worktree den ursprünglichen Thread kontrollieren.
- Beim Trennen der Verbindung versucht fctry, die Anmeldung in T3 zu widerrufen. Wenn der Server dabei nicht erreichbar war, in **Sharing & access** nachsehen.

## Lokal ausprobieren

Für den Test aus dem Checkout verwende Node ab 24.15 und die im Projekt vorgegebene pnpm-Version. Ein separates Home schützt deine bestehende Datenbank vor der neuen Migration. Verwende einen freien Port und ein Test-Repository, weil Worktrees und Agenten echte Dateien verändern können.

```sh
pnpm install --frozen-lockfile
pnpm build
export FCTRY_HOME="$(mktemp -d)"
pnpm fctry up --port 49173
```

Für eine gefüllte Oberfläche kannst du vor `up` im selben Terminal `node tools/seed.mjs` ausführen. Für einen unverfälschten ersten Einstieg ist ein leeres Home hilfreicher. Beende den Test mit `pnpm fctry down` im selben Terminal.

Ein kurzer Abnahmetest beginnt mit einer Idee ohne Agent. Danach eine Build-Aufgabe mit einem Screenshot-Nachweis anlegen, den Agenten starten, eine offene Rückfrage beantworten und zwei Datei-Kommentare gemeinsam senden. Nach einer Pause sollte dieselbe Unterhaltung den Inhalt der Übergabe kennen. Nach einem Neustart ohne Fortsetzungsauftrag darf kein zweiter Startprompt auftauchen.

## Was bewusst offen bleibt

1. **Eigene Phasenfolgen.** Für zusätzliche Phasen gibt es weiterhin das Prozess- und Plugin-System. Ein visueller Editor sollte vor dem Speichern zeigen, welche Freigaben, Rollen und Nachweise von einer Verschiebung betroffen wären. Ein frei verschiebbares Board ohne diese Rückmeldung würde wichtige Abhängigkeiten verdecken.
2. **PR- und Wartungsaufgaben von Hand anlegen.** Diese Prozesse brauchen strukturierte Angaben wie Quellbranch, Zielbranch und Aktualisierungsversion. Ein eigener Importdialog mit Vorschau wäre hilfreicher als weitere allgemeine Felder im ersten Aufgabendialog.
3. **Prüfen mit neuen Nutzern.** Besonders aufschlussreich wäre, ob jemand ohne Einweisung eine Idee speichern, den richtigen Empfänger für eine Korrektur finden und den Unterschied zwischen einer Agentenfrage und einer Freigabe erklären kann. Die automatisierten Tests können diese Beobachtung nicht ersetzen.
