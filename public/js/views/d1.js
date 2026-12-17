// D1-Datenbanken: Liste, Tabellen-Browser mit Bearbeiten, SQL-Konsole.
import { cf, cfAll, enc, describeError } from "../api.js";
import { h, btn, icon, pageHeader, table, fmtBytes, fmtDate, formModal, confirmDialog, toast, emptyState, spinner, tabs, badge, modal } from "../ui.js";
import { createEditor } from "../editor.js";
import { app } from "../main.js";

const q = (id) => `"${String(id).replace(/"/g, '""')}"`;

export async function renderD1(root) {
  app.setTitle("D1-Datenbanken");
  const acc = app.requireAccount();
  const dbs = await cfAll(`accounts/${acc}/d1/database`, { query: { per_page: 100 } });

  async function create() {
    const v = await formModal({
      title: "Neue D1-Datenbank",
      fields: [
        { name: "name", label: "Name", required: true, mono: true, placeholder: "meine-datenbank" },
        { name: "location", label: "Region (optional)", type: "select", options: [
          { value: "", label: "Automatisch (nächstgelegen)" },
          { value: "weur", label: "Westeuropa" },
          { value: "eeur", label: "Osteuropa" },
          { value: "wnam", label: "Westl. Nordamerika" },
          { value: "enam", label: "Östl. Nordamerika" },
          { value: "apac", label: "Asien-Pazifik" },
          { value: "oc", label: "Ozeanien" },
        ] },
      ],
      submitLabel: "Erstellen",
      onSubmit: async (v) => {
        const body = { name: v.name.trim() };
        if (v.location) body.primary_location_hint = v.location;
        return cf(`accounts/${acc}/d1/database`, { method: "POST", json: body });
      },
    });
    if (v) {
      toast("Datenbank erstellt", "success");
      app.navigate(`#/d1/${enc(v.uuid)}`);
    }
  }

  root.innerHTML = "";
  root.append(
    pageHeader("D1-Datenbanken", "SQLite-Datenbanken für deine Worker", [btn("Neue Datenbank", { kind: "primary", icon: "plus", onClick: create })]),
    dbs.length
      ? table(
          [
            { label: "Name", render: (d) => h("a.strong-link", { href: `#/d1/${enc(d.uuid)}` }, d.name) },
            { label: "Tabellen", render: (d) => d.num_tables ?? "–" },
            { label: "Größe", render: (d) => fmtBytes(d.file_size) },
            { label: "Erstellt", render: (d) => fmtDate(d.created_at) },
            { label: "ID", render: (d) => h("code.small", d.uuid) },
            {
              label: "",
              class: "right",
              render: (d) =>
                btn("", {
                  small: true,
                  kind: "ghost",
                  icon: "trash",
                  title: "Löschen",
                  onClick: async () => {
                    if (!(await confirmDialog({ title: "Datenbank löschen?", message: "Alle Daten gehen endgültig verloren.", danger: true, confirmLabel: "Endgültig löschen", typeToConfirm: d.name }))) return;
                    await cf(`accounts/${acc}/d1/database/${enc(d.uuid)}`, { method: "DELETE" });
                    toast("Datenbank gelöscht", "success");
                    app.navigate("#/d1");
                  },
                }),
            },
          ],
          dbs,
          { onRowClick: (d) => app.navigate(`#/d1/${enc(d.uuid)}`) },
        )
      : emptyState("Keine Datenbanken", "Erstelle eine D1-Datenbank, um Daten für deine Worker zu speichern."),
  );
}

