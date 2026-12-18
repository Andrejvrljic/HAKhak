// Anmeldung (Token eingeben) und Token-Verwaltung.
import { store, uid } from "../store.js";
import { verifyProfile, describeError, cleanToken, tokenHint } from "../api.js";
import { h, btn, icon, toast, confirmDialog, formModal, pageHeader, badge, link } from "../ui.js";
import { app } from "../main.js";

const PERMISSIONS = [
  ["Konto", "Account Settings", "Lesen", "Konten anzeigen"],
  ["Konto", "Workers Scripts", "Bearbeiten", "Worker-Code ansehen, ändern & deployen"],
  ["Konto", "Workers KV Storage", "Bearbeiten", "KV-Speicher"],
  ["Konto", "D1", "Bearbeiten", "D1-Datenbanken & SQL"],
  ["Konto", "Cloudflare Pages", "Bearbeiten", "Pages-Projekte"],
  ["Konto", "Workers R2 Storage", "Bearbeiten", "R2-Buckets"],
  ["Konto", "Workers Tail", "Lesen", "Live-Logs"],
  ["Zone", "Zone", "Lesen", "Domains anzeigen"],
  ["Zone", "DNS", "Bearbeiten", "DNS-Einträge"],
  ["Zone", "Zone Settings", "Bearbeiten", "SSL, HTTPS, Dev-Modus"],
  ["Zone", "Cache Purge", "Purge", "Cache leeren"],
  ["Zone", "Workers Routes", "Bearbeiten", "Worker-Routen"],
];

function maskSecret(s = "") {
  if (s.length <= 8) return "••••";
  return `${s.slice(0, 4)}••••••${s.slice(-4)}`;
}

function permissionHelp() {
  return h(
    "details.help-box",
    h("summary", icon("shield", 15), " Welche Berechtigungen braucht das Token?"),
    h(
      "div",
      h(
        "ol.steps",
        h("li", "Öffne ", link("https://dash.cloudflare.com/profile/api-tokens", "dash.cloudflare.com → Profil → API-Tokens", true)),
        h("li", "„Token erstellen“ → Vorlage „Cloudflare Workers bearbeiten“ oder „Benutzerdefiniertes Token“."),
        h("li", "Diese Berechtigungen hinzufügen (nur was du brauchst):"),
      ),
      h(
        "table.table.table-compact",
        h("thead", h("tr", h("th", "Bereich"), h("th", "Berechtigung"), h("th", "Stufe"), h("th", "Wofür"))),
        h("tbody", PERMISSIONS.map((p) => h("tr", p.map((c) => h("td", c))))),
      ),
      h("p.muted.small", "Fehlt eine Berechtigung, funktioniert nur der jeweilige Bereich nicht – der Rest schon."),
    ),
  );
}

