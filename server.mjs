#!/usr/bin/env node
/**
 * Lokaler Server ohne Abhängigkeiten (Node.js 18+):
 *   node server.mjs            -> http://127.0.0.1:8787
 *
 * Umgebungsvariablen:
 *   PORT=8787  HOST=127.0.0.1
 *   DASHBOARD_PASSWORD=...      (optional, Passwortschutz mit Anmeldeseite)
 *   DASHBOARD_TOTP_SECRET=...   (optional, zweiter Faktor: Base32-Schlüssel)
 *   SESSION_SECRET=...          (optional, ändern = alle Sitzungen beenden)
 *   CF_API_BASE=...         (nur für Tests, Standard: https://api.cloudflare.com/client/v4/)
 */
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHandler } from "./src/app.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const ENV = {
  DASHBOARD_PASSWORD: process.env.DASHBOARD_PASSWORD || "",
  DASHBOARD_TOTP_SECRET: process.env.DASHBOARD_TOTP_SECRET || "",
  SESSION_SECRET: process.env.SESSION_SECRET || "",
  SESSION_DAYS: process.env.SESSION_DAYS || "",
  CF_API_BASE: process.env.CF_API_BASE || undefined,
  WORKER_NAME: process.env.WORKER_NAME || "",
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

async function serveStatic(request) {
  const url = new URL(request.url);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Ungültiger Pfad", { status: 400 });
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const file = path.normalize(path.join(ROOT, pathname));
  if (!file.startsWith(ROOT + path.sep)) return new Response("Verboten", { status: 403 });
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    const data = await readFile(file);
    return new Response(request.method === "HEAD" ? null : data, {
      headers: { "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "cache-control": "no-cache" },
    });
  } catch {
    return new Response("Nicht gefunden", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
}

const handler = createHandler(serveStatic);
const MAX_BODY = 100 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    headers.delete("cf-connecting-ip"); // nicht fälschbar machen: lokal zählt die echte Socket-Adresse
    headers.set("x-real-ip", req.socket.remoteAddress || "lokal");
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const body = hasBody ? await readBody(req) : undefined;
    const response = await handler.fetch(new Request(url, { method: req.method, headers, body }), ENV);
    const out = {};
    response.headers.forEach((v, k) => {
      if (k !== "set-cookie") out[k] = v;
    });
    const cookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    if (cookies.length) out["set-cookie"] = cookies;
    res.writeHead(response.status, out);
    res.end(response.body ? Buffer.from(await response.arrayBuffer()) : undefined);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end("Interner Fehler");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Edge Studio läuft auf http://${HOST}:${PORT}`);
  if (!ENV.DASHBOARD_PASSWORD && HOST !== "127.0.0.1" && HOST !== "localhost") {
    console.warn("Hinweis: Kein DASHBOARD_PASSWORD gesetzt – die Seite ist für alle im Netzwerk erreichbar.");
  }
});
