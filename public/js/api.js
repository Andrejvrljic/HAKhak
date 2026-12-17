// Client für die Cloudflare-API über den eigenen Proxy (/api/cf/...).
import { store } from "./store.js";

export class ApiError extends Error {
  constructor(message, { status = 0, errors = [], path = "" } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.errors = errors;
    this.path = path;
  }
  get isPermission() {
    return this.status === 403 || this.errors.some((e) => [10000, 9109, 7003].includes(e.code));
  }
}

export const enc = encodeURIComponent;

function authHeaders(profile) {
  if (!profile) return {};
  if (profile.type === "global") return { "X-CF-Email": profile.email || "", "X-CF-Key": profile.key || "" };
  return { "X-CF-Token": profile.token || "" };
}

function buildUrl(path, query) {
  const clean = String(path).replace(/^\/+/, "");
  const url = new URL(`/api/cf/${clean}`, location.origin);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
  }
  return url.pathname + url.search;
}

function errorText(errors, fallback) {
  if (!errors || !errors.length) return fallback;
  return errors
    .map((e) => {
      let msg = e.message || String(e);
      if (e.error_chain && e.error_chain.length) msg += ` (${e.error_chain.map((c) => c.message).join("; ")})`;
      return e.code ? `${msg} [${e.code}]` : msg;
    })
    .join(" · ");
}

/**
 * Roher Aufruf – liefert die Response (für Downloads, Multipart, Rohwerte).
 * Optionen: method, query, json, form, body, headers, profile, signal
 */
export async function cfRaw(path, opts = {}) {
  const { method = "GET", query, json, form, body, headers = {}, profile, signal } = opts;
  const h = { ...authHeaders(profile || store.getActiveProfile()), ...headers };
  let payload = body;
  if (json !== undefined) {
    payload = JSON.stringify(json);
    h["Content-Type"] = "application/json";
  } else if (form) {
    payload = form; // Browser setzt multipart boundary selbst
  }
  let res;
  try {
    res = await fetch(buildUrl(path, query), { method, headers: h, body: payload, signal });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new ApiError(`Netzwerkfehler: ${err.message}`, { path });
  }
  return res;
}

async function parseEnvelope(res, path) {
  const type = res.headers.get("content-type") || "";
  if (!type.includes("json")) {
    const text = await res.text();
    if (!res.ok) throw new ApiError(text.slice(0, 300) || `HTTP ${res.status}`, { status: res.status, path });
    return { success: true, result: text };
  }
  const data = await res.json().catch(() => null);
  if (!data) throw new ApiError(`Ungültige Antwort (HTTP ${res.status})`, { status: res.status, path });
  if (!res.ok || data.success === false) {
    throw new ApiError(errorText(data.errors, `HTTP ${res.status}`), {
      status: res.status,
      errors: data.errors || [],
      path,
    });
  }
  return data;
}

/** Normaler JSON-Aufruf: liefert data.result. */
export async function cf(path, opts = {}) {
  const res = await cfRaw(path, opts);
  if (res.status === 204) return null;
  const data = await parseEnvelope(res, path);
  return data.result;
}

/** Wie cf(), aber liefert den ganzen Umschlag (result + result_info). */
export async function cfFull(path, opts = {}) {
  const res = await cfRaw(path, opts);
  return parseEnvelope(res, path);
}

/** Holt alle Seiten eines seitenweise abrufbaren Endpunkts. */
export async function cfAll(path, opts = {}) {
  const { query = {}, maxPages = 40, ...rest } = opts;
  const all = [];
  let page = 1;
  for (;;) {
    const data = await cfFull(path, { ...rest, query: { ...query, page } });
    const result = Array.isArray(data.result) ? data.result : data.result?.items || [];
    all.push(...result);
    const info = data.result_info;
    if (!info || !result.length) break;
    const perPage = info.per_page || result.length;
    const totalPages = info.total_pages || (info.total_count ? Math.ceil(info.total_count / perPage) : 0);
    if (!totalPages || page >= totalPages || page >= maxPages) break;
    page++;
  }
  return all;
}

/** Prüft ein Profil und lädt die Konten, auf die es Zugriff hat. */
/**
 * Bereinigt einen eingefügten Token: Zeilenumbrüche/Leerzeichen (z. B. aus Chat-Apps),
 * unsichtbare Zeichen, Anführungszeichen, "Bearer " oder einen ganzen curl-Befehl.
 */
export function cleanToken(raw = "") {
  let t = String(raw).replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "");
  const i = t.search(/Bearer\s/i);
  if (i !== -1) t = (/^[A-Za-z0-9_\-.]+/.exec(t.slice(i + 6).replace(/\s+/g, "")) || [""])[0];
  return t.replace(/\s+/g, "").replace(/^["'„“”‘’`]+|["'„“”‘’`]+$/g, "");
}

/** Typische Verwechslungen beim Einfügen erkennen (ohne den Token anzuzeigen). */
export function tokenHint(token = "") {
  const n = token.length;
  if (/^[0-9a-f]{37}$/i.test(token)) return "Das sieht aus wie ein Global API Key (37 Zeichen). Wähle dafür oben „Global API Key“ und gib zusätzlich die E-Mail-Adresse an.";
  if (/^[0-9a-f]{32}$/i.test(token)) return "Das sieht aus wie eine Token-ID oder Konto-ID (32 Zeichen), nicht wie der Token selbst. Der eigentliche Token wird bei Cloudflare nur einmal direkt nach dem Erstellen angezeigt – sonst bei Cloudflare „Token neu generieren“ (Roll) und den neuen Wert kopieren.";
  if (/[^A-Za-z0-9_\-.]/.test(token)) return `Im eingefügten Text sind Zeichen, die in keinem Token vorkommen (${n} Zeichen). Bitte direkt mit dem Kopieren-Knopf bei Cloudflare kopieren.`;
  if (n < 40) return `Der eingefügte Token ist mit ${n} Zeichen zu kurz – wahrscheinlich nicht vollständig kopiert.`;
  return `Cloudflare kennt diesen Token nicht (${n} Zeichen eingefügt). Mögliche Gründe: unvollständig kopiert, bei Cloudflare gelöscht/neu generiert, abgelaufen, oder er gehört zu einem anderen Cloudflare-Konto.`;
}

export async function verifyProfile(profile) {
  let accounts = [];
  let accountsError = null;
  try {
    accounts = await cfAll("accounts", { profile, query: { per_page: 50 } });
  } catch (err) {
    accountsError = err;
  }

  let token = null;
  let tokenError = null;
  if (profile.type !== "global") {
    try {
      token = await cf("user/tokens/verify", { profile });
    } catch (err) {
      tokenError = err;
      // Konto-eigene Tokens werden über das Konto geprüft
      for (const acc of accounts) {
        try {
          token = await cf(`accounts/${acc.id}/tokens/verify`, { profile });
          tokenError = null;
          break;
        } catch {
          /* nächstes Konto */
        }
      }
    }
  } else if (!accountsError) {
    try {
      const user = await cf("user", { profile });
      token = { status: "active", user };
    } catch (err) {
      tokenError = err;
    }
  }

  if (token && token.status && token.status !== "active") {
    throw new ApiError(`Token-Status: ${token.status}`);
  }
  if (!accounts.length && !token) {
    throw tokenError || accountsError || new ApiError("Token ungültig");
  }
  return { accounts, token };
}

export function describeError(err) {
  if (!err) return "Unbekannter Fehler";
  if (err instanceof ApiError && err.isPermission) {
    return `${err.message} – dem Token fehlt vermutlich die nötige Berechtigung.`;
  }
  return err.message || String(err);
}