/** Formular zum Hinzufügen eines Tokens. */
function tokenForm({ onSaved, compact = false }) {
  let type = "token";
  const name = h("input.input", { placeholder: "z. B. Privat, Firma, Kunde X", autocomplete: "off" });
  const token = h("input.input.mono", { type: "password", placeholder: "API-Token einfügen", autocomplete: "off", spellcheck: "false" });
  const email = h("input.input", { type: "email", placeholder: "E-Mail deines Cloudflare-Kontos", autocomplete: "off" });
  const key = h("input.input.mono", { type: "password", placeholder: "Global API Key", autocomplete: "off", spellcheck: "false" });
  const remember = h("input", { type: "checkbox", checked: true });
  const error = h("div.error-box", { hidden: true });

  const showBtn = h("button.btn.btn-ghost.btn-sm.input-addon", { type: "button", title: "Anzeigen", onClick: () => {
    for (const el of [token, key]) el.type = el.type === "password" ? "text" : "password";
  } }, icon("eye", 14));

  const accountId = h("input.input.mono", { placeholder: "nur bei Konto-Tokens (cfat_…) nötig – 32 Zeichen", autocomplete: "off", spellcheck: "false" });
  const accountRow = h(
    "div.field",
    h("label", "Konto-ID (optional)"),
    accountId,
    h("p.help", "Bei Cloudflare auf der Startseite des Kontos rechts unter „Account ID“ – oder in der Adresszeile: dash.cloudflare.com/", h("b", "<Konto-ID>"), "/…"),
  );
  const tokenRow = h("div", h("div.field", h("label", "API-Token"), h("div.input-group", token, showBtn)), accountRow);
  const globalRows = h(
    "div",
    { hidden: true },
    h("div.field", h("label", "E-Mail"), email),
    h("div.field", h("label", "Global API Key"), key),
    h("p.help", "Der Global API Key hat vollen Zugriff auf alles. Ein eingeschränktes API-Token ist sicherer."),
  );

  const typeSwitch = h(
    "div.segmented",
    h("button.seg.active", { type: "button", onClick: (e) => setType("token", e.currentTarget) }, "API-Token"),
    h("button.seg", { type: "button", onClick: (e) => setType("global", e.currentTarget) }, "Global API Key"),
  );
  function setType(t, el) {
    type = t;
    for (const b of typeSwitch.children) b.classList.toggle("active", b === el);
    tokenRow.hidden = t !== "token";
    globalRows.hidden = t !== "global";
  }

  const submit = btn("Verbinden", {
    kind: "primary",
    icon: "key",
    type: "submit",
  });

  const form = h(
    "form.form",
    {
      onSubmit: async (e) => {
        e.preventDefault();
        error.hidden = true;
        const profile = {
          id: uid(),
          name: name.value.trim() || (type === "token" ? `Token ${maskSecret(cleanToken(token.value)).slice(-4)}` : email.value.trim()),
          type,
          remember: remember.checked,
          createdAt: new Date().toISOString(),
        };
        if (type === "token") {
          profile.token = cleanToken(token.value);
          if (!profile.token) return showError("Bitte ein API-Token eingeben.");
          const accId = (/[0-9a-f]{32}/i.exec(accountId.value) || [""])[0].toLowerCase();
          if (accountId.value.trim() && !accId) return showError("Die Konto-ID hat 32 Zeichen (0–9, a–f). Bitte prüfen.");
          if (accId) profile.accountId = accId;
        } else {
          profile.email = email.value.trim();
          profile.key = cleanToken(key.value);
          if (!profile.email || !profile.key) return showError("Bitte E-Mail und Global API Key eingeben.");
        }
        submit.disabled = true;
        submit.classList.add("is-busy");
        try {
          const { accounts } = await verifyProfile(profile);
          profile.accountNames = accounts.map((a) => a.name);
          await store.saveProfile(profile);
          store.useProfile(profile);
          store.setActiveAccountId(null);
          toast(`Verbunden: ${accounts.length} Konto/Konten gefunden`, "success");
          onSaved(profile);
        } catch (err) {
          const invalid = type === "token" && (err?.errors || []).some((x) => x.code === 1000 || x.code === 6003 || x.code === 9109) ;
          showError(`Verbindung fehlgeschlagen: ${describeError(err)}${invalid ? `\n\n${tokenHint(profile.token)}` : ""}`);
        } finally {
          submit.disabled = false;
          submit.classList.remove("is-busy");
        }
      },
    },
    typeSwitch,
    h("div.field", h("label", "Name (frei wählbar)"), name),
    tokenRow,
    globalRows,
    h("label.check", remember, h("span", "Auf diesem Gerät merken (sonst nur bis der Tab geschlossen wird)")),
    error,
    h("div.form-actions", submit),
    compact ? null : permissionHelp(),
  );
  function showError(msg) {
    error.textContent = msg;
    error.hidden = false;
  }
  return form;
}

