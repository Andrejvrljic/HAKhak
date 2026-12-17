// Gemeinsame Suchfunktionen: Begriffe (mit Synonymen), Treffer in Text, Bereiche im Code.
import { h } from "./ui.js";

/** Schnellsuchen mit Synonymen (Deutsch + Englisch). */
export const PRESETS = [
  { id: "admin", label: "Admins", terms: ["admin", "moderator"] },
  { id: "spieler", label: "Spieler", terms: ["spieler", "player"] },
  { id: "geld", label: "Geld & Coins", terms: ["coins", "money", "geld", "gold", "münzen"] },
  { id: "ban", label: "Bans & Kicks", terms: ["ban", "kick", "sperre"] },
  { id: "einstellungen", label: "Einstellungen", terms: ["settings", "einstellungen", "config"] },
  { id: "level", label: "Level & XP", terms: ["level", "xp", "exp"] },
  { id: "passwort", label: "Codes & Passwörter", terms: ["password", "passwort", "admin_code", "secret"] },
];

const SYNONYMS = {};
for (const p of PRESETS) for (const t of p.terms) SYNONYMS[t] = p.terms;
Object.assign(SYNONYMS, {
  admins: SYNONYMS.admin,
  administrator: SYNONYMS.admin,
  spielern: SYNONYMS.spieler,
  players: SYNONYMS.spieler,
  münze: SYNONYMS.coins,
  muenzen: SYNONYMS.coins,
  bans: SYNONYMS.ban,
  gesperrt: SYNONYMS.ban,
  setting: SYNONYMS.settings,
  konfiguration: SYNONYMS.settings,
  passwörter: SYNONYMS.password,
});

/**
 * Wandelt die Eingabe in Suchbegriffe um. "admin" → ["admin", "moderator"] wenn Synonyme an.
 * Mehrere Wörter werden einzeln gesucht (ODER), "in Anführungszeichen" als Ganzes.
 */
export function expandTerms(query, withSynonyms = true) {
  const raw = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(query || "")))) raw.push((m[1] || m[2]).trim());
  const out = new Set();
  for (const r of raw) {
    if (!r) continue;
    const lower = r.toLowerCase();
    out.add(lower);
    if (withSynonyms && SYNONYMS[lower]) SYNONYMS[lower].forEach((t) => out.add(t));
  }
  // kürzere Begriffe, die in längeren enthalten sind, reichen aus
  const list = [...out].filter((t) => t.length >= 2);
  return list.filter((t) => !list.some((o) => o !== t && t.includes(o)));
}

/** Findet alle Zeilen mit Treffern. Liefert [{line, col, len, text}] (1-basiert). */
export function findInText(text, terms, { maxResults = 500 } = {}) {
  if (!terms.length || !text) return [];
  const results = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length && results.length < maxResults; i++) {
    const lower = lines[i].toLowerCase();
    let best = -1;
    let len = 0;
    for (const t of terms) {
      const idx = lower.indexOf(t);
      if (idx !== -1 && (best === -1 || idx < best)) {
        best = idx;
        len = t.length;
      }
    }
    if (best !== -1) results.push({ line: i + 1, col: best + 1, len, text: lines[i] });
  }
  return results;
}

/** Ausschnitt um den Treffer, mit hervorgehobenen Suchbegriffen. */
export function snippet(text, terms, { width = 140 } = {}) {
  const str = String(text ?? "");
  const lower = str.toLowerCase();
  let first = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (first === -1 || i < first)) first = i;
  }
  let start = 0;
  let end = str.length;
  if (str.length > width) {
    start = Math.max(0, (first === -1 ? 0 : first) - Math.floor(width / 3));
    end = Math.min(str.length, start + width);
  }
  let part = str.slice(start, end);
  const lead = start > 0 ? "…" : "";
  const tail = end < str.length ? "…" : "";
  // führende Leerzeichen im Code entfernen
  if (!lead) part = part.replace(/^\s+/, "");
  return h("span.snippet", lead, highlight(part, terms), tail);
}

