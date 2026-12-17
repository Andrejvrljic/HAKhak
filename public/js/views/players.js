// Spieler & Admins: erkennt Spiele in den D1-Datenbanken und bietet passende Aktionen –
// Admins ernennen, Spieler sperren, Werte ändern, Befehle an das laufende Spiel schicken.
//
// Jedes erkannte Spiel bekommt einen "Adapter", der zu seiner Datenstruktur passt:
//   konten   – Tabellen accounts + bans, Admin-Liste in der Worker-Variable ADMIN_NAMES
//   eclipse  – Dokument-Speicher (docs) mit game_settings/main und game_commands
//   rollen   – Tabelle players mit banned_until und Tabelle admin_roles
//   liste    – nur eine Spieler-Tabelle ohne Admin-System (anzeigen + Link zur Tabelle)
import { cf, cfAll, enc } from "../api.js";
import { h, btn, icon, toast, formModal, confirmDialog, modal, table, badge, pageHeader, spinner, errorState, emptyState, fmtDate, fmtRelative, debounce } from "../ui.js";
import { d1Query, quoteIdent as q, editCellModal } from "./d1.js";
import { setWorkerVariable, loadWorkerCode } from "./worker-detail.js";
import { app } from "../main.js";

const ACTOR = "Edge Studio";
const CACHE_KEY = "spieler-spiele";
const LIST_LIMIT = 200;
const PERMANENT = 9e15; // so speichert neon-coast eine dauerhafte Sperre
const SCHEMA_SQL =
  "SELECT m.name AS t, p.name AS c FROM sqlite_master m JOIN pragma_table_info(m.name) p " +
  "WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '\\_cf\\_%' ESCAPE '\\'";

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------
const splitNames = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);
const lower = (s) => String(s ?? "").trim().toLowerCase();
const rowsOf = (res) => res?.[0]?.results || [];
/** Inhalt ersetzen; leere Teile (null/false) werden übersprungen statt als Text eingefügt. */
const fill = (el, ...nodes) => el.replaceChildren(...nodes.filter((n) => n !== null && n !== undefined && n !== false));
/** LIKE-Muster mit maskierten Platzhaltern (zusammen mit ESCAPE '\'). */
const likeTerm = (s) => `%${String(s || "").trim().replace(/[\\%_]/g, (m) => "\\" + m)}%`;
const fmtNum = (v) => (v === null || v === undefined || v === "" || isNaN(Number(v)) ? null : Number(v).toLocaleString("de-DE"));
/** Zeitstempel in ms (Sekunden werden erkannt). */
const toMs = (v) => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" || /^\d+$/.test(String(v))) {
    const n = Number(v);
    return n < 1e11 ? n * 1000 : n;
  }
  const t = Date.parse(v);
  return isNaN(t) ? null : t;
};
const cmdId = () => "es-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(size, queue.length) }, async () => {
      while (queue.length) await fn(queue.shift());
    }),
  );
}

function schemaOf(rows) {
  const tables = new Map();
  for (const r of rows) {
    if (!tables.has(r.t)) tables.set(r.t, new Set());
    tables.get(r.t).add(r.c);
  }
  return tables;
}
const has = (tables, t, ...cols) => tables.has(t) && cols.every((c) => tables.get(t).has(c));

