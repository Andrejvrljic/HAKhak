// Worker-Detailseite: Code-Editor mit Live-Deploy, Einstellungen, Trigger, Versionen, Live-Logs.
import { cf, cfRaw, cfAll, enc, ApiError, describeError } from "../api.js";
import { h, btn, icon, toast, tabs, table, badge, fmtDate, fmtRelative, fmtBytes, formModal, confirmDialog, modal, toggle, spinner, link, debounce } from "../ui.js";
import { createEditor, languageFor } from "../editor.js";
import { store } from "../store.js";
import { PRESETS, expandTerms, findInText, findSections, splitLibraryHits, snippet, isSearchable } from "../search.js";
import { app } from "../main.js";

// ---------------------------------------------------------------------------
// Hilfsfunktionen für Module
// ---------------------------------------------------------------------------
function typeForName(name, format) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (format === "service-worker") return "application/javascript";
  return (
    {
      js: "application/javascript+module",
      mjs: "application/javascript+module",
      cjs: "application/javascript",
      py: "text/x-python",
      json: "application/json",
      wasm: "application/wasm",
      map: "application/source-map",
      bin: "application/octet-stream",
    }[ext] || "text/plain"
  );
}

/** Von Wrangler erzeugte Text-/Daten-Module heißen "./<40 Hex-Zeichen>-name.ext". */
const HASHED_MODULE = /^(?:\.\/)?[0-9a-f]{40}-/i;

/**
 * Leitet den Modultyp ab, wenn Cloudflare beim Herunterladen keinen mitliefert.
 * - Hauptmodul: ES-Modul (bzw. Python)
 * - Wrangler-Text/Daten-Module (Hash-Präfix): Text, .bin → Daten, .wasm → WebAssembly
 * - sonst nach Dateiendung
 */
export function inferModuleType(name, { isMain = false, format = "modules" } = {}) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (format === "service-worker") return "application/javascript";
  if (isMain) return ext === "py" ? "text/x-python" : ext === "cjs" ? "application/javascript" : "application/javascript+module";
  if (ext === "map") return "application/source-map";
  if (ext === "wasm") return "application/wasm";
  if (HASHED_MODULE.test(name)) return ext === "bin" ? "application/octet-stream" : "text/plain";
  return typeForName(name, format);
}

/** Kurzer, verständlicher Name für einen Modultyp. */
export function moduleTypeLabel(type = "") {
  if (/javascript\+module/.test(type)) return "ES-Modul";
  if (/javascript/.test(type)) return "CommonJS";
  if (/python/.test(type)) return "Python";
  if (/wasm/.test(type)) return "WebAssembly";
  if (/source-map/.test(type)) return "Source-Map";
  if (/octet-stream/.test(type)) return "Daten";
  if (/json/.test(type)) return "JSON";
  if (/^text\//.test(type)) return "Text";
  return type || "?";
}

export const MODULE_TYPES = [
  ["application/javascript+module", "ES-Modul"],
  ["application/javascript", "CommonJS"],
  ["text/x-python", "Python"],
  ["text/plain", "Text"],
  ["application/json", "JSON"],
  ["application/octet-stream", "Daten"],
  ["application/wasm", "WebAssembly"],
  ["application/source-map", "Source-Map"],
];

function indexOfBytes(hay, needle, from = 0) {
  const first = needle[0];
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    if (hay[i] !== first) continue;
    for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * Zerlegt einen multipart/form-data-Körper und behält dabei die Header jedes Teils
 * (formData() verliert die Information, ob ein Teil einen Content-Type hatte).
 */
export function parseMultipart(buffer, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || "");
  if (!m) throw new Error("Multipart-Antwort ohne boundary");
  const boundary = (m[1] || m[2]).trim();
  const bytes = new Uint8Array(buffer);
  const te = new TextEncoder();
  const td = new TextDecoder();
  const delim = te.encode("--" + boundary);
  const parts = [];
  let pos = indexOfBytes(bytes, delim, 0);
  while (pos !== -1) {
    let start = pos + delim.length;
    if (bytes[start] === 45 && bytes[start + 1] === 45) break; // "--" = Ende
    if (bytes[start] === 13) start++;
    if (bytes[start] === 10) start++;
    const next = indexOfBytes(bytes, delim, start);
    if (next === -1) break;
    let end = next;
    if (bytes[end - 1] === 10) end--;
    if (bytes[end - 1] === 13) end--;
    // Header / Body trennen
    let sep = indexOfBytes(bytes.subarray(start, end), te.encode("\r\n\r\n"));
    let sepLen = 4;
    if (sep === -1) {
      sep = indexOfBytes(bytes.subarray(start, end), te.encode("\n\n"));
      sepLen = 2;
    }
    const headerText = sep === -1 ? "" : td.decode(bytes.subarray(start, start + sep));
    const body = sep === -1 ? bytes.subarray(start, end) : bytes.subarray(start + sep + sepLen, end);
    const headers = {};
    for (const line of headerText.split(/\r?\n/)) {
      const i = line.indexOf(":");
      if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    const disp = headers["content-disposition"] || "";
    const name = /\bname="([^"]*)"/i.exec(disp)?.[1] ?? "";
    const filename = /\bfilename="([^"]*)"/i.exec(disp)?.[1];
    parts.push({ name, filename, type: headers["content-type"] || "", body });
    pos = next;
  }
  return parts;
}

function isTextType(type = "", name = "") {
  if (/\.(wasm|bin|png|jpe?g|gif|webp|ico|woff2?|ttf|zip)$/i.test(name)) return false;
  if (!type) return true;
  return /^text\/|javascript|json|python|xml|source-map|ecmascript|svg/.test(type);
}

async function readApiError(res) {
  const text = await res.text();
  try {
    const j = JSON.parse(text);
    return new ApiError((j.errors || []).map((e) => `${e.message}${e.code ? ` [${e.code}]` : ""}`).join(" · ") || `HTTP ${res.status}`, { status: res.status, errors: j.errors || [] });
  } catch {
    return new ApiError(text.slice(0, 300) || `HTTP ${res.status}`, { status: res.status });
  }
}

/** Lädt alle Module eines Workers. */
async function loadWorkerCode(acc, name, meta) {
  let res = await cfRaw(`accounts/${acc}/workers/scripts/${enc(name)}`);
  if (!res.ok && res.status !== 404) {
    // Rückfall auf den älteren Services-Endpunkt
    const alt = await cfRaw(`accounts/${acc}/workers/services/${enc(name)}/environments/production/content`);
    if (alt.ok) res = alt;
  }
  if (!res.ok) throw await readApiError(res);
  const contentType = res.headers.get("content-type") || "";
  const entry = res.headers.get("cf-entrypoint");
  const files = [];

  if (contentType.includes("multipart/form-data")) {
    const parts = parseMultipart(await res.arrayBuffer(), contentType);
    const td = new TextDecoder();
    const firstScript = parts.find((p) => /\.(m?js|cjs|py)$/i.test(p.name || p.filename || "") && !HASHED_MODULE.test(p.name || ""));
    const mainName = entry || firstScript?.name;
    for (const p of parts) {
      const fname = p.name || p.filename || "datei";
      // Ein mitgelieferter Typ hat Vorrang – außer "text/plain" beim Hauptmodul,
      // das muss immer ausführbar (ESM/CommonJS/Python) bleiben.
      const isMain = fname === mainName;
      const type = p.type && !(isMain && /^text\/plain/.test(p.type)) ? p.type.split(";")[0].trim() : inferModuleType(fname, { isMain });
      if (isTextType(type, fname)) files.push({ name: fname, type, text: td.decode(p.body) });
      else {
        const blob = new Blob([p.body], { type });
        files.push({ name: fname, type, blob, size: blob.size, binary: true });
      }
    }
  } else {
    const text = await res.text();
    const looksModule = /^\s*export\s+default|^\s*import\s.+from\s/m.test(text);
    if (looksModule || meta?.has_modules) files.push({ name: entry || "index.js", type: "application/javascript+module", text });
    else files.push({ name: "script", type: "application/javascript", text });
  }

  let format;
  if (meta && meta.has_modules === false) format = "service-worker";
  else if (files.some((f) => /\+module|python/.test(f.type) || /\.(mjs|py)$/.test(f.name))) format = "modules";
  else if (files.length === 1 && files[0].name === "script") format = "service-worker";
  else format = "modules";

  let main = entry && files.some((f) => f.name === entry) ? entry : null;
  if (!main) {
    main =
      (files.length === 1 && files[0].name) ||
      files.find((f) => /(^|\/)(index|worker|main|_worker)\.(m?js|ts|py)$/.test(f.name))?.name ||
      files.find((f) => /\.(m?js|py)$/.test(f.name))?.name ||
      files[0]?.name;
  }
  return { files, format, main };
}

