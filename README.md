# Edge Studio – deine Cloudflare-Projekte im Browser

Eine Weboberfläche, in der du deine **Cloudflare API-Tokens** eingibst, alle Projekte siehst und
**Worker-Code live bearbeitest** – jede Änderung wird direkt deployt.

## Was du damit machen kannst

| Bereich | Funktionen |
| --- | --- |
| **Suche** | **Alle Projekte auf einmal durchsuchen** – Code, Variablen & Secrets, D1-Datenbanken und KV-Schlüssel. Schnellsuche-Knöpfe wie „Admins“, „Geld & Coins“, „Bans & Kicks“; ähnliche Begriffe werden mitgesucht (admin → moderator). Treffer direkt bearbeiten: Variable ändern, Secret neu setzen, JSON-Einstellungen in der Datenbank ändern (wird vor dem Speichern geprüft) oder im Editor genau an der Stelle öffnen. Im Editor: Suche mit `Strg+Umschalt+F` und Liste aller Bereiche (Module, Funktionen, Konstanten, Routen). Fremd-Bibliotheken aus `node_modules` werden ausgeblendet. |
| **Spieler & Admins** | **Spieler in deinen Spielen verwalten** – erkennt die Spiele in deinen D1-Datenbanken automatisch. Admins ernennen und entfernen (je nach Spiel über die Worker-Variable `ADMIN_NAMES`, die Spiel-Einstellungen oder die Tabelle `admin_roles`), Spieler sperren und entsperren (auch auf Zeit mit Grund), Münzen/XP/Level ändern, Gegenstände geben, heilen, rauswerfen, Ansagen an alle schicken, Admin-Code neu setzen, Wartungsmodus. Spielersuche über alle Spiele. Admin-Codes werden nie angezeigt. |
| **Tokens** | Mehrere API-Tokens (oder Global API Key) speichern, benennen, prüfen, mit einem Klick wechseln. Mehrere Konten pro Token. |
| **Workers** | Liste aller Worker, neuen Worker aus Vorlage erstellen. **Code-Editor (wie VS Code)** mit mehreren Dateien, `Strg+S` = sofort deployen, **Auto-Deploy** (Änderung geht nach kurzer Tipp-Pause automatisch live), **Live-Vorschau** daneben, Fehlermeldungen von Cloudflare direkt unter dem Editor (der alte Code bleibt dann live). |
| | Umgebungsvariablen, Secrets, Bindungen (KV, D1, R2, Service, AI) hinzufügen, Kompatibilitätsdatum/-Flags, Logs an/aus. |
| | workers.dev-URL an/aus, eigene Domains, Cron-Trigger. Versionen ansehen, alten Code anzeigen, **Rollback** mit einem Klick. **Live-Logs** (`console.log`, Anfragen, Fehler in Echtzeit). |
| **D1-Datenbanken** | Tabellen durchsuchen, sortieren, filtern, **Zellen per Doppelklick bearbeiten**, Zeilen hinzufügen/löschen, **SQL-Konsole**, Struktur anzeigen, Datenbanken erstellen/löschen. |
| **KV-Speicher** | Namespaces verwalten, Schlüssel suchen, Werte im Editor ändern und speichern. |
| **R2** | Buckets anzeigen, erstellen, löschen. |
| **Pages** | Deployments, Build-Logs, neuen Build starten, Rollback, Variablen (Produktion/Vorschau), Build-Einstellungen, Domains. |
| **Domains & DNS** | DNS-Einträge anlegen/ändern/löschen, Proxy an/aus, Cache leeren, SSL/HTTPS/Entwicklungsmodus, Worker-Routen. |

> **Hinweis zu Pages:** Cloudflare gibt den Quellcode von Pages-Projekten nicht über die API heraus
> (er liegt in GitHub/GitLab bzw. wurde hochgeladen). Live-Code-Bearbeitung im Browser geht deshalb bei **Workers**.

## Warum ein eigener Server?