function parseJson(s) {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Erkennung
// ---------------------------------------------------------------------------
async function detectGames(acc) {
  const [scripts, dbs, projects] = await Promise.all([
    cf(`accounts/${acc}/workers/scripts`).then((r) => r || []).catch(() => []),
    cfAll(`accounts/${acc}/d1/database`, { query: { per_page: 100 } }),
    cfAll(`accounts/${acc}/pages/projects`, { maxPages: 10 }).catch(() => []),
  ]);
  const owners = new Map(); // DB-UUID -> [{kind, name, bindings}]
  const addOwner = (id, o) => {
    if (!id) return;
    if (!owners.has(id)) owners.set(id, []);
    owners.get(id).push(o);
  };
  await pool(scripts, 6, async (s) => {
    let bindings = [];
    try {
      bindings = (await cf(`accounts/${acc}/workers/scripts/${enc(s.id)}/settings`))?.bindings || [];
    } catch {
      /* ohne Leserecht: Worker wird nur nicht zugeordnet */
    }
    for (const b of bindings) if (b.type === "d1") addOwner(b.id || b.database_id, { kind: "worker", name: s.id, bindings });
  });
  for (const p of projects) {
    const d1s = p.deployment_configs?.production?.d1_databases || {};
    for (const v of Object.values(d1s)) addOwner(v?.id, { kind: "pages", name: p.name, bindings: [] });
  }

  const games = [];
  await pool(dbs, 4, async (db) => {
    const query = d1Query(acc, db.uuid);
    let tables;
    try {
      tables = schemaOf(rowsOf(await query(SCHEMA_SQL)));
    } catch {
      return;
    }
    const ctx = { acc, db, query, tables, owners: owners.get(db.uuid) || [] };
    for (const A of ADAPTERS) {
      if (!A.match(tables)) continue;
      try {
        const g = await A.create(ctx);
        if (g) {
          games.push(g);
          break;
        }
      } catch {
        /* nächster Adapter */
      }
    }
  });
  const rank = { konten: 0, eclipse: 0, rollen: 0, liste: 1 };
  games.sort((a, b) => rank[a.kind] - rank[b.kind] || a.title.localeCompare(b.title, "de"));
  return games;
}

/** Gemeinsame Grunddaten eines Spiels. */
function baseGame(ctx, kind, kindLabel, preferred = []) {
  const ownerNames = [...new Set(ctx.owners.map((o) => o.name))];
  const main = preferred[0]?.name || ownerNames[0] || ctx.db.name;
  return {
    key: ctx.db.uuid,
    kind,
    kindLabel,
    title: main,
    dbName: ctx.db.name,
    alsoUsedBy: ownerNames.filter((n) => n !== main),
    acc: ctx.acc,
    query: ctx.query,
    tables: ctx.tables,
    stats: {},
    notes: [],
    canAdmin: false,
    canBan: false,
    async rows(sql, params = []) {
      return rowsOf(await ctx.query(sql, params));
    },
    playerActions: () => [],
    extraSections: () => [],
  };
}

// ---------------------------------------------------------------------------
// Adapter 1: Konten + Sperren, Admins in der Worker-Variable ADMIN_NAMES
// ---------------------------------------------------------------------------
const kontenAdapter = {
  match: (t) => has(t, "accounts", "id", "login") && has(t, "bans", "account_id"),
  async create(ctx) {
    const { tables: t, acc } = ctx;
    const workers = ctx.owners.filter((o) => o.kind === "worker");
    const findVar = (o) => o.bindings.find((b) => b.name === "ADMIN_NAMES" && b.type === "plain_text");
    const withVar = workers.filter(findVar);
    const adminWorkers = withVar.length ? withVar : workers.filter((o) => o.bindings.some((b) => b.name === "ADMIN_CODE"));
    const g = baseGame(ctx, "konten", "Konten · Admin-Liste im Worker", adminWorkers);
    g.adminWorkers = adminWorkers;
    g.canAdmin = adminWorkers.length > 0;
    g.canBan = true;
    g.adminText = withVar.length ? findVar(withVar[0]).text || "" : null;
    g.adminFromCode = false;
    if (g.adminText === null && adminWorkers.length) {
      // Variable fehlt: dann gilt der im Code eingebaute Standard – den übernehmen wir,
      // damit beim ersten Speichern niemand seine Rechte verliert.
      try {
        const code = await loadWorkerCode(acc, adminWorkers[0].name);
        for (const f of code.files) {
          const m = f.text && /ADMIN_NAMES\s*\|\|\s*(["'`])([^"'`\n]{0,500})\1/.exec(f.text);
          if (m) {
            g.adminText = m[2];
            g.adminFromCode = true;
            break;
          }
        }
      } catch {
        /* Standard unbekannt */
      }
    }
    g.hasCode = adminWorkers.some((o) => o.bindings.some((b) => b.name === "ADMIN_CODE"));

    const A = t.get("accounts");
    const nameCol = A.has("name") ? "a.name" : "a.login";
    const timeCol = ["updated", "last_offline", "created"].find((c) => A.has(c));
    const valueCols = [];
    for (const c of ["level", "xp", "trophies", "coins", "gems"]) if (A.has(c)) valueCols.push([c, `a.${q(c)}`]);
    if (A.has("profile")) {
      for (const k of ["coins", "gems", "xp", "jokers"]) {
        if (!valueCols.some(([c]) => c === k)) valueCols.push([k, `json_extract(a.profile, '$.${k}')`]);
      }
    }
    const LABELS = { level: "Level", xp: "XP", trophies: "Pokale", coins: "Münzen", gems: "Edelsteine", jokers: "Joker" };
    const select =
      `SELECT a.id, a.login, ${nameCol} AS name` +
      (timeCol ? `, a.${q(timeCol)} AS seen` : "") +
      valueCols.map(([c, expr]) => `, ${expr} AS ${q("v_" + c)}`).join("") +
      `, CASE WHEN b.account_id IS NULL THEN 0 ELSE 1 END AS banned FROM accounts a LEFT JOIN bans b ON b.account_id = a.id`;

    const toPlayer = (r) => ({
      id: r.id,
      login: r.login,
      name: r.name || r.login || r.id,
      lastSeen: toMs(r.seen),
      banned: Boolean(r.banned),
      info: valueCols.map(([c]) => [LABELS[c] || c, fmtNum(r["v_" + c])]).filter(([, v]) => v !== null),
    });

    g.admins = () => splitNames(g.adminText).map((name) => ({ name }));
    g.isAdmin = (p) => Boolean(p.login) && splitNames(g.adminText).some((n) => lower(n) === lower(p.login));
    g.adminHint = "Admin wird man über den Login-Namen.";

    g.loadStats = async () => {
      const [r] = await g.rows("SELECT (SELECT COUNT(*) FROM accounts) AS players, (SELECT COUNT(*) FROM bans) AS banned");
      g.stats = { players: r?.players ?? 0, banned: r?.banned ?? 0, admins: g.admins().length };
    };
    g.list = async (term = "", limit = LIST_LIMIT) => {
      const where = term ? ` WHERE a.login LIKE ? ESCAPE '\\' OR ${nameCol} LIKE ? ESCAPE '\\'` : "";
      const order = timeCol ? ` ORDER BY a.${q(timeCol)} DESC` : "";
      const params = term ? [likeTerm(term), likeTerm(term), limit] : [limit];
      return (await g.rows(`${select}${where}${order} LIMIT ?`, params)).map(toPlayer);
    };
    g.findExact = async (name) => {
      const rows = await g.rows(`${select} WHERE lower(a.login) = lower(?) LIMIT 1`, [name.trim()]);
      return rows.length ? toPlayer(rows[0]) : null;
    };

    const log = async (action, detail) => {
      if (!has(t, "admin_log", "admin", "action", "detail", "at")) return;
      try {
        await g.query("INSERT INTO admin_log (admin, action, detail, at) VALUES (?, ?, ?, ?)", [ACTOR, action, String(detail).slice(0, 300), Date.now()]);
      } catch {
        /* Protokoll ist optional */
      }
    };

    g.saveAdmins = async (list) => {
      const value = list.join(", ");
      for (const w of g.adminWorkers) {
        await setWorkerVariable(acc, w.name, "ADMIN_NAMES", value);
        const b = w.bindings.find((x) => x.name === "ADMIN_NAMES");
        if (b) b.text = value;
        else w.bindings.push({ type: "plain_text", name: "ADMIN_NAMES", text: value });
      }
      g.adminText = value;
      g.adminFromCode = false;
      app.invalidate(CACHE_KEY);
    };
    g.addAdmin = async (raw) => {
      const name = raw.trim();
      if (!name) throw new Error("Bitte einen Namen eingeben.");
      if (/[,]/.test(name)) throw new Error("Bitte nur einen Namen ohne Komma eingeben.");
      const list = splitNames(g.adminText);
      if (list.some((n) => lower(n) === lower(name))) throw new Error(`„${name}“ ist schon Admin.`);
      const player = await g.findExact(name);
      if (!player) {
        const ok = await confirmDialog({
          title: "Kein Konto gefunden",
          message: `Es gibt (noch) kein Konto mit dem Login „${name}“. Trotzdem als Admin eintragen? Sobald sich jemand mit diesem Login registriert, ist er Admin.`,
          confirmLabel: "Trotzdem eintragen",
        });
        if (!ok) return false;
      } else if (player.banned) {
        throw new Error(`„${name}“ ist gesperrt. Entsperre das Konto zuerst.`);
      }
      await g.saveAdmins([...list, player?.login || name]);
      await log("Admin ernannt", player?.login || name);
      return true;
    };
    g.removeAdmin = async (name) => {
      const list = splitNames(g.adminText).filter((n) => lower(n) !== lower(name));
      if (!list.length) {
        const ok = await confirmDialog({
          title: "Letzten Admin entfernen?",
          message: "Ist die Liste leer, gilt wieder der im Spiel-Code eingebaute Standard-Admin.",
          confirmLabel: "Entfernen",
          danger: true,
        });
        if (!ok) return false;
      }
      await g.saveAdmins(list);
      await log("Admin entfernt", name);
      return true;
    };

    g.ban = async (p) => {
      if (g.isAdmin(p)) throw new Error("Admins kann das Spiel nicht sperren – nimm zuerst die Admin-Rechte weg.");
      const ok = await confirmDialog({
        title: `${p.name} sperren?`,
        message: "Das Konto kann sich danach nicht mehr anmelden und wird abgemeldet. Du kannst die Sperre jederzeit aufheben.",
        confirmLabel: "Sperren",
        danger: true,
      });
      if (!ok) return false;
      const cols = t.get("bans").has("created") ? "(account_id, created) VALUES (?, ?)" : "(account_id) VALUES (?)";
      await g.query(`INSERT OR IGNORE INTO bans ${cols}`, t.get("bans").has("created") ? [p.id, Date.now()] : [p.id]);
      if (has(t, "sessions", "account_id")) await g.query("DELETE FROM sessions WHERE account_id = ?", [p.id]);
      await log("Sperre", p.login || p.name);
      return true;
    };
    g.unban = async (p) => {
      await g.query("DELETE FROM bans WHERE account_id = ?", [p.id]);
      await log("Sperre aufgehoben", p.login || p.name);
      return true;
    };

    if (A.has("profile")) {
      g.playerActions = (p, refresh) => [
        btn("Werte", { small: true, icon: "edit", title: "Münzen, XP usw. ändern", onClick: () => editProfile(g, p, A, refresh) }),
      ];
    }

    g.extraSections = (refresh) => {
      const out = [adminCodeCard(g, refresh)];
      if (has(t, "settings", "key", "value")) out.push(settingsCard(g));
      if (has(t, "admin_log", "admin", "action", "detail", "at")) out.push(adminLogCard(g));
      return out.filter(Boolean);
    };
    g.notes.push("Änderungen an Werten wirken sicher, wenn der Spieler gerade nicht spielt – sonst kann das Spiel sie mit seinem Stand überschreiben.");
    if (g.adminFromCode) g.notes.push("Die Admin-Liste kommt gerade aus dem Spiel-Code. Beim ersten Ändern wird sie als Variable ADMIN_NAMES gespeichert.");
    await g.loadStats();
    return g;
  },
};

/** Dialog: Zahlen im Profil-JSON ändern (oder das ganze Profil als JSON). */
async function editProfile(g, p, accountCols, onSaved) {
  const [row] = await g.rows("SELECT profile FROM accounts WHERE id = ?", [p.id]);
  const raw = row?.profile ?? "";
  const profile = parseJson(raw);
  const keys = profile ? Object.keys(profile).filter((k) => /^[A-Za-z_]\w{0,40}$/.test(k) && typeof profile[k] === "number") : [];
  const openJson = async () => {
    document.querySelector(".overlay .modal-x")?.click();
    if (await editCellModal({ query: g.query, table: "accounts", column: "profile", keyCols: ["id"], keyVals: [p.id], value: raw, title: `${p.name} · Profil` })) onSaved();
  };
  if (!keys.length) return openJson();
  const intro = h(
    "div.stack",
    h("p.muted", "Nur geänderte Felder werden gespeichert. Am sichersten, wenn der Spieler gerade nicht spielt."),
    h("div", btn("Ganzes Profil als JSON bearbeiten", { small: true, kind: "ghost", icon: "file", onClick: openJson })),
  );
  const res = await formModal({
    title: `Werte von ${p.name}`,
    intro,
    fields: keys.map((k) => ({ name: k, label: k, type: "number", value: String(profile[k]) })),
    onSubmit: async (v) => {
      const changed = keys.filter((k) => v[k] !== "" && Number(v[k]) !== profile[k]);
      for (const k of changed) if (!Number.isFinite(Number(v[k]))) throw new Error(`„${k}“ ist keine Zahl.`);
      if (!changed.length) return true;
      const sets = [];
      const params = [];
      const pathArgs = [];
      for (const k of changed) {
        const n = Number(v[k]);
        pathArgs.push(`'$.${k}', ${Number.isInteger(n) ? "CAST(? AS INTEGER)" : "?"}`);
        params.push(n);
      }
      sets.push(`profile = json_set(profile, ${pathArgs.join(", ")})`);
      // Spalten, die den Profilwert spiegeln (z. B. xp für die Rangliste), mitziehen
      for (const k of changed) {
        if (accountCols.has(k) && !["id", "login", "name", "profile"].includes(k)) {
          sets.push(`${q(k)} = ?`);
          params.push(Number(v[k]));
        }
      }
      await g.query(`UPDATE accounts SET ${sets.join(", ")} WHERE id = ?`, [...params, p.id]);
      return true;
    },
  });
  if (res) {
    toast("Gespeichert", "success");
    onSaved();
  }
}

function adminCodeCard(g, refresh) {
  if (!g.adminWorkers?.length) return null;
  return h(
    "div.card",
    h("h3", "Admin-Code"),
    h(
      "p.muted",
      g.hasCode
        ? "Ist gesetzt. Admins brauchen im Spiel ihren Login und diesen Code, um die Admin-Funktionen zu öffnen."
        : "Fehlt – ohne Admin-Code sind die Admin-Funktionen im Spiel ausgeschaltet.",
    ),
    h(
      "div.row-actions.left",
      badge(g.hasCode ? "gesetzt" : "fehlt", g.hasCode ? "green" : "yellow"),
      btn(g.hasCode ? "Admin-Code ändern" : "Admin-Code setzen", {
        small: true,
        icon: "key",
        onClick: async () => {
          const res = await formModal({
            title: "Admin-Code",
            intro: `Wird als geheime Variable ADMIN_CODE in ${g.adminWorkers.map((w) => w.name).join(", ")} gespeichert und ist sofort aktiv. Der alte Code gilt dann nicht mehr.`,
            fields: [{ name: "code", label: "Neuer Admin-Code", type: "password", required: true, help: "Mindestens 6 Zeichen. Er wird nirgends angezeigt – merk ihn dir." }],
            onSubmit: async ({ code }) => {
              if (code.trim().length < 6) throw new Error("Bitte mindestens 6 Zeichen.");
              for (const w of g.adminWorkers) {
                await cf(`accounts/${g.acc}/workers/scripts/${enc(w.name)}/secrets`, { method: "PUT", json: { name: "ADMIN_CODE", text: code.trim(), type: "secret_text" } });
                if (!w.bindings.some((b) => b.name === "ADMIN_CODE")) w.bindings.push({ type: "secret_text", name: "ADMIN_CODE" });
              }
              g.hasCode = true;
              return true;
            },
          });
          if (res) {
            toast("Admin-Code gespeichert", "success");
            refresh();
          }
        },
      }),
    ),
  );
}

function settingsCard(g) {
  const body = h("div", spinner());
  const card = h("div.card", h("h3", "Nachricht & Wartung"), body);
  const load = async () => {
    const rows = await g.rows("SELECT key, value FROM settings WHERE key IN ('motd', 'maintenance')");
    const get = (k) => rows.find((r) => r.key === k)?.value ?? null;
    const motd = get("motd") || "";
    const mt = parseJson(get("maintenance") || "");
    const on = Boolean(mt?.on);
    const setSetting = async (key, value) => {
      if (value === null) await g.query("DELETE FROM settings WHERE key = ?", [key]);
      else await g.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);
    };
    body.replaceChildren(
      h(
        "div.setting-line",
        h("div", h("div.strong", "Nachricht des Tages"), h("div.muted.small", motd || "– keine –")),
        btn("Ändern", {
          small: true,
          icon: "edit",
          onClick: async () => {
            const r = await formModal({
              title: "Nachricht des Tages",
              fields: [{ name: "text", label: "Text (leer = keine Nachricht)", type: "textarea", rows: 3, value: motd }],
              onSubmit: async ({ text }) => {
                await setSetting("motd", text.trim() ? text.trim().slice(0, 300) : null);
                return true;
              },
            });
            if (r) {
              toast("Gespeichert", "success");
              load();
            }
          },
        }),
      ),
      h(
        "div.setting-line",
        h("div", h("div.strong", "Wartungsmodus"), h("div.muted.small", on ? `An: ${mt.text || "Wartungsarbeiten"}` : "Aus – alle können spielen.")),
        btn(on ? "Ausschalten" : "Einschalten", {
          small: true,
          kind: on ? "" : "danger",
          icon: "settings",
          onClick: async () => {
            if (on) {
              await setSetting("maintenance", null);
              toast("Wartungsmodus aus", "success");
              return load();
            }
            const r = await formModal({
              title: "Wartungsmodus einschalten",
              intro: "Nur Admins können dann noch spielen.",
              fields: [{ name: "text", label: "Hinweis für Spieler", value: "Wartungsarbeiten – gleich geht es weiter!" }],
              danger: true,
              submitLabel: "Einschalten",
              onSubmit: async ({ text }) => {
                await setSetting("maintenance", JSON.stringify({ on: true, text: text.trim().slice(0, 160) }));
                return true;
              },
            });
            if (r) {
              toast("Wartungsmodus an", "success");
              load();
            }
          },
        }),
      ),
    );
  };
  load().catch((err) => body.replaceChildren(errorState(err)));
  return card;
}

function adminLogCard(g) {
  const body = h("div", spinner());
  g.rows("SELECT admin, action, detail, at FROM admin_log ORDER BY at DESC LIMIT 15")
    .then((rows) =>
      body.replaceChildren(
        table(
          [
            { label: "Wann", render: (r) => fmtDate(toMs(r.at)) },
            { label: "Wer", key: "admin" },
            { label: "Was", key: "action" },
            { label: "Details", render: (r) => h("span.small", String(r.detail ?? "").slice(0, 120)) },
          ],
          rows,
          { empty: "Noch keine Admin-Aktionen" },
        ),
      ),
    )
    .catch((err) => body.replaceChildren(errorState(err)));
  return h("div.card", h("h3", "Admin-Protokoll"), body);
}

// ---------------------------------------------------------------------------
// Adapter 2: Dokument-Speicher (docs) mit game_settings / game_players / game_commands
// ---------------------------------------------------------------------------
const eclipseAdapter = {
  match: (t) => has(t, "docs", "coll", "id", "data", "deleted", "updated"),
  async create(ctx) {
    const g = baseGame(ctx, "eclipse", "Spiel-Einstellungen · Befehle");
    const [st] = await g.rows("SELECT data FROM docs WHERE coll = 'game_settings' AND id = 'main' AND deleted = 0");
    const settings = parseJson(st?.data);
    if (!settings || !("admins" in settings)) return null;
    g.adminText = String(settings.admins || "");
    g.hasCode = Boolean(settings.admin_code);
    g.canAdmin = true;
    g.canBan = false;
    g.adminHint = "Admin wird man über den Spielernamen. Zum Anmelden braucht man zusätzlich den Admin-Code.";

    // Zeitstempel wie im Spiel: immer größer als alle bisherigen
    const STAMP = "(SELECT MAX(COALESCE(MAX(updated), 0) + 1, ?) FROM docs)";
    const putDoc = (coll, id, data) =>
      g.query(
        `INSERT INTO docs (coll, id, data, deleted, updated) VALUES (?, ?, ?, 0, ${STAMP}) ON CONFLICT (coll, id) DO UPDATE SET data = excluded.data, deleted = 0, updated = excluded.updated`,
        [coll, id, JSON.stringify(data), Date.now()],
      );
    const activity = (title, detail) =>
      putDoc("activity", "a-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), {
        actor: ACTOR,
        actor_id: "",
        action: "geändert",
        target_type: "Spiel",
        target_title: title,
        detail: String(detail).slice(0, 400),
        timestamp: new Date().toISOString(),
      }).catch(() => {});

    /** Einstellungen ändern; version + 1 sorgt dafür, dass das laufende Spiel sie neu lädt. */
    g.saveSettings = async (changes) => {
      const [row] = await g.rows("SELECT data FROM docs WHERE coll = 'game_settings' AND id = 'main' AND deleted = 0");
      const cur = parseJson(row?.data);
      if (!cur) throw new Error("Die Spiel-Einstellungen wurden nicht gefunden.");
      const next = { ...cur, ...changes, version: (Number(cur.version) || 0) + 1 };
      delete next.id;
      await g.query(`UPDATE docs SET data = ?, updated = ${STAMP} WHERE coll = 'game_settings' AND id = 'main'`, [JSON.stringify(next), Date.now()]);
      g.adminText = String(next.admins || "");
      g.hasCode = Boolean(next.admin_code);
    };
    g.command = async (op, pid, extra = {}) => {
      await putDoc("game_commands", cmdId(), { op, ...(pid ? { pid } : {}), ...extra, created_at: new Date().toISOString() });
    };

    const J = (k) => `json_extract(data, '$.${k}')`;
    const select = `SELECT id, ${J("name")} AS name, ${J("level")} AS level, ${J("xp")} AS xp, ${J("coins")} AS coins, ${J("hp")} AS hp, ${J("hunger")} AS hunger, ${J("online")} AS online, ${J("last_seen")} AS last_seen FROM docs WHERE coll = 'game_players' AND deleted = 0`;
    const toPlayer = (r) => ({
      id: r.id,
      name: r.name || r.id,
      login: r.name,
      // "online" nur glauben, wenn sich der Spieler kürzlich gemeldet hat (sonst veraltet)
      online: (r.online === 1 || r.online === true || r.online === "true") && (!toMs(r.last_seen) || Date.now() - toMs(r.last_seen) < 15 * 60_000),
      lastSeen: toMs(r.last_seen),
      raw: r,
      info: [
        ["Level", fmtNum(r.level)],
        ["Münzen", fmtNum(r.coins)],
      ].filter(([, v]) => v !== null),
    });
    g.admins = () => splitNames(g.adminText).map((name) => ({ name }));
    g.isAdmin = (p) => splitNames(g.adminText).some((n) => lower(n) === lower(p.name));
    g.loadStats = async () => {
      const [r] = await g.rows("SELECT COUNT(*) AS n FROM docs WHERE coll = 'game_players' AND deleted = 0");
      g.stats = { players: r?.n ?? 0, admins: g.admins().length };
    };
    g.list = async (term = "", limit = LIST_LIMIT) => {
      const where = term ? ` AND ${J("name")} LIKE ? ESCAPE '\\'` : "";
      const params = term ? [likeTerm(term), limit] : [limit];
      return (await g.rows(`${select}${where} ORDER BY ${J("last_seen")} DESC LIMIT ?`, params)).map(toPlayer);
    };
    g.addAdmin = async (raw) => {
      const name = raw.trim();
      if (!name) throw new Error("Bitte einen Namen eingeben.");
      if (name.includes(",")) throw new Error("Bitte nur einen Namen ohne Komma eingeben.");
      if (name.length > 20) throw new Error("Spielernamen haben höchstens 20 Zeichen.");
      const list = splitNames(g.adminText);
      if (list.some((n) => lower(n) === lower(name))) throw new Error(`„${name}“ ist schon Admin.`);
      await g.saveSettings({ admins: [...list, name].join(", ") });
      activity("Admins", `${name} ist jetzt Admin`);
      return true;
    };
    g.removeAdmin = async (name) => {
      await g.saveSettings({ admins: splitNames(g.adminText).filter((n) => lower(n) !== lower(name)).join(", ") });
      activity("Admins", `${name} ist kein Admin mehr`);
      return true;
    };

    g.playerActions = (p, refresh) => [btn("Aktionen", { small: true, icon: "bolt", onClick: () => eclipsePlayerMenu(g, p, refresh) })];
    g.extraSections = (refresh) => [eclipseAllCard(g), eclipsePendingCard(g), eclipseCodeCard(g, refresh)];
    g.notes.push("Befehle führt der Spielserver aus, sobald jemand spielt (nach wenigen Sekunden). Wer offline ist, bekommt Änderungen beim nächsten Betreten.");
    await g.loadStats();
    return g;
  },
};

function eclipsePlayerMenu(g, p, refresh) {
  const send = async (op, extra, msg) => {
    await g.command(op, p.id, extra);
    toast(msg || "Befehl gesendet", "success");
    m.close(true);
    refresh();
  };
  const actions = [
    [
      "Werte ändern",
      "edit",
      "Level, XP, Münzen, Leben, Hunger",
      async () => {
        m.close(true);
        const r = p.raw;
        const res = await formModal({
          title: `Werte von ${p.name}`,
          intro: "Leere Felder bleiben unverändert.",
          fields: [
            { name: "level", label: "Level", type: "number", value: r.level ?? "" },
            { name: "xp", label: "XP", type: "number", value: r.xp ?? "" },
            { name: "coins", label: "Münzen", type: "number", value: r.coins ?? "" },
            { name: "hp", label: "Leben", type: "number", value: r.hp ?? "" },
            { name: "hunger", label: "Hunger (0–100)", type: "number", value: r.hunger ?? "" },
          ],
          onSubmit: async (v) => {
            const f = {};
            for (const k of ["level", "xp", "coins", "hp", "hunger"]) {
              if (String(v[k]).trim() === "" || Number(v[k]) === Number(r[k])) continue;
              if (!Number.isFinite(Number(v[k]))) throw new Error(`„${k}“ ist keine Zahl.`);
              f[k] = Number(v[k]);
            }
            if (!Object.keys(f).length) return true;
            await g.command("set", p.id, f);
            return true;
          },
        });
        if (res) {
          toast("Befehl gesendet", "success");
          refresh();
        }
      },
    ],
    [
      "Gegenstand geben",
      "plus",
      "Kommt direkt ins Inventar",
      async () => {
        m.close(true);
        const items = await g.rows(`SELECT id, json_extract(data, '$.name') AS name FROM docs WHERE coll = 'game_items' AND deleted = 0 ORDER BY name`);
        if (!items.length) throw new Error("Keine Gegenstände gefunden.");
        const res = await formModal({
          title: `${p.name} etwas geben`,
          fields: [
            { name: "item", label: "Gegenstand", type: "select", options: items.map((i) => ({ value: i.id, label: i.name || i.id })) },
            { name: "n", label: "Anzahl", type: "number", value: "1" },
          ],
          submitLabel: "Geben",
          onSubmit: async ({ item, n }) => {
            const num = Math.floor(Number(n));
            if (!(num >= 1 && num <= 10000)) throw new Error("Anzahl zwischen 1 und 10000.");
            await g.command("give", p.id, { item, n: num });
            return true;
          },
        });
        if (res) toast("Befehl gesendet", "success");
      },
    ],
    ["Heilen", "check", "Volle Leben, kein Hunger", () => send("heal", {}, "Wird geheilt")],
    ["Zum Startplatz", "home", "Teleportiert zum Start", () => send("teleport", {}, "Wird teleportiert")],
    [
      "Rauswerfen",
      "logout",
      "Wirft aus dem laufenden Spiel (kann wieder beitreten)",
      async () => {
        if (!(await confirmDialog({ title: `${p.name} rauswerfen?`, message: "Der Spieler fliegt aus dem laufenden Spiel, kann aber wieder beitreten.", confirmLabel: "Rauswerfen", danger: true }))) return;
        await send("kick", {}, "Wird rausgeworfen");
      },
    ],
    [
      "Fortschritt zurücksetzen",
      "undo",
      "Level, Inventar usw. auf Anfang",
      async () => {
        if (!(await confirmDialog({ title: "Fortschritt zurücksetzen?", message: `Alles von ${p.name} (Level, Münzen, Inventar, Quests) wird auf den Anfang gesetzt. Das lässt sich nicht rückgängig machen.`, confirmLabel: "Zurücksetzen", danger: true, typeToConfirm: p.name }))) return;
        await send("reset", {}, "Wird zurückgesetzt");
      },
    ],
  ];
  const m = modal({
    title: p.name,
    body: h(
      "div.action-list",
      actions.map(([label, ic, help, fn]) => h("button.action-item", { type: "button", onClick: () => Promise.resolve(fn()).catch((err) => toast(err.message, "error")) }, icon(ic, 18), h("span", h("strong", label), h("small.muted", help)))),
    ),
    actions: [{ label: "Schließen", value: null }],
  });
}

function eclipseAllCard(g) {
  const run = (op, extra, msg) => async () => {
    await g.command(op, null, extra);
    toast(msg, "success");
  };
  return h(
    "div.card",
    h("h3", "Befehle an alle"),
    h(
      "div.row-actions.left",
      btn("Ansage schicken", {
        small: true,
        icon: "bolt",
        onClick: async () => {
          const r = await formModal({
            title: "Ansage an alle Spieler",
            fields: [{ name: "text", label: "Text", required: true, placeholder: "z. B. Gleich startet ein Event!" }],
            submitLabel: "Senden",
            onSubmit: async ({ text }) => {
              await g.command("msg", null, { text: text.trim().slice(0, 200) });
              return true;
            },
          });
          if (r) toast("Ansage gesendet", "success");
        },
      }),
      btn("Kreaturen neu verteilen", { small: true, icon: "refresh", onClick: run("respawn_creatures", {}, "Kreaturen werden neu verteilt") }),
      btn("Fahrzeuge zurücksetzen", { small: true, icon: "undo", onClick: run("reset_vehicles", {}, "Fahrzeuge werden zurückgesetzt") }),
      btn("Event beenden", { small: true, icon: "stop", onClick: run("event_stop", {}, "Event wird beendet") }),
    ),
  );
}

function eclipsePendingCard(g) {
  const body = h("div", spinner());
  const load = async () => {
    const rows = await g.rows(
      `SELECT c.id, json_extract(c.data, '$.op') AS op, json_extract(c.data, '$.created_at') AS created_at, json_extract(p.data, '$.name') AS name
       FROM docs c LEFT JOIN docs p ON p.coll = 'game_players' AND p.id = json_extract(c.data, '$.pid')
       WHERE c.coll = 'game_commands' AND c.deleted = 0 ORDER BY created_at LIMIT 50`,
    );
    const OPS = { set: "Werte ändern", give: "Geben", heal: "Heilen", teleport: "Zum Start", kick: "Rauswerfen", reset: "Zurücksetzen", msg: "Ansage", respawn_creatures: "Kreaturen neu", reset_vehicles: "Fahrzeuge zurück", event_stop: "Event beenden", event_start: "Event starten" };
    fill(
      body,
      rows.length ? h("p.muted.small", "Diese Befehle warten darauf, dass der Spielserver läuft (also jemand spielt).") : null,
      table(
        [
          { label: "Befehl", render: (r) => OPS[r.op] || r.op },
          { label: "Spieler", render: (r) => r.name || "alle" },
          { label: "Seit", render: (r) => fmtRelative(r.created_at) },
          {
            label: "",
            class: "right",
            render: (r) =>
              btn("", {
                small: true,
                kind: "ghost",
                icon: "trash",
                title: "Verwerfen",
                onClick: async () => {
                  await g.query(`UPDATE docs SET data = NULL, deleted = 1, updated = (SELECT MAX(COALESCE(MAX(updated), 0) + 1, ?) FROM docs) WHERE coll = 'game_commands' AND id = ? AND deleted = 0`, [Date.now(), r.id]);
                  toast("Verworfen", "success");
                  load();
                },
              }),
          },
        ],
        rows,
        { empty: "Keine wartenden Befehle – alles ausgeführt." },
      ),
    );
  };
  load().catch((err) => body.replaceChildren(errorState(err)));
  return h("div.card", h("div.card-head", h("h3", "Wartende Befehle"), btn("", { small: true, kind: "ghost", icon: "refresh", title: "Neu laden", onClick: () => load() })), body);
}

function eclipseCodeCard(g, refresh) {
  return h(
    "div.card",
    h("h3", "Admin-Code"),
    h("p.muted", g.hasCode ? "Ist gesetzt. Admins melden sich im Spiel mit ihrem Namen und diesem Code an." : "Fehlt – ohne Code kann sich kein Admin anmelden."),
    h(
      "div.row-actions.left",
      badge(g.hasCode ? "gesetzt" : "fehlt", g.hasCode ? "green" : "yellow"),
      btn(g.hasCode ? "Admin-Code ändern" : "Admin-Code setzen", {
        small: true,
        icon: "key",
        onClick: async () => {
          const r = await formModal({
            title: "Admin-Code",
            intro: "Der neue Code gilt sofort; der alte nicht mehr. Er wird nirgends angezeigt – merk ihn dir.",
            fields: [{ name: "code", label: "Neuer Admin-Code", type: "password", required: true, help: "Mindestens 6 Zeichen." }],
            onSubmit: async ({ code }) => {
              if (code.trim().length < 6) throw new Error("Bitte mindestens 6 Zeichen.");
              await g.saveSettings({ admin_code: code.trim() });
              return true;
            },
          });
          if (r) {
            toast("Admin-Code gespeichert", "success");
            refresh();
          }
        },
      }),
    ),
  );
}

// ---------------------------------------------------------------------------
// Adapter 3: players mit banned_until + admin_roles (z. B. neon-coast)
// ---------------------------------------------------------------------------
const rollenAdapter = {
  match: (t) => has(t, "players", "id") && (has(t, "players", "banned_until") || has(t, "admin_roles", "player_id", "active")),
  async create(ctx) {
    const { tables: t } = ctx;
    const g = baseGame(ctx, "rollen", "Admin-Rollen · Sperren");
    const P = t.get("players");
    g.canAdmin = has(t, "admin_roles", "player_id", "username", "active");
    g.canBan = P.has("banned_until");
    g.adminHint = "Admin-Rechte gelten ab dem nächsten Betreten des Spiels.";
    const loginCol = P.has("username") ? "username" : P.has("name") ? "name" : "id";
    const nameExpr = P.has("username") && P.has("name") ? "COALESCE(name, username)" : loginCol;
    const timeCol = ["updated_at", "last_seen", "created_at"].find((c) => P.has(c));
    const banCols = g.canBan ? `, banned_until${P.has("ban_reason") ? ", ban_reason" : ""}${P.has("banned_by") ? ", banned_by" : ""}` : "";
    const select = `SELECT id, ${nameExpr} AS name, ${q(loginCol)} AS login${timeCol ? `, ${q(timeCol)} AS seen` : ""}${banCols} FROM players`;
    let pins = [];
    let roles = [];
    const loadAdmins = async () => {
      pins = has(t, "admin_pins", "username") ? await g.rows(`SELECT username${t.get("admin_pins").has("player_id") ? ", player_id" : ""} FROM admin_pins`) : [];
      roles = g.canAdmin ? await g.rows("SELECT player_id, username FROM admin_roles WHERE active = 1") : [];
    };
    await loadAdmins();
    const toPlayer = (r) => {
      const until = Number(r.banned_until) || 0;
      return {
        id: r.id,
        name: r.name || r.id,
        login: r.login,
        lastSeen: toMs(r.seen),
        banned: until > Date.now(),
        banInfo: until > Date.now() ? [until >= PERMANENT ? "dauerhaft" : `bis ${fmtDate(until)}`, r.ban_reason ? `Grund: ${r.ban_reason}` : ""].filter(Boolean).join(" · ") : "",
        info: [],
      };
    };
    const isPinned = (p) => pins.some((x) => (x.player_id && x.player_id === p.id) || lower(x.username) === lower(p.login));
    g.isAdmin = (p) => roles.some((r) => r.player_id === p.id) || isPinned(p);
    g.isFixedAdmin = isPinned;
    g.admins = () => [...pins.map((x) => ({ name: x.username, fixed: true })), ...roles.map((r) => ({ name: r.username, id: r.player_id }))];
    g.loadStats = async () => {
      await loadAdmins();
      const [r] = await g.rows(`SELECT COUNT(*) AS players${g.canBan ? ", SUM(CASE WHEN banned_until > ? THEN 1 ELSE 0 END) AS banned" : ""} FROM players`, g.canBan ? [Date.now()] : []);
      g.stats = { players: r?.players ?? 0, banned: r?.banned ?? 0, admins: g.admins().length };
    };
    g.list = async (term = "", limit = LIST_LIMIT) => {
      const cond = P.has("username") && P.has("name") ? "(username LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')" : `${q(loginCol)} LIKE ? ESCAPE '\\'`;
      const n = cond.split("?").length - 1;
      const where = term ? ` WHERE ${cond}` : "";
      const params = term ? [...Array(n).fill(likeTerm(term)), limit] : [limit];
      return (await g.rows(`${select}${where}${timeCol ? ` ORDER BY ${q(timeCol)} DESC` : ""} LIMIT ?`, params)).map(toPlayer);
    };
    const findExact = async (name) => {
      const cond = P.has("username") && P.has("name") ? "lower(username) = lower(?) OR lower(name) = lower(?)" : `lower(${q(loginCol)}) = lower(?)`;
      const n = cond.split("?").length - 1;
      return (await g.rows(`${select} WHERE ${cond} LIMIT 5`, Array(n).fill(name.trim()))).map(toPlayer);
    };
    const event = async (type, data) => {
      if (!has(t, "events", "type", "data", "created_at")) return;
      try {
        await g.query("INSERT INTO events (player_id, type, data, created_at) VALUES (NULL, ?, ?, ?)", [type, JSON.stringify(data), Date.now()]);
      } catch {
        /* optional */
      }
    };
    const grant = async (p, on) => {
      if (on) {
        await g.query(
          "INSERT INTO admin_roles (player_id, username, active, granted_by, updated_at) VALUES (?, ?, 1, ?, ?) ON CONFLICT(player_id) DO UPDATE SET username = excluded.username, active = 1, granted_by = excluded.granted_by, updated_at = excluded.updated_at",
          [p.id, p.login || p.name, ACTOR, Date.now()],
        );
      } else {
        await g.query("UPDATE admin_roles SET active = 0, granted_by = ?, updated_at = ? WHERE player_id = ?", [ACTOR, Date.now(), p.id]);
      }
      await loadAdmins();
    };
    g.addAdmin = async (raw) => {
      const found = await findExact(raw);
      if (!found.length) throw new Error(`Kein Spieler „${raw.trim()}“ gefunden. Admin kann nur werden, wer schon einmal gespielt hat.`);
      if (found.length > 1) throw new Error(`Mehrere Spieler heißen „${raw.trim()}“. Mach ihn bitte unten in der Spielerliste zum Admin.`);
      const p = found[0];
      if (g.isAdmin(p)) throw new Error(`„${p.name}“ ist schon Admin.`);
      if (p.banned) throw new Error(`„${p.name}“ ist gesperrt. Hebe die Sperre zuerst auf.`);
      await grant(p, true);
      return true;
    };
    g.setAdmin = (p, on) => grant(p, on);
    g.removeAdmin = async (name, entry) => {
      if (!entry?.id) throw new Error("Fest eingebaute Admins lassen sich hier nicht entfernen.");
      await grant({ id: entry.id }, false);
      return true;
    };
    g.ban = async (p) => {
      if (g.isAdmin(p)) throw new Error("Admins kann man nicht sperren – nimm zuerst die Admin-Rechte weg.");
      const res = await formModal({
        title: `${p.name} sperren`,
        fields: [
          {
            name: "minutes",
            label: "Dauer",
            type: "select",
            value: "1440",
            options: [
              { value: "60", label: "1 Stunde" },
              { value: "1440", label: "1 Tag" },
              { value: "10080", label: "7 Tage" },
              { value: "43200", label: "30 Tage" },
              { value: "0", label: "Dauerhaft" },
            ],
          },
          { name: "reason", label: "Grund (sieht der Spieler)", placeholder: "z. B. Beleidigungen im Chat" },
        ],
        submitLabel: "Sperren",
        danger: true,
        onSubmit: async ({ minutes, reason }) => {
          const min = Number(minutes) || 0;
          const until = min ? Date.now() + min * 60_000 : PERMANENT;
          const sets = ["banned_until = ?"];
          const params = [until];
          if (P.has("ban_reason")) sets.push("ban_reason = ?"), params.push(reason.trim().slice(0, 200) || null);
          if (P.has("banned_by")) sets.push("banned_by = ?"), params.push(ACTOR);
          await g.query(`UPDATE players SET ${sets.join(", ")} WHERE id = ?`, [...params, p.id]);
          await event("admin_ban", { who: p.login || p.name, minutes: min, reason: reason.trim().slice(0, 200) });
          return true;
        },
      });
      return Boolean(res);
    };
    g.unban = async (p) => {
      const sets = ["banned_until = 0"];
      if (P.has("ban_reason")) sets.push("ban_reason = NULL");
      if (P.has("banned_by")) sets.push("banned_by = NULL");
      await g.query(`UPDATE players SET ${sets.join(", ")} WHERE id = ?`, [p.id]);
      await event("admin_unban", { who: p.login || p.name });
      return true;
    };
    g.notes.push("Eine Sperre wirkt ab dem nächsten Betreten. Wer gerade spielt, wird nicht sofort rausgeworfen.");
    if (pins.length) g.notes.push("Mit „fest“ markierte Admins sind im Spiel-Code eingebaut und lassen sich hier nicht entfernen.");
    await g.loadStats();
    return g;
  },
};

// ---------------------------------------------------------------------------
// Adapter 4: nur eine Spieler-Tabelle ohne Admin-System
// ---------------------------------------------------------------------------
const PLAYER_TABLES = ["players", "accounts", "users", "spieler", "benutzer", "nutzer"];
const NAME_COLS = ["username", "login", "name", "nickname", "spielername"];
const VALUE_COLS = { level: "Level", xp: "XP", coins: "Münzen", money: "Geld", geld: "Geld", kills: "Kills", score: "Punkte", punkte: "Punkte" };

const listeAdapter = {
  match: (t) => PLAYER_TABLES.some((n) => t.has(n) && NAME_COLS.some((c) => t.get(n).has(c))),
  async create(ctx) {
    const { tables: t } = ctx;
    const tbl = PLAYER_TABLES.find((n) => t.has(n) && NAME_COLS.some((c) => t.get(n).has(c)));
    const cols = t.get(tbl);
    const nameCol = NAME_COLS.find((c) => cols.has(c));
    const values = Object.keys(VALUE_COLS).filter((c) => cols.has(c)).slice(0, 3);
    const g = baseGame(ctx, "liste", "Nur Spielerliste");
    g.table = tbl;
    g.adminHint = "";
    g.notes.push(`In diesem Spiel wurde kein Admin- oder Sperrsystem gefunden. Werte kannst du direkt in der Tabelle „${tbl}“ ändern.`);
    g.admins = () => [];
    g.isAdmin = () => false;
    const select = `SELECT rowid AS _rid, ${q(nameCol)} AS name${values.map((c) => `, ${q(c)} AS ${q("v_" + c)}`).join("")} FROM ${q(tbl)}`;
    const toPlayer = (r) => ({ id: r._rid, name: r.name ?? `#${r._rid}`, info: values.map((c) => [VALUE_COLS[c], fmtNum(r["v_" + c])]).filter(([, v]) => v !== null) });
    g.loadStats = async () => {
      const [r] = await g.rows(`SELECT COUNT(*) AS n FROM ${q(tbl)}`);
      g.stats = { players: r?.n ?? 0 };
    };
    g.list = async (term = "", limit = LIST_LIMIT) => {
      const where = term ? ` WHERE ${q(nameCol)} LIKE ? ESCAPE '\\'` : "";
      const params = term ? [likeTerm(term), limit] : [limit];
      return (await g.rows(`${select}${where} ORDER BY rowid DESC LIMIT ?`, params)).map(toPlayer);
    };
    g.tableLink = `#/d1/${enc(ctx.db.uuid)}?${new URLSearchParams({ tabelle: tbl })}`;
    await g.loadStats();
    return g;
  },
};

const ADAPTERS = [kontenAdapter, eclipseAdapter, rollenAdapter, listeAdapter];

// ---------------------------------------------------------------------------
// Seite
// ---------------------------------------------------------------------------
export async function renderPlayers(root, _params, query = new URLSearchParams()) {
  app.setTitle("Spieler & Admins");
  root.replaceChildren();
  const acc = app.requireAccount();
  const reload = () => {
    app.invalidate(CACHE_KEY);
    app.navigate(location.hash);
  };
  const body = h("div", spinner("Suche Spiele in deinen Datenbanken …"));
  root.append(
    pageHeader("Spieler & Admins", "Admins ernennen, Spieler sperren und Werte ändern – direkt in deinen Spielen.", [btn("Neu laden", { icon: "refresh", onClick: reload })]),
    body,
  );
  let games;
  try {
    games = await app.cached(CACHE_KEY, () => detectGames(acc), 5 * 60_000);
  } catch (err) {
    body.replaceChildren(errorState(err, reload));
    return;
  }
  const key = query.get("g");
  const game = key && games.find((x) => x.key === key);
  if (game) return renderGame(body, game, query.get("q") || "");
  renderGameList(body, games);
}

function renderGameList(body, games) {
  if (!games.length) {
    body.replaceChildren(emptyState("Keine Spiele gefunden", "In deinen D1-Datenbanken wurde keine Spieler-Tabelle erkannt."));
    return;
  }
  const results = h("div");
  const input = h("input.input", { type: "search", placeholder: "Spieler in allen Spielen suchen …", autocomplete: "off", spellcheck: "false", "aria-label": "Spieler suchen" });
  let token = 0;
  const search = debounce(async () => {
    const term = input.value.trim();
    const my = ++token;
    if (term.length < 2) return results.replaceChildren();
    results.replaceChildren(spinner("Suche …"));
    const found = [];
    await Promise.all(
      games.map(async (g) => {
        try {
          for (const p of await g.list(term, 8)) found.push({ g, p });
        } catch {
          /* Spiel überspringen */
        }
      }),
    );
    if (my !== token) return;
    found.sort((a, b) => Number(lower(b.p.name) === lower(term)) - Number(lower(a.p.name) === lower(term)) || String(a.p.name).localeCompare(String(b.p.name), "de"));
    results.replaceChildren(
      table(
        [
          { label: "Spieler", render: (r) => h("strong", r.p.name) },
          { label: "Spiel", render: (r) => r.g.title },
          { label: "Status", render: (r) => statusBadges(r.g, r.p) },
        ],
        found,
        { empty: `Kein Spieler „${term}“ gefunden.`, onRowClick: (r) => app.navigate(`#/spieler?${new URLSearchParams({ g: r.g.key, q: r.p.name })}`) },
      ),
    );
  }, 300);
  input.addEventListener("input", search);

  const grid = h("div.game-grid");
  for (const g of games) {
    const statsEl = h("div.game-stats", statLine(g));
    grid.append(
      h(
        "a.game-card",
        { href: `#/spieler?${new URLSearchParams({ g: g.key })}` },
        h("div.game-card-head", h("strong", g.title), badge(g.kind === "liste" ? "nur ansehen" : g.kindLabel.split(" · ")[0], g.kind === "liste" ? "" : "blue")),
        h("div.muted.small", "Datenbank: ", g.dbName, g.alsoUsedBy.length ? ` · auch: ${g.alsoUsedBy.join(", ")}` : ""),
        statsEl,
      ),
    );
    // Zahlen frisch nachladen (aus dem Zwischenspeicher könnten sie alt sein)
    g.loadStats()
      .then(() => statsEl.replaceChildren(...statLine(g)))
      .catch(() => {});
  }
  body.replaceChildren(
    h("div.card.player-search", h("div.search.search-lg-wrap", icon("search", 16), input), results),
    h("h2.section-title", "Deine Spiele"),
    grid,
    h(
      "div.card",
      h("h3", "So funktioniert's"),
      h(
        "ul.help-list",
        h("li", "Klick auf ein Spiel, um Admins zu ernennen oder zu entfernen und Spieler zu sperren."),
        h("li", "Admin-Rechte gelten sofort bzw. beim nächsten Betreten des Spiels. Admins brauchen meist zusätzlich den Admin-Code des Spiels."),
        h("li", "Alles wird direkt in der Datenbank bzw. den Worker-Einstellungen gespeichert – ohne neuen Code."),
      ),
    ),
  );
}

function statLine(g) {
  const s = g.stats || {};
  const parts = [h("span", icon("db", 13), ` ${fmtNum(s.players) ?? "–"} Spieler`)];
  if (g.canAdmin) parts.push(h("span", icon("shield", 13), ` ${s.admins ?? 0} Admins`));
  if (g.canBan) parts.push(h("span", icon("lock", 13), ` ${s.banned ?? 0} gesperrt`));
  return parts;
}

function statusBadges(g, p) {
  return [
    g.isAdmin(p) ? badge(g.isFixedAdmin?.(p) ? "Admin (fest)" : "Admin", "blue") : null,
    p.banned ? badge("Gesperrt", "red") : null,
    p.online ? badge("online", "green") : null,
  ].filter(Boolean);
}

function renderGame(body, g, initialTerm = "") {
  app.setTitle(`${g.title} · Spieler`);
  let term = initialTerm;
  const refresh = () => renderGame(body, g, term);

  const head = h(
    "div.card",
    h("div.card-head", h("div", h("h2.game-title", g.title), h("div.muted.small", "Datenbank: ", g.dbName, g.alsoUsedBy.length ? ` · auch genutzt von ${g.alsoUsedBy.join(", ")}` : "")), badge(g.kindLabel, g.kind === "liste" ? "" : "blue")),
    g.notes.length ? h("ul.help-list", g.notes.map((n) => h("li", n))) : null,
    g.tableLink ? h("div", h("a.btn.btn-sm", { href: g.tableLink }, icon("table", 14), h("span", "Tabelle öffnen"))) : null,
  );

  // --- Admins ---
  let adminCard = null;
  if (g.canAdmin) {
    const chips = h("div.chips");
    for (const a of g.admins()) {
      chips.append(
        h(
          "span.admin-chip",
          icon("shield", 13),
          h("span", a.name),
          a.fixed
            ? h("small.muted", "fest")
            : h(
                "button.chip-x",
                {
                  type: "button",
                  title: `${a.name} entfernen`,
                  "aria-label": `${a.name} als Admin entfernen`,
                  onClick: async (e) => {
                    const b = e.currentTarget;
                    if (!(await confirmDialog({ title: "Admin entfernen?", message: `${a.name} verliert die Admin-Rechte.`, confirmLabel: "Entfernen", danger: true }))) return;
                    b.disabled = true;
                    try {
                      if (await g.removeAdmin(a.name, a)) {
                        toast(`${a.name} ist kein Admin mehr`, "success");
                        refresh();
                      }
                    } catch (err) {
                      toast(err.message, "error");
                    } finally {
                      b.disabled = false;
                    }
                  },
                },
                "×",
              ),
        ),
      );
    }
    if (!g.admins().length) chips.append(h("span.muted", "Noch keine Admins."));
    const listId = "admin-namen-" + Math.random().toString(36).slice(2, 7);
    const datalist = h("datalist", { id: listId });
    const addInput = h("input.input", { placeholder: "Name des Spielers", autocomplete: "off", spellcheck: "false", list: listId, "aria-label": "Name des neuen Admins" });
    const add = async () => {
      const name = addInput.value.trim();
      if (await g.addAdmin(name)) {
        toast(`${name} ist jetzt Admin`, "success");
        refresh();
      }
    };
    const addBtn = btn("Zum Admin machen", { kind: "primary", icon: "plus", onClick: add });
    addInput.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), addBtn.click()));
    adminCard = h("div.card", h("h3", "Admins"), g.adminHint ? h("p.muted.small", g.adminHint) : null, chips, h("div.admin-add", addInput, addBtn, datalist));
    g.list("", 300)
      .then((ps) => datalist.replaceChildren(...[...new Set(ps.map((p) => p.login || p.name).filter(Boolean))].map((n) => h("option", { value: n }))))
      .catch(() => {});
  }

  // --- Spieler ---
  const listBody = h("div", spinner());
  const search = h("input.input", { type: "search", value: term, placeholder: "Spieler suchen …", autocomplete: "off", spellcheck: "false", "aria-label": "Spieler in diesem Spiel suchen" });
  let token = 0;
  const loadList = async () => {
    const my = ++token;
    listBody.replaceChildren(spinner());
    try {
      const players = await g.list(term);
      if (my !== token) return;
      fill(
        listBody,
        players.length >= LIST_LIMIT ? h("p.muted.small", `Die neuesten ${LIST_LIMIT} Spieler – nutze die Suche, um andere zu finden.`) : null,
        table(
          [
            { label: "Spieler", render: (p) => h("div", h("strong", p.name), p.login && p.login !== p.name ? h("div.muted.small", p.login) : null) },
            players.some((p) => p.info?.length) ? { label: "Werte", render: (p) => (p.info?.length ? h("span.small", p.info.map(([k, v]) => `${k} ${v}`).join(" · ")) : "–") } : null,
            { label: "Status", render: (p) => h("div", statusBadges(g, p), p.banInfo ? h("div.muted.small", p.banInfo) : null) },
            { label: "Zuletzt", render: (p) => (p.lastSeen ? h("span.small.muted", fmtRelative(p.lastSeen)) : "–") },
            { label: "", class: "right", render: (p) => h("div.row-actions", playerButtons(g, p, () => loadList().then(() => g.loadStats()), refresh)) },
          ].filter(Boolean),
          players,
          { empty: term ? `Kein Spieler „${term}“ gefunden.` : "Noch keine Spieler." },
        ),
      );
    } catch (err) {
      if (my === token) listBody.replaceChildren(errorState(err, loadList));
    }
  };
  search.addEventListener(
    "input",
    debounce(() => {
      term = search.value.trim();
      history.replaceState(null, "", `#/spieler?${new URLSearchParams(term ? { g: g.key, q: term } : { g: g.key })}`);
      loadList();
    }, 300),
  );
  const playerCard = h("div.card", h("div.card-head", h("h3", "Spieler"), h("div.search", icon("search", 14), search)), listBody);

  fill(body, h("a.back-link", { href: "#/spieler" }, "← Alle Spiele"), head, adminCard, playerCard, ...g.extraSections(refresh));
  loadList();
}