// ---------------------------------------------------------------------------
// Seite
// ---------------------------------------------------------------------------
export async function renderWorkerDetail(root, [name], query = new URLSearchParams()) {
  const acc = app.requireAccount();
  app.setTitle(name);
  const [scripts, subdomain] = await Promise.all([cf(`accounts/${acc}/workers/scripts`), app.workersSubdomain()]);
  const meta = (scripts || []).find((w) => w.id === name);
  if (!meta) throw new Error(`Worker „${name}“ wurde nicht gefunden.`);
  const workerUrl = subdomain ? `https://${name}.${subdomain}.workers.dev` : null;
  const cleanups = [];
  const ctx = { acc, name, meta, workerUrl, subdomain, cleanups, query };

  const t = tabs(
    [
      { id: "code", label: "Code", icon: "worker", render: (holder) => codeTab(ctx, holder) },
      { id: "settings", label: "Einstellungen", icon: "settings", render: () => settingsTab(ctx) },
      { id: "triggers", label: "Trigger & Domains", icon: "globe", render: () => triggersTab(ctx) },
      { id: "versions", label: "Versionen", icon: "clock", render: () => versionsTab(ctx), noCache: true },
      { id: "logs", label: "Live-Logs", icon: "logs", render: () => logsTab(ctx) },
    ],
    { initial: query.get("tab") || "code" },
  );
  ctx.tabs = t;

  root.innerHTML = "";
  root.append(
    h(
      "div.page-head.compact",
      h(
        "div",
        h("div.crumbs", h("a", { href: "#/workers" }, "Workers"), " / "),
        h("h1", name),
        h(
          "div.subtitle",
          workerUrl ? link(workerUrl, workerUrl.replace("https://", ""), true) : h("span.muted", "keine workers.dev-URL"),
          h("span.dot-sep", "·"),
          h("span.muted", `geändert ${fmtRelative(meta.modified_on)}`),
          meta.last_deployed_from ? [h("span.dot-sep", "·"), badge(`via ${meta.last_deployed_from}`)] : null,
        ),
      ),
    ),
    t.el,
  );
  return () => cleanups.forEach((fn) => fn());
}

