// KV-Speicher: Namespaces, Schlüssel durchsuchen, Werte bearbeiten.
import { cf, cfFull, cfRaw, cfAll, enc, describeError, ApiError } from "../api.js";
import { h, btn, icon, pageHeader, table, formModal, confirmDialog, toast, emptyState, spinner, fmtDate, debounce } from "../ui.js";
import { createEditor, languageFor } from "../editor.js";
import { app } from "../main.js";

export async function renderKV(root) {
  app.setTitle("KV-Speicher");
  const acc = app.requireAccount();
  const namespaces = await cfAll(`accounts/${acc}/storage/kv/namespaces`, { query: { per_page: 100 } });

  async function create() {
    const v = await formModal({
      title: "Neuer KV-Namespace",
      fields: [{ name: "title", label: "Name", required: true, placeholder: "MEIN_SPEICHER" }],
      submitLabel: "Erstellen",
      onSubmit: (v) => cf(`accounts/${acc}/storage/kv/namespaces`, { method: "POST", json: { title: v.title.trim() } }),
    });
    if (v) {
      toast("Namespace erstellt", "success");
      app.navigate(`#/kv/${enc(v.id)}`);
    }
  }

  root.innerHTML = "";
  root.append(
    pageHeader("KV-Speicher", "Schlüssel-Wert-Speicher für deine Worker", [btn("Neuer Namespace", { kind: "primary", icon: "plus", onClick: create })]),
    namespaces.length
      ? table(
          [
            { label: "Name", render: (n) => h("a.strong-link", { href: `#/kv/${enc(n.id)}` }, n.title) },
            { label: "ID", render: (n) => h("code.small", n.id) },
            {
              label: "",
              class: "right nowrap",
              render: (n) =>
                h(
                  "div.row-actions",
                  btn("", {
                    small: true,
                    kind: "ghost",
                    icon: "edit",
                    title: "Umbenennen",
                    onClick: async () => {
                      const v = await formModal({
                        title: "Namespace umbenennen",
                        fields: [{ name: "title", label: "Name", value: n.title, required: true }],
                        onSubmit: (v) => cf(`accounts/${acc}/storage/kv/namespaces/${enc(n.id)}`, { method: "PUT", json: { title: v.title.trim() } }),
                      });
                      if (v !== null) app.navigate("#/kv");
                    },
                  }),
                  btn("", {
                    small: true,
                    kind: "ghost",
                    icon: "trash",
                    title: "Löschen",
                    onClick: async () => {
                      if (!(await confirmDialog({ title: "Namespace löschen?", message: "Alle Schlüssel gehen verloren.", danger: true, confirmLabel: "Löschen", typeToConfirm: n.title }))) return;
                      await cf(`accounts/${acc}/storage/kv/namespaces/${enc(n.id)}`, { method: "DELETE" });
                      toast("Namespace gelöscht", "success");
                      app.navigate("#/kv");
                    },
                  }),
                ),
            },
          ],
          namespaces,
          { onRowClick: (n) => app.navigate(`#/kv/${enc(n.id)}`) },
        )
      : emptyState("Keine KV-Namespaces", "Erstelle einen Namespace, um Schlüssel und Werte zu speichern."),
  );
}

