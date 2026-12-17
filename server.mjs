#!/usr/bin/env node
/**
 * Lokaler Server ohne Abhängigkeiten (Node.js 18+):
 *   node server.mjs            -> http://127.0.0.1:8787
 *
 * Umgebungsvariablen:
 *   PORT=8787  HOST=127.0.0.1
 *   DASHBOARD_PASSWORD=...  (optional, Passwortschutz)  DASHBOARD_USER=... (optional)
 *   CF_API_BASE=...         (nur für Tests, Standard: https://api.cloudflare.com/client/v4/)
 */
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { API_PREFIX, SECURITY_HEADERS, checkBasicAuth, proxyToCloudflare } from "./src/proxy.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const PASSWORD = process.env.DASHBOARD_PASSWORD || "";
const USER = process.env.DASHBOARD_USER || "";
const API_BASE = process.env.CF_API_BASE || undefined;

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

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function sendResponse(res, response) {
  const headers = Object.fromEntries(response.headers);
  res.writeHead(response.status, headers);
  if (response.body) res.end(Buffer.from(await response.arrayBuffer()));
  else res.end();
}

async function serveStatic(url, res) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname.endsWith("/")) pathname += "index.html";
  const file = path.normalize(path.join(ROOT, pathname));
  if (!file.startsWith(ROOT + path.sep)) {
    res.writeHead(403).end("Verboten");
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    const data = await readFile(file);
    res.writeHead(200, {
      "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
      ...SECURITY_HEADERS,
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Nicht gefunden");
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
    }

    if (PASSWORD) {
      const ok = await checkBasicAuth(new Request(url, { headers }), PASSWORD, USER);
      if (!ok) {
        res.writeHead(401, { "www-authenticate": 'Basic realm="Edge Studio", charset="UTF-8"' });
        res.end("Anmeldung erforderlich");
        return;
      }
    }

    if (url.pathname === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, runtime: "node", protected: Boolean(PASSWORD) }));
      return;
    }

    if (url.pathname.startsWith(API_PREFIX)) {
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const body = hasBody ? await readBody(req) : undefined;
      const request = new Request(url, { method: req.method, headers, body });
      await sendResponse(res, await proxyToCloudflare(request, { apiBase: API_BASE }));
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405).end();
      return;
    }
    await serveStatic(url, res);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end("Interner Fehler");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Edge Studio läuft auf http://${HOST}:${PORT}`);
  if (!PASSWORD && HOST !== "127.0.0.1" && HOST !== "localhost") {
    console.warn("Hinweis: Kein DASHBOARD_PASSWORD gesetzt – die Seite ist für alle im Netzwerk erreichbar.");
  }
});
