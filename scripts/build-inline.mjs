#!/usr/bin/env node
/**
 * Baut dist/worker-inline.js: ein Worker, der alle Dateien aus ./public direkt enthält.
 * Nützlich, wenn der Datei-Upload von "Static Assets" nicht möglich ist.
 *   node scripts/build-inline.mjs && npx wrangler deploy -c wrangler.inline.jsonc
 */
import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

const files = {};
for (const file of await walk(PUBLIC)) {
  const ext = path.extname(file).toLowerCase();
  if (!MIME[ext]) {
    console.warn(`Übersprungen (kein Textformat): ${file}`);
    continue;
  }
  const body = await readFile(file, "utf8");
  const route = "/" + path.relative(PUBLIC, file).split(path.sep).join("/");
  files[route] = { type: MIME[ext], etag: `"${createHash("sha1").update(body).digest("hex").slice(0, 16)}"`, body };
}

const code = `// Automatisch erzeugt von scripts/build-inline.mjs – nicht von Hand bearbeiten.
import { createHandler } from "../src/app.js";

const FILES = ${JSON.stringify(files)};

export default createHandler(async (request) => {
  const url = new URL(request.url);
  let p;
  try {
    p = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Ungültiger Pfad", { status: 400 });
  }
  if (p.endsWith("/")) p += "index.html";
  const file = FILES[p];
  if (!file || (request.method !== "GET" && request.method !== "HEAD")) {
    return new Response("Nicht gefunden", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const headers = { "content-type": file.type, etag: file.etag, "cache-control": "no-cache" };
  if (request.headers.get("if-none-match") === file.etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : file.body, { headers });
});
`;

await mkdir(path.join(ROOT, "dist"), { recursive: true });
await writeFile(path.join(ROOT, "dist", "worker-inline.js"), code);
console.log(`dist/worker-inline.js erstellt (${Object.keys(files).length} Dateien).`);
