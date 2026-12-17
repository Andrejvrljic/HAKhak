// Domains (Zonen): DNS, Cache, Einstellungen, Worker-Routen.
import { cf, cfAll, enc, describeError } from "../api.js";
import { h, btn, pageHeader, table, badge, formModal, confirmDialog, toast, emptyState, tabs, toggle, icon } from "../ui.js";
import { app } from "../main.js";

const DNS_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS", "CAA", "SRV"];
const PROXYABLE = new Set(["A", "AAAA", "CNAME"]);

export async function renderZones(root) {
  app.setTitle("Domains");
  const query = { per_page: 50 };
  if (app.accountId) query["account.id"] = app.accountId;
  const zones = await cfAll("zones", { query });
  root.innerHTML = "";
  root.append(
    pageHeader("Domains & DNS", "Deine Domains bei Cloudflare"),
    zones.length
      ? table(
          [
            { label: "Domain", render: (z) => h("a.strong-link", { href: `#/zones/${enc(z.id)}` }, z.name) },
            { label: "Status", render: (z) => badge(z.status === "active" ? "Aktiv" : z.status, z.status === "active" ? "green" : "yellow") },
            { label: "Tarif", render: (z) => z.plan?.name || "–" },
            { label: "Nameserver", render: (z) => h("div.small.mono", (z.name_servers || []).join(", ")) },
          ],
          zones,
          { onRowClick: (z) => app.navigate(`#/zones/${enc(z.id)}`) },
        )
      : emptyState("Keine Domains", "Füge im Cloudflare-Dashboard eine Domain hinzu – dann erscheint sie hier."),
  );
}

