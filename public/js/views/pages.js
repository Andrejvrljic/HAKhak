// Pages-Projekte: Deployments, Builds, Variablen, Domains.
import { cf, cfAll, enc, describeError } from "../api.js";
import { h, btn, pageHeader, table, badge, fmtDate, fmtRelative, formModal, confirmDialog, toast, emptyState, tabs, modal, spinner, link, icon } from "../ui.js";
import { app } from "../main.js";

function statusBadge(stage) {
  if (!stage) return badge("–");
  const map = { success: "green", failure: "red", canceled: "yellow", active: "blue", idle: "" };
  const label = { success: "Erfolgreich", failure: "Fehlgeschlagen", canceled: "Abgebrochen", active: "Läuft", idle: "Wartet" }[stage.status] || stage.status;
  return badge(stage.status === "success" ? label : `${stage.name}: ${label}`, map[stage.status] || "");
}

function sourceLabel(p) {
  const c = p.source?.config;
  if (!c) return "Direct Upload";
  const host = p.source.type === "gitlab" ? "gitlab.com" : "github.com";
  return link(`https://${host}/${c.owner}/${c.repo_name}`, `${c.owner}/${c.repo_name}`, true);
}

export async function renderPages(root) {
  app.setTitle("Pages");
  const acc = app.requireAccount();
  const projects = await cfAll(`accounts/${acc}/pages/projects`, { maxPages: 20 });
  root.innerHTML = "";
  root.append(
    pageHeader("Pages-Projekte", "Statische Seiten & Full-Stack-Apps", [btn("Aktualisieren", { icon: "refresh", onClick: () => app.navigate("#/pages") })]),
    projects.length
      ? table(
          [
            { label: "Projekt", render: (p) => h("a.strong-link", { href: `#/pages/${enc(p.name)}` }, p.name) },
            { label: "Domain", render: (p) => link(`https://${p.subdomain}`, p.subdomain, true) },
            { label: "Quelle", render: sourceLabel },
            { label: "Letztes Deployment", render: (p) => (p.latest_deployment ? h("div", statusBadge(p.latest_deployment.latest_stage), h("div.small.muted", fmtRelative(p.latest_deployment.created_on))) : "–") },
          ],
          projects,
          { onRowClick: (p) => app.navigate(`#/pages/${enc(p.name)}`) },
        )
      : emptyState("Keine Pages-Projekte"),
  );
}