Die Cloudflare-API erlaubt keine Aufrufe direkt aus dem Browser (CORS). Deshalb leitet ein kleiner
Server (`/api/cf/*`) die Anfragen an `api.cloudflare.com` weiter – und **nur** dorthin.
Das Token wird dabei **nicht gespeichert**: Es liegt nur in deinem Browser und wird bei jeder Anfrage mitgeschickt.

---

## Variante A: Als Cloudflare Worker veröffentlichen (empfohlen)

Dann ist die Seite unter `https://edge-studio.<deine-subdomain>.workers.dev` von überall erreichbar.

```bash
npm install
npx wrangler login                          # einmalig im Browser anmelden
npx wrangler secret put DASHBOARD_PASSWORD  # Passwort für die Seite festlegen (dringend empfohlen!)
npm run deploy
```

Beim Öffnen fragt der Browser nach Benutzername (beliebig) und Passwort.
Danach gibt es eine eigene Anmeldeseite. Zwei-Faktor (Code aus der Passwörter-App), Passwort ändern und
„Alle Geräte abmelden“ richtest du bequem in Edge Studio unter **Sicherheit** ein.

### Automatisch über GitHub deployen

Die Datei `.github/workflows/deploy.yml` deployt bei jedem Push auf `main` automatisch zu Cloudflare
(oder manuell: GitHub → **Actions** → „Deploy zu Cloudflare“ → **Run workflow**).
Lege dafür im Repo unter **Settings → Secrets and variables → Actions** diese Secrets an:

| Secret | Inhalt |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API-Token mit „Workers Scripts: Bearbeiten“ |
| `CLOUDFLARE_ACCOUNT_ID` | deine Konto-ID (Cloudflare-Dashboard → rechte Seitenleiste) |
| `DASHBOARD_PASSWORD` | Start-Passwort für die Seite (empfohlen; wird nur gesetzt, wenn der Worker noch keins hat) |

### Variante ohne „Static Assets“

Falls der Datei-Upload von Wrangler blockiert wird (z. B. hinter einem Proxy), packt diese Variante
alle Seitendateien direkt in den Worker:

```bash
npm run deploy:inline
```

## Variante B: Lokal auf deinem Rechner

Ohne Installation (nur Node.js 18+ nötig):

```bash
node server.mjs
```

Dann <http://127.0.0.1:8787> öffnen. Alternativ mit der echten Worker-Laufzeit: `npm install && npm run dev`.

---

## API-Token erstellen

1. <https://dash.cloudflare.com/profile/api-tokens> → **Token erstellen**
2. Vorlage **„Cloudflare Workers bearbeiten“** oder ein benutzerdefiniertes Token
3. Nur die Berechtigungen geben, die du brauchst:

| Bereich | Berechtigung | Stufe | Wofür |
| --- | --- | --- | --- |
| Konto | Account Settings | Lesen | Konten anzeigen |
| Konto | Workers Scripts | Bearbeiten | Worker-Code ansehen, ändern, deployen |
| Konto | Workers KV Storage | Bearbeiten | KV |
| Konto | D1 | Bearbeiten | Datenbanken & SQL |
| Konto | Cloudflare Pages | Bearbeiten | Pages |
| Konto | Workers R2 Storage | Bearbeiten | R2 |
| Konto | Workers Tail | Lesen | Live-Logs |
| Zone | Zone | Lesen | Domains anzeigen |
| Zone | DNS | Bearbeiten | DNS-Einträge |
| Zone | Zone Settings | Bearbeiten | SSL, HTTPS, Dev-Modus |
| Zone | Cache Purge | Purge | Cache leeren |
| Zone | Workers Routes | Bearbeiten | Worker-Routen |

Fehlt eine Berechtigung, funktioniert nur der jeweilige Bereich nicht – der Rest schon.

## Sicherheit