export async function renderD1Detail(root, [id], params = new URLSearchParams()) {
  const acc = app.requireAccount();
  const db = await cf(`accounts/${acc}/d1/database/${enc(id)}`);
  app.setTitle(db.name);
  const cleanups = [];

  async function query(sql, params = []) {
    const res = await cf(`accounts/${acc}/d1/database/${enc(id)}/query`, { method: "POST", json: { sql, params } });
    return res || [];
  }

  let tables = [];
  const highlightTerms = params.get("suche") ? [params.get("suche").toLowerCase()] : [];
  let selected = null;
  const tableList = h("div.table-list");
  const dataHost = h("div.data-host");

  async function loadTables() {
    const [res] = await query("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type, name");
    tables = res?.results || [];
    drawTableList();
  }

  function drawTableList() {
    tableList.innerHTML = "";
    if (!tables.length) tableList.append(h("div.muted.small.pad", "Noch keine Tabellen. Lege mit der SQL-Konsole eine an."));
    for (const t of tables) {
      tableList.append(
        h(
          "button.table-item",
          { type: "button", class: selected === t.name ? "active" : undefined, onClick: () => openTable(t.name) },
          icon(t.type === "view" ? "eye" : "table", 14),
          h("span", t.name),
        ),
      );
    }
  }

  async function openTable(name, initialWhere = "") {
    selected = name;
    drawTableList();
    dataHost.innerHTML = "";
    dataHost.append(spinner());
    try {
      dataHost.innerHTML = "";
      dataHost.append(await tableBrowser(name, initialWhere));
    } catch (err) {
      dataHost.innerHTML = "";
      dataHost.append(h("div.error-box", describeError(err)));
    }
  }

  async function tableBrowser(name, initialWhere = "") {
    const isView = tables.find((t) => t.name === name)?.type === "view";
    const [info] = await query(`PRAGMA table_info(${q(name)})`);
    const columns = info?.results || [];
    const pk = columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    let useRowid = !pk.length && !isView;
    let page = 0;
    const pageSize = 50;
    let orderBy = null;
    let orderDir = "ASC";
    let where = initialWhere;
    let total = 0;

    const whereInput = h("input.input.input-sm.mono", { placeholder: "WHERE-Bedingung, z. B. id > 10", spellcheck: "false", value: initialWhere });
    whereInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        where = whereInput.value.trim();
        page = 0;
        load();
      }
    });
    const grid = h("div");
    const pager = h("div.pager");
    const wrap = h(
      "div.browser",
      h(
        "div.browser-head",
        h("h3", name, isView ? badge("View") : null),
        h(
          "div.row-actions",
          h("div.search", icon("search", 14), whereInput),
          isView ? null : btn("Zeile", { small: true, icon: "plus", onClick: () => editRow(null) }),
          btn("", { small: true, kind: "ghost", icon: "refresh", title: "Neu laden", onClick: () => load() }),
        ),
      ),
      grid,
      pager,
    );

    function keyOf(row) {
      if (useRowid) return { cols: ["rowid"], vals: [row.__rowid__] };
      return { cols: pk, vals: pk.map((c) => row[c]) };
    }
    const canEdit = () => !isView && (useRowid || pk.length > 0);

    async function load() {
      grid.innerHTML = "";
      grid.append(spinner());
      const w = where ? ` WHERE ${where}` : "";
      const o = orderBy ? ` ORDER BY ${q(orderBy)} ${orderDir}` : "";
      const sel = useRowid ? `rowid AS "__rowid__", *` : "*";
      let rows;
      try {
        const [count] = await query(`SELECT COUNT(*) AS n FROM ${q(name)}${w}`);
        total = count?.results?.[0]?.n ?? 0;
        const [res] = await query(`SELECT ${sel} FROM ${q(name)}${w}${o} LIMIT ${pageSize} OFFSET ${page * pageSize}`);
        rows = res?.results || [];
      } catch (err) {
        if (useRowid) {
          useRowid = false;
          return load();
        }
        grid.innerHTML = "";
        grid.append(h("div.error-box", describeError(err)));
        return;
      }
      grid.innerHTML = "";
      const cols = columns.length ? columns.map((c) => c.name) : Object.keys(rows[0] || {}).filter((k) => k !== "__rowid__");
      const head = h(
        "tr",
        canEdit() ? h("th.narrow") : null,
        cols.map((c) => {
          const meta = columns.find((x) => x.name === c);
          return h(
            "th.sortable",
            {
              onClick: () => {
                if (orderBy === c) orderDir = orderDir === "ASC" ? "DESC" : "ASC";
                else {
                  orderBy = c;
                  orderDir = "ASC";
                }
                load();
              },
            },
            h("span", c),
            meta?.pk ? h("span.pk", "🔑") : null,
            meta?.type ? h("span.col-type", meta.type) : null,
            orderBy === c ? h("span.sort", orderDir === "ASC" ? "▲" : "▼") : null,
          );
        }),
      );
      const body = h("tbody");
      for (const row of rows) {
        const tr = h(
          "tr",
          canEdit()
            ? h(
                "td.narrow.nowrap",
                h("button.mini", { type: "button", title: "Bearbeiten", onClick: () => editRow(row) }, icon("edit", 12)),
                h("button.mini", { type: "button", title: "Löschen", onClick: () => deleteRow(row) }, icon("trash", 12)),
              )
            : null,
          cols.map((c) => {
            const v = row[c];
            const td = h("td.cell", v === null ? h("span.null", "NULL") : typeof v === "object" ? JSON.stringify(v) : String(v));
            td.title = v === null ? "NULL" : String(v);
            if (canEdit()) {
              td.addEventListener("dblclick", () => {
                if (isLongOrJson(v)) bigEdit(row, c);
                else inlineEdit(td, row, c);
              });
              if (isLongOrJson(v)) td.classList.add("cell-json");
            }
            return td;
          }),
        );
        body.append(tr);
      }
      grid.append(rows.length ? h("div.table-wrap.data-grid", h("table.table.table-data", h("thead", head), body)) : emptyState(where ? "Keine Treffer" : "Tabelle ist leer"));
      const pages = Math.max(1, Math.ceil(total / pageSize));
      pager.innerHTML = "";
      pager.append(
        h("span.muted.small", `${total.toLocaleString("de-DE")} Zeilen${canEdit() ? " · Doppelklick auf eine Zelle zum Bearbeiten" : ""}`),
        h("span.toolbar-spacer"),
        btn("‹", { small: true, disabled: page === 0, onClick: () => { page--; load(); } }),
        h("span.small", `Seite ${page + 1} / ${pages}`),
        btn("›", { small: true, disabled: page + 1 >= pages, onClick: () => { page++; load(); } }),
      );
    }

    async function bigEdit(row, col) {
      const { cols, vals } = keyOf(row);
      const saved = await editCellModal({ query, table: name, column: col, keyCols: cols, keyVals: vals, value: row[col], terms: highlightTerms });
      if (saved) load();
    }

    function inlineEdit(td, row, col) {
      if (td.querySelector("input")) return;
      const original = row[col];
      const input = h("input.cell-input.mono", { value: original === null ? "" : String(original), placeholder: original === null ? "NULL" : "" });
      td.innerHTML = "";
      td.append(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        if (save && input.value !== (original === null ? "" : String(original))) {
          const { cols, vals } = keyOf(row);
          try {
            await query(`UPDATE ${q(name)} SET ${q(col)} = ? WHERE ${cols.map((c) => `${c === "rowid" ? "rowid" : q(c)} = ?`).join(" AND ")}`, [input.value, ...vals]);
            row[col] = input.value;
            toast("Gespeichert", "success", 1200);
          } catch (err) {
            toast(describeError(err), "error");
          }
        }
        td.innerHTML = "";
        td.append(row[col] === null ? h("span.null", "NULL") : String(row[col]));
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      });
      input.addEventListener("blur", () => finish(true));
    }

    async function editRow(row) {
      const fields = columns.flatMap((c) => [
        {
          name: `v_${c.name}`,
          label: `${c.name}${c.type ? ` (${c.type})` : ""}${c.pk ? " 🔑" : ""}`,
          value: row ? (row[c.name] === null ? "" : String(row[c.name])) : "",
          mono: true,
          placeholder: !row && c.dflt_value !== null ? `Standard: ${c.dflt_value}` : !row && c.pk ? "automatisch" : "",
        },
        { name: `n_${c.name}`, label: "NULL", type: "checkbox", value: row ? row[c.name] === null : false },
      ]);
      const v = await formModal({
        title: row ? "Zeile bearbeiten" : "Neue Zeile",
        fields,
        wide: true,
        intro: row ? null : "Leere Felder werden weggelassen (Standardwert bzw. automatische ID).",
        onSubmit: async (vals) => {
          if (row) {
            const sets = [];
            const params = [];
            for (const c of columns) {
              const nv = vals[`n_${c.name}`] ? null : vals[`v_${c.name}`];
              const ov = row[c.name] === null ? null : String(row[c.name]);
              if (nv !== ov) {
                sets.push(`${q(c.name)} = ?`);
                params.push(nv);
              }
            }
            if (!sets.length) return true;
            const { cols, vals: kv } = keyOf(row);
            await query(`UPDATE ${q(name)} SET ${sets.join(", ")} WHERE ${cols.map((c) => `${c === "rowid" ? "rowid" : q(c)} = ?`).join(" AND ")}`, [...params, ...kv]);
          } else {
            const cols = [];
            const params = [];
            for (const c of columns) {
              if (vals[`n_${c.name}`]) {
                cols.push(q(c.name));
                params.push(null);
              } else if (vals[`v_${c.name}`] !== "") {
                cols.push(q(c.name));
                params.push(vals[`v_${c.name}`]);
              }
            }
            await query(cols.length ? `INSERT INTO ${q(name)} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})` : `INSERT INTO ${q(name)} DEFAULT VALUES`, params);
          }
          return true;
        },
      });
      if (v) {
        toast(row ? "Zeile gespeichert" : "Zeile eingefügt", "success");
        load();
      }
    }

    async function deleteRow(row) {
      if (!(await confirmDialog({ title: "Zeile löschen?", message: "Die Zeile wird endgültig gelöscht.", danger: true, confirmLabel: "Löschen" }))) return;
      const { cols, vals } = keyOf(row);
      await query(`DELETE FROM ${q(name)} WHERE ${cols.map((c) => `${c === "rowid" ? "rowid" : q(c)} = ?`).join(" AND ")}`, vals);
      toast("Zeile gelöscht", "success");
      load();
    }

    await load();
    return wrap;
  }

  // ---------- Struktur ----------
  async function structure() {
    const [res] = await query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND sql IS NOT NULL ORDER BY tbl_name, type DESC, name");
    const items = res?.results || [];
    if (!items.length) return emptyState("Keine Tabellen");
    return h(
      "div.stack",
      items.map((it) => h("div.card", h("div.card-head", h("h3", it.name), badge(it.type)), h("pre.code-block", it.sql))),
    );
  }

  // ---------- SQL-Konsole ----------
  async function consoleTab(holder) {
    const editorHost = h("div.sql-editor");
    const results = h("div.sql-results");
    const runBtn = btn("Ausführen", { kind: "primary", icon: "play", title: "Strg+Enter", onClick: () => run() });
    const examples = [
      ["Tabelle anlegen", "CREATE TABLE IF NOT EXISTS benutzer (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  name TEXT NOT NULL,\n  email TEXT UNIQUE,\n  erstellt_am TEXT DEFAULT CURRENT_TIMESTAMP\n);"],
      ["Einfügen", "INSERT INTO benutzer (name, email) VALUES ('Max', 'max@example.com');"],
      ["Abfragen", "SELECT * FROM benutzer ORDER BY id DESC LIMIT 20;"],
      ["Tabellen", "SELECT name, type FROM sqlite_master WHERE type IN ('table','view');"],
    ];
    const editor = await createEditor(editorHost, { value: "SELECT name FROM sqlite_master WHERE type = 'table';", language: "sql", minimal: true, onRun: () => run(), onSave: () => run() });
    cleanups.push(() => editor.dispose());

    async function run() {
      const sql = editor.getValue().trim();
      if (!sql) return;
      runBtn.disabled = true;
      results.innerHTML = "";
      results.append(spinner("Führe aus …"));
      const t0 = performance.now();
      try {
        const res = await query(sql);
        results.innerHTML = "";
        results.append(h("div.muted.small", `${res.length} Anweisung(en) in ${Math.round(performance.now() - t0)} ms`));
        res.forEach((r, i) => {
          const rows = r.results || [];
          const cols = rows.length ? Object.keys(rows[0]) : [];
          const m = r.meta || {};
          results.append(
            h(
              "div.sql-result",
              h(
                "div.small.muted",
                `#${i + 1} · ${rows.length} Zeilen · gelesen: ${m.rows_read ?? "–"} · geschrieben: ${m.rows_written ?? m.changes ?? "–"}${m.duration !== undefined ? ` · ${Number(m.duration).toFixed(2)} ms` : ""}`,
              ),
              rows.length
                ? h(
                    "div.table-wrap.data-grid",
                    h(
                      "table.table.table-data",
                      h("thead", h("tr", cols.map((c) => h("th", c)))),
                      h("tbody", rows.slice(0, 1000).map((row) => h("tr", cols.map((c) => h("td.cell", row[c] === null ? h("span.null", "NULL") : typeof row[c] === "object" ? JSON.stringify(row[c]) : String(row[c])))))),
                    ),
                  )
                : h("div.ok-text.small", "✓ Erfolgreich"),
            ),
          );
        });
        if (/\b(create|drop|alter)\b/i.test(sql)) loadTables();
      } catch (err) {
        results.innerHTML = "";
        results.append(h("div.error-box", describeError(err)));
      } finally {
        runBtn.disabled = false;
      }
    }

    return h(
      "div.sql-console",
      h(
        "div.toolbar",
        runBtn,
        h("span.muted.small", "Strg+Enter"),
        h("span.toolbar-spacer"),
        h("span.muted.small", "Beispiele:"),
        examples.map(([label, sql]) => btn(label, { small: true, kind: "ghost", onClick: () => editor.setValue(sql) })),
      ),
      editorHost,
      results,
    );
  }

  const t = tabs(
    [
      {
        id: "data",
        label: "Daten",
        icon: "table",
        render: async () => {
          await loadTables();
          const layout = h("div.db-layout", h("div.db-sidebar", h("div.file-pane-head", h("span", "Tabellen"), h("button.mini", { type: "button", title: "Neu laden", onClick: () => loadTables() }, icon("refresh", 12))), tableList), dataHost);
          const wanted = params.get("tabelle");
          if (wanted && tables.some((x) => x.name === wanted)) openTable(wanted, params.get("where") || "");
          else if (tables.length) openTable(tables[0].name);
          else dataHost.append(emptyState("Keine Tabellen", "Lege in der SQL-Konsole deine erste Tabelle an.", btn("Zur SQL-Konsole", { kind: "primary", icon: "terminal", onClick: () => t.show("sql") })));
          return layout;
        },
      },
      { id: "sql", label: "SQL-Konsole", icon: "terminal", render: consoleTab },
      { id: "structure", label: "Struktur", icon: "db", render: structure, noCache: true },
    ],
    { initial: "data" },
  );

  root.innerHTML = "";
  root.append(
    h(
      "div.page-head.compact",
      h(
        "div",
        h("div.crumbs", h("a", { href: "#/d1" }, "D1-Datenbanken"), " / "),
        h("h1", db.name),
        h("div.subtitle", h("code.small", db.uuid), h("span.dot-sep", "·"), h("span.muted", fmtBytes(db.file_size)), db.running_in_region ? [h("span.dot-sep", "·"), h("span.muted", db.running_in_region)] : null),
      ),
    ),
    t.el,
  );
  return () => cleanups.forEach((fn) => fn());
}

