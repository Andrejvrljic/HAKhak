/**
 * Gemeinsame Anfrage-Logik für alle Varianten (Worker mit Assets, Inline-Worker, Node-Server):
 *  - Anmeldung (Passwort, optional 2FA-Code, Sitzungs-Cookie) – siehe auth.js
 *  - /api/health und die Weiterleitung /api/cf/* an die Cloudflare-API
 *  - alles andere liefert serveStatic(request, env) aus
 *  - strenge Sicherheits-Header (CSP, kein Einbetten, kein Sniffing …)
 */
import { API_PREFIX, APP_CSP, SECURITY_HEADERS, proxyToCloudflare } from "./proxy.js";
import { authGate } from "./auth.js";

function withHeaders(res, extra) {
  const response = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
  for (const [k, v] of Object.entries(extra)) if (!response.headers.has(k)) response.headers.set(k, v);
  return response;
}

export function createHandler(serveStatic) {
  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);

      const gate = await authGate(request, env);
      if (gate instanceof Response) return withHeaders(gate, { "content-security-policy": "default-src 'none'; frame-ancestors 'none'" });

      if (url.pathname === "/api/health") {
        return withHeaders(Response.json({ ok: true }), {});
      }

      if (url.pathname.startsWith(API_PREFIX)) {
        return withHeaders(await proxyToCloudflare(request, { apiBase: env.CF_API_BASE }), {});
      }

      if (url.pathname.startsWith("/api/")) {
        return withHeaders(Response.json({ success: false, errors: [{ code: 404, message: "Unbekannter Pfad" }] }, { status: 404 }), {});
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return withHeaders(new Response("Methode nicht erlaubt", { status: 405 }), {});
      }

      return withHeaders(await serveStatic(request, env), { "content-security-policy": APP_CSP });
    },
  };
}
