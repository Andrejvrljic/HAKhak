/**
 * Anmeldung für Edge Studio (Worker und lokaler Node-Server).
 *
 *  - Passwort (DASHBOARD_PASSWORD) und optional ein zweiter Faktor:
 *    6-stelliger Code aus einer Authenticator-App (DASHBOARD_TOTP_SECRET, Base32).
 *  - Nach erfolgreicher Anmeldung gibt es ein signiertes Sitzungs-Cookie
 *    (HttpOnly, Secure, SameSite=Lax) – JavaScript kann es nicht auslesen.
 *  - Die Signatur hängt von SESSION_SECRET, dem Passwort und dem 2FA-Schlüssel ab:
 *    Wird eins davon geändert, sind sofort alle Sitzungen ungültig („überall abmelden“).
 *  - Fehlversuche werden pro IP begrenzt (Rate-Limit-Binding LOGIN_LIMITER, falls
 *    vorhanden, plus Zähler im Speicher).
 */

const enc = new TextEncoder();
const SESSION_HOURS_SHORT = 12;
const MAX_ATTEMPTS = 8; // pro IP und 15 Minuten (Speicher-Zähler)
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

export function authConfig(env = {}) {
  return {
    password: env.DASHBOARD_PASSWORD || "",
    totp: normalizeBase32(env.DASHBOARD_TOTP_SECRET || ""),
    sessionSecret: env.SESSION_SECRET || "",
    days: Math.min(Math.max(Number(env.SESSION_DAYS) || 30, 1), 90),
  };
}

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------
function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s) {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

/** Zeitkonstanter Vergleich (über SHA-256, damit auch die Länge nicht verraten wird). */
export async function safeEqual(a, b) {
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

export function normalizeBase32(s) {
  return String(s).replace(/[\s=-]/g, "").toUpperCase();
}

export function base32Decode(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = normalizeBase32(s);
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error("Ungültiger Base32-Schlüssel");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** RFC 6238: 6 Ziffern, 30 Sekunden, HMAC-SHA1. */
export async function totpCode(secret, counter) {
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, buf));
  const o = sig[sig.length - 1] & 0x0f;
  const num = ((sig[o] & 0x7f) << 24) | (sig[o + 1] << 16) | (sig[o + 2] << 8) | sig[o + 3];
  return String(num % 1_000_000).padStart(6, "0");
}

// Bereits benutzte Codes (pro Isolate) – derselbe Code wird nicht zweimal angenommen.
const usedCounters = new Map();

/** Prüft einen Code; liefert das Zeitfenster (Zahl) oder null. Verbraucht ihn noch nicht. */
export async function matchTotp(secret, code, now = Date.now()) {
  const c = String(code || "").replace(/\s/g, "");
  if (!secret || !/^\d{6}$/.test(c)) return null;
  const t = Math.floor(now / 1000 / 30);
  let match = null;
  for (const d of [-1, 0, 1]) {
    if (await safeEqual(await totpCode(secret, t + d), c)) match = t + d;
  }
  if (match === null || usedCounters.has(`${secret.slice(0, 6)}:${match}`)) return null;
  return match;
}

/** Markiert einen Code als benutzt (erst nach erfolgreicher Anmeldung). */
export function consumeTotp(secret, counter, now = Date.now()) {
  usedCounters.set(`${secret.slice(0, 6)}:${counter}`, now);
  for (const [k, ts] of usedCounters) if (now - ts > 3 * 60 * 1000) usedCounters.delete(k);
}

export async function verifyTotp(secret, code, now = Date.now()) {
  const m = await matchTotp(secret, code, now);
  if (m === null) return false;
  consumeTotp(secret, m, now);
  return true;
}

// ---------------------------------------------------------------------------
// Sitzung
// ---------------------------------------------------------------------------
let keyCache = { id: null, key: null };

async function sessionKey(cfg) {
  const id = `edge-studio-session|${cfg.sessionSecret}|${cfg.password}|${cfg.totp}`;
  if (keyCache.id === id) return keyCache.key;
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(id));
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  keyCache = { id, key };
  return key;
}

function cookieName(secure) {
  return secure ? "__Host-es_session" : "es_session";
}

