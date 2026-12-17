// Liste aller Worker + neuen Worker erstellen.
import { cf, enc } from "../api.js";
import { h, btn, pageHeader, table, fmtRelative, badge, formModal, toast, emptyState, icon } from "../ui.js";
import { app } from "../main.js";

export const TEMPLATES = {
  hello: {
    label: "Hallo Welt (Text)",
    code: `export default {
  async fetch(request, env, ctx) {
    return new Response("Hallo von meinem Worker! 👋");
  },
};
`,
  },
  html: {
    label: "HTML-Seite",
    code: `const html = \`<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Meine Seite</title>
    <style>
      body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #0f172a; color: #f8fafc; }
      h1 { font-size: 3rem; }
    </style>
  </head>
  <body>
    <main>
      <h1>Hallo Welt</h1>
      <p>Diese Seite läuft auf einem Cloudflare Worker.</p>
    </main>
  </body>
</html>\`;

export default {
  async fetch(request) {
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};
`,
  },
  api: {
    label: "JSON-API mit Routen",
    code: `export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/zeit") {
      return Response.json({ zeit: new Date().toISOString() });
    }

    if (url.pathname === "/api/echo" && request.method === "POST") {
      const body = await request.json().catch(() => null);
      return Response.json({ empfangen: body });
    }

    return Response.json({ hallo: "Welt", pfad: url.pathname });
  },
};
`,
  },
  d1: {
    label: "API mit D1-Datenbank",
    code: `// Benötigt eine D1-Bindung namens "DB" (Einstellungen → Bindungen).
export default {
  async fetch(request, env) {
    if (!env.DB) return new Response("Keine D1-Bindung 'DB' vorhanden", { status: 500 });
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    return Response.json({ tabellen: results });
  },
};
`,
  },
};

export function compatDate() {
  const d = new Date(Date.now() - 14 * 86400_000);
  return d.toISOString().slice(0, 10);
}

export async function createWorker(acc, name, code, { enableSubdomain = true } = {}) {
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ main_module: "index.js", compatibility_date: compatDate(), bindings: [] })], { type: "application/json" }));
  form.append("index.js", new Blob([code], { type: "application/javascript+module" }), "index.js");
  await cf(`accounts/${acc}/workers/scripts/${enc(name)}`, { method: "PUT", form });
  if (enableSubdomain) {
    try {
      await cf(`accounts/${acc}/workers/scripts/${enc(name)}/subdomain`, { method: "POST", json: { enabled: true, previews_enabled: true } });
    } catch {
      /* workers.dev evtl. noch nicht eingerichtet */
    }
  }
}

export async function renderWorkers(root) {
  app.setTitle("Workers");
  const acc = app.requireAccount();
  const [scripts, subdomain] = await Promise.all([cf(`accounts/${acc}/workers/scripts`), app.workersSubdomain()]);
  const items = (scripts || []).sort((a, b) => new Date(b.modified_on) - new Date(a.modified_on));

  const search = h("input.input.search-input", { type: "search", placeholder: "Worker suchen …", "aria-label": "Suchen" });
  const listHost = h("div");

  function draw() {
    const q = search.value.trim().toLowerCase();
    const rows = items.filter((w) => !q || w.id.toLowerCase().includes(q));
    listHost.innerHTML = "";
    if (!items.length) {
      listHost.append(emptyState("Noch keine Worker", "Erstelle deinen ersten Worker – er ist in Sekunden online.", btn("Neuer Worker", { kind: "primary", icon: "plus", onClick: newWorker })));
      return;
    }
    listHost.append(
      table(
        [
          { label: "Name", render: (w) => h("div", h("a.strong-link", { href: `#/workers/${enc(w.id)}` }, w.id), w.has_assets ? badge("Assets") : null) },
          { label: "Geändert", render: (w) => h("span", { title: new Date(w.modified_on).toLocaleString("de-DE") }, fmtRelative(w.modified_on)) },
          { label: "Handler", render: (w) => (w.handlers || []).map((x) => badge(x)) },
          { label: "Quelle", render: (w) => (w.last_deployed_from ? badge(w.last_deployed_from) : "–") },
          {
            label: "URL",
            render: (w) => (subdomain ? h("a.small", { href: `https://${w.id}.${subdomain}.workers.dev`, target: "_blank", rel: "noopener" }, `${w.id}.${subdomain}.workers.dev`) : "–"),
          },
          { label: "", class: "right", render: (w) => btn("Code bearbeiten", { small: true, icon: "edit", onClick: () => app.navigate(`#/workers/${enc(w.id)}`) }) },
        ],
        rows,
        { onRowClick: (w) => app.navigate(`#/workers/${enc(w.id)}`), empty: "Kein Worker passt zur Suche." },
      ),
    );
  }
  search.addEventListener("input", draw);

  async function newWorker() {
    const v = await formModal({
      title: "Neuen Worker erstellen",
      fields: [
        { name: "name", label: "Name", placeholder: "mein-worker", required: true, mono: true, help: "Kleinbuchstaben, Zahlen und Bindestriche. Wird Teil der URL." },
        { name: "template", label: "Vorlage", type: "select", options: Object.entries(TEMPLATES).map(([value, t]) => ({ value, label: t.label })) },
      ],
      submitLabel: "Erstellen & deployen",
      onSubmit: async (v) => {
        const name = v.name.trim().toLowerCase();
        if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) throw new Error("Ungültiger Name: nur a–z, 0–9 und Bindestriche (nicht am Anfang/Ende).");
        if (items.some((w) => w.id === name)) throw new Error("Ein Worker mit diesem Namen existiert bereits.");
        await createWorker(acc, name, TEMPLATES[v.template].code);
        return { name };
      },
    });
    if (v) {
      toast(`Worker „${v.name}“ erstellt`, "success");
      app.navigate(`#/workers/${enc(v.name)}`);
    }
  }

  root.innerHTML = "";
  root.append(
    pageHeader(
      "Workers",
      subdomain ? h("span", "Deine Subdomain: ", h("code", `${subdomain}.workers.dev`)) : h("span.muted", "Keine workers.dev-Subdomain eingerichtet"),
      [btn("Aktualisieren", { icon: "refresh", onClick: () => app.navigate("#/workers") }), btn("Neuer Worker", { kind: "primary", icon: "plus", onClick: newWorker })],
    ),
    items.length ? h("div.toolbar", h("div.search", icon("search", 15), search), h("span.muted.small", `${items.length} Worker`)) : null,
    listHost,
  );
  draw();
}
