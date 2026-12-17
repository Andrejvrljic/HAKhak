// Übersicht: Anzahl der Projekte je Bereich.
import { cf, cfAll, describeError } from "../api.js";
import { h, icon, pageHeader, fmtRelative, badge } from "../ui.js";
import { app } from "../main.js";

export async function renderOverview(root) {
  app.setTitle("Übersicht");
  const acc = app.accountId;
  const cards = [
    { hash: "#/workers", icon: "worker", title: "Workers", load: () => cf(`accounts/${acc}/workers/scripts`), needsAccount: true },
    { hash: "#/pages", icon: "pages", title: "Pages-Projekte", load: () => cfAll(`accounts/${acc}/pages/projects`, { maxPages: 10 }), needsAccount: true },
    { hash: "#/d1", icon: "db", title: "D1-Datenbanken", load: () => cfAll(`accounts/${acc}/d1/database`, { query: { per_page: 100 } }), needsAccount: true },
    { hash: "#/kv", icon: "kv", title: "KV-Namespaces", load: () => cfAll(`accounts/${acc}/storage/kv/namespaces`, { query: { per_page: 100 } }), needsAccount: true },
    { hash: "#/r2", icon: "bucket", title: "R2-Buckets", load: async () => (await cf(`accounts/${acc}/r2/buckets`))?.buckets || [], needsAccount: true },
    { hash: "#/zones", icon: "globe", title: "Domains", load: () => cfAll("zones", { query: { per_page: 50, ...(acc ? { "account.id": acc } : {}) } }) },
  ];

  const grid = h("div.stat-grid");
  const recent = h("div.card", h("h3", "Zuletzt geänderte Worker"), h("div.muted.small", "Lädt …"));

  for (const c of cards) {
    const value = h("div.stat-value", h("span.spin"));
    const note = h("div.stat-note.muted.small");
    grid.append(h("a.stat-card", { href: c.hash }, h("div.stat-icon", icon(c.icon, 20)), h("div", h("div.stat-title", c.title), value, note)));
    if (c.needsAccount && !acc) {
      value.textContent = "–";
      note.textContent = "Kein Kontozugriff";
      continue;
    }
    c.load()
      .then((items) => {
        value.textContent = String(items?.length ?? 0);
        if (c.title === "Workers") showRecent(items || []);
      })
      .catch((err) => {
        value.textContent = "–";
        note.textContent = err.isPermission ? "Keine Berechtigung" : describeError(err).slice(0, 80);
        note.title = describeError(err);
        if (c.title === "Workers") recent.lastChild.textContent = "Keine Worker-Berechtigung.";
      });
  }

  function showRecent(items) {
    const sorted = [...items].sort((a, b) => new Date(b.modified_on) - new Date(a.modified_on)).slice(0, 6);
    recent.lastChild.remove();
    if (!sorted.length) {
      recent.append(h("p.muted", "Noch keine Worker. ", h("a", { href: "#/workers" }, "Jetzt einen erstellen →")));
      return;
    }
    recent.append(
      h(
        "div.list",
        sorted.map((w) =>
          h(
            "a.list-item",
            { href: `#/workers/${encodeURIComponent(w.id)}` },
            icon("worker", 15),
            h("strong", w.id),
            h("span.muted.small", fmtRelative(w.modified_on)),
            h("span.list-spacer"),
            h("span.list-cta", "Code bearbeiten →"),
          ),
        ),
      ),
    );
  }

  root.innerHTML = "";
  root.append(
    pageHeader(app.account ? app.account.name : "Übersicht", app.account ? h("span", "Konto-ID ", h("code", app.account.id)) : "Kein Konto ausgewählt"),
    grid,
    recent,
    h(
      "div.card.tips",
      h("h3", "Schnellstart"),
      h(
        "ul",
        h("li", h("strong", "Code live ändern: "), "Workers → Worker öffnen → Code bearbeiten → ", h("kbd", "Strg"), " + ", h("kbd", "S"), " deployt sofort. Mit „Auto-Deploy“ wird jede Änderung automatisch übernommen."),
        h("li", h("strong", "Suchen: "), "oben ins Suchfeld z. B. „admin“ eingeben – findet die Stellen in Code, Variablen und Datenbanken, wo du Admins & Co. ändern kannst. ", h("a", { href: "#/suche?q=admin" }, "Admins suchen →")),
        h("li", h("strong", "Datenbanken: "), "D1 → Datenbank öffnen → Tabellen ansehen, Zeilen bearbeiten oder SQL ausführen."),
        h("li", h("strong", "Variablen & Secrets: "), "Worker öffnen → Reiter „Einstellungen“."),
        h("li", h("strong", "Mehrere Tokens: "), "oben rechts zwischen gespeicherten Tokens wechseln."),
      ),
      app.profile?.type === "global" ? h("p", badge("Hinweis", "yellow"), " Du nutzt den Global API Key – ein eingeschränktes API-Token ist sicherer.") : null,
    ),
  );
}
