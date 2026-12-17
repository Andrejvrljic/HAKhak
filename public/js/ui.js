// Kleine UI-Bibliothek ohne Abhängigkeiten.
import { describeError } from "./api.js";

/** Element bauen: h("div.klasse#id", {attr}, kinder...) */
export function h(tag, attrs, ...children) {
  const m = /^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i.exec(tag) || [];
  const el = document.createElement(m[1] || "div");
  for (const part of (m[2] || "").match(/[.#][\w-]+/g) || []) {
    if (part[0] === ".") el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "class") el.className += (el.className ? " " : "") + v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k in el && typeof v !== "string") el[k] = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  worker: '<path d="M8 6l-6 6 6 6"/><path d="M16 6l6 6-6 6"/><path d="M14 4l-4 16"/>',
  pages: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><circle cx="6.5" cy="6.5" r=".5"/>',
  db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  kv: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  bucket: '<path d="M4 7h16l-2 13H6z"/><path d="M8 7a4 4 0 0 1 8 0"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L20 3M16 7l3 3M14 9l2 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.5L20 16"/><path d="M20 20v-4h-4"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v6H4V6h6"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  rocket: '<path d="M5 15c-1.5 1.5-2 5-2 5s3.5-.5 5-2"/><path d="M9 15l-3-3 6-8c3-1 6-1 8 0 1 2 1 5 0 8l-8 6z"/><circle cx="15" cy="9" r="1.5"/>',
  logs: '<path d="M4 5h16M4 10h10M4 15h16M4 20h8"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  logout: '<path d="M15 4h4v16h-4"/><path d="M10 8l-4 4 4 4M6 12h10"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.3c2.1.7 3.5 2.8 3.5 5.7"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
};

export function icon(name, size = 16) {
  const span = document.createElement("span");
  span.className = "icon";
  span.innerHTML = `<svg width="${Number(size) || 16}" height="${Number(size) || 16}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
  return span;
}

/** Button: btn("Text", {icon, kind: primary|danger|ghost, small, onClick, title}) */
export function btn(label, opts = {}) {
  const { icon: ic, kind = "", small, onClick, title, disabled, type = "button" } = opts;
  const b = h(
    `button.btn${kind ? `.btn-${kind}` : ""}${small ? ".btn-sm" : ""}`,
    { type, disabled, "aria-label": !label ? title : undefined },
    ic ? icon(ic, small ? 14 : 16) : null,
    label ? h("span", label) : null,
  );
  if (title) b.title = title;
  if (onClick) {
    b.addEventListener("click", async (e) => {
      if (b.classList.contains("is-busy")) return;
      const result = onClick(e);
      if (result && typeof result.then === "function") {
        b.classList.add("is-busy");
        b.disabled = true;
        try {
          await result;
        } catch (err) {
          toast(describeError(err), "error");
        } finally {
          b.classList.remove("is-busy");
          b.disabled = false;
        }
      }
    });
  }
  return b;
}

// ---------- Toasts ----------
let toastRoot;
export function toast(message, kind = "info", timeout) {
  if (!toastRoot) {
    toastRoot = h("div.toasts", { role: "status", "aria-live": "polite" });
    document.body.append(toastRoot);
  }
  const el = h(`div.toast.toast-${kind}`, h("span", message), h("button.toast-x", { "aria-label": "Schließen" }, "×"));
  const remove = () => {
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 200);
  };
  el.querySelector(".toast-x").addEventListener("click", remove);
  toastRoot.append(el);
  while (toastRoot.childElementCount > 4) toastRoot.firstChild.remove();
  setTimeout(remove, timeout ?? (kind === "error" ? 9000 : 3500));
}

// ---------- Modals ----------
export function modal({ title, body, actions = [], wide = false, onClose } = {}) {
  const prevFocus = document.activeElement;
  let resolveFn;
  const done = new Promise((r) => (resolveFn = r));
  const footer = h("div.modal-foot");
  const errorBox = h("div.modal-error", { hidden: true });
  const panel = h(
    `div.modal${wide ? ".modal-wide" : ""}`,
    { role: "dialog", "aria-modal": "true", "aria-label": title },
    h("div.modal-head", h("h3", title), h("button.modal-x", { type: "button", "aria-label": "Schließen", onClick: () => close(null) }, "×")),
    h("div.modal-body", body, errorBox),
    footer,
  );
  const overlay = h("div.overlay", panel);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close(null);
  });
  const onKey = (e) => {
    if (e.key === "Escape") close(null);
  };
  document.addEventListener("keydown", onKey);

  function close(value) {
    document.removeEventListener("keydown", onKey);
    overlay.remove();
    if (prevFocus && prevFocus.focus) prevFocus.focus();
    onClose && onClose(value);
    resolveFn(value);
  }
  const api = {
    close,
    setError(msg) {
      errorBox.hidden = !msg;
      errorBox.textContent = msg || "";
    },
    panel,
    done,
  };
  for (const a of actions) {
    footer.append(
      btn(a.label, {
        kind: a.kind,
        icon: a.icon,
        onClick: async () => {
          api.setError("");
          if (!a.onClick) return close(a.value ?? null);
          try {
            const res = await a.onClick(api);
            if (res !== false) close(res === undefined ? a.value ?? true : res);
          } catch (err) {
            api.setError(describeError(err));
          }
        },
      }),
    );
  }
  document.body.append(overlay);
  setTimeout(() => {
    const first = panel.querySelector("input:not([type=hidden]):not([type=checkbox]), textarea, select");
    (first || footer.querySelector(".btn-primary, .btn-danger") || panel).focus?.();
  }, 30);
  return api;
}

export function confirmDialog({ title = "Bist du sicher?", message, confirmLabel = "Bestätigen", danger = false, typeToConfirm } = {}) {
  const input = typeToConfirm ? h("input.input", { placeholder: typeToConfirm, autocomplete: "off" }) : null;
  const m = modal({
    title,
    body: h(
      "div",
      typeof message === "string" ? h("p", message) : message,
      typeToConfirm ? h("p.muted", "Zum Bestätigen tippe: ", h("code", typeToConfirm)) : null,
      input,
    ),
    actions: [
      { label: "Abbrechen", value: false },
      {
        label: confirmLabel,
        kind: danger ? "danger" : "primary",
        onClick: () => {
          if (input && input.value.trim() !== typeToConfirm) throw new Error("Die Eingabe stimmt nicht überein.");
          return true;
        },
      },
    ],
  });
  if (input) input.addEventListener("keydown", (e) => e.key === "Enter" && m.panel.querySelector(".modal-foot .btn:last-child").click());
  return m.done.then((v) => v === true);
}

/**
 * Formular-Dialog. fields: [{name, label, type (text|textarea|select|checkbox|number|password|code), value, options:[{value,label}], placeholder, help, required, mono}]
 * onSubmit(values) darf async sein; wirft es, bleibt der Dialog offen und zeigt den Fehler.
 */
export function formModal({ title, fields, submitLabel = "Speichern", onSubmit, wide, intro, danger }) {
  const inputs = {};
  const form = h("form.form", { onSubmit: (e) => e.preventDefault() });
  if (intro) form.append(typeof intro === "string" ? h("p.muted", intro) : intro);
  for (const f of fields) {
    let input;
    const id = `f_${f.name}_${Math.random().toString(36).slice(2, 7)}`;
    if (f.type === "textarea" || f.type === "code") {
      input = h(`textarea.input${f.type === "code" || f.mono ? ".mono" : ""}`, { id, rows: f.rows || 5, placeholder: f.placeholder || "", spellcheck: "false" });
      input.value = f.value ?? "";
    } else if (f.type === "select") {
      input = h("select.input", { id }, (f.options || []).map((o) => h("option", { value: o.value }, o.label ?? o.value)));
      input.value = f.value ?? (f.options?.[0]?.value || "");
    } else if (f.type === "checkbox") {
      input = h("input", { id, type: "checkbox" });
      input.checked = Boolean(f.value);
    } else {
      input = h(`input.input${f.mono ? ".mono" : ""}`, { id, type: f.type || "text", placeholder: f.placeholder || "", autocomplete: "off", spellcheck: "false" });
      input.value = f.value ?? "";
    }
    if (f.required) input.required = true;
    if (f.disabled) input.disabled = true;
    inputs[f.name] = input;
    const row =
      f.type === "checkbox"
        ? h("label.check", { for: id }, input, h("span", f.label))
        : h("div.field", h("label", { for: id }, f.label, f.required ? h("span.req", " *") : null), input);
    if (f.help) row.append(h("div.help", f.help));
    if (f.showIf) {
      const update = () => (row.hidden = !f.showIf(values()));
      setTimeout(() => {
        update();
        form.addEventListener("input", update);
        form.addEventListener("change", update);
      });
    }
    form.append(row);
  }
  function values() {
    const out = {};
    for (const [k, el] of Object.entries(inputs)) out[k] = el.type === "checkbox" ? el.checked : el.value;
    return out;
  }
  const m = modal({
    title,
    wide,
    body: form,
    actions: [
      { label: "Abbrechen", value: null },
      {
        label: submitLabel,
        kind: danger ? "danger" : "primary",
        onClick: async () => {
          const v = values();
          for (const f of fields) {
            if (f.required && !inputs[f.name].closest("[hidden]") && !String(v[f.name]).trim()) {
              inputs[f.name].focus();
              throw new Error(`Bitte „${f.label}“ ausfüllen.`);
            }
          }
          const res = onSubmit ? await onSubmit(v) : v;
          return res === undefined ? v : res;
        },
      },
    ],
  });
  form.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.tagName === "INPUT" && e.target.type !== "checkbox") {
      e.preventDefault();
      m.panel.querySelector(".modal-foot .btn:last-child").click();
    }
  });
  return m.done;
}

// ---------- Darstellung ----------
export function spinner(text = "Lädt …") {
  return h("div.loading", h("span.spin"), h("span", text));
}

export function emptyState(title, text, action) {
  return h("div.empty", h("div.empty-title", title), text ? h("p", text) : null, action || null);
}

export function errorState(err, retry) {
  return h(
    "div.error-box",
    h("strong", "Fehler: "),
    h("span", describeError(err)),
    retry ? h("div", { style: { marginTop: "10px" } }, btn("Erneut versuchen", { small: true, icon: "refresh", onClick: retry })) : null,
  );
}

export function badge(text, kind = "") {
  return h(`span.badge${kind ? `.badge-${kind}` : ""}`, text);
}

export function fmtDate(value) {
  if (!value) return "–";
  const d = new Date(value);
  if (isNaN(d)) return String(value);
  return d.toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtRelative(value) {
  if (!value) return "–";
  const d = new Date(value);
  if (isNaN(d)) return String(value);
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return "gerade eben";
  if (s < 3600) return `vor ${Math.round(s / 60)} Min.`;
  if (s < 86400) return `vor ${Math.round(s / 3600)} Std.`;
  if (s < 86400 * 30) return `vor ${Math.round(s / 86400)} Tagen`;
  return fmtDate(value);
}

export function fmtBytes(n) {
  if (n === undefined || n === null || isNaN(n)) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = Number(n);
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString("de-DE", { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
}

/** Tabelle: columns [{label, render(row) | key, class}] */
export function table(columns, rows, { onRowClick, empty = "Keine Einträge", rowClass } = {}) {
  if (!rows.length) return emptyState(empty);
  return h(
    "div.table-wrap",
    h(
      "table.table",
      h("thead", h("tr", columns.map((c) => h("th", { class: c.class || "" }, c.label)))),
      h(
        "tbody",
        rows.map((row) => {
          const tr = h(
            "tr",
            { class: [onRowClick ? "clickable" : "", rowClass ? rowClass(row) : ""].join(" ").trim() || undefined },
            columns.map((c) => {
              const v = c.render ? c.render(row) : row[c.key];
              return h("td", { class: c.class || "" }, v ?? "–");
            }),
          );
          if (onRowClick) {
            tr.addEventListener("click", (e) => {
              if (e.target.closest("button, a, input, select, label")) return;
              onRowClick(row, e);
            });
          }
          return tr;
        }),
      ),
    ),
  );
}

/** Tabs: [{id, label, icon, render: () => Node|Promise<Node>}] */
export function tabs(items, { initial, onChange } = {}) {
  const bar = h("div.tabs", { role: "tablist" });
  const body = h("div.tab-body");
  const cache = new Map();
  let current = null;
  async function show(id) {
    const item = items.find((i) => i.id === id) || items[0];
    current = item.id;
    for (const b of bar.children) b.classList.toggle("active", b.dataset.id === item.id);
    for (const [cid, node] of cache) node.hidden = cid !== item.id;
    if (!cache.has(item.id) || item.noCache) {
      if (cache.has(item.id)) cache.get(item.id).remove();
      const holder = h("div.tab-pane");
      cache.set(item.id, holder);
      body.append(holder);
      holder.append(spinner());
      try {
        const node = await item.render(holder);
        holder.innerHTML = "";
        if (node) holder.append(node);
      } catch (err) {
        holder.innerHTML = "";
        holder.append(errorState(err));
      }
    }
    onChange && onChange(item.id);
  }
  for (const item of items) {
    bar.append(
      h(
        "button.tab",
        { type: "button", role: "tab", dataset: { id: item.id }, onClick: () => show(item.id) },
        item.icon ? icon(item.icon, 15) : null,
        h("span", item.label),
      ),
    );
  }
  const el = h("div.tabs-container", bar, body);
  show(initial || items[0].id);
  return {
    el,
    show,
    get current() {
      return current;
    },
    reload(id) {
      const node = cache.get(id);
      if (node) node.remove();
      cache.delete(id);
      if (current === id) show(id);
    },
  };
}

export function copyButton(text, label = "") {
  return btn(label, {
    small: true,
    kind: "ghost",
    icon: "copy",
    title: "Kopieren",
    onClick: async () => {
      await navigator.clipboard.writeText(typeof text === "function" ? text() : text);
      toast("In die Zwischenablage kopiert", "success", 1500);
    },
  });
}

export function toggle(checked, onChange, { label, disabled } = {}) {
  const input = h("input", { type: "checkbox", disabled });
  input.checked = Boolean(checked);
  const el = h("label.switch", input, h("span.slider"), label ? h("span.switch-label", label) : null);
  input.addEventListener("change", async () => {
    input.disabled = true;
    try {
      await onChange(input.checked);
    } catch (err) {
      input.checked = !input.checked;
      toast(describeError(err), "error");
    } finally {
      input.disabled = Boolean(disabled);
    }
  });
  return el;
}

export function pageHeader(title, subtitle, actions = []) {
  return h(
    "div.page-head",
    h("div", h("h1", title), subtitle ? h("div.subtitle", subtitle) : null),
    h("div.page-actions", actions),
  );
}

/** Nur sichere Ziele (http/https oder seiteninterne #-Links) – nie javascript:/data:. */
export function safeHref(href) {
  const s = String(href ?? "").trim();
  if (s.startsWith("#/") || s === "#") return s;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

export function link(href, text, external = false) {
  const safe = safeHref(href);
  if (!safe) return h("span", text);
  return h("a", external ? { href: safe, target: "_blank", rel: "noopener noreferrer" } : { href: safe }, text, external ? icon("external", 12) : null);
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
