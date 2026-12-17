/**
 * Gemeinsame Anfrage-Logik für beide Worker-Varianten:
 *  - optionaler Passwortschutz (DASHBOARD_PASSWORD / DASHBOARD_USER)
 *  - /api/health und die Weiterleitung /api/cf/* an die Cloudflare-API
 *  - alles andere liefert serveStatic(request, env) aus
 */
import { API_PREFIX, SECURITY_HEADERS, checkBasicAuth, proxyToCloudflare } from "./proxy.js";

export function createHandler(serveStatic) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);

      if (env.DASHBOARD_PASSWORD) {
        const ok = await checkBasicAuth(request, env.DASHBOARD_PASSWORD, env.DASHBOARD_USER);
        if (!ok) {
          return new Response("Anmeldung erforderlich", {
            status: 401,
            headers: { "www-authenticate": 'Basic realm="Edge Studio", charset="UTF-8"', ...SECURITY_HEADERS },
          });
        }
      }

      if (url.pathname === "/api/health") {
        return Response.json({ ok: true, runtime: "worker", protected: Boolean(env.DASHBOARD_PASSWORD) });
      }

      if (url.pathname.startsWith(API_PREFIX)) {
        return proxyToCloudflare(request);
      }

      const res = await serveStatic(request, env);
      const response = new Response(res.body, res);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
      return response;
    },
  };
}