**Was kann jemand, der Link und Passwort kennt?** Ohne eigenen Cloudflare-Token: nichts von dir sehen oder ändern –
API-Tokens werden nie auf dem Server gespeichert, sondern nur im Browser des Geräts, auf dem sie eingegeben wurden.
Mit eingeschaltetem **Zwei-Faktor** kommt er nicht einmal auf die Seite.

| Schutz | Wie |
| --- | --- |
| Anmeldung | Eigene Login-Seite, Passwort (`DASHBOARD_PASSWORD`) + optional 6-stelliger Code (`DASHBOARD_TOTP_SECRET`, RFC 6238). Sitzungs-Cookie `HttpOnly`, `Secure`, `SameSite=Lax`, signiert (HMAC-SHA-256); 12 Stunden bzw. 30 Tage mit „angemeldet bleiben“. |
| Raten verhindern | Max. 8 Versuche pro IP in 15 Minuten (+ Cloudflare-Rate-Limit-Binding `LOGIN_LIMITER`, 5/Minute), Wartezeit bei Fehlern, jeder Code nur einmal gültig. |
| Abmelden | „Seite sperren“ (dieses Gerät), „Alle Geräte abmelden“ (`SESSION_SECRET` wird neu gesetzt). Passwort- oder 2FA-Änderung beendet ebenfalls alle Sitzungen. |
| Eingeschleuster Code (XSS) | Strenge Content-Security-Policy (nur eigene Skripte + Monaco in fester Version), Monaco-Lader mit Prüfsumme (SRI), keine HTML-Einfügung von Daten, Links nur `http(s)`. |
| Weiterleitung `/api/cf/*` | Nur nach Anmeldung, nur `fetch` von derselben Seite (kein Öffnen als Seite, keine fremden Seiten), Antworten mit `sandbox`-CSP, nur an `api.cloudflare.com`. |
| Sonstiges | Kein Einbetten in fremde Seiten (Clickjacking), HSTS, `noindex`, kein Referrer an fremde Seiten, Logging des Workers aus. |

- Tokens liegen nur im Browser: „Auf diesem Gerät merken“ = `localStorage`, sonst nur bis der Tab geschlossen wird.
- Gib Tokens nur die nötigsten Rechte und lösche sie bei Cloudflare, wenn du sie nicht mehr brauchst. Den Global API Key besser nicht verwenden.
- Notfall (2FA-App verloren): Bei Cloudflare im Worker `edge-studio` unter Einstellungen → Variablen das Secret `DASHBOARD_TOTP_SECRET` löschen.
- Worker, die mit `wrangler deploy` aus einem Projektordner kommen, sind gebündelt: Änderungen im Browser sind sofort live,
  werden aber beim nächsten `wrangler deploy` aus dem Ordner überschrieben.
- Cloudflare liefert beim Herunterladen keinen Modultyp mit. Edge Studio erkennt ihn selbst (Hauptmodul = ES-Modul,
  von Wrangler eingebettete Dateien wie `./<hash>-index.html` = Text) und zeigt ihn oben im Editor an – dort lässt er sich auch ändern.
- Spiele lesen manche Einstellungen aus der Datenbank nur beim Start einer Runde/eines Raums: Änderungen wirken dann erst danach.

## Aufbau

```
src/worker.js     Cloudflare Worker: liefert die Seite aus, optionaler Passwortschutz
src/proxy.js      Weiterleitung an die Cloudflare-API (von Worker und Node-Server genutzt)
server.mjs        Lokaler Server ohne Abhängigkeiten
public/           Oberfläche (HTML, CSS, JavaScript – kein Build-Schritt nötig)
  js/views/       Seiten: Suche, Spieler & Admins, Workers, D1, KV, R2, Pages, Domains, Tokens
  js/search.js    Suchlogik: Begriffe/Synonyme, Treffer, Bereiche, node_modules-Erkennung
```

Der Code-Editor (Monaco, der Editor aus VS Code) wird aus dem jsDelivr-CDN geladen.
Ist das CDN nicht erreichbar, gibt es automatisch ein einfaches Textfeld als Ersatz.