// ---------------------------------------------------------------------------
// Code-Editor mit Live-Deploy
// ---------------------------------------------------------------------------
async function codeTab(ctx, holder) {
  const { acc, name, meta, workerUrl, cleanups } = ctx;
  holder.classList.add("tab-fill");
  const code = await loadWorkerCode(acc, name, meta);
  let { files, format, main } = code;
  const saved = new Map(files.filter((f) => !f.binary).map((f) => [f.name, f.text]));
  let structureDirty = false;
  let active = files.find((f) => f.name === main && !f.binary)?.name || files.find((f) => !f.binary)?.name;
  let deploying = false;
  let pending = false;
  let lastDeploy = meta.modified_on;
  const settings = store.getSettings();

  // --- Elemente ---
  const status = h("div.status-pill");
  const problems = h("div.problems", { hidden: true });
  const fileList = h("div.file-list");
  const fileHead = h("div.editor-head");
  const editorHost = h("div.editor-area");
  const previewPath = h("input.input.input-sm.mono", { value: "/", "aria-label": "Pfad", spellcheck: "false" });
  const iframe = h("iframe.preview-frame", { title: "Vorschau", sandbox: "allow-scripts allow-forms allow-popups allow-same-origin allow-modals", referrerpolicy: "no-referrer" });
  const previewNote = h("div.preview-note", { hidden: true });
  const preview = h(
    "div.preview",
    h(
      "div.preview-bar",
      h("span.muted.small.mono", workerUrl ? workerUrl.replace("https://", "") : "–"),
      previewPath,
      btn("", { small: true, kind: "ghost", icon: "refresh", title: "Neu laden", onClick: () => reloadPreview() }),
      btn("", { small: true, kind: "ghost", icon: "external", title: "Im neuen Tab öffnen", onClick: () => workerUrl && window.open(workerUrl + normPath(), "_blank", "noopener") }),
    ),
    previewNote,
    iframe,
  );
  preview.hidden = !settings.previewOpen || !workerUrl;
  previewPath.addEventListener("keydown", (e) => e.key === "Enter" && reloadPreview());

  function normPath() {
    const p = previewPath.value.trim() || "/";
    return p.startsWith("/") ? p : `/${p}`;
  }
  function reloadPreview() {
    if (!workerUrl || preview.hidden) return;
    iframe.src = "about:blank";
    setTimeout(() => (iframe.src = workerUrl + normPath()), 50);
  }

  // --- Editor ---
  const editor = await createEditor(editorHost, { onChange: () => onEdit(), onSave: () => deploy(true) });
  cleanups.push(() => editor.dispose());

  function current(f) {
    if (f.binary) return f.blob;
    return editor.hasDoc(f.name) ? editor.getValue(f.name) : f.text;
  }
  function dirtyFiles() {
    return files.filter((f) => !f.binary && current(f) !== saved.get(f.name));
  }
  function isDirty() {
    return structureDirty || dirtyFiles().length > 0;
  }
  app.setLeaveGuard(isDirty);

  function setStatus(state, text) {
    status.className = `status-pill status-${state}`;
    status.innerHTML = "";
    const labels = {
      saved: `Live · deployt ${fmtRelative(lastDeploy)}`,
      dirty: "Ungespeicherte Änderungen",
      deploying: "Wird deployt …",
      error: "Deploy fehlgeschlagen",
    };
    status.append(state === "deploying" ? h("span.spin.spin-sm") : h("span.status-dot"), h("span", text || labels[state]));
  }

  function openFile(fname) {
    const f = files.find((x) => x.name === fname);
    if (!f) return;
    active = fname;
    if (f.binary) {
      editorHost.hidden = true;
    } else {
      editorHost.hidden = false;
      editor.openDoc(f.name, f.text, languageFor(f.name, f.type));
    }
    drawFiles();
  }

  function drawFiles() {
    fileList.innerHTML = "";
    const dirtyNames = new Set(dirtyFiles().map((f) => f.name));
    const ordered = [...files].sort((a, b) => Number(/\.map$/.test(a.name)) - Number(/\.map$/.test(b.name)));
    for (const f of ordered) {
      const isMain = f.name === main;
      const cls = [f.name === active ? "active" : "", /\.map$/.test(f.name) ? "file-map" : ""].join(" ").trim();
      const item = h(
        "div.file-item",
        { class: cls || undefined, title: /\.map$/.test(f.name) ? `${f.name} (Source-Map – nur für Fehlermeldungen, muss nicht bearbeitet werden)` : f.name, onClick: () => openFile(f.name) },
        icon(f.binary ? "shield" : "file", 14),
        h("span.file-name", f.name),
        isMain ? h("span.file-tag", "Haupt") : null,
        dirtyNames.has(f.name) ? h("span.file-dirty", { title: "Geändert" }, "●") : null,
        h(
          "span.file-actions",
          format === "modules" && !isMain && !f.binary && /\.(m?js|py|cjs)$/.test(f.name)
            ? h("button.mini", { type: "button", title: "Als Hauptmodul festlegen", onClick: (e) => { e.stopPropagation(); main = f.name; if (!/javascript|python/.test(f.type)) f.type = inferModuleType(f.name, { isMain: true }); structureDirty = true; onEdit(); } }, "★")
            : null,
          format === "modules" ? h("button.mini", { type: "button", title: "Umbenennen", onClick: (e) => { e.stopPropagation(); renameFile(f); } }, icon("edit", 12)) : null,
          !isMain ? h("button.mini", { type: "button", title: "Löschen", onClick: (e) => { e.stopPropagation(); deleteFile(f); } }, icon("trash", 12)) : null,
        ),
      );
      fileList.append(item);
    }
    const f = files.find((x) => x.name === active);
    fileHead.innerHTML = "";
    if (f) {
      fileHead.append(
        h("span.mono", f.name),
        f.binary
          ? h("span.muted.small", `${moduleTypeLabel(f.type)} · ${fmtBytes(f.size)} · wird unverändert mit hochgeladen`)
          : format === "modules"
            ? typeSelect(f)
            : h("span.muted.small", "Service-Worker"),
      );
      if (f.binary) {
        editorHost.hidden = true;
      }
    }
  }

  function typeSelect(f) {
    const known = MODULE_TYPES.filter(([t]) => !["application/octet-stream", "application/wasm"].includes(t));
    const opts = known.some(([t]) => t === f.type) ? known : [...known, [f.type, moduleTypeLabel(f.type)]];
    return h(
      "label.small.muted.type-select",
      { title: "Wie Cloudflare diese Datei behandelt. ES-Modul/CommonJS = Programmcode, Text = wird als Zeichenkette importiert (z. B. HTML)." },
      "Typ ",
      h(
        "select.mini-select",
        {
          onChange: (e) => {
            f.type = e.target.value;
            structureDirty = true;
            onEdit();
          },
        },
        ...opts.map(([t, label]) => h("option", { value: t, selected: t === f.type }, label)),
      ),
    );
  }

  async function addFile() {
    if (format !== "modules") return toast("Worker im Service-Worker-Format haben nur eine Datei.", "info");
    const v = await formModal({
      title: "Neue Datei",
      fields: [{ name: "name", label: "Dateiname", placeholder: "utils.js", required: true, mono: true, help: "Andere Module importierst du z. B. mit: import { x } from \"./utils.js\";" }],
      submitLabel: "Anlegen",
      onSubmit: (v) => {
        const n = v.name.trim().replace(/^\.?\//, "");
        if (files.some((f) => f.name === n)) throw new Error("Datei existiert bereits.");
        if (!/^[\w./-]+$/.test(n)) throw new Error("Ungültiger Dateiname.");
        return { name: n };
      },
    });
    if (!v) return;
    files.push({ name: v.name, type: typeForName(v.name, format), text: "" });
    saved.set(v.name, null);
    structureDirty = true;
    openFile(v.name);
    onEdit();
  }

  async function renameFile(f) {
    const v = await formModal({
      title: "Datei umbenennen",
      fields: [{ name: "name", label: "Neuer Name", value: f.name, required: true, mono: true }],
      onSubmit: (v) => {
        const n = v.name.trim();
        if (n !== f.name && files.some((x) => x.name === n)) throw new Error("Name bereits vergeben.");
        return { name: n };
      },
    });
    if (!v || v.name === f.name) return;
    const oldName = f.name;
    const text = current(f);
    if (editor.hasDoc(oldName)) editor.closeDoc(oldName);
    f.name = v.name;
    if (!f.binary) {
      f.text = text;
      const ext = (n) => (n.split(".").pop() || "").toLowerCase();
      if (ext(oldName) !== ext(v.name)) f.type = typeForName(v.name, format);
    }
    saved.set(v.name, saved.get(oldName));
    saved.delete(oldName);
    if (main === oldName) main = v.name;
    structureDirty = true;
    openFile(f.binary ? f.name : v.name);
    onEdit();
  }

  async function deleteFile(f) {
    if (!(await confirmDialog({ title: "Datei löschen?", message: `„${f.name}“ wird beim nächsten Deploy entfernt.`, danger: true, confirmLabel: "Löschen" }))) return;
    files = files.filter((x) => x !== f);
    if (editor.hasDoc(f.name)) editor.closeDoc(f.name);
    saved.delete(f.name);
    structureDirty = true;
    if (active === f.name) openFile(main);
    onEdit();
  }

  // --- Deploy ---
  const autoDeployLater = debounce(() => deploy(false), Math.max(500, settings.autoDeployDelay || 1500));
  let autoDeploy = Boolean(settings.autoDeploy);

  function onEdit() {
    drawFilesSoon();
    if (deploying) return;
    if (isDirty()) {
      setStatus("dirty", autoDeploy ? "Änderung – Auto-Deploy gleich …" : undefined);
      if (autoDeploy) autoDeployLater();
    } else setStatus("saved");
  }
  const drawFilesSoon = debounce(drawFiles, 150);

  async function deploy(manual) {
    if (deploying) {
      pending = true;
      return;
    }
    if (!isDirty() && manual) {
      toast("Keine Änderungen – der Code ist bereits live.", "info", 2000);
      return;
    }
    if (!isDirty()) return;
    deploying = true;
    setStatus("deploying");
    const snapshot = new Map(files.filter((f) => !f.binary).map((f) => [f.name, current(f)]));
    const form = new FormData();
    const metadata = format === "modules" ? { main_module: main } : { body_part: main };
    form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
    for (const f of files) {
      const content = f.binary ? f.blob : snapshot.get(f.name);
      const type = f.type || typeForName(f.name, format);
      form.append(f.name, new Blob([content ?? ""], { type }), f.name);
    }
    try {
      const res = await cf(`accounts/${acc}/workers/scripts/${enc(name)}/content`, { method: "PUT", form });
      for (const [k, v] of snapshot) saved.set(k, v);
      for (const f of files) if (!f.binary) f.text = snapshot.get(f.name);
      structureDirty = false;
      lastDeploy = res?.modified_on || new Date().toISOString();
      problems.hidden = true;
      setStatus(isDirty() ? "dirty" : "saved");
      if (manual) toast("Deployt – deine Änderung ist live 🚀", "success", 2500);
      setTimeout(reloadPreview, 900);
    } catch (err) {
      setStatus("error");
      problems.hidden = false;
      problems.innerHTML = "";
      problems.append(
        h("strong", "Cloudflare meldet einen Fehler – der alte Code bleibt live:"),
        h("pre", describeError(err)),
        h("button.mini", { type: "button", onClick: () => (problems.hidden = true) }, "Schließen"),
      );
      if (manual) toast("Deploy fehlgeschlagen – Details unter dem Editor.", "error");
    } finally {
      deploying = false;
      drawFiles();
      if (pending) {
        pending = false;
        if (isDirty()) deploy(false);
      }
    }
  }

  async function reloadFromServer() {
    if (isDirty() && !(await confirmDialog({ title: "Neu laden?", message: "Ungespeicherte Änderungen gehen verloren.", danger: true, confirmLabel: "Verwerfen & neu laden" }))) return;
    const fresh = await loadWorkerCode(acc, name, meta);
    for (const f of files) if (editor.hasDoc(f.name)) editor.closeDoc(f.name);
    files = fresh.files;
    format = fresh.format;
    main = fresh.main;
    saved.clear();
    for (const f of files) if (!f.binary) saved.set(f.name, f.text);
    structureDirty = false;
    openFile(main);
    setStatus("saved");
    toast("Code neu geladen", "success", 1500);
  }

  // Globales Strg+S, auch wenn der Fokus nicht im Editor ist
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f" && holder.isConnected && !holder.hidden) {
      e.preventDefault();
      if (editor.selectedText && editor.selectedText()) searchInput.value = editor.selectedText();
      showPane("search");
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && holder.isConnected && !holder.hidden) {
      e.preventDefault();
      deploy(true);
    }
  };
  document.addEventListener("keydown", onKey);
  cleanups.push(() => document.removeEventListener("keydown", onKey));

  // Status der workers.dev-Route prüfen (für die Vorschau)
  if (workerUrl) {
    cf(`accounts/${acc}/workers/scripts/${enc(name)}/subdomain`)
      .then((s) => {
        if (s && s.enabled === false) {
          previewNote.hidden = false;
          previewNote.innerHTML = "";
          previewNote.append(
            h("span", "Die workers.dev-URL ist für diesen Worker deaktiviert. "),
            btn("Aktivieren", {
              small: true,
              kind: "primary",
              onClick: async () => {
                await cf(`accounts/${acc}/workers/scripts/${enc(name)}/subdomain`, { method: "POST", json: { enabled: true } });
                previewNote.hidden = true;
                toast("workers.dev-URL aktiviert", "success");
                setTimeout(reloadPreview, 1500);
              },
            }),
          );
        }
      })
      .catch(() => {});
  }

  const autoToggle = toggle(autoDeploy, (on) => {
    autoDeploy = on;
    store.setSetting("autoDeploy", on);
    toast(on ? "Auto-Deploy an: Änderungen gehen nach kurzer Tipp-Pause automatisch live." : "Auto-Deploy aus: mit Strg+S deployen.", "info", 3000);
    if (on && isDirty()) autoDeployLater();
  }, { label: "Auto-Deploy" });
  autoToggle.title = "Jede Änderung automatisch nach einer kurzen Tipp-Pause deployen";

  const previewToggle = toggle(!preview.hidden, (on) => {
    if (!workerUrl) throw new Error("Keine workers.dev-Subdomain eingerichtet.");
    preview.hidden = !on;
    ideBody.classList.toggle("has-preview", on);
    store.setSetting("previewOpen", on);
    if (on) reloadPreview();
  }, { label: "Vorschau" });

  const bundledHint =
    meta.last_deployed_from === "wrangler" || files.some((f) => !f.binary && f.text && f.text.length > 200_000)
      ? h(
          "div.hint",
          icon("shield", 14),
          h("span", " Dieser Worker wurde mit Wrangler (gebündelt) deployt. Änderungen hier sind sofort live, werden aber beim nächsten „wrangler deploy“ aus deinem Projektordner überschrieben."),
        )
      : null;

  const toolbar = h(
    "div.ide-toolbar",
    status,
    h("div.toolbar-spacer"),
    autoToggle,
    previewToggle,
    btn("", { small: true, kind: "ghost", icon: "refresh", title: "Vom Server neu laden", onClick: reloadFromServer }),
    btn("Deployen", { kind: "primary", icon: "rocket", title: "Speichern & deployen (Strg+S)", onClick: () => deploy(true) }),
  );

  // --- Suche im Code ---
  const searchInput = h("input.input.input-sm", { type: "search", placeholder: "Suchen … z. B. admin", "aria-label": "Im Code suchen", spellcheck: "false" });
  const synonyms = h("input", { type: "checkbox", checked: true });
  const searchResults = h("div.search-results");
  const searchPane = h(
    "div.search-pane",
    { hidden: true },
    h("div.search-box", h("div.search", icon("search", 13), searchInput)),
    h("label.check.small.syn-toggle", synonyms, h("span", "Ähnliche Begriffe mitsuchen (z. B. admin → moderator)")),
    h(
      "div.chips",
      PRESETS.map((p) => h("button.chip", { type: "button", title: p.terms.join(", "), onClick: () => { searchInput.value = p.terms[0]; runSearch(); } }, p.label)),
    ),
    searchResults,
  );

  function goTo(fname, line, col = 1, len = 0) {
    if (active !== fname) openFile(fname);
    editor.reveal(line, col, len);
  }

  function sectionItem(fname, s, terms, showFile) {
    return h(
      "button.sr-item",
      { type: "button", class: s.lib ? "sr-lib" : undefined, onClick: () => goTo(fname, s.line) },
      h("span.sr-kind", s.kind),
      h("span.sr-text", terms ? snippet(s.label, terms, { width: 60 }) : s.label),
      h("span.sr-line", showFile ? `${fname}:${s.line}` : String(s.line)),
    );
  }

  function hitItem(fname, hit, terms) {
    return h(
      "button.sr-item",
      { type: "button", title: hit.module ? `${hit.module} · Zeile ${hit.line}` : `Zeile ${hit.line}`, onClick: () => goTo(fname, hit.line, hit.col, hit.len) },
      h("span.sr-line", String(hit.line)),
      h("span.sr-text.mono", snippet(hit.text, terms, { width: 110 })),
      hit.module ? h("span.sr-mod", hit.module.split("/").pop()) : null,
    );
  }

  /** Bibliotheks-Code (node_modules) eingeklappt anhängen. */
  function libDetails(label, items) {
    if (!items.length) return null;
    const d = h("details.sr-libs", h("summary", label));
    d.addEventListener("toggle", () => {
      if (d.open && d.children.length === 1) d.append(...items.map((f) => f()));
    }, { once: false });
    return d;
  }

  function runSearch() {
    const q = searchInput.value.trim();
    searchResults.innerHTML = "";
    const searchable = files.filter((f) => isSearchable(f.name, f));
    const multi = searchable.length > 1;
    if (!q) {
      searchResults.append(h("div.sr-title", "Bereiche im Code"), h("div.sr-hint", "Klick springt zur Stelle. Oben suchen, um Stellen zu finden."));
      let count = 0;
      const libItems = [];
      for (const f of searchable) {
        const secs = findSections(current(f));
        const own = secs.filter((x) => !x.lib);
        for (const sec of secs) if (sec.lib && sec.kind === "Modul") libItems.push(() => sectionItem(f.name, sec, null, multi));
        if (!own.length) continue;
        if (multi) searchResults.append(h("div.sr-file", icon("file", 12), f.name));
        for (const sec of own.slice(0, 400)) searchResults.append(sectionItem(f.name, sec, null, false));
        count += own.length;
      }
      if (!count) searchResults.append(h("div.sr-hint", "Keine Bereiche erkannt."));
      const d = libDetails(`Fremd-Bibliotheken (${libItems.length} Module, node_modules)`, libItems);
      if (d) searchResults.append(d);
      return;
    }
    const terms = expandTerms(q, synonyms.checked);
    let total = 0;
    let libTotal = 0;
    const summary = h("div.sr-hint");
    searchResults.append(summary);
    // passende Bereiche zuerst (ohne Bibliotheken)
    const secHits = [];
    for (const f of searchable) for (const sec of findSections(current(f))) if (!sec.lib && terms.some((t) => sec.label.toLowerCase().includes(t))) secHits.push([f.name, sec]);
    if (secHits.length) {
      searchResults.append(h("div.sr-title", `Bereiche (${secHits.length})`));
      for (const [fname, sec] of secHits.slice(0, 100)) searchResults.append(sectionItem(fname, sec, terms, multi));
    }
    const libItems = [];
    for (const f of searchable) {
      const text = current(f);
      const { own, lib } = splitLibraryHits(text, findInText(text, terms, { maxResults: 1000 }));
      libTotal += lib.length;
      for (const hit of lib.slice(0, 200)) libItems.push(() => hitItem(f.name, hit, terms));
      if (!own.length) continue;
      total += own.length;
      searchResults.append(h("div.sr-title", icon("file", 12), ` ${f.name} (${own.length})`));
      for (const hit of own.slice(0, 300)) searchResults.append(hitItem(f.name, hit, terms));
      if (own.length > 300) searchResults.append(h("div.sr-hint", `… und ${own.length - 300} weitere – Suche genauer machen.`));
    }
    const d = libDetails(`${libTotal} Treffer in Fremd-Bibliotheken (node_modules) – meist uninteressant`, libItems);
    if (d) searchResults.append(d);
    summary.textContent = total ? `${total} Treffer · gesucht: ${terms.join(", ")}` : `Keine Treffer in deinem Code für: ${terms.join(", ")}`;
  }
  searchInput.addEventListener("input", debounce(runSearch, 200));
  synonyms.addEventListener("change", runSearch);
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") searchResults.querySelector(".sr-item")?.click();
  });

  const paneSwitch = h(
    "div.pane-switch",
    h("button.seg.active", { type: "button", onClick: () => showPane("files") }, "Dateien"),
    h("button.seg", { type: "button", onClick: () => showPane("search") }, icon("search", 12), " Suche"),
  );
  const addFileBtn = format === "modules" ? h("button.mini", { type: "button", title: "Neue Datei", onClick: addFile }, icon("plus", 13)) : null;
  function showPane(which) {
    const searching = which === "search";
    paneSwitch.children[0].classList.toggle("active", !searching);
    paneSwitch.children[1].classList.toggle("active", searching);
    fileList.hidden = searching;
    searchPane.hidden = !searching;
    if (addFileBtn) addFileBtn.hidden = searching;
    ideBody.classList.toggle("searching", searching);
    if (searching) {
      runSearch();
      searchInput.focus();
      searchInput.select();
    }
  }

  const ideBody = h(
      "div.ide-body",
      { class: preview.hidden ? undefined : "has-preview" },
      h(
        "div.file-pane",
        h("div.file-pane-head", paneSwitch, addFileBtn),
        fileList,
        searchPane,
        h("div.file-pane-foot.small.muted", format === "modules" ? "ES-Module · Suche: Strg+Umschalt+F" : "Service-Worker-Format"),
      ),
      h("div.editor-pane", fileHead, editorHost, problems),
      preview,
  );
  const ide = h("div.ide", toolbar, bundledHint, ideBody);

  setStatus("saved");
  openFile(active);
  if (!preview.hidden) reloadPreview();

  // Aus der globalen Suche: direkt zur Fundstelle springen
  const q = ctx.query;
  if (q && (q.get("suche") || q.get("datei"))) {
    if (q.get("suche")) {
      searchInput.value = q.get("suche");
      showPane("search");
    }
    const target = q.get("datei");
    if (target && files.some((f) => f.name === target)) {
      setTimeout(() => goTo(target, Number(q.get("zeile")) || 1, Number(q.get("spalte")) || 1, Number(q.get("laenge")) || 0), 50);
    }
  }
  return ide;
}

