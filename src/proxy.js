/**
 * Gemeinsame Proxy-Logik für Worker (Cloudflare) und lokalen Node-Server.
 *
 * Der Browser darf die Cloudflare-API nicht direkt aufrufen (kein CORS).
 * Deshalb schickt die Oberfläche alle Aufrufe an /api/cf/<pfad>, und diese
 * Funktion leitet sie – und nur sie – an https://api.cloudflare.com/client/v4/<pfad> weiter.
 *
 * Das API-Token wird NICHT gespeichert: Es kommt bei jedem Aufruf im Header
 * "X-CF-Token" (bzw. "X-CF-Email" + "X-CF-Key" für den Global API Key) mit.
 */

export const DEFAULT_CF_API_BASE = "https://api.cloudflare.com/client/v4/";
export const API_PREFIX = "/api/cf/";

// Antwort-Header, die an den Browser durchgereicht werden.
const PASS_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "cf-entrypoint",
  "etag",
  "cf-ray",
  "retry-after",
  "ratelimit",
  "ratelimit-policy",
];

// Anfrage-Header, die an Cloudflare weitergegeben werden (außer der Authentifizierung).
const PASS_REQUEST_HEADERS = [
  "content-type",
  "accept",
  "cf-worker-body-part",
  "cf-worker-main-module-part",
];

const MAX_BODY_BYTES = 100 * 1024 * 1024; // 100 MB

function jsonError(status, message) {
  return new Response(
    JSON.stringify({ success: false, errors: [{ code: status, message }], messages: [], result: null }),
    { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } },
  );
}

/**
 * @param {Request} request  eingehende Anfrage (Pfad beginnt mit /api/cf/)
 * @param {{ apiBase?: string }} [options]
 * @returns {Promise<Response>}
 */
export async function proxyToCloudflare(request, options = {}) {
  const apiBase = new URL(options.apiBase || DEFAULT_CF_API_BASE);
  const url = new URL(request.url);

  if (!url.pathname.startsWith(API_PREFIX)) {
    return jsonError(404, "Unbekannter Pfad");
  }

  // Schutz gegen Cross-Site-Requests: Ein fremder Origin kann den eigenen
  // Header "X-CF-Token" nicht ohne CORS-Preflight setzen, und Preflights
  // beantworten wir nicht. Zusätzlich prüfen wir Sec-Fetch-Site, falls vorhanden.
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return jsonError(403, "Cross-Site-Anfragen sind nicht erlaubt");
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  // Ziel-URL bauen und sicherstellen, dass sie innerhalb der API-Basis bleibt.
  const rest = url.pathname.slice(API_PREFIX.length);
  let target;
  try {
    target = new URL(rest + url.search, apiBase);
  } catch {
    return jsonError(400, "Ungültiger API-Pfad");
  }
  if (target.origin !== apiBase.origin || !target.pathname.startsWith(apiBase.pathname)) {
    return jsonError(400, "API-Pfad außerhalb der Cloudflare-API");
  }

  // Authentifizierung
  const headers = new Headers();
  const token = request.headers.get("x-cf-token");
  const email = request.headers.get("x-cf-email");
  const key = request.headers.get("x-cf-key");
  if (token) {
    if (!/^[\x21-\x7e]+$/.test(token)) return jsonError(400, "Das API-Token enthält ungültige Zeichen");
    headers.set("authorization", `Bearer ${token}`);
  } else if (email && key) {
    headers.set("x-auth-email", email);
    headers.set("x-auth-key", key);
  } else {
    return jsonError(401, "Kein API-Token übergeben");
  }

  for (const name of PASS_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("user-agent", "edge-studio/1.0");

  const init = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") {
    const body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) return jsonError(413, "Anfrage zu groß");
    init.body = body;
  }

  let upstream;
  try {
    upstream = await fetch(target.toString(), init);
  } catch (err) {
    return jsonError(502, `Cloudflare-API nicht erreichbar: ${err && err.message ? err.message : err}`);
  }

  const out = new Headers({ "cache-control": "no-store" });
  for (const name of PASS_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  const noBody = upstream.status === 204 || upstream.status === 304 || request.method === "HEAD";
  return new Response(noBody ? null : upstream.body, { status: upstream.status, headers: out });
}

/** Zeitkonstanter Passwortvergleich für den optionalen Seitenschutz. */
export async function checkBasicAuth(request, expectedPassword, expectedUser) {
  const header = request.headers.get("authorization") || "";
  if (!header.toLowerCase().startsWith("basic ")) return false;
  let decoded = "";
  try {
    decoded = atob(header.slice(6).trim());
  } catch {
    return false;
  }
  const idx = decoded.indexOf(":");
  const user = idx >= 0 ? decoded.slice(0, idx) : "";
  const pass = idx >= 0 ? decoded.slice(idx + 1) : decoded;
  const userOk = expectedUser ? await safeEqual(user, expectedUser) : true;
  const passOk = await safeEqual(pass, expectedPassword);
  return userOk && passOk;
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(a))),
    crypto.subtle.digest("SHA-256", enc.encode(String(b))),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

export const SECURITY_HEADERS = {
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};
