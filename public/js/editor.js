// Code-Editor: Monaco (wie VS Code) aus dem CDN, mit einfachem Textfeld als Rückfallebene.
import { h } from "./ui.js";

const MONACO_VERSION = "0.52.2";
const MONACO_BASE = `https://cdn.jsdelivr.net/npm/monaco-editor@${MONACO_VERSION}/min`;
// Prüfsumme von vs/loader.js aus dem npm-Paket monaco-editor@0.52.2 – eine veränderte Datei wird nicht ausgeführt.
const MONACO_LOADER_SRI = "sha384-pHG02SG8pId94Np3AbPmBEJ1yPqaH0IkJGLSNGXYmuGhkazT8Lr/57WYpbkGjJtu";

let monacoPromise = null;

export function loadMonaco() {
  if (monacoPromise) return monacoPromise;
  monacoPromise = new Promise((resolve) => {
    if (window.monaco) return resolve(window.monaco);
    const timeout = setTimeout(() => resolve(null), 15000);
    const script = document.createElement("script");
    script.src = `${MONACO_BASE}/vs/loader.js`;
    script.integrity = MONACO_LOADER_SRI;
    script.crossOrigin = "anonymous";
    script.referrerPolicy = "no-referrer";
    script.onerror = () => {
      clearTimeout(timeout);
      resolve(null);
    };
    script.onload = () => {
      try {
        window.MonacoEnvironment = {
          getWorkerUrl() {
            const code = `self.MonacoEnvironment={baseUrl:'${MONACO_BASE}/'};importScripts('${MONACO_BASE}/vs/base/worker/workerMain.js');`;
            return `data:text/javascript;charset=utf-8,${encodeURIComponent(code)}`;
          },
        };
        window.require.config({ paths: { vs: `${MONACO_BASE}/vs` } });
        window.require(
          ["vs/editor/editor.main"],
          () => {
            clearTimeout(timeout);
            const monaco = window.monaco;
            try {
              const ts = monaco.languages.typescript;
              const diag = { noSemanticValidation: true, noSyntaxValidation: false };
              ts.javascriptDefaults.setDiagnosticsOptions(diag);
              ts.typescriptDefaults.setDiagnosticsOptions(diag);
              const compiler = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, allowNonTsExtensions: true, allowJs: true };
              ts.javascriptDefaults.setCompilerOptions(compiler);
              ts.typescriptDefaults.setCompilerOptions(compiler);
              monaco.editor.defineTheme("edge-dark", {
                base: "vs-dark",
                inherit: true,
                rules: [],
                colors: { "editor.background": "#0f1218", "editorGutter.background": "#0f1218" },
              });
            } catch {
              /* optional */
            }
            resolve(monaco);
          },
          () => {
            clearTimeout(timeout);
            resolve(null);
          },
        );
      } catch {
        clearTimeout(timeout);
        resolve(null);
      }
    };
    document.head.append(script);
  });
  return monacoPromise;
}

export function languageFor(name = "", type = "") {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const map = {
    js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
    ts: "typescript", mts: "typescript", tsx: "typescript",
    py: "python", json: "json", map: "json", html: "html", htm: "html", css: "css",
    md: "markdown", sql: "sql", toml: "ini", yaml: "yaml", yml: "yaml", xml: "xml", svg: "xml", txt: "plaintext", sh: "shell",
  };
  if (map[ext]) return map[ext];
  if (type.includes("javascript")) return "javascript";
  if (type.includes("python")) return "python";
  if (type.includes("json")) return "json";
  return "plaintext";
}

/**
 * Erstellt einen Editor mit mehreren Dokumenten.
 * opts: { value, language, readOnly, onChange(docId), onSave(), onRun(), minimal }
 */