// ---------------------------------------------------------------------------
// Einstellungen/Variablen speichern (auch von der globalen Suche genutzt)
// ---------------------------------------------------------------------------
export async function patchWorkerSettings(acc, name, patch) {
  const form = new FormData();
  form.append("settings", new Blob([JSON.stringify(patch)], { type: "application/json" }));
  return cf(`accounts/${acc}/workers/scripts/${enc(name)}/settings`, { method: "PATCH", form });
}

/** Speichert Bindungen: bestehende (others) werden geerbt, newBindings neu gesetzt. */
export async function patchBindings(acc, name, others, newBindings) {
  try {
    await patchWorkerSettings(acc, name, { bindings: [...others.map((b) => ({ type: "inherit", name: b.name })), ...newBindings] });
  } catch (err) {
    // Rückfall: bestehende Bindungen unverändert mitsenden, nur Secrets erben
    const keep = others.map((b) => (b.type === "secret_text" || b.type === "secret_key" ? { type: "inherit", name: b.name } : b));
    try {
      await patchWorkerSettings(acc, name, { bindings: [...keep, ...newBindings] });
    } catch {
      throw err;
    }
  }
}

/** Ändert eine einzelne Text-Variable eines Workers (geht sofort live). */
export async function setWorkerVariable(acc, name, varName, value) {
  const settings = await cf(`accounts/${acc}/workers/scripts/${enc(name)}/settings`);
  const bindings = settings?.bindings || [];
  const vars = bindings.filter((b) => b.type === "plain_text" || b.type === "json");
  const others = bindings.filter((b) => b.type !== "plain_text" && b.type !== "json");
  let found = false;
  const next = vars.map((b) => {
    if (b.name !== varName) return b.type === "json" ? { type: "json", name: b.name, json: b.json } : { type: "plain_text", name: b.name, text: b.text ?? "" };
    found = true;
    if (b.type === "json") return { type: "json", name: b.name, json: JSON.parse(value) };
    return { type: "plain_text", name: b.name, text: value };
  });
  if (!found) next.push({ type: "plain_text", name: varName, text: value });
  await patchBindings(acc, name, others, next);
}