function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export async function readSession(request, cfg) {
  const secure = new URL(request.url).protocol === "https:";
  const value = readCookie(request, cookieName(secure));
  if (!value || value.length > 1000) return null;
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await sessionKey(cfg), fromB64url(sig), enc.encode(payload));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    if (typeof data.exp !== "number" || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

async function createSessionCookie(request, cfg, remember) {
  const secure = new URL(request.url).protocol === "https:";
  const now = Date.now();
  const ttl = remember ? cfg.days * 24 * 3600 * 1000 : SESSION_HOURS_SHORT * 3600 * 1000;
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const payload = b64url(enc.encode(JSON.stringify({ iat: now, exp: now + ttl, n: b64url(nonce), r: remember ? 1 : 0 })));
  const sig = b64url(new Uint8Array(await crypto.subtle.sign("HMAC", await sessionKey(cfg), enc.encode(payload))));
  const attrs = ["Path=/", "HttpOnly", "SameSite=Lax"];
  if (secure) attrs.push("Secure");
  if (remember) attrs.push(`Max-Age=${Math.floor(ttl / 1000)}`);
  return `${cookieName(secure)}=${payload}.${sig}; ${attrs.join("; ")}`;
}

function clearSessionCookie(request) {
  const secure = new URL(request.url).protocol === "https:";
  return `${cookieName(secure)}=; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}; Max-Age=0`;
}

// ---------------------------------------------------------------------------
// Begrenzung der Anmeldeversuche
// ---------------------------------------------------------------------------
const attempts = new Map();

function clientIp(request) {
  return request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip") || "lokal";
}

async function allowAttempt(env, ip) {
  if (env.LOGIN_LIMITER && typeof env.LOGIN_LIMITER.limit === "function") {
    try {
      const { success } = await env.LOGIN_LIMITER.limit({ key: `login:${ip}` });
      if (!success) return false;
    } catch {
      /* Binding nicht verfügbar – Speicher-Zähler reicht */
    }
  }
  const now = Date.now();
  if (attempts.size > 10000) attempts.clear();
  let a = attempts.get(ip);
  if (!a || a.reset < now) {
    a = { count: 0, reset: now + ATTEMPT_WINDOW_MS };
    attempts.set(ip, a);
  }
  a.count++;
  return a.count <= MAX_ATTEMPTS;
}

// ---------------------------------------------------------------------------
// Seiten & Antworten
// ---------------------------------------------------------------------------
export const LOGIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Nur relative Pfade derselben Seite als Rücksprung erlauben (kein Open Redirect). */
export function safeNext(next) {
  const n = String(next || "/");
  if (!n.startsWith("/") || n.startsWith("//") || n.startsWith("/\\") || /[\r\n]/.test(n) || n.startsWith("/login")) return "/";
  return n.slice(0, 500);
}

function loginPage({ error = "", totp = false, next = "/", status = 200 } = {}) {
  const html = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="same-origin">
<title>Anmelden · Edge Studio</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect width='24' height='24' rx='6' fill='%23ff8a3d'/%3E%3Cpath d='M13 4L6 14h5l-1 6 7-10h-5z' fill='white'/%3E%3C/svg%3E">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d12;color:#e7eaf0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:20px}
.card{width:100%;max-width:380px;background:#151922;border:1px solid #262c39;border-radius:14px;padding:28px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:20px;margin-bottom:6px}
.mark{width:34px;height:34px;border-radius:9px;background:#ff8a3d;display:grid;place-items:center}
p{color:#a3abbb;margin:0 0 20px}label{display:block;font-size:13px;color:#a3abbb;margin:14px 0 6px}
input[type=password],input[type=text]{width:100%;padding:11px 12px;border-radius:9px;border:1px solid #323a4a;background:#0f1218;color:#e7eaf0;font-size:16px}
input:focus{outline:2px solid #ff8a3d;outline-offset:1px}
.code{letter-spacing:.3em;font-variant-numeric:tabular-nums;text-align:center;font-size:20px!important}
.check{display:flex;gap:8px;align-items:center;margin-top:14px;font-size:13px;color:#a3abbb}
button{margin-top:20px;width:100%;padding:12px;border:0;border-radius:9px;background:#ff8a3d;color:#1a1206;font-weight:700;font-size:15px;cursor:pointer}
.err{background:rgba(255,93,108,.12);border:1px solid rgba(255,93,108,.35);color:#ffc2c8;padding:10px 12px;border-radius:9px;margin-bottom:6px;font-size:14px}
.foot{margin-top:18px;font-size:12px;color:#6f788a}
</style></head><body>
<form class="card" method="post" action="/login" autocomplete="on">
<div class="brand"><span class="mark"><svg width="18" height="18" viewBox="0 0 24 24"><path d="M13 4L6 14h5l-1 6 7-10h-5z" fill="#fff"/></svg></span>Edge Studio</div>
<p>Bitte anmelden.</p>
${error ? `<div class="err" role="alert">${escapeHtml(error)}</div>` : ""}
<input type="hidden" name="next" value="${escapeHtml(safeNext(next))}">
<input type="text" name="username" value="Edge Studio" autocomplete="username" hidden>
<label for="pw">Passwort</label>
<input id="pw" type="password" name="password" autocomplete="current-password" required autofocus>
${totp ? `<label for="code">Bestätigungscode (6 Ziffern aus deiner Passwörter-/Authenticator-App)</label>
<input id="code" class="code" type="text" name="code" inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7" autocomplete="one-time-code" required>` : ""}
<label class="check"><input type="checkbox" name="remember" value="1"> Auf diesem Gerät angemeldet bleiben (30 Tage)</label>
<button type="submit">Anmelden</button>
<div class="foot">Ohne Häkchen endet die Anmeldung nach ${SESSION_HOURS_SHORT} Stunden.</div>
</form></body></html>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": LOGIN_CSP },
  });
}

/** Schutz gegen Formular-Absenden von fremden Seiten (CSRF). */
function sameOrigin(request) {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

function jsonResponse(status, body, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });
}

function redirect(location, extra = {}) {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store", ...extra } });
}

/**
 * Prüft die Anmeldung. Gibt eine Response zurück, wenn die Anfrage hier endet
 * (Login-Seite, Weiterleitung, 401), sonst { session }.
 */
export async function authGate(request, env) {
  const cfg = authConfig(env);
  const url = new URL(request.url);
  const path = url.pathname;

  if (!cfg.password) {
    if (path === "/login") return redirect("/");
    if (path === "/api/session") return jsonResponse(200, { protected: false, totp: false, worker: env.WORKER_NAME || null });
    return { session: null, cfg };
  }

  if (path === "/login") {
    if (request.method === "GET" || request.method === "HEAD") {
      if (await readSession(request, cfg)) return redirect(safeNext(url.searchParams.get("next")));
      return loginPage({ totp: Boolean(cfg.totp), next: url.searchParams.get("next") });
    }
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (!sameOrigin(request)) return new Response("Verboten", { status: 403 });
    if (Number(request.headers.get("content-length") || 0) > 4096) return new Response("Zu groß", { status: 413 });

    let form;
    try {
      form = await request.formData();
    } catch {
      return loginPage({ error: "Ungültige Anfrage.", totp: Boolean(cfg.totp), status: 400 });
    }
    const next = form.get("next");
    if (!(await allowAttempt(env, clientIp(request)))) {
      return loginPage({ error: "Zu viele Versuche. Bitte warte 15 Minuten.", totp: Boolean(cfg.totp), next, status: 429 });
    }
    const passOk = await safeEqual(String(form.get("password") || ""), cfg.password);
    const counter = cfg.totp ? await matchTotp(cfg.totp, form.get("code")) : 0;
    if (!passOk || counter === null) {
      await new Promise((r) => setTimeout(r, 400));
      return loginPage({ error: cfg.totp ? "Passwort oder Code ist falsch." : "Das Passwort ist falsch.", totp: Boolean(cfg.totp), next, status: 401 });
    }
    if (cfg.totp) consumeTotp(cfg.totp, counter);
    attempts.delete(clientIp(request));
    return redirect(safeNext(next), { "set-cookie": await createSessionCookie(request, cfg, form.get("remember") === "1") });
  }

  if (path === "/api/logout") {
    if (request.method !== "POST" || !sameOrigin(request)) return new Response("Verboten", { status: 403 });
    return jsonResponse(200, { ok: true }, { "set-cookie": clearSessionCookie(request) });
  }

  const session = await readSession(request, cfg);
  if (!session) {
    if (path.startsWith("/api/")) {
      return jsonResponse(401, { success: false, errors: [{ code: 401, message: "Anmeldung abgelaufen – bitte neu anmelden." }], messages: [], result: null }, { "x-edge-studio-login": "required" });
    }
    if (request.method === "GET" || request.method === "HEAD") return redirect(`/login?next=${encodeURIComponent(path + url.search)}`);
    return new Response("Anmeldung erforderlich", { status: 401 });
  }

  if (path === "/api/session") {
    return jsonResponse(200, { protected: true, totp: Boolean(cfg.totp), expires: session.exp, remember: Boolean(session.r), worker: env.WORKER_NAME || null });
  }
  return { session, cfg };
}
