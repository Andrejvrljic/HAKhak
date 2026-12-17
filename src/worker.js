/**
 * Edge Studio – Cloudflare Worker (Standard-Variante mit Workers Static Assets)
 *
 * - liefert die Oberfläche aus ./public aus
 * - leitet /api/cf/* an die Cloudflare-API weiter (CORS-Brücke)
 * - optional: Passwortschutz über DASHBOARD_PASSWORD
 *   (setzen mit:  npx wrangler secret put DASHBOARD_PASSWORD)
 */
import { createHandler } from "./app.js";

export default createHandler((request, env) => env.ASSETS.fetch(request));