// ---------------------------------------------------------------------------
// Einstellungen: Variablen, Secrets, Bindungen, Kompatibilität
// ---------------------------------------------------------------------------
function describeBinding(b) {
  const parts = {
    kv_namespace: () => `Namespace ${b.namespace_id}`,
    d1: () => `Datenbank ${b.database_name || b.id || b.database_id || ""}`,
    r2_bucket: () => `Bucket ${b.bucket_name}`,
    service: () => `Worker ${b.service}${b.environment ? ` (${b.environment})` : ""}`,
    durable_object_namespace: () => `Klasse ${b.class_name}${b.script_name ? ` in ${b.script_name}` : ""}`,
    queue: () => `Queue ${b.queue_name}`,
    analytics_engine: () => `Dataset ${b.dataset}`,
    secret_text: () => "verschlüsselt",
    ai: () => "Workers AI",
    assets: () => "Statische Dateien",
    vectorize: () => `Index ${b.index_name}`,
    hyperdrive: () => `Konfiguration ${b.id}`,
    browser: () => "Browser Rendering",
  };
  return (parts[b.type] || (() => JSON.stringify(Object.fromEntries(Object.entries(b).filter(([k]) => !["name", "type"].includes(k))))))();
}

async function settingsTab(ctx) {
  const { acc, name } = ctx;
  const base = `accounts/${acc}/workers/scripts/${enc(name)}`;
  const wrap = h("div.stack");

  const patchSettings = (patch) => patchWorkerSettings(acc, name, patch);

  async function draw() {
    wrap.innerHTML = "";
    wrap.append(spinner());
    const [settings, secrets] = await Promise.all([
      cf(`${base}/settings`),
      cf(`${base}/secrets`).catch(() => null),
    ]);
    wrap.innerHTML = "";
    const bindings = settings?.bindings || [];
    const vars = bindings.filter((b) => b.type === "plain_text" || b.type === "json").map((b) => ({
      name: b.name,
      type: b.type,
      value: b.type === "json" ? JSON.stringify(b.json, null, 0) : b.text ?? "",
    }));
    const others = bindings.filter((b) => b.type !== "plain_text" && b.type !== "json");

    // ---- Variablen ----
    const varRows = h("div.var-rows");
    function varRow(v) {
      const n = h("input.input.mono", { value: v.name, placeholder: "NAME", spellcheck: "false" });
      const val = h("input.input.mono", { value: v.value, placeholder: "Wert", spellcheck: "false" });
      const type = h("select.input", h("option", { value: "plain_text" }, "Text"), h("option", { value: "json" }, "JSON"));
      type.value = v.type || "plain_text";
      const row = h("div.var-row", n, val, type, btn("", { small: true, kind: "ghost", icon: "trash", title: "Entfernen", onClick: () => row.remove() }));
      row._get = () => ({ name: n.value.trim(), value: val.value, type: type.value });
      return row;
    }
    vars.forEach((v) => varRows.append(varRow(v)));

    async function saveVars() {
      const rows = [...varRows.children].map((r) => r._get()).filter((r) => r.name);
      const names = new Set();
      const varBindings = rows.map((r) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(r.name)) throw new Error(`Ungültiger Variablenname: ${r.name}`);
        if (names.has(r.name)) throw new Error(`Doppelter Name: ${r.name}`);
        names.add(r.name);
        if (r.type === "json") {
          try {
            return { type: "json", name: r.name, json: JSON.parse(r.value) };
          } catch {
            throw new Error(`Variable ${r.name}: kein gültiges JSON`);
          }
        }
        return { type: "plain_text", name: r.name, text: r.value };
      });
      for (const o of others) if (names.has(o.name)) throw new Error(`Name ${o.name} ist schon als Bindung/Secret vergeben.`);
      await patchBindings(acc, name, others, varBindings);
      toast("Variablen gespeichert & live", "success");
      draw();
    }

    wrap.append(
      h(
        "section.card",
        h("div.card-head", h("h3", "Umgebungsvariablen"), h("div.row-actions", btn("Variable", { small: true, icon: "plus", onClick: () => varRows.append(varRow({ name: "", value: "", type: "plain_text" })) }), btn("Speichern & deployen", { small: true, kind: "primary", icon: "save", onClick: saveVars }))),
        h("p.muted.small", "Im Code erreichbar über ", h("code", "env.NAME"), ". Für Passwörter/Schlüssel besser Secrets verwenden."),
        h("div.var-head.small.muted", h("span", "Name"), h("span", "Wert"), h("span", "Typ"), h("span")),
        varRows,
      ),
    );

    // ---- Secrets ----
    const secretList = secrets || others.filter((b) => b.type === "secret_text");
    wrap.append(
      h(
        "section.card",
        h(
          "div.card-head",
          h("h3", "Secrets"),
          btn("Secret", {
            small: true,
            icon: "plus",
            onClick: async () => {
              const v = await formModal({
                title: "Secret hinzufügen / überschreiben",
                fields: [
                  { name: "name", label: "Name", required: true, mono: true, placeholder: "API_KEY" },
                  { name: "text", label: "Wert", type: "password", required: true, mono: true },
                ],
                onSubmit: async (v) => {
                  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name.trim())) throw new Error("Ungültiger Name");
                  await cf(`${base}/secrets`, { method: "PUT", json: { name: v.name.trim(), text: v.text, type: "secret_text" } });
                },
              });
              if (v) {
                toast("Secret gespeichert", "success");
                draw();
              }
            },
          }),
        ),
        h("p.muted.small", "Werte sind verschlüsselt und können nach dem Speichern nicht mehr angezeigt werden."),
        table(
          [
            { label: "Name", render: (s) => h("code", s.name) },
            { label: "Typ", render: (s) => badge(s.type || "secret_text") },
            {
              label: "",
              class: "right",
              render: (s) =>
                btn("", {
                  small: true,
                  kind: "ghost",
                  icon: "trash",
                  title: "Löschen",
                  onClick: async () => {
                    if (!(await confirmDialog({ title: "Secret löschen?", message: `${s.name} wird sofort entfernt.`, danger: true, confirmLabel: "Löschen" }))) return;
                    await cf(`${base}/secrets/${enc(s.name)}`, { method: "DELETE" });
                    toast("Secret gelöscht", "success");
                    draw();
                  },
                }),
            },
          ],
          secretList,
          { empty: "Keine Secrets" },
        ),
      ),
    );

    // ---- Bindungen ----
    const otherBindings = others.filter((b) => b.type !== "secret_text" && b.type !== "secret_key");
    wrap.append(
      h(
        "section.card",
        h("h3", "Bindungen"),
        h("p.muted.small", "Verbindungen zu KV, D1, R2, anderen Workern usw. Im Code über ", h("code", "env.NAME"), "."),
        table(
          [
            { label: "Name", render: (b) => h("code", b.name) },
            { label: "Typ", render: (b) => badge(b.type) },
            { label: "Ziel", render: (b) => h("span.small", describeBinding(b)) },
          ],
          otherBindings,
          { empty: "Keine Bindungen" },
        ),
        btn("Bindung hinzufügen", { small: true, icon: "plus", onClick: () => addBinding(ctx, others, vars, patchSettings).then((ok) => ok && draw()) }),
      ),
    );

    // ---- Kompatibilität & Observability ----
    const date = h("input.input.mono", { type: "date", value: settings?.compatibility_date || "" });
    const flags = h("input.input.mono", { value: (settings?.compatibility_flags || []).join(", "), placeholder: "nodejs_compat" });
    wrap.append(
      h(
        "section.card",
        h("h3", "Laufzeit"),
        h(
          "div.grid-2",
          h("div.field", h("label", "Kompatibilitätsdatum"), date),
          h("div.field", h("label", "Kompatibilitäts-Flags (kommagetrennt)"), flags),
        ),
        h(
          "div.row-actions",
          btn("Speichern", {
            small: true,
            kind: "primary",
            icon: "save",
            onClick: async () => {
              await patchSettings({
                compatibility_date: date.value,
                compatibility_flags: flags.value.split(",").map((s) => s.trim()).filter(Boolean),
              });
              toast("Laufzeit-Einstellungen gespeichert", "success");
            },
          }),
        ),
        h(
          "div.setting-line",
          h("div", h("strong", "Workers Logs (Observability)"), h("div.muted.small", "Speichert Logs dauerhaft im Cloudflare-Dashboard.")),
          toggle(settings?.observability?.enabled, async (on) => {
            await patchSettings({ observability: { enabled: on } });
            toast(on ? "Logs aktiviert" : "Logs deaktiviert", "success");
          }),
        ),
      ),
    );

    // ---- Gefahrenzone ----
    wrap.append(
      h(
        "section.card.danger-zone",
        h("h3", "Gefahrenzone"),
        h(
          "div.setting-line",
          h("div", h("strong", "Worker löschen"), h("div.muted.small", "Löscht den Worker samt Code, Variablen und Routen endgültig.")),
          btn("Löschen", {
            kind: "danger",
            icon: "trash",
            onClick: async () => {
              if (!(await confirmDialog({ title: "Worker endgültig löschen?", message: "Das kann nicht rückgängig gemacht werden.", danger: true, confirmLabel: "Endgültig löschen", typeToConfirm: name }))) return;
              await cf(`${base}`, { method: "DELETE", query: { force: "true" } });
              app.setLeaveGuard(null);
              toast(`Worker „${name}“ gelöscht`, "success");
              app.navigate("#/workers");
            },
          }),
        ),
      ),
    );
  }
  await draw();
  return wrap;
}