export function renderLogin(root, { onConnected, error } = {}) {
  root.innerHTML = "";
  const profiles = store.getProfiles();
  const saved = profiles.length
    ? h(
        "div.saved-profiles",
        h("h3", "Gespeicherte Tokens"),
        profiles.map((p) =>
          h(
            "div.saved-profile",
            h("div", h("strong", p.name), h("div.muted.small", p.type === "global" ? `Global Key · ${p.email}` : p.hint || maskSecret(p.token))),
            h(
              "div.row-actions",
              btn("Verbinden", { small: true, kind: "primary", onClick: () => { store.setActiveProfile(p.id); onConnected(); } }),
              btn("", { small: true, kind: "ghost", icon: "trash", title: "Entfernen", onClick: async () => {
                if (await confirmDialog({ title: "Token entfernen?", message: `„${p.name}“ wird aus diesem Browser gelöscht.`, danger: true, confirmLabel: "Entfernen" })) {
                  store.removeProfile(p.id);
                  renderLogin(root, { onConnected });
                }
              } }),
            ),
          ),
        ),
      )
    : null;

  root.append(
    h(
      "div.login",
      h(
        "div.login-card",
        h("div.login-brand", h("span.brand-mark.big", icon("bolt", 26)), h("div", h("h1", "Edge Studio"), h("p.muted", "Deine Cloudflare-Projekte ansehen, Code live ändern und sofort deployen."))),
        error ? h("div.error-box", error) : null,
        saved,
        h("h3", profiles.length ? "Neues Token hinzufügen" : "Cloudflare API-Token eingeben"),
        tokenForm({ onSaved: () => onConnected() }),
        h(
          "p.muted.small.security-note",
          icon("shield", 13),
          " Das Token bleibt verschlüsselt in deinem Browser auf diesem Gerät und wird nur über diesen Server an api.cloudflare.com geschickt. Andere Geräte können es nicht sehen – auch nicht, wenn jemand den Browser-Speicher kopiert.",
        ),
      ),
    ),
  );
}

export async function renderTokens(root) {
  app.setTitle("API-Tokens");
  const list = h("div.card-list");
  function draw() {
    list.innerHTML = "";
    for (const p of store.getProfiles()) {
      const active = app.profile && p.id === app.profile.id;
      const status = h("div.small.muted");
      list.append(
        h(
          "div.card.token-card",
          h(
            "div.token-main",
            h("div.token-title", h("strong", p.name), active ? badge("aktiv", "green") : null, p.remember ? badge("gemerkt") : badge("nur Sitzung", "yellow")),
            h("div.mono.small.muted", p.type === "global" ? `Global API Key · ${p.email}` : p.hint || maskSecret(p.token)),
            p.accountNames?.length ? h("div.small", "Konten: ", p.accountNames.join(", ")) : null,
            status,
          ),
          h(
            "div.row-actions",
            active ? null : btn("Verwenden", { small: true, kind: "primary", onClick: () => app.switchProfile(p.id) }),
            btn("Prüfen", {
              small: true,
              icon: "check",
              onClick: async () => {
                status.textContent = "Prüfe …";
                try {
                  const { accounts, token } = await verifyProfile(p);
                  status.textContent = `✓ Gültig${token?.expires_on ? `, läuft ab: ${new Date(token.expires_on).toLocaleDateString("de-DE")}` : ""} · ${accounts.length} Konto/Konten: ${accounts.map((a) => a.name).join(", ") || "–"}`;
                  status.className = "small ok-text";
                } catch (err) {
                  status.textContent = `✗ ${describeError(err)}`;
                  status.className = "small err-text";
                }
              },
            }),
            btn("", {
              small: true,
              icon: "edit",
              title: "Umbenennen",
              onClick: async () => {
                const v = await formModal({ title: "Token umbenennen", fields: [{ name: "name", label: "Name", value: p.name, required: true }] });
                if (v) {
                  await store.saveProfile({ ...p, name: v.name.trim() });
                  if (active) app.profile.name = v.name.trim();
                  draw();
                }
              },
            }),
            btn("", {
              small: true,
              kind: "ghost",
              icon: "trash",
              title: "Entfernen",
              onClick: async () => {
                if (!(await confirmDialog({ title: "Token entfernen?", message: `„${p.name}“ wird aus diesem Browser gelöscht. Das Token selbst bleibt bei Cloudflare gültig.`, danger: true, confirmLabel: "Entfernen" }))) return;
                store.removeProfile(p.id);
                if (active) {
                  const next = store.getProfiles()[0];
                  if (next) app.switchProfile(next.id);
                  else app.boot();
                } else draw();
              },
            }),
          ),
        ),
      );
    }
  }
  draw();

  root.innerHTML = "";
  root.append(
    pageHeader("API-Tokens", "Mehrere Cloudflare-Tokens speichern und zwischen ihnen wechseln."),
    list,
    h("div.card", h("h3", "Token hinzufügen"), tokenForm({ onSaved: (p) => app.switchProfile(p.id) })),
  );
}