export async function createEditor(container, opts = {}) {
  const monaco = await loadMonaco();
  container.innerHTML = "";
  container.classList.add("editor-host");
  const listeners = { change: opts.onChange, save: opts.onSave, run: opts.onRun };
  let activeId = null;

  if (monaco) {
    const editor = monaco.editor.create(container, {
      value: "",
      language: opts.language || "javascript",
      theme: "edge-dark",
      automaticLayout: true,
      readOnly: Boolean(opts.readOnly),
      minimap: { enabled: !opts.minimal && window.innerWidth > 900, renderCharacters: false, maxColumn: 60 },
      fontSize: 13.5,
      fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      scrollBeyondLastLine: false,
      tabSize: 2,
      wordWrap: opts.wordWrap ? "on" : "off",
      lineNumbers: opts.minimal ? "off" : "on",
      renderLineHighlight: opts.minimal ? "none" : "line",
      fixedOverflowWidgets: true,
    });
    const models = new Map();
    const states = new Map();
    let flash = [];
    let flashTimer;
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => listeners.save && listeners.save());
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => listeners.run && listeners.run());
    editor.onDidChangeModelContent(() => listeners.change && listeners.change(activeId));

    const api = {
      kind: "monaco",
      openDoc(id, value, language) {
        if (activeId && models.has(activeId)) states.set(activeId, editor.saveViewState());
        let model = models.get(id);
        if (!model) {
          const uri = monaco.Uri.parse(`file:///${Math.random().toString(36).slice(2, 7)}/${String(id).replace(/(^|\/)\.{1,2}\//g, "$1").replace(/[^\w./-]/g, "_")}`);
          model = monaco.editor.createModel(value ?? "", language || "plaintext", uri);
          models.set(id, model);
        }
        activeId = id;
        editor.setModel(model);
        if (states.has(id)) editor.restoreViewState(states.get(id));
        editor.focus();
      },
      hasDoc: (id) => models.has(id),
      getValue: (id = activeId) => (models.has(id) ? models.get(id).getValue() : ""),
      setValue(value, id = activeId) {
        const model = models.get(id);
        if (model) model.setValue(value);
      },
      renameDoc(oldId, newId, language) {
        const model = models.get(oldId);
        if (!model) return;
        const value = model.getValue();
        model.dispose();
        models.delete(oldId);
        api.openDoc(newId, value, language);
      },
      closeDoc(id) {
        const model = models.get(id);
        if (model) model.dispose();
        models.delete(id);
        states.delete(id);
        if (activeId === id) activeId = null;
      },
      setReadOnly: (ro) => editor.updateOptions({ readOnly: ro }),
      selectedText() {
        const model = editor.getModel();
        const sel = editor.getSelection();
        return model && sel ? model.getValueInRange(sel).split("\n")[0] : "";
      },
      /** Springt zu Zeile/Spalte, markiert den Treffer und lässt die Zeile kurz aufleuchten. */
      reveal(line, col = 1, len = 0) {
        const model = editor.getModel();
        if (!model) return;
        const ln = Math.max(1, Math.min(line, model.getLineCount()));
        editor.revealLineInCenter(ln);
        editor.setSelection(new monaco.Range(ln, col, ln, col + len));
        flash = editor.deltaDecorations(flash, [
          { range: new monaco.Range(ln, 1, ln, 1), options: { isWholeLine: true, className: "line-flash", overviewRuler: { color: "#ff8a3d", position: 4 } } },
        ]);
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => (flash = editor.deltaDecorations(flash, [])), 2500);
        editor.focus();
      },
      focus: () => editor.focus(),
      layout: () => editor.layout(),
      dispose() {
        for (const m of models.values()) m.dispose();
        models.clear();
        editor.dispose();
      },
      on(event, fn) {
        listeners[event] = fn;
      },
    };
    if (opts.value !== undefined) api.openDoc("main", opts.value, opts.language);
    return api;
  }

  // ---- Rückfallebene: Textfeld ----
  const area = h("textarea.code-fallback", { spellcheck: "false", wrap: opts.wordWrap ? "soft" : "off" });
  area.readOnly = Boolean(opts.readOnly);
  container.append(area);
  const docs = new Map();
  area.addEventListener("input", () => {
    if (activeId !== null) docs.set(activeId, area.value);
    listeners.change && listeners.change(activeId);
  });
  area.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      listeners.save && listeners.save();
    } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      listeners.run && listeners.run();
    } else if (e.key === "Tab" && !area.readOnly) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en } = area;
      area.setRangeText("  ", s, en, "end");
      area.dispatchEvent(new Event("input"));
    }
  });
  const api = {
    kind: "textarea",
    openDoc(id, value) {
      if (!docs.has(id)) docs.set(id, value ?? "");
      activeId = id;
      area.value = docs.get(id);
      area.focus();
    },
    hasDoc: (id) => docs.has(id),
    getValue: (id = activeId) => docs.get(id) ?? "",
    setValue(value, id = activeId) {
      docs.set(id, value);
      if (id === activeId) area.value = value;
    },
    renameDoc(oldId, newId) {
      const v = docs.get(oldId);
      docs.delete(oldId);
      api.openDoc(newId, v);
    },
    closeDoc(id) {
      docs.delete(id);
      if (activeId === id) activeId = null;
    },
    setReadOnly: (ro) => (area.readOnly = ro),
    selectedText: () => area.value.slice(area.selectionStart, area.selectionEnd).split("\n")[0],
    reveal(line, col = 1, len = 0) {
      const lines = area.value.split("\n");
      let offset = 0;
      for (let i = 0; i < Math.min(line - 1, lines.length); i++) offset += lines[i].length + 1;
      offset += col - 1;
      area.focus();
      area.setSelectionRange(offset, offset + len);
      const lineHeight = parseFloat(getComputedStyle(area).lineHeight) || 20;
      area.scrollTop = Math.max(0, (line - 5) * lineHeight);
    },
    focus: () => area.focus(),
    layout() {},
    dispose: () => area.remove(),
    on(event, fn) {
      listeners[event] = fn;
    },
  };
  if (opts.value !== undefined) api.openDoc("main", opts.value, opts.language);
  return api;
}