async function addBinding(ctx, others, vars, patchSettings) {
  const { acc } = ctx;
  const [kv, d1, r2, scripts] = await Promise.all([
    cfAll(`accounts/${acc}/storage/kv/namespaces`, { query: { per_page: 100 } }).catch(() => []),
    cfAll(`accounts/${acc}/d1/database`, { query: { per_page: 100 } }).catch(() => []),
    cf(`accounts/${acc}/r2/buckets`).then((r) => r?.buckets || []).catch(() => []),
    cf(`accounts/${acc}/workers/scripts`).catch(() => []),
  ]);
  const opts = {
    kv_namespace: kv.map((n) => ({ value: n.id, label: n.title })),
    d1: d1.map((d) => ({ value: d.uuid, label: d.name })),
    r2_bucket: r2.map((b) => ({ value: b.name, label: b.name })),
    service: (scripts || []).filter((s) => s.id !== ctx.name).map((s) => ({ value: s.id, label: s.id })),
  };
  const v = await formModal({
    title: "Bindung hinzufügen",
    fields: [
      { name: "type", label: "Typ", type: "select", options: [
        { value: "kv_namespace", label: "KV-Namespace" },
        { value: "d1", label: "D1-Datenbank" },
        { value: "r2_bucket", label: "R2-Bucket" },
        { value: "service", label: "Anderer Worker (Service)" },
        { value: "ai", label: "Workers AI" },
      ] },
      { name: "name", label: "Variablenname im Code", required: true, mono: true, placeholder: "DB" },
      { name: "kv_namespace", label: "Namespace", type: "select", options: opts.kv_namespace, showIf: (x) => x.type === "kv_namespace" },
      { name: "d1", label: "Datenbank", type: "select", options: opts.d1, showIf: (x) => x.type === "d1" },
      { name: "r2_bucket", label: "Bucket", type: "select", options: opts.r2_bucket, showIf: (x) => x.type === "r2_bucket" },
      { name: "service", label: "Worker", type: "select", options: opts.service, showIf: (x) => x.type === "service" },
    ],
    submitLabel: "Hinzufügen & deployen",
    onSubmit: async (v) => {
      const n = v.name.trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) throw new Error("Ungültiger Name");
      if ([...others, ...vars].some((b) => b.name === n)) throw new Error("Name bereits vergeben");
      let binding;
      if (v.type === "kv_namespace") binding = { type: "kv_namespace", name: n, namespace_id: v.kv_namespace };
      else if (v.type === "d1") binding = { type: "d1", name: n, id: v.d1 };
      else if (v.type === "r2_bucket") binding = { type: "r2_bucket", name: n, bucket_name: v.r2_bucket };
      else if (v.type === "service") binding = { type: "service", name: n, service: v.service, environment: "production" };
      else binding = { type: "ai", name: n };
      if (["kv_namespace", "d1", "r2_bucket", "service"].includes(v.type) && !v[v.type]) throw new Error("Bitte ein Ziel auswählen (keins vorhanden?)");
      const varBindings = vars.map((x) => (x.type === "json" ? { type: "json", name: x.name, json: JSON.parse(x.value || "null") } : { type: "plain_text", name: x.name, text: x.value }));
      await patchBindings(acc, name, others, [...varBindings, binding]);
      return true;
    },
  });
  if (v) toast("Bindung hinzugefügt", "success");
  return Boolean(v);
}