// ---------------------------------------------------------------------------
// Editor für lange Werte und JSON (auch von der globalen Suche genutzt)
// ---------------------------------------------------------------------------
export function isLongOrJson(v) {
  if (typeof v !== "string") return false;
  if (v.length > 80) return true;
  const t = v.trim();
  return (t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"));
}

/** Werte, die sich als JSON-Objekt/-Liste lesen lassen, schön formatiert zurückgeben. */
function parseJson(v) {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

/**
 * Öffnet einen Editor für eine einzelne Zelle und speichert per UPDATE.
 * query(sql, params) führt SQL aus; keyCols/keyVals identifizieren die Zeile.
 * terms: Suchbegriffe, zu deren erstem Vorkommen gesprungen wird.
 */
export async function editCellModal({ query, table, column, keyCols, keyVals, value, terms = [], title }) {
  const json = parseJson(value);
  const text = json !== null ? JSON.stringify(json, null, 2) : value === null ? "" : String(value);
  const host = h("div.modal-editor");
  const where = keyCols.map((c, i) => `${c}=${keyVals[i]}`).join(", ");
  const isDocStore = table === "docs" && column === "data" && keyCols.includes("coll");
  let editor;
  const m = modal({
    title: title || `${table} · ${column}`,
    wide: true,
    body: h(
      "div.stack",
      h("div.small.muted", "Zeile: ", h("code", where), json !== null ? h("span", " · JSON wird beim Speichern geprüft") : null),
      host,
      h("div.small.muted", "Strg+S speichert. Hinweis: Laufende Spiele übernehmen manche Einstellungen erst nach einem Neustart bzw. einer neuen Runde."),
    ),
    actions: [
      { label: "Abbrechen", value: false },
      {
        label: "Speichern",
        kind: "primary",
        onClick: async () => {
          let next = editor.getValue();
          if (json !== null) {
            let parsed;
            try {
              parsed = JSON.parse(next);
            } catch (err) {
              throw new Error(`Kein gültiges JSON: ${err.message}`);
            }
            // Spiel-Einstellungen im Dokument-Speicher: Versionsnummer erhöhen, damit das
            // laufende Spiel die Änderung bemerkt und neu lädt.
            if (isDocStore && keyVals.includes("game_settings") && parsed && typeof parsed === "object" && Number(parsed.version) === Number(json.version) && Number.isFinite(Number(json.version))) {
              parsed.version = Number(json.version) + 1;
            }
            next = JSON.stringify(parsed); // kompakt speichern wie vorher
          }
          const cond = keyCols.map((c) => `${c === "rowid" ? "rowid" : q(c)} = ?`).join(" AND ");
          await query(`UPDATE ${q(table)} SET ${q(column)} = ? WHERE ${cond}`, [next, ...keyVals]);
          if (isDocStore) {
            // Zeitstempel wie die Spiele selbst: größer als alle bisherigen, damit Abgleiche es sehen
            try {
              await query(`UPDATE docs SET updated = (SELECT MAX(COALESCE(MAX(updated), 0) + 1, ?) FROM docs) WHERE ${cond}`, [Date.now(), ...keyVals]);
            } catch {
              /* Tabelle ohne updated-Spalte */
            }
          }
          toast("Gespeichert", "success");
          return true;
        },
      },
    ],
  });
  editor = await createEditor(host, {
    value: text,
    language: json !== null ? "json" : "plaintext",
    wordWrap: true,
    onSave: () => m.panel.querySelector(".modal-foot .btn-primary").click(),
  });
  // zum ersten Treffer springen
  const lower = text.toLowerCase();
  for (const t of terms) {
    const idx = lower.indexOf(t);
    if (idx === -1) continue;
    const before = text.slice(0, idx).split("\n");
    editor.reveal(before.length, before[before.length - 1].length + 1, t.length);
    break;
  }
  const result = await m.done;
  editor.dispose();
  return result === true;
}

/** Hilfsfunktion: SQL in einer D1-Datenbank ausführen. */
export function d1Query(acc, dbId) {
  return async (sql, params = []) => (await cf(`accounts/${acc}/d1/database/${enc(dbId)}/query`, { method: "POST", json: { sql, params } })) || [];
}

export const quoteIdent = q;