function playerButtons(g, p, reloadList, refreshAll) {
  const out = [];
  const admin = g.isAdmin(p);
  if (g.canAdmin && !(admin && g.isFixedAdmin?.(p))) {
    const canBeAdmin = g.kind !== "konten" || p.login;
    out.push(
      btn(admin ? "Admin entfernen" : "Admin machen", {
        small: true,
        icon: "shield",
        kind: admin ? "" : "ghost",
        disabled: !canBeAdmin,
        title: canBeAdmin ? undefined : "Gastkonto ohne Login",
        onClick: async () => {
          if (admin) {
            if (!(await confirmDialog({ title: "Admin entfernen?", message: `${p.name} verliert die Admin-Rechte.`, confirmLabel: "Entfernen", danger: true }))) return;
            const ok = g.setAdmin ? (await g.setAdmin(p, false), true) : await g.removeAdmin(p.login || p.name, { id: p.id, name: p.login || p.name });
            if (ok) toast(`${p.name} ist kein Admin mehr`, "success");
          } else {
            if (p.banned) throw new Error(`${p.name} ist gesperrt. Hebe die Sperre zuerst auf.`);
            if (g.setAdmin) await g.setAdmin(p, true);
            else if (!(await g.addAdmin(p.login || p.name))) return;
            toast(`${p.name} ist jetzt Admin`, "success");
          }
          refreshAll();
        },
      }),
    );
  }
  if (g.canBan) {
    out.push(
      p.banned
        ? btn("Entsperren", {
            small: true,
            icon: "check",
            onClick: async () => {
              if (await g.unban(p)) {
                toast(`${p.name} ist entsperrt`, "success");
                reloadList();
              }
            },
          })
        : btn("Sperren", {
            small: true,
            kind: "danger",
            icon: "lock",
            disabled: admin,
            title: admin ? "Admins kann man nicht sperren" : undefined,
            onClick: async () => {
              if (await g.ban(p)) {
                toast(`${p.name} ist gesperrt`, "success");
                reloadList();
              }
            },
          }),
    );
  }
  out.push(...g.playerActions(p, reloadList));
  return out;
}