export async function renderKVDetail(root, [id], params = new URLSearchParams()) {
  const acc = app.requireAccount();
  const ns = await cf(`accounts/${acc}/storage/kv/namespaces/${enc(id)}`);
  app.setTitle(ns.title);
  const base = `accounts/${acc}/storage/kv/namespaces/${enc(id)}`;
  const cleanups = [];

  let keys = [];
  let cursor = null;
  let selected = null;
  let savedValue = "";
  const prefix = h("input.input.input-sm.mono", { type: "search", placeholder: "Präfix suchen …", spellcheck: "false" });
  const keyList = h("div.key-list");
  const more = h("div");
  const valueHead = h("div.editor-head");
  const editorHost = h("div.editor-area.kv-editor");
  const valuePane = h("div.kv-value", valueHead, editorHost);
  const editor = await createEditor(editorHost, { language: "plaintext", onSave: () => save(), onChange: () => updateHead() });
  cleanups.push(() => editor.dispose());
  editorHost.hidden = true;
  valueHead.append(h("span.muted", "Wähle links einen Schlüssel aus."));
  app.setLeaveGuard(() => selected && editor.getValue(selected) !== savedValue);

  async function loadKeys(reset = true) {
    if (reset) {
      keys = [];
      cursor = null;
      keyList.innerHTML = "";
      keyList.append(spinner());
    }
    const data = await cfFull(`${base}/keys`, { query: { limit: 200, prefix: prefix.value.trim(), cursor: cursor || undefined } });
    if (reset) keyList.innerHTML = "";
    const batch = data.result || [];
    keys.push(...batch);
    cursor = data.result_info?.cursor || null;
    for (const k of batch) keyList.append(keyItem(k));
    if (!keys.length) keyList.append(h("div.muted.small.pad", prefix.value ? "Keine Treffer." : "Noch keine Schlüssel."));
    more.innerHTML = "";
    if (cursor) more.append(btn("Mehr laden", { small: true, kind: "ghost", onClick: () => loadKeys(false) }));
  }

  function keyItem(k) {
    return h(
      "button.table-item",
      { type: "button", dataset: { key: k.name }, class: selected === k.name ? "active" : undefined, onClick: () => openKey(k.name), title: k.expiration ? `Läuft ab: ${fmtDate(k.expiration * 1000)}` : k.name },
      icon("key", 13),
      h("span.mono", k.name),
    );
  }

  function markActive() {
    for (const el of keyList.querySelectorAll(".table-item")) el.classList.toggle("active", el.dataset.key === selected);
  }

  async function openKey(name) {
    if (selected && editor.hasDoc(selected) && editor.getValue(selected) !== savedValue) {
      if (!(await confirmDialog({ title: "Änderungen verwerfen?", message: `Der Wert von „${selected}“ wurde nicht gespeichert.`, danger: true, confirmLabel: "Verwerfen" }))) return;
    }
    if (selected && editor.hasDoc(selected)) editor.closeDoc(selected);
    selected = name;
    markActive();
    valueHead.innerHTML = "";
    valueHead.append(spinner());
    const res = await cfRaw(`${base}/values/${enc(name)}`);
    if (!res.ok) {
      valueHead.innerHTML = "";
      let msg = `HTTP ${res.status}`;
      try {
        msg = (await res.json()).errors.map((e) => e.message).join("; ");
      } catch {
        /* egal */
      }
      valueHead.append(h("div.error-box", msg));
      return;
    }
    const buf = await res.arrayBuffer();
    let text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
    let lang = "plaintext";
    try {
      JSON.parse(text);
      lang = "json";
    } catch {
      lang = languageFor(name);
      if (/^\s*</.test(text)) lang = "html";
    }
    savedValue = text;
    editorHost.hidden = false;
    editor.openDoc(name, text, lang);
    updateHead(buf.byteLength);
  }

  let lastSize = 0;
  function updateHead(size) {
    if (size !== undefined) lastSize = size;
    if (!selected) return;
    const dirty = editor.getValue(selected) !== savedValue;
    valueHead.innerHTML = "";
    valueHead.append(
      h("span.mono.strong", selected),
      h("span.muted.small", `${lastSize.toLocaleString("de-DE")} Bytes`),
      dirty ? h("span.file-dirty", "● geändert") : null,
      h("span.toolbar-spacer"),
      btn("Speichern", { small: true, kind: "primary", icon: "save", title: "Strg+S", onClick: save }),
      btn("", { small: true, kind: "ghost", icon: "trash", title: "Schlüssel löschen", onClick: removeKey }),
    );
  }

  async function save() {
    if (!selected) return;
    const value = editor.getValue(selected);
    const res = await cfRaw(`${base}/values/${enc(selected)}`, { method: "PUT", body: value, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      throw new ApiError(j?.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`, { status: res.status });
    }
    savedValue = value;
    updateHead(new TextEncoder().encode(value).length);
    toast("Wert gespeichert – weltweit in ca. 60 s überall aktuell", "success", 2500);
  }

  async function removeKey() {
    if (!(await confirmDialog({ title: "Schlüssel löschen?", message: selected, danger: true, confirmLabel: "Löschen" }))) return;
    await cf(`${base}/values/${enc(selected)}`, { method: "DELETE" });
    toast("Schlüssel gelöscht", "success");
    editor.closeDoc(selected);
    selected = null;
    savedValue = "";
    editorHost.hidden = true;
    valueHead.innerHTML = "";
    valueHead.append(h("span.muted", "Wähle links einen Schlüssel aus."));
    loadKeys();
  }

  async function addKey() {
    const v = await formModal({
      title: "Neuer Schlüssel",
      wide: true,
      fields: [
        { name: "key", label: "Schlüssel", required: true, mono: true },
        { name: "value", label: "Wert", type: "code", rows: 8 },
        { name: "ttl", label: "Ablauf in Sekunden (optional, min. 60)", type: "number", placeholder: "leer = nie" },
      ],
      submitLabel: "Speichern",
      onSubmit: async (v) => {
        const query = v.ttl ? { expiration_ttl: Math.max(60, Number(v.ttl)) } : undefined;
        const res = await cfRaw(`${base}/values/${enc(v.key)}`, { method: "PUT", body: v.value, query, headers: { "Content-Type": "text/plain; charset=utf-8" } });
        if (!res.ok) {
          const j = await res.json().catch(() => null);
          throw new ApiError(j?.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`);
        }
        return { key: v.key };
      },
    });
    if (v) {
      toast("Schlüssel gespeichert", "success");
      await loadKeys();
      openKey(v.key);
    }
  }

  prefix.addEventListener("input", debounce(() => loadKeys().catch((e) => toast(describeError(e), "error")), 300));

  root.innerHTML = "";
  root.append(
    h(
      "div.page-head.compact",
      h("div", h("div.crumbs", h("a", { href: "#/kv" }, "KV-Speicher"), " / "), h("h1", ns.title), h("div.subtitle", h("code.small", ns.id))),
      h("div.page-actions", btn("Neuer Schlüssel", { kind: "primary", icon: "plus", onClick: addKey })),
    ),
    h(
      "div.kv-layout",
      h("div.db-sidebar", h("div.file-pane-head", h("div.search", icon("search", 13), prefix), h("button.mini", { type: "button", title: "Neu laden", onClick: () => loadKeys() }, icon("refresh", 12))), keyList, more),
      valuePane,
    ),
  );
  await loadKeys();
  if (params.get("key")) openKey(params.get("key")).catch((e) => toast(describeError(e), "error"));
  return () => cleanups.forEach((fn) => fn());
}