// ---------------------------------------------------------------------------
// Trigger: workers.dev, eigene Domains, Cron
// ---------------------------------------------------------------------------
async function triggersTab(ctx) {
  const { acc, name, workerUrl } = ctx;
  const base = `accounts/${acc}/workers/scripts/${enc(name)}`;
  const wrap = h("div.stack");

  // workers.dev
  const sub = await cf(`${base}/subdomain`).catch(() => null);
  wrap.append(
    h(
      "section.card",
      h("h3", "workers.dev-URL"),
      h(
        "div.setting-line",
        h("div", workerUrl ? link(workerUrl, workerUrl, true) : h("span.muted", "Für dieses Konto ist keine workers.dev-Subdomain eingerichtet.")),
        sub
          ? toggle(sub.enabled, async (on) => {
              await cf(`${base}/subdomain`, { method: "POST", json: { enabled: on } });
              toast(on ? "workers.dev-URL aktiviert" : "workers.dev-URL deaktiviert", "success");
            })
          : null,
      ),
    ),
  );

  // Eigene Domains
  const domainsHost = h("div");
  async function drawDomains() {
    domainsHost.innerHTML = "";
    try {
      const domains = await cf(`accounts/${acc}/workers/domains`, { query: { service: name } });
      domainsHost.append(
        table(
          [
            { label: "Domain", render: (d) => link(`https://${d.hostname}`, d.hostname, true) },
            { label: "Zone", key: "zone_name" },
            {
              label: "",
              class: "right",
              render: (d) =>
                btn("", {
                  small: true,
                  kind: "ghost",
                  icon: "trash",
                  title: "Entfernen",
                  onClick: async () => {
                    if (!(await confirmDialog({ title: "Domain entfernen?", message: d.hostname, danger: true, confirmLabel: "Entfernen" }))) return;
                    await cf(`accounts/${acc}/workers/domains/${enc(d.id)}`, { method: "DELETE" });
                    drawDomains();
                  },
                }),
            },
          ],
          (domains || []).filter((d) => d.service === name),
          { empty: "Keine eigene Domain verbunden" },
        ),
      );
    } catch (err) {
      domainsHost.append(h("p.muted.small", describeError(err)));
    }
  }
  wrap.append(
    h(
      "section.card",
      h(
        "div.card-head",
        h("h3", "Eigene Domains"),
        btn("Domain verbinden", {
          small: true,
          icon: "plus",
          onClick: async () => {
            const zones = await app.cached("zones", () => cfAll("zones", { query: { per_page: 50, "account.id": acc } }));
            if (!zones.length) throw new Error("Keine Domain (Zone) in diesem Konto gefunden.");
            const v = await formModal({
              title: "Eigene Domain verbinden",
              fields: [
                { name: "zone", label: "Domain (Zone)", type: "select", options: zones.map((z) => ({ value: z.id, label: z.name })) },
                { name: "hostname", label: "Hostname", required: true, mono: true, placeholder: "app.meinedomain.de", help: "Muss zur gewählten Zone gehören. DNS & Zertifikat richtet Cloudflare automatisch ein." },
              ],
              onSubmit: async (v) => {
                await cf(`accounts/${acc}/workers/domains`, { method: "PUT", json: { hostname: v.hostname.trim(), service: name, zone_id: v.zone, environment: "production" } });
              },
            });
            if (v) {
              toast("Domain verbunden", "success");
              drawDomains();
            }
          },
        }),
      ),
      domainsHost,
      h("p.muted.small", "Routen (z. B. meinedomain.de/api/*) verwaltest du unter ", h("a", { href: "#/zones" }, "Domains & DNS"), " → Zone → Worker-Routen."),
    ),
  );
  drawDomains();

  // Cron
  const cronHost = h("div");
  async function drawCron() {
    cronHost.innerHTML = "";
    let schedules = [];
    try {
      const res = await cf(`${base}/schedules`);
      schedules = res?.schedules || [];
    } catch (err) {
      cronHost.append(h("p.muted.small", describeError(err)));
      return;
    }
    const rows = h("div.var-rows");
    const addRow = (value = "") => {
      const input = h("input.input.mono", { value, placeholder: "*/5 * * * *" });
      const row = h("div.cron-row", input, btn("", { small: true, kind: "ghost", icon: "trash", onClick: () => row.remove() }));
      row._get = () => input.value.trim();
      rows.append(row);
    };
    schedules.forEach((s) => addRow(s.cron));
    cronHost.append(
      rows,
      h(
        "div.row-actions",
        btn("Zeitplan", { small: true, icon: "plus", onClick: () => addRow("") }),
        btn("Speichern", {
          small: true,
          kind: "primary",
          icon: "save",
          onClick: async () => {
            const list = [...rows.children].map((r) => r._get()).filter(Boolean).map((cron) => ({ cron }));
            await cf(`${base}/schedules`, { method: "PUT", json: list });
            toast("Cron-Trigger gespeichert", "success");
            drawCron();
          },
        }),
      ),
    );
  }
  wrap.append(
    h(
      "section.card",
      h("h3", "Cron-Trigger (Zeitpläne)"),
      h("p.muted.small", "Ruft den ", h("code", "scheduled()"), "-Handler deines Workers regelmäßig auf. Format: Minute Stunde Tag Monat Wochentag (UTC). Beispiel: ", h("code", "0 8 * * *"), " = täglich 8:00 UTC."),
      cronHost,
    ),
  );
  drawCron();
  return wrap;
}

// ---------------------------------------------------------------------------
// Versionen & Deployments
// ---------------------------------------------------------------------------
async function versionsTab(ctx) {
  const { acc, name, tabs: t } = ctx;
  const base = `accounts/${acc}/workers/scripts/${enc(name)}`;
  const [deps, vers] = await Promise.all([cf(`${base}/deployments`).catch(() => null), cf(`${base}/versions`).catch((e) => ({ error: e }))]);
  if (vers?.error) throw vers.error;
  const deployments = deps?.deployments || [];
  const activeMap = new Map();
  for (const v of deployments[0]?.versions || []) activeMap.set(v.version_id, v.percentage);
  const items = vers?.items || [];

  return h(
    "div.stack",
    h(
      "section.card",
      h("h3", "Versionen"),
      h("p.muted.small", "Jeder Deploy erzeugt eine Version. Mit „Aktivieren“ machst du eine ältere Version sofort wieder live (Rollback)."),
      table(
        [
          { label: "#", render: (v) => h("strong", v.number ?? "–") },
          { label: "Version", render: (v) => h("code.small", v.id.slice(0, 8)) },
          { label: "Erstellt", render: (v) => fmtDate(v.metadata?.created_on) },
          { label: "Quelle", render: (v) => badge(v.metadata?.source || "–") },
          { label: "Von", render: (v) => h("span.small", v.metadata?.author_email || "–") },
          { label: "Notiz", render: (v) => h("span.small", v.annotations?.["workers/message"] || v.annotations?.["workers/tag"] || "") },
          { label: "Status", render: (v) => (activeMap.has(v.id) ? badge(`live ${activeMap.get(v.id)}%`, "green") : "") },
          {
            label: "",
            class: "right nowrap",
            render: (v) =>
              h(
                "div.row-actions",
                btn("Code", { small: true, icon: "eye", onClick: () => showVersionCode(ctx, v) }),
                activeMap.get(v.id) === 100
                  ? null
                  : btn("Aktivieren", {
                      small: true,
                      icon: "undo",
                      onClick: async () => {
                        if (!(await confirmDialog({ title: `Version #${v.number} aktivieren?`, message: "Diese Version wird sofort für 100 % des Traffics live geschaltet." }))) return;
                        await cf(`${base}/deployments`, { method: "POST", json: { strategy: "percentage", versions: [{ version_id: v.id, percentage: 100 }] } });
                        toast(`Version #${v.number} ist jetzt live`, "success");
                        t.reload("versions");
                        t.reload("code");
                      },
                    }),
              ),
          },
        ],
        items,
        { empty: "Keine Versionen gefunden" },
      ),
    ),
    deployments.length
      ? h(
          "section.card",
          h("h3", "Deployments"),
          table(
            [
              { label: "Zeit", render: (d) => fmtDate(d.created_on) },
              { label: "Quelle", render: (d) => badge(d.source || "–") },
              { label: "Versionen", render: (d) => (d.versions || []).map((v) => h("div.small", h("code", v.version_id.slice(0, 8)), ` · ${v.percentage}%`)) },
              { label: "Von", render: (d) => h("span.small", d.author_email || "–") },
            ],
            deployments.slice(0, 20),
          ),
        )
      : null,
  );
}