export async function renderPagesDetail(root, [name]) {
  const acc = app.requireAccount();
  const base = `accounts/${acc}/pages/projects/${enc(name)}`;
  let project = await cf(base);
  app.setTitle(name);
  const isGit = Boolean(project.source?.config);

  // ---------- Deployments ----------
  async function deploymentsTab() {
    const list = await cf(`${base}/deployments`, { query: { per_page: 25 } });
    return h(
      "div.stack",
      h(
        "div.toolbar",
        isGit
          ? btn("Neuen Build starten", {
              kind: "primary",
              icon: "rocket",
              onClick: async () => {
                const branch = project.source.config.production_branch || project.production_branch || "main";
                const v = await formModal({ title: "Neuen Build starten", fields: [{ name: "branch", label: "Branch", value: branch, mono: true, required: true }], submitLabel: "Build starten" });
                if (!v) return;
                const form = new FormData();
                form.append("branch", v.branch.trim());
                await cf(`${base}/deployments`, { method: "POST", form });
                toast("Build gestartet", "success");
                t.reload("deployments");
              },
            })
          : h("span.muted.small", "Direct-Upload-Projekt: neue Versionen lädst du mit „wrangler pages deploy“ hoch."),
        btn("Aktualisieren", { icon: "refresh", onClick: () => t.reload("deployments") }),
      ),
      table(
        [
          { label: "Umgebung", render: (d) => badge(d.environment === "production" ? "Produktion" : "Vorschau", d.environment === "production" ? "blue" : "") },
          { label: "Status", render: (d) => statusBadge(d.latest_stage) },
          {
            label: "Commit / Quelle",
            render: (d) => {
              const m = d.deployment_trigger?.metadata || {};
              return h("div", h("div.small", m.commit_message ? m.commit_message.split("\n")[0].slice(0, 80) : "–"), h("div.small.muted", [m.branch, m.commit_hash?.slice(0, 7)].filter(Boolean).join(" · ")));
            },
          },
          { label: "Erstellt", render: (d) => h("span", { title: fmtDate(d.created_on) }, fmtRelative(d.created_on)) },
          { label: "URL", render: (d) => link(d.url, d.url.replace("https://", ""), true) },
          {
            label: "",
            class: "right nowrap",
            render: (d) =>
              h(
                "div.row-actions",
                btn("Log", { small: true, icon: "logs", onClick: () => showLogs(d) }),
                d.latest_stage?.status === "failure" || d.latest_stage?.status === "canceled"
                  ? btn("Wiederholen", { small: true, icon: "refresh", onClick: async () => { await cf(`${base}/deployments/${enc(d.id)}/retry`, { method: "POST" }); toast("Build neu gestartet", "success"); t.reload("deployments"); } })
                  : null,
                d.environment === "production" && d.latest_stage?.status === "success" && project.canonical_deployment?.id !== d.id
                  ? btn("Rollback", {
                      small: true,
                      icon: "undo",
                      onClick: async () => {
                        if (!(await confirmDialog({ title: "Auf dieses Deployment zurücksetzen?", message: "Dieses Deployment wird sofort wieder die Produktionsversion." }))) return;
                        await cf(`${base}/deployments/${enc(d.id)}/rollback`, { method: "POST" });
                        project = await cf(base);
                        toast("Rollback durchgeführt", "success");
                        t.reload("deployments");
                      },
                    })
                  : null,
                btn("", {
                  small: true,
                  kind: "ghost",
                  icon: "trash",
                  title: "Löschen",
                  onClick: async () => {
                    if (!(await confirmDialog({ title: "Deployment löschen?", message: d.url, danger: true, confirmLabel: "Löschen" }))) return;
                    await cf(`${base}/deployments/${enc(d.id)}`, { method: "DELETE", query: { force: "true" } });
                    toast("Deployment gelöscht", "success");
                    t.reload("deployments");
                  },
                }),
              ),
          },
        ],
        list || [],
        { empty: "Noch keine Deployments", rowClass: (d) => (project.canonical_deployment?.id === d.id ? "row-highlight" : "") },
      ),
    );
  }

  async function showLogs(d) {
    const pre = h("pre.code-block.log-pre", spinner());
    modal({ title: `Build-Log · ${d.short_id || d.id.slice(0, 8)}`, wide: true, body: pre, actions: [{ label: "Schließen" }] });
    try {
      const res = await cf(`${base}/deployments/${enc(d.id)}/history/logs`);
      pre.textContent = (res?.data || []).map((l) => `${new Date(l.ts).toLocaleTimeString("de-DE")}  ${l.line}`).join("\n") || "Kein Log vorhanden.";
    } catch (err) {
      pre.textContent = describeError(err);
    }
  }

  // ---------- Einstellungen ----------
  async function settingsTab() {
    const wrap = h("div.stack");
    const bc = project.build_config || {};
    const cmd = h("input.input.mono", { value: bc.build_command || "", placeholder: "npm run build" });
    const dir = h("input.input.mono", { value: bc.destination_dir || "", placeholder: "dist" });
    const rootDir = h("input.input.mono", { value: bc.root_dir || "", placeholder: "/" });
    if (isGit) {
      wrap.append(
        h(
          "section.card",
          h("h3", "Build-Einstellungen"),
          h("div.grid-3", h("div.field", h("label", "Build-Befehl"), cmd), h("div.field", h("label", "Ausgabeordner"), dir), h("div.field", h("label", "Stammverzeichnis"), rootDir)),
          h(
            "div.row-actions",
            btn("Speichern", {
              small: true,
              kind: "primary",
              icon: "save",
              onClick: async () => {
                project = await cf(base, { method: "PATCH", json: { build_config: { ...bc, build_command: cmd.value, destination_dir: dir.value, root_dir: rootDir.value } } });
                toast("Build-Einstellungen gespeichert – gilt ab dem nächsten Build", "success");
              },
            }),
          ),
        ),
      );
    }

    for (const env of ["production", "preview"]) {
      const cfg = project.deployment_configs?.[env] || {};
      const vars = cfg.env_vars || {};
      const original = new Set(Object.keys(vars));
      const rows = h("div.var-rows");
      const addRow = (key = "", item = { type: "plain_text", value: "" }) => {
        const n = h("input.input.mono", { value: key, placeholder: "NAME", spellcheck: "false" });
        const isSecret = item.type === "secret_text";
        const val = h("input.input.mono", { value: isSecret ? "" : item.value ?? "", placeholder: isSecret ? "•••••• (leer lassen = unverändert)" : "Wert", type: isSecret ? "password" : "text", spellcheck: "false" });
        const type = h("select.input", h("option", { value: "plain_text" }, "Text"), h("option", { value: "secret_text" }, "Secret"));
        type.value = item.type || "plain_text";
        const row = h("div.var-row", n, val, type, btn("", { small: true, kind: "ghost", icon: "trash", onClick: () => row.remove() }));
        row._get = () => ({ name: n.value.trim(), value: val.value, type: type.value, existingSecret: isSecret && key === n.value.trim() });
        rows.append(row);
      };
      for (const [k, v] of Object.entries(vars)) addRow(k, v);
      wrap.append(
        h(
          "section.card",
          h(
            "div.card-head",
            h("h3", env === "production" ? "Variablen · Produktion" : "Variablen · Vorschau"),
            h(
              "div.row-actions",
              btn("Variable", { small: true, icon: "plus", onClick: () => addRow() }),
              btn("Speichern", {
                small: true,
                kind: "primary",
                icon: "save",
                onClick: async () => {
                  const next = {};
                  const seen = new Set();
                  for (const r of [...rows.children].map((x) => x._get()).filter((x) => x.name)) {
                    seen.add(r.name);
                    if (r.existingSecret && !r.value) continue; // unverändert
                    next[r.name] = { type: r.type, value: r.value };
                  }
                  for (const k of original) if (!seen.has(k)) next[k] = null; // löschen
                  project = await cf(base, { method: "PATCH", json: { deployment_configs: { [env]: { env_vars: next } } } });
                  toast("Variablen gespeichert – gilt ab dem nächsten Deployment", "success");
                  t.reload("settings");
                },
              }),
            ),
          ),
          h("div.var-head.small.muted", h("span", "Name"), h("span", "Wert"), h("span", "Typ"), h("span")),
          rows,
        ),
      );
    }

    wrap.append(
      h(
        "section.card.danger-zone",
        h("h3", "Gefahrenzone"),
        h(
          "div.setting-line",
          h("div", h("strong", "Projekt löschen"), h("div.muted.small", "Löscht das Projekt mit allen Deployments.")),
          btn("Löschen", {
            kind: "danger",
            icon: "trash",
            onClick: async () => {
              if (!(await confirmDialog({ title: "Projekt löschen?", message: "Das kann nicht rückgängig gemacht werden.", danger: true, confirmLabel: "Endgültig löschen", typeToConfirm: name }))) return;
              await cf(base, { method: "DELETE" });
              toast("Projekt gelöscht", "success");
              app.navigate("#/pages");
            },
          }),
        ),
      ),
    );
    return wrap;
  }

  // ---------- Domains ----------
  async function domainsTab() {
    const domains = await cf(`${base}/domains`);
    return h(
      "section.card",
      h(
        "div.card-head",
        h("h3", "Eigene Domains"),
        btn("Domain hinzufügen", {
          small: true,
          icon: "plus",
          onClick: async () => {
            const v = await formModal({
              title: "Domain hinzufügen",
              fields: [{ name: "name", label: "Domain", required: true, mono: true, placeholder: "www.meinedomain.de" }],
              onSubmit: (v) => cf(`${base}/domains`, { method: "POST", json: { name: v.name.trim() } }),
            });
            if (v) {
              toast("Domain hinzugefügt – Verifizierung läuft", "success");
              t.reload("domains");
            }
          },
        }),
      ),
      h("div.small.muted", "Standard: ", link(`https://${project.subdomain}`, project.subdomain, true)),
      table(
        [
          { label: "Domain", render: (d) => link(`https://${d.name}`, d.name, true) },
          { label: "Status", render: (d) => badge(d.status, d.status === "active" ? "green" : "yellow") },
          {
            label: "",
            class: "right",
            render: (d) =>
              btn("", {
                small: true,
                kind: "ghost",
                icon: "trash",
                onClick: async () => {
                  if (!(await confirmDialog({ title: "Domain entfernen?", message: d.name, danger: true, confirmLabel: "Entfernen" }))) return;
                  await cf(`${base}/domains/${enc(d.name)}`, { method: "DELETE" });
                  t.reload("domains");
                },
              }),
          },
        ],
        domains || [],
        { empty: "Keine eigenen Domains" },
      ),
    );
  }

  const t = tabs([
    { id: "deployments", label: "Deployments", icon: "rocket", render: deploymentsTab },
    { id: "settings", label: "Einstellungen & Variablen", icon: "settings", render: settingsTab },
    { id: "domains", label: "Domains", icon: "globe", render: domainsTab },
  ]);

  const codeHint = h(
    "div.hint",
    icon("worker", 14),
    isGit
      ? h("span", " Der Code dieses Projekts liegt in ", sourceLabel(project), ". Änderungen dort (Commit/Push) starten automatisch einen neuen Build. Cloudflare stellt den Quellcode von Pages nicht über die API bereit – für Live-Bearbeitung im Browser nutze Workers.")
      : h("span", " Direct-Upload-Projekt: Cloudflare stellt die hochgeladenen Dateien nicht über die API bereit. Für Code-Bearbeitung direkt im Browser nutze Workers."),
  );

  root.innerHTML = "";
  root.append(
    h(
      "div.page-head.compact",
      h(
        "div",
        h("div.crumbs", h("a", { href: "#/pages" }, "Pages"), " / "),
        h("h1", name),
        h("div.subtitle", link(`https://${project.subdomain}`, project.subdomain, true), h("span.dot-sep", "·"), h("span", "Branch: ", h("code", project.production_branch || "–"))),
      ),
    ),
    codeHint,
    t.el,
  );
}