export function highlight(text, terms) {
  const nodes = [];
  const lower = text.toLowerCase();
  let pos = 0;
  while (pos < text.length) {
    let next = -1;
    let len = 0;
    for (const t of terms) {
      const i = lower.indexOf(t, pos);
      if (i !== -1 && (next === -1 || i < next || (i === next && t.length > len))) {
        next = i;
        len = t.length;
      }
    }
    if (next === -1) {
      nodes.push(text.slice(pos));
      break;
    }
    if (next > pos) nodes.push(text.slice(pos, next));
    nodes.push(h("mark", text.slice(next, next + len)));
    pos = next + len;
  }
  return nodes;
}

/**
 * Findet "Bereiche" im Code: Module (aus gebündeltem Code), Klassen, große Konstanten,
 * Funktionen und API-Routen. Liefert [{line, label, kind}].
 */
const MODULE_MARKER = /^\/\/ ([\w@./-]+\.(?:m?js|cjs|ts|mts|jsx|tsx))\s*$/;

/** Fremd-Code: Pakete aus node_modules und Wrangler-Vorlagen. */
export function isLibraryPath(p = "") {
  return /(^|\/)node_modules\/|wrangler\/templates\/|(^|\/)\.wrangler\/|(^|\/)\.npm\//.test(p);
}

/**
 * Esbuild/Wrangler schreibt vor jedes gebündelte Modul eine Zeile wie "// src/admin.js".
 * Liefert [{line, label, lib}] in Zeilenreihenfolge.
 */
export function moduleIndex(text) {
  const out = [];
  if (!text) return out;
  let line = 1;
  let start = 0;
  while (start <= text.length) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    if (text.charCodeAt(start) === 47 && text.charCodeAt(start + 1) === 47) {
      const m = MODULE_MARKER.exec(text.slice(start, end));
      if (m) out.push({ line, label: m[1].replace(/^(\.\.\/)+/, ""), lib: isLibraryPath(m[1]) });
    }
    start = end + 1;
    line++;
  }
  return out;
}

/** Modul, in dem eine Zeile liegt (oder null vor dem ersten Marker). */
export function moduleAt(index, line) {
  let lo = 0;
  let hi = index.length - 1;
  let found = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (index[mid].line <= line) {
      found = index[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Teilt Treffer in eigenen Code und Bibliotheks-Code; hängt den Modulnamen an. */
export function splitLibraryHits(text, hits) {
  const index = moduleIndex(text);
  const own = [];
  const lib = [];
  for (const hit of hits) {
    const mod = index.length ? moduleAt(index, hit.line) : null;
    const tagged = mod ? { ...hit, module: mod.label } : hit;
    (mod && mod.lib ? lib : own).push(tagged);
  }
  return { own, lib };
}

/** Erkennt Bereiche (Module, Klassen, Funktionen, Konstanten, Routen); lib = liegt in node_modules. */
export function findSections(text) {
  if (!text) return [];
  const out = [];
  const lines = text.split("\n");
  let lib = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m;
    if ((m = MODULE_MARKER.exec(l))) {
      lib = isLibraryPath(m[1]);
      out.push({ line: i + 1, label: m[1].replace(/^(\.\.\/)+/, ""), kind: "Modul", lib });
    } else if ((m = /^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(l))) out.push({ line: i + 1, label: `class ${m[1]}`, kind: "Klasse", lib });
    else if ((m = /^(?:export\s+)?(?:var|let|const)\s+([A-Z][A-Z0-9_]{2,})\s*=/.exec(l))) out.push({ line: i + 1, label: m[1], kind: "Konstante", lib });
    else if ((m = /^(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(l))) out.push({ line: i + 1, label: `${m[1]}()`, kind: "Funktion", lib });
    else if ((m = /^\s{2}(?:async\s+)?([a-zA-Z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/.exec(l)) && !/^(if|for|while|switch|catch|function|return)$/.test(m[1])) out.push({ line: i + 1, label: `${m[1]}()`, kind: "Methode", lib });
    if ((m = /(?:pathname|path|url)\s*===?\s*["'`](\/[^"'`]*)["'`]/.exec(l))) out.push({ line: i + 1, label: m[1], kind: "Route", lib });
  }
  return out;
}

/** Dateien, die beim Suchen ignoriert werden (Source-Maps, Binärdateien). */
export function isSearchable(name, file) {
  if (file && file.binary) return false;
  return !/\.map$/i.test(name);
}