async function showVersionCode(ctx, v) {
  const host = h("div.modal-editor");
  modal({ title: `Code von Version #${v.number}`, wide: true, body: host, actions: [{ label: "Schließen" }] });
  host.append(spinner());
  try {
    const res = await cfRaw(`accounts/${ctx.acc}/workers/scripts/${enc(ctx.name)}/content/v2`, { query: { version: v.id } });
    if (!res.ok) throw await readApiError(res);
    let text;
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("multipart/form-data")) {
      const form = await res.formData();
      const parts = [];
      for (const [k, val] of form.entries()) parts.push(`// ===== ${k} =====\n${typeof val === "string" ? val : await val.text()}`);
      text = parts.join("\n\n");
    } else text = await res.text();
    const editor = await createEditor(host, { value: text, language: "javascript", readOnly: true });
    const obs = new MutationObserver(() => {
      if (!host.isConnected) {
        editor.dispose();
        obs.disconnect();
      }
    });
    obs.observe(document.body, { childList: true });
  } catch (err) {
    host.innerHTML = "";
    host.append(h("div.error-box", describeError(err)));
  }
}

// ---------------------------------------------------------------------------
// Live-Logs (Tail)
// ---------------------------------------------------------------------------
async function logsTab(ctx) {
  const { acc, name, cleanups } = ctx;
  const base = `accounts/${acc}/workers/scripts/${enc(name)}`;
  let ws = null;
  let tail = null;
  let count = 0;
  const out = h("div.log-output");
  const state = h("span.muted.small", "Gestoppt");
  const filter = h("input.input.input-sm", { type: "search", placeholder: "Filter …" });
  const autoscroll = h("input", { type: "checkbox", checked: true });
  const startBtn = btn("Start", { kind: "primary", small: true, icon: "play", onClick: () => (ws ? stop() : start()) });

  function line(cls, ...parts) {
    const el = h(`div.log-line.${cls}`, ...parts);
    const q = filter.value.trim().toLowerCase();
    if (q && !el.textContent.toLowerCase().includes(q)) el.hidden = true;
    out.append(el);
    while (out.childElementCount > 2000) out.firstChild.remove();
    if (autoscroll.checked) out.scrollTop = out.scrollHeight;
  }
  filter.addEventListener("input", () => {
    const q = filter.value.trim().toLowerCase();
    for (const el of out.children) el.hidden = q && !el.textContent.toLowerCase().includes(q);
  });

  function fmtTime(ts) {
    return new Date(ts || Date.now()).toLocaleTimeString("de-DE", { hour12: false });
  }

  function handleEvent(ev) {
    count++;
    const time = h("span.log-time", fmtTime(ev.eventTimestamp));
    const outcome = ev.outcome && ev.outcome !== "ok" ? h("span.badge.badge-red", ev.outcome) : null;
    if (ev.event?.request) {
      const r = ev.event.request;
      let path = r.url;
      try {
        const u = new URL(r.url);
        path = u.pathname + u.search;
      } catch {
        /* egal */
      }
      const status = ev.event.response?.status;
      line("log-req", time, h("span.log-method", r.method), h("span.log-url", path), status ? h(`span.log-status.s${String(status)[0]}`, String(status)) : null, outcome);
    } else if (ev.event?.cron) {
      line("log-req", time, h("span.log-method", "CRON"), h("span.log-url", ev.event.cron), outcome);
    } else {
      line("log-req", time, h("span.log-method", "EVENT"), outcome || h("span", ev.outcome || ""));
    }
    for (const l of ev.logs || []) {
      const msg = (l.message || []).map((m) => (typeof m === "string" ? m : JSON.stringify(m))).join(" ");
      line(`log-${l.level || "log"}`, h("span.log-time", fmtTime(l.timestamp)), h("span.log-level", l.level || "log"), h("span.log-msg", msg));
    }
    for (const ex of ev.exceptions || []) {
      line("log-error", h("span.log-time", fmtTime(ex.timestamp)), h("span.log-level", "Fehler"), h("span.log-msg", `${ex.name}: ${ex.message}`));
    }
    state.textContent = `Verbunden · ${count} Ereignisse`;
  }

  async function start() {
    state.textContent = "Verbinde …";
    try {
      tail = await cf(`${base}/tails`, { method: "POST", json: {} });
    } catch (err) {
      state.textContent = "Fehler";
      line("log-error", h("span.log-msg", describeError(err)));
      return;
    }
    try {
      ws = new WebSocket(tail.url, "trace-v1");
    } catch (err) {
      state.textContent = "Fehler";
      line("log-error", h("span.log-msg", `WebSocket: ${err.message}`));
      return;
    }
    startBtn.querySelector("span:last-child").textContent = "Stopp";
    startBtn.classList.replace("btn-primary", "btn-danger");
    ws.onopen = () => {
      state.textContent = "Verbunden – warte auf Anfragen …";
      line("log-info", h("span.log-msg", `Live-Logs gestartet. Rufe deinen Worker auf, um Ereignisse zu sehen.`));
      try {
        ws.send(JSON.stringify({ filters: [], debug: false }));
      } catch {
        /* egal */
      }
    };
    ws.onmessage = async (msg) => {
      try {
        const text = typeof msg.data === "string" ? msg.data : await msg.data.text();
        handleEvent(JSON.parse(text));
      } catch {
        /* ungültige Nachricht */
      }
    };
    ws.onerror = () => line("log-error", h("span.log-msg", "Verbindungsfehler beim Log-Stream."));
    ws.onclose = () => {
      if (ws) stop(true);
    };
  }

  async function stop(remote = false) {
    const socket = ws;
    ws = null;
    try {
      socket && socket.close();
    } catch {
      /* egal */
    }
    if (tail) {
      cf(`${base}/tails/${enc(tail.id)}`, { method: "DELETE" }).catch(() => {});
      tail = null;
    }
    state.textContent = remote ? "Verbindung beendet" : "Gestoppt";
    startBtn.querySelector("span:last-child").textContent = "Start";
    startBtn.classList.replace("btn-danger", "btn-primary");
  }
  cleanups.push(() => ws && stop());

  return h(
    "section.card.logs-card",
    h(
      "div.card-head",
      h("div", h("h3", "Live-Logs"), state),
      h(
        "div.row-actions",
        filter,
        h("label.check.small", autoscroll, h("span", "Mitscrollen")),
        btn("Leeren", { small: true, kind: "ghost", onClick: () => (out.innerHTML = "") }),
        startBtn,
      ),
    ),
    h("p.muted.small", "Zeigt Anfragen, ", h("code", "console.log"), "-Ausgaben und Fehler deines Workers in Echtzeit."),
    out,
  );
}

export { loadWorkerCode };
