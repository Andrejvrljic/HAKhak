/**
 * Edge Studio – Cloudflare Worker
 *
 * - liefert die Oberfläche aus ./public aus (Workers Static Assets)
 * - leitet /api/cf/* an die Cloudflare-API weiter (CORS-Brücke)
 * - optional: Passwortschutz der ganzen Seite über die Variable DASHBOARD_PASSWORD
 *   (Secret setzen mit:  npx wrangler secret put DASHBOARD_PASSWORD)
 */
import { API_PREFIX, SECURITY_HEADERS, checkBasicAuth, proxyToCloudflare } from "./proxy.js";

export default {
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

    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
    return response;
  },
};