export async function renderZoneDetail(root, [zoneId]) {
  const zone = await cf(`zones/${enc(zoneId)}`);
  app.setTitle(zone.name);
  const zbase = `zones/${enc(zoneId)}`;

  // ---------- DNS ----------
  async function dnsTab() {
    const records = await cfAll(`${zbase}/dns_records`, { query: { per_page: 500 }, maxPages: 20 });
    const search = h("input.input.input-sm", { type: "search", placeholder: "Einträge filtern …" });
    const host = h("div");
    function draw() {
      const q = search.value.trim().toLowerCase();
      const rows = records.filter((r) => !q || `${r.type} ${r.name} ${r.content} ${r.comment || ""}`.toLowerCase().includes(q));
      host.innerHTML = "";
      host.append(
        table(
          [
            { label: "Typ", render: (r) => badge(r.type) },
            { label: "Name", render: (r) => h("span.mono.small", r.name) },
            { label: "Inhalt", render: (r) => h("span.mono.small.break", r.type === "MX" ? `${r.priority} ${r.content}` : r.content) },
            {
              label: "Proxy",
              render: (r) =>
                PROXYABLE.has(r.type)
                  ? toggle(r.proxied, async (on) => {
                      await cf(`${zbase}/dns_records/${enc(r.id)}`, { method: "PATCH", json: { proxied: on } });
                      r.proxied = on;
                      toast(on ? "Über Cloudflare geleitet (orange)" : "Nur DNS (grau)", "success", 1800);
                    })
                  : h("span.muted", "–"),
            },
            { label: "TTL", render: (r) => (r.ttl === 1 ? "Auto" : `${r.ttl}s`) },
            {
              label: "",
              class: "right nowrap",
              render: (r) =>
                h(
                  "div.row-actions",
                  btn("", { small: true, kind: "ghost", icon: "edit", title: "Bearbeiten", onClick: () => editRecord(r) }),
                  btn("", {
                    small: true,
                    kind: "ghost",
                    icon: "trash",
                    title: "Löschen",
                    onClick: async () => {
                      if (!(await confirmDialog({ title: "DNS-Eintrag löschen?", message: `${r.type} ${r.name} → ${r.content}`, danger: true, confirmLabel: "Löschen" }))) return;
                      await cf(`${zbase}/dns_records/${enc(r.id)}`, { method: "DELETE" });
                      records.splice(records.indexOf(r), 1);
                      toast("Eintrag gelöscht", "success");
                      draw();
                    },
                  }),
                ),
            },
          ],
          rows,
          { empty: "Keine DNS-Einträge" },
        ),
      );
    }
    search.addEventListener("input", draw);

    async function editRecord(r) {
      const v = await formModal({
        title: r ? "DNS-Eintrag bearbeiten" : "Neuer DNS-Eintrag",
        fields: [
          { name: "type", label: "Typ", type: "select", value: r?.type || "A", options: DNS_TYPES.map((x) => ({ value: x })) },
          { name: "name", label: "Name", value: r ? r.name : "", required: true, mono: true, placeholder: `@ oder www (wird zu www.${zone.name})` },
          { name: "content", label: "Inhalt", value: r?.content || "", required: true, mono: true, placeholder: "IP-Adresse, Ziel-Domain oder Text" },
          { name: "priority", label: "Priorität (MX)", type: "number", value: r?.priority ?? 10, showIf: (x) => x.type === "MX" },
          { name: "ttl", label: "TTL", type: "select", value: String(r?.ttl ?? 1), options: [
            { value: "1", label: "Automatisch" }, { value: "60", label: "1 Minute" }, { value: "300", label: "5 Minuten" },
            { value: "3600", label: "1 Stunde" }, { value: "86400", label: "1 Tag" },
          ] },
          { name: "proxied", label: "Über Cloudflare leiten (Proxy, orange Wolke)", type: "checkbox", value: r ? r.proxied : true, showIf: (x) => PROXYABLE.has(x.type) },
          { name: "comment", label: "Kommentar (optional)", value: r?.comment || "" },
        ],
        onSubmit: async (v) => {
          const body = { type: v.type, name: v.name.trim() === "@" ? zone.name : v.name.trim(), content: v.content.trim(), ttl: Number(v.ttl), comment: v.comment || undefined };
          if (PROXYABLE.has(v.type)) body.proxied = v.proxied;
          if (v.type === "MX") body.priority = Number(v.priority);
          return r
            ? cf(`${zbase}/dns_records/${enc(r.id)}`, { method: "PATCH", json: body })
            : cf(`${zbase}/dns_records`, { method: "POST", json: body });
        },
      });
      if (!v) return;
      if (r) Object.assign(r, v);
      else records.unshift(v);
      toast("DNS-Eintrag gespeichert", "success");
      draw();
    }

    draw();
    return h(
      "div.stack",
      h("div.toolbar", h("div.search", icon("search", 14), search), h("span.toolbar-spacer"), h("span.muted.small", `${records.length} Einträge`), btn("Eintrag hinzufügen", { kind: "primary", icon: "plus", onClick: () => editRecord(null) })),
      host,
    );
  }

  // ---------- Cache ----------
  function cacheTab() {
    const urls = h("textarea.input.mono", { rows: 5, placeholder: `https://${zone.name}/style.css\nhttps://${zone.name}/bild.png` });
    return h(
      "div.stack",
      h(
        "section.card",
        h("h3", "Gesamten Cache leeren"),
        h("p.muted.small", "Entfernt alle zwischengespeicherten Dateien. Danach werden sie neu vom Ursprung geladen."),
        btn("Alles leeren", {
          kind: "danger",
          icon: "trash",
          onClick: async () => {
            if (!(await confirmDialog({ title: "Gesamten Cache leeren?", message: `Alle Dateien von ${zone.name} werden aus dem Cache entfernt.`, danger: true, confirmLabel: "Leeren" }))) return;
            await cf(`${zbase}/purge_cache`, { method: "POST", json: { purge_everything: true } });
            toast("Cache geleert", "success");
          },
        }),
      ),
      h(
        "section.card",
        h("h3", "Einzelne URLs leeren"),
        h("p.muted.small", "Eine URL pro Zeile (max. 30)."),
        urls,
        h(
          "div.row-actions",
          btn("URLs leeren", {
            kind: "primary",
            icon: "refresh",
            onClick: async () => {
              const files = urls.value.split("\n").map((s) => s.trim()).filter(Boolean);
              if (!files.length) throw new Error("Bitte mindestens eine URL eingeben.");
              await cf(`${zbase}/purge_cache`, { method: "POST", json: { files: files.slice(0, 30) } });
              toast(`${Math.min(files.length, 30)} URL(s) geleert`, "success");
            },
          }),
        ),
      ),
    );
  }

  // ---------- Einstellungen ----------
  async function settingsTab() {
    const settings = await cf(`${zbase}/settings`);
    const byId = Object.fromEntries((settings || []).map((s) => [s.id, s]));
    async function set(id, value) {
      await cf(`${zbase}/settings/${id}`, { method: "PATCH", json: { value } });
      toast("Einstellung gespeichert", "success", 1800);
    }
    const onOff = (id, title, desc) => {
      const s = byId[id];
      if (!s) return null;
      return h("div.setting-line", h("div", h("strong", title), h("div.muted.small", desc)), toggle(s.value === "on", (on) => set(id, on ? "on" : "off"), { disabled: s.editable === false }));
    };
    const select = (id, title, desc, options) => {
      const s = byId[id];
      if (!s) return null;
      const el = h("select.input.input-sm", options.map(([v, l]) => h("option", { value: v }, l)));
      el.value = s.value;
      el.disabled = s.editable === false;
      el.addEventListener("change", async () => {
        try {
          await set(id, el.value);
          s.value = el.value;
        } catch (err) {
          el.value = s.value;
          toast(describeError(err), "error");
        }
      });
      return h("div.setting-line", h("div", h("strong", title), h("div.muted.small", desc)), el);
    };
    return h(
      "section.card",
      h("h3", "Wichtige Einstellungen"),
      select("ssl", "SSL/TLS-Modus", "Wie Cloudflare sich mit deinem Server verbindet.", [["off", "Aus"], ["flexible", "Flexibel"], ["full", "Vollständig"], ["strict", "Vollständig (strikt)"]]),
      onOff("always_use_https", "Immer HTTPS verwenden", "Leitet alle HTTP-Anfragen auf HTTPS um."),
      onOff("automatic_https_rewrites", "Automatische HTTPS-Umschreibungen", "Behebt gemischte Inhalte (http-Links auf https-Seiten)."),
      select("min_tls_version", "Minimale TLS-Version", "Ältere Clients werden ggf. ausgesperrt.", [["1.0", "TLS 1.0"], ["1.1", "TLS 1.1"], ["1.2", "TLS 1.2"], ["1.3", "TLS 1.3"]]),
      onOff("development_mode", "Entwicklungsmodus", "Umgeht 3 Stunden lang den Cache – Änderungen sofort sichtbar."),
      select("security_level", "Sicherheitsstufe", "Wie streng Besucher geprüft werden.", [["essentially_off", "Fast aus"], ["low", "Niedrig"], ["medium", "Mittel"], ["high", "Hoch"], ["under_attack", "Unter Angriff"]]),
      select("cache_level", "Cache-Stufe", "Wie Query-Strings beim Caching behandelt werden.", [["basic", "Keine Query-Strings"], ["simplified", "Query-Strings ignorieren"], ["aggressive", "Standard"]]),
      onOff("brotli", "Brotli-Kompression", "Kleinere Dateien für schnellere Seiten."),
    );
  }

  // ---------- Worker-Routen ----------
  async function routesTab() {
    const routes = await cf(`${zbase}/workers/routes`);
    let scripts = [];
    if (app.accountId) scripts = (await cf(`accounts/${app.accountId}/workers/scripts`).catch(() => [])) || [];
    async function edit(r) {
      const v = await formModal({
        title: r ? "Route bearbeiten" : "Neue Worker-Route",
        fields: [
          { name: "pattern", label: "Muster", value: r?.pattern || `${zone.name}/*`, required: true, mono: true, help: `Beispiele: ${zone.name}/*  ·  api.${zone.name}/*  ·  *.${zone.name}/bilder/*` },
          { name: "script", label: "Worker", type: "select", value: r?.script || "", options: [{ value: "", label: "— keiner (Route deaktiviert Worker) —" }, ...scripts.map((s) => ({ value: s.id, label: s.id }))] },
        ],
        onSubmit: async (v) => {
          const body = { pattern: v.pattern.trim() };
          if (v.script) body.script = v.script;
          return r ? cf(`${zbase}/workers/routes/${enc(r.id)}`, { method: "PUT", json: body }) : cf(`${zbase}/workers/routes`, { method: "POST", json: body });
        },
      });
      if (v) {
        toast("Route gespeichert", "success");
        t.reload("routes");
      }
    }
    return h(
      "section.card",
      h("div.card-head", h("h3", "Worker-Routen"), btn("Route hinzufügen", { small: true, icon: "plus", onClick: () => edit(null) })),
      h("p.muted.small", "Leitet Anfragen an bestimmte URLs deiner Domain an einen Worker. Der DNS-Eintrag muss über Cloudflare geleitet (Proxy) sein."),
      table(
        [
          { label: "Muster", render: (r) => h("code", r.pattern) },
          { label: "Worker", render: (r) => (r.script ? h("a", { href: `#/workers/${enc(r.script)}` }, r.script) : h("span.muted", "keiner")) },
          {
            label: "",
            class: "right nowrap",
            render: (r) =>
              h(
                "div.row-actions",
                btn("", { small: true, kind: "ghost", icon: "edit", onClick: () => edit(r) }),
                btn("", {
                  small: true,
                  kind: "ghost",
                  icon: "trash",
                  onClick: async () => {
                    if (!(await confirmDialog({ title: "Route löschen?", message: r.pattern, danger: true, confirmLabel: "Löschen" }))) return;
                    await cf(`${zbase}/workers/routes/${enc(r.id)}`, { method: "DELETE" });
                    t.reload("routes");
                  },
                }),
              ),
          },
        ],
        routes || [],
        { empty: "Keine Routen" },
      ),
    );
  }

  const t = tabs([
    { id: "dns", label: "DNS", icon: "globe", render: dnsTab },
    { id: "routes", label: "Worker-Routen", icon: "worker", render: routesTab },
    { id: "cache", label: "Cache", icon: "refresh", render: cacheTab },
    { id: "settings", label: "Einstellungen", icon: "settings", render: settingsTab },
  ]);

  root.innerHTML = "";
  root.append(
    h(
      "div.page-head.compact",
      h(
        "div",
        h("div.crumbs", h("a", { href: "#/zones" }, "Domains"), " / "),
        h("h1", zone.name),
        h("div.subtitle", badge(zone.status === "active" ? "Aktiv" : zone.status, zone.status === "active" ? "green" : "yellow"), h("span.dot-sep", "·"), h("span.muted", zone.plan?.name || "")),
      ),
    ),
    t.el,
  );
}
