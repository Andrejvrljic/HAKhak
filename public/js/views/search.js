// Globale Suche: findet Begriffe (z. B. "admin") in Worker-Code, Variablen, Secrets, D1-Datenbanken und KV.
import { cf, cfAll, enc, describeError } from "../api.js";
import { h, btn, icon, pageHeader, toast, formModal, badge, emptyState } from "../ui.js";
import { PRESETS, expandTerms, findInText, splitLibraryHits, snippet, isSearchable } from "../search.js";
import { loadWorkerCode, setWorkerVariable } from "./worker-detail.js";
import { editCellModal, d1Query, quoteIdent } from "./d1.js";
import { app } from "../main.js";

// Zwischenspeicher für heruntergeladenen Code (pro Worker-Version)
const codeCache = new Map();

async function pool(items, size, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(workers);
}

function sqlLiteral(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

export async function renderSearch(root, _params, query) {
  app.setTitle("Suche");
  const acc = app.requireAccount();
  let runId = 0;

  const input = h("input.input.big-search", { type: "search", placeholder: "Was suchst du? z. B. admin, coins, ban, ADMIN_NAMES …", value: query.get("q") || "", spellcheck: "false", "aria-label": "Suchbegriff" });
  const synonyms = h("input", { type: "checkbox", checked: query.get("syn") !== "0" });
  const src = {
    code: h("input", { type: "checkbox", checked: true }),
    vars: h("input", { type: "checkbox", checked: true }),
    d1: h("input", { type: "checkbox", checked: true }),
    kv: h("input", { type: "checkbox", checked: true }),
  };
  const workerSelect = h("select.input.input-sm", { "aria-label": "Worker" }, h("option", { value: "" }, "Alle Worker"));
  const progress = h("div.search-progress.muted.small");
  const results = h("div.search-groups");

  const scripts = (await cf(`accounts/${acc}/workers/scripts`)) || [];
  scripts.sort((a, b) => a.id.localeCompare(b.id));
  for (const s of scripts) workerSelect.append(h("option", { value: s.id }, s.id));
  if (query.get("worker")) workerSelect.value = query.get("worker");

  const form = h(
    "form.search-form",
    {
      onSubmit: (e) => {
        e.preventDefault();
        run();
      },
    },
    h("div.search-row", h("div.search.search-lg", icon("search", 18), input), btn("Suchen", { kind: "primary", type: "submit", icon: "search" })),
    h(
      "div.chips",
      h("span.muted.small", "Schnellsuche:"),
      PRESETS.map((p) =>
        h("button.chip", { type: "button", title: `Sucht nach: ${p.terms.join(", ")}`, onClick: () => { input.value = p.terms[0]; synonyms.checked = true; run(); } }, p.label),
      ),
    ),
    h(
      "div.search-options",
      h("label.check.small", src.code, h("span", "Code")),
      h("label.check.small", src.vars, h("span", "Variablen & Secrets")),
      h("label.check.small", src.d1, h("span", "Datenbanken (D1)")),
      h("label.check.small", src.kv, h("span", "KV-Schlüssel")),
      h("span.opt-sep"),
      workerSelect,
      h("label.check.small", synonyms, h("span", "Ähnliche Begriffe (admin → moderator, coins → geld …)")),
    ),
  );

  // ---------- Darstellung ----------
  function group(title, iconName, count, hint) {
    const body = h("div.sg-body");
    const head = h("div.sg-head", icon(iconName, 16), h("h3", title), badge(String(count)), hint ? h("span.muted.small", hint) : null);
    const el = h("section.search-group", head, body);
    return { el, body };
  }

  function codeLink(worker, file, hit, q) {
    const p = new URLSearchParams({ datei: file, zeile: hit.line, spalte: hit.col, laenge: hit.len, suche: q });
    return `#/workers/${enc(worker)}?${p}`;
  }

  // ---------- Suche ----------
  async function run() {
    const q = input.value.trim();
    const id = ++runId;
    const p = new URLSearchParams({ q });
    if (!synonyms.checked) p.set("syn", "0");
    if (workerSelect.value) p.set("worker", workerSelect.value);
    history.replaceState(null, "", `#/suche?${p}`);
    app._lastHash = location.hash;
    results.innerHTML = "";
    if (!q) {
      progress.textContent = "";
      results.append(intro());
      return;
    }
    const terms = expandTerms(q, synonyms.checked);
    const stale = () => id !== runId;
    const selected = workerSelect.value ? scripts.filter((s) => s.id === workerSelect.value) : scripts;
    let done = 0;
    let total = 0;
    const tasks = [];
    const tick = (label) => {
      done++;
      if (stale()) return;
      progress.replaceChildren(h("span.spin.spin-sm"), ` Durchsuche ${label} … (${done}/${total})`);
    };

    const codeGroup = group("Im Code", "worker", 0, "Klick öffnet den Editor genau an dieser Stelle");
    const varGroup = group("Variablen & Secrets", "settings", 0, "Ändern geht sofort live");
    const dbGroup = group("In Datenbanken", "db", 0, "z. B. gespeicherte Einstellungen, Spieler, Ränge");
    const kvGroup = group("KV-Schlüssel", "kv", 0);
    const counts = { code: 0, vars: 0, db: 0, kv: 0 };
    const setCount = (g, n) => (g.el.querySelector(".badge").textContent = String(n));
    const errors = [];

    // Datenbank → benutzt von Workern (aus den Bindungen)
    const dbUsers = new Map();

    // --- Variablen & Secrets (lädt auch die Bindungen für die DB-Zuordnung) ---
    const settingsByWorker = new Map();
    if (src.vars.checked || src.d1.checked) {
      total += selected.length;
      tasks.push(
        pool(selected, 5, async (s) => {
          try {
            const st = await cf(`accounts/${acc}/workers/scripts/${enc(s.id)}/settings`);
            settingsByWorker.set(s.id, st?.bindings || []);
            for (const b of st?.bindings || []) {
              if (b.type === "d1") {
                const key = b.id || b.database_id;
                if (!dbUsers.has(key)) dbUsers.set(key, []);
                dbUsers.get(key).push(s.id);
              }
            }
          } catch (err) {
            errors.push(`${s.id} (Einstellungen): ${describeError(err)}`);
          }
          tick(`Einstellungen von ${s.id}`);
        }).then(() => {
          if (stale() || !src.vars.checked) return;
          for (const s of selected) {
            for (const b of settingsByWorker.get(s.id) || []) {
              const isVar = b.type === "plain_text" || b.type === "json";
              const isSecret = b.type === "secret_text" || b.type === "secret_key";
              if (!isVar && !isSecret) continue;
              const value = b.type === "json" ? JSON.stringify(b.json) : b.text ?? "";
              const hay = `${b.name} ${isVar ? value : ""}`.toLowerCase();
              if (!terms.some((t) => hay.includes(t))) continue;
              counts.vars++;
              varGroup.body.append(varItem(s.id, b, value, terms));
            }
          }
          setCount(varGroup, counts.vars);
        }),
      );
    }

    // --- Code ---
    if (src.code.checked) {
      total += selected.length;
      tasks.push(
        pool(selected, 4, async (s) => {
          const key = `${acc}:${s.id}:${s.modified_on}`;
          try {
            let files = codeCache.get(key);
            if (!files) {
              const code = await loadWorkerCode(acc, s.id, s);
              files = code.files.filter((f) => isSearchable(f.name, f)).map((f) => ({ name: f.name, text: f.text }));
              codeCache.set(key, files);
            }
            if (stale()) return;
            // Treffer in Fremd-Bibliotheken (node_modules) werden nur gezählt, nicht gelistet
            let libCount = 0;
            const hitsByFile = files
              .map((f) => {
                const { own, lib } = splitLibraryHits(f.text, findInText(f.text, terms, { maxResults: 2000 }));
                libCount += lib.length;
                return [f.name, own];
              })
              .filter(([, hits]) => hits.length);
            const n = hitsByFile.reduce((a, [, hits]) => a + hits.length, 0);
            if (n) {
              counts.code += n;
              setCount(codeGroup, counts.code);
              codeGroup.body.append(codeBlock(s, hitsByFile, n, terms, q, libCount));
            }
          } catch (err) {
            errors.push(`${s.id} (Code): ${describeError(err)}`);
          }
          tick(`Code von ${s.id}`);
        }),
      );
    }

    // --- D1 ---
    if (src.d1.checked) {
      tasks.push(
        (async () => {
          let dbs = [];
          try {
            dbs = await cfAll(`accounts/${acc}/d1/database`, { query: { per_page: 100 } });
          } catch (err) {
            errors.push(`D1: ${describeError(err)}`);
            return;
          }
          // Bei Auswahl eines Workers nur dessen Datenbanken
          await tasks[0]?.catch?.(() => {});
          if (workerSelect.value) {
            const own = new Set((settingsByWorker.get(workerSelect.value) || []).filter((b) => b.type === "d1").map((b) => b.id || b.database_id));
            dbs = dbs.filter((d) => own.has(d.uuid));
          }
          total += dbs.length;
          await pool(dbs, 3, async (db) => {
            try {
              const hits = await searchDatabase(acc, db, terms);
              if (stale()) return;
              if (hits.length) {
                counts.db += hits.length;
                setCount(dbGroup, counts.db);
                dbGroup.body.append(dbBlock(db, hits, terms, q, dbUsers.get(db.uuid) || []));
              }
            } catch (err) {
              errors.push(`${db.name}: ${describeError(err)}`);
            }
            tick(`Datenbank ${db.name}`);
          });
        })(),
      );
    }

    // --- KV ---
    if (src.kv.checked && !workerSelect.value) {
      tasks.push(
        (async () => {
          let namespaces = [];
          try {
            namespaces = await cfAll(`accounts/${acc}/storage/kv/namespaces`, { query: { per_page: 100 } });
          } catch {
            return;
          }
          total += namespaces.length;
          await pool(namespaces, 3, async (ns) => {
            try {
              const keys = (await cf(`accounts/${acc}/storage/kv/namespaces/${enc(ns.id)}/keys`, { query: { limit: 1000 } })) || [];
              const hits = keys.filter((k) => terms.some((t) => k.name.toLowerCase().includes(t)));
              for (const k of hits.slice(0, 50)) {
                counts.kv++;
                kvGroup.body.append(
                  h("a.sr-row", { href: `#/kv/${enc(ns.id)}?key=${enc(k.name)}` }, h("span.sr-where", ns.title), h("span.mono", snippet(k.name, terms))),
                );
              }
              setCount(kvGroup, counts.kv);
            } catch {
              /* egal */
            }
            tick(`KV ${ns.title}`);
          });
        })(),
      );
    }

    results.append(varGroup.el, codeGroup.el, dbGroup.el, kvGroup.el);
    progress.textContent = "Suche läuft …";
    await Promise.all(tasks);
    if (stale()) return;

    for (const [g, n] of [[codeGroup, counts.code], [varGroup, counts.vars], [dbGroup, counts.db], [kvGroup, counts.kv]]) {
      if (!n) g.el.remove();
    }
    const sum = counts.code + counts.vars + counts.db + counts.kv;
    progress.innerHTML = "";
    progress.append(
      h("span", sum ? `${sum} Treffer` : "Keine Treffer", " · gesucht nach: "),
      ...terms.flatMap((t, i) => (i ? [", ", h("code", t)] : [h("code", t)])),
    );
    if (!sum) results.append(emptyState("Nichts gefunden", "Versuch einen anderen Begriff oder schalte „Ähnliche Begriffe“ ein."));
    if (errors.length) {
      results.append(h("details.help-box", h("summary", `${errors.length} Bereich(e) konnten nicht durchsucht werden`), h("ul.small", errors.map((e) => h("li", e)))));
    }
  }

  // ---------- Treffer-Bausteine ----------
  function codeBlock(s, hitsByFile, n, terms, q, libCount = 0) {
    const body = h("div.sr-block-body");
    const block = h(
      "div.sr-block",
      h(
        "div.sr-block-head",
        h("a.strong-link", { href: `#/workers/${enc(s.id)}?${new URLSearchParams({ suche: q })}` }, s.id),
        badge(`${n} Treffer`),
        s.last_deployed_from === "wrangler" ? h("span.muted.small", "gebündelt mit Wrangler") : null,
      ),
      body,
    );
    for (const [file, hits] of hitsByFile) {
      if (hitsByFile.length > 1) body.append(h("div.sr-file", icon("file", 12), file));
      const shown = hits.slice(0, 8);
      for (const hit of shown) {
        body.append(
          h(
            "a.sr-row",
            { href: codeLink(s.id, file, hit, q), title: hit.module ? `${hit.module} · Zeile ${hit.line} – im Editor öffnen` : "Im Editor öffnen" },
            h("span.sr-line", String(hit.line)),
            h("span.sr-text.mono", snippet(hit.text, terms, { width: 160 })),
            hit.module ? h("span.sr-mod", hit.module) : null,
          ),
        );
      }
      if (hits.length > shown.length) {
        body.append(h("a.sr-more", { href: `#/workers/${enc(s.id)}?${new URLSearchParams({ suche: q })}` }, `Alle ${hits.length} Treffer in ${file} im Editor anzeigen →`));
      }
    }
    if (libCount) body.append(h("div.sr-hint", `+ ${libCount} Treffer in Fremd-Bibliotheken (node_modules) ausgeblendet`));
    return block;
  }

  function varItem(worker, b, value, terms) {
    const isSecret = b.type === "secret_text" || b.type === "secret_key";
    const valueEl = h("span.mono.sr-text", isSecret ? h("span.muted", "•••••• (verschlüsselt)") : snippet(value, terms, { width: 120 }));
    const row = h(
      "div.sr-row.sr-var",
      h("a.sr-where", { href: `#/workers/${enc(worker)}?tab=settings` }, worker),
      h("code", snippet(b.name, terms)),
      valueEl,
      h("span.toolbar-spacer"),
      isSecret
        ? btn("Neu setzen", {
            small: true,
            icon: "key",
            onClick: async () => {
              const v = await formModal({
                title: `Secret ${b.name} von ${worker} neu setzen`,
                intro: "Der alte Wert wird überschrieben. Die Änderung ist sofort live.",
                fields: [{ name: "text", label: "Neuer Wert", type: "password", required: true, mono: true }],
                onSubmit: (v) => cf(`accounts/${acc}/workers/scripts/${enc(worker)}/secrets`, { method: "PUT", json: { name: b.name, text: v.text, type: "secret_text" } }),
              });
              if (v) toast(`Secret ${b.name} gespeichert`, "success");
            },
          })
        : btn("Bearbeiten", {
            small: true,
            kind: "primary",
            icon: "edit",
            onClick: async () => {
              const v = await formModal({
                title: `${b.name} · ${worker}`,
                intro: /admin/i.test(b.name) ? "Mehrere Namen mit Komma trennen, z. B.: Spieler1, NeuerAdmin" : "Die Änderung ist sofort live (neue Version des Workers).",
                fields: [{ name: "value", label: "Wert", type: "textarea", rows: 3, value, mono: true }],
                submitLabel: "Speichern & live schalten",
                onSubmit: (v) => setWorkerVariable(acc, worker, b.name, v.value),
              });
              if (v) {
                value = v.value;
                b.text = v.value;
                valueEl.innerHTML = "";
                valueEl.append(snippet(v.value, terms, { width: 120 }));
                toast(`${b.name} gespeichert – ist live`, "success");
              }
            },
          }),
    );
    return row;
  }

  function dbBlock(db, hits, terms, q, users) {
    const run = d1Query(acc, db.uuid);
    const body = h("div.sr-block-body");
    const block = h(
      "div.sr-block",
      h(
        "div.sr-block-head",
        h("a.strong-link", { href: `#/d1/${enc(db.uuid)}` }, db.name),
        badge(`${hits.length} Treffer`),
        users.length ? h("span.muted.small", `benutzt von: ${users.join(", ")}`) : null,
      ),
      body,
    );
    for (const hit of hits.slice(0, 60)) {
      if (hit.kind === "schema") {
        body.append(
          h(
            "a.sr-row",
            { href: `#/d1/${enc(db.uuid)}?${new URLSearchParams({ tabelle: hit.table })}` },
            h("span.sr-kind", hit.column ? "Spalte" : "Tabelle"),
            h("span.mono", snippet(hit.column ? `${hit.table}.${hit.column}` : hit.table, terms)),
          ),
        );
        continue;
      }
      const keyText = hit.keyCols.length ? hit.keyCols.map((c, i) => `${c}=${hit.keyVals[i]}`).join(", ") : "ohne Schlüssel";
      const whereSql = hit.keyCols.map((c, i) => `${c === "rowid" ? "rowid" : quoteIdent(c)} = ${sqlLiteral(hit.keyVals[i])}`).join(" AND ");
      const valueEl = h("span.sr-text.mono", snippet(hit.value, terms, { width: 160 }));
      body.append(
        h(
          "div.sr-row.sr-db",
          h("span.sr-where", hit.table),
          h("span.small.muted.mono", keyText),
          h("span.sr-col", hit.column),
          valueEl,
          h("span.toolbar-spacer"),
          hit.keyCols.length
            ? btn("Bearbeiten", {
                small: true,
                kind: "primary",
                icon: "edit",
                onClick: async () => {
                  // aktuellen Wert frisch laden
                  const [res] = await run(`SELECT ${quoteIdent(hit.column)} AS v FROM ${quoteIdent(hit.table)} WHERE ${whereSql}`);
                  const current = res?.results?.[0]?.v ?? hit.value;
                  const saved = await editCellModal({ query: run, table: hit.table, column: hit.column, keyCols: hit.keyCols, keyVals: hit.keyVals, value: current, terms, title: `${db.name} · ${hit.table} · ${keyText}` });
                  if (saved) {
                    const [again] = await run(`SELECT ${quoteIdent(hit.column)} AS v FROM ${quoteIdent(hit.table)} WHERE ${whereSql}`);
                    hit.value = again?.results?.[0]?.v ?? hit.value;
                    valueEl.innerHTML = "";
                    valueEl.append(snippet(hit.value, terms, { width: 160 }));
                  }
                },
              })
            : null,
          h("a.btn.btn-sm.btn-ghost", { href: `#/d1/${enc(db.uuid)}?${new URLSearchParams({ tabelle: hit.table, where: whereSql, suche: terms[0] })}`, title: "In der Tabelle anzeigen" }, icon("table", 14)),
        ),
      );
    }
    if (hits.length > 60) body.append(h("div.sr-hint", `… und ${hits.length - 60} weitere. Suche genauer machen oder Tabelle öffnen.`));
    return block;
  }

  function intro() {
    return h(
      "div.card.search-intro",
      h("h3", "Finde jede Stelle in deinen Projekten"),
      h(
        "ul",
        h("li", h("strong", "Admins verwalten: "), "Klick auf „Admins“. Du findest Admin-Listen im Code, Variablen wie ", h("code", "ADMIN_NAMES"), " und gespeicherte Einstellungen in Datenbanken. Mit „Bearbeiten“ trägst du direkt neue Namen ein."),
        h("li", h("strong", "Im Code: "), "Klick auf einen Treffer öffnet den Editor genau an dieser Zeile."),
        h("li", h("strong", "Tipp: "), "Mehrere Wörter werden einzeln gesucht. Für eine genaue Wortgruppe Anführungszeichen benutzen, z. B. ", h("code", '"start_coins"'), "."),
      ),
    );
  }

  root.innerHTML = "";
  root.append(pageHeader("Suche", "Durchsucht Code, Variablen, Secrets, Datenbanken und KV aller Projekte"), form, progress, results);
  if (input.value.trim()) run();
  else results.append(intro());
  setTimeout(() => input.focus(), 30);
}

/** Durchsucht eine D1-Datenbank: Tabellen-/Spaltennamen und Inhalte. */
async function searchDatabase(acc, db, terms) {
  const run = d1Query(acc, db.uuid);
  const hits = [];
  const [tablesRes] = await run("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name");
  const tables = (tablesRes?.results || []).map((r) => r.name);
  for (const table of tables.slice(0, 60)) {
    if (terms.some((t) => table.toLowerCase().includes(t))) hits.push({ kind: "schema", table });
    let columns = [];
    try {
      const [info] = await run(`PRAGMA table_info(${quoteIdent(table)})`);
      columns = info?.results || [];
    } catch {
      continue;
    }
    for (const c of columns) if (terms.some((t) => c.name.toLowerCase().includes(t))) hits.push({ kind: "schema", table, column: c.name });
    if (!columns.length) continue;

    const pk = columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    // Parameter-Limit beachten: bevorzugt Textspalten
    let searchCols = columns.map((c) => c.name);
    if (searchCols.length * terms.length > 90) {
      searchCols = columns.filter((c) => !c.type || /char|text|clob|json/i.test(c.type)).map((c) => c.name);
      searchCols = searchCols.slice(0, Math.max(1, Math.floor(90 / terms.length)));
    }
    const cond = searchCols.flatMap((c) => terms.map(() => `CAST(${quoteIdent(c)} AS TEXT) LIKE ?`)).join(" OR ");
    const params = searchCols.flatMap(() => terms.map((t) => `%${t}%`));
    const keySel = pk.length ? "" : `rowid AS "__rowid__", `;
    let rows = [];
    try {
      const [res] = await run(`SELECT ${keySel}* FROM ${quoteIdent(table)} WHERE ${cond} LIMIT 30`, params);
      rows = res?.results || [];
    } catch {
      if (!keySel) continue;
      try {
        const [res] = await run(`SELECT * FROM ${quoteIdent(table)} WHERE ${cond} LIMIT 30`, params);
        rows = res?.results || [];
      } catch {
        continue;
      }
    }
    for (const row of rows) {
      const keyCols = pk.length ? pk : "__rowid__" in row ? ["rowid"] : [];
      const keyVals = pk.length ? pk.map((c) => row[c]) : "__rowid__" in row ? [row.__rowid__] : [];
      for (const c of searchCols) {
        const v = row[c];
        if (v === null || v === undefined) continue;
        const str = typeof v === "string" ? v : JSON.stringify(v);
        if (terms.some((t) => str.toLowerCase().includes(t))) hits.push({ kind: "value", table, column: c, keyCols, keyVals, value: str });
      }
    }
  }
  return hits;
}
