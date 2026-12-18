// Einstiegspunkt: Anmeldung, Layout, Router.
import { store } from "./store.js";
import { verifyProfile, describeError, cf, checkLogin } from "./api.js";
import { h, icon, toast, spinner, errorState, btn } from "./ui.js";
import { renderLogin, renderTokens } from "./views/tokens.js";
import { renderOverview } from "./views/overview.js";
import { renderWorkers } from "./views/workers.js";
import { renderWorkerDetail } from "./views/worker-detail.js";
import { renderPages, renderPagesDetail } from "./views/pages.js";
import { renderD1, renderD1Detail } from "./views/d1.js";
import { renderKV, renderKVDetail } from "./views/kv.js";
import { renderR2 } from "./views/r2.js";
import { renderZones, renderZoneDetail } from "./views/zones.js";
import { renderSearch } from "./views/search.js";
import { renderSecurity } from "./views/security.js";
import { renderPlayers } from "./views/players.js";

const NAV = [
  { hash: "#/", label: "Übersicht", icon: "home", match: /^\/$/ },
  { hash: "#/suche", label: "Suche", icon: "search", match: /^\/suche/ },
  { hash: "#/spieler", label: "Spieler & Admins", icon: "users", match: /^\/spieler/ },
  { hash: "#/workers", label: "Workers", icon: "worker", match: /^\/workers/ },
  { hash: "#/pages", label: "Pages", icon: "pages", match: /^\/pages/ },
  { hash: "#/d1", label: "D1-Datenbanken", icon: "db", match: /^\/d1/ },
  { hash: "#/kv", label: "KV-Speicher", icon: "kv", match: /^\/kv/ },
  { hash: "#/r2", label: "R2-Buckets", icon: "bucket", match: /^\/r2/ },
  { hash: "#/zones", label: "Domains & DNS", icon: "globe", match: /^\/zones/ },
  { hash: "#/tokens", label: "API-Tokens", icon: "key", match: /^\/tokens/ },
  { hash: "#/sicherheit", label: "Sicherheit", icon: "shield", match: /^\/sicherheit/ },
];

const ROUTES = [
  [/^\/$/, renderOverview],
  [/^\/workers$/, renderWorkers],
  [/^\/workers\/([^/]+)$/, renderWorkerDetail],
  [/^\/pages$/, renderPages],
  [/^\/pages\/([^/]+)$/, renderPagesDetail],
  [/^\/d1$/, renderD1],
  [/^\/d1\/([^/]+)$/, renderD1Detail],
  [/^\/kv$/, renderKV],
  [/^\/kv\/([^/]+)$/, renderKVDetail],
  [/^\/r2$/, renderR2],
  [/^\/zones$/, renderZones],
  [/^\/zones\/([^/]+)$/, renderZoneDetail],
  [/^\/tokens$/, renderTokens],
  [/^\/suche$/, renderSearch],
  [/^\/spieler$/, renderPlayers],
  [/^\/sicherheit$/, renderSecurity],
];

export const app = {
  profile: null,
  accounts: [],
  accountId: null,
  leaveGuard: null,
  cleanup: null,
  _cache: new Map(),
  _lastHash: "",
  _skipNextRoute: false,

  get account() {
    return this.accounts.find((a) => a.id === this.accountId) || null;
  },

  /** Konto-ID oder Fehler, falls das Token keinen Kontozugriff hat. */
  requireAccount() {
    if (!this.accountId) throw new Error("Dieses Token hat keinen Zugriff auf ein Cloudflare-Konto (Berechtigung „Account Settings: Read“ fehlt).");
    return this.accountId;
  },

  /** Einfacher Cache pro Konto, z. B. für die workers.dev-Subdomain oder Zonenliste. */
  async cached(key, loader, maxAgeMs = 60_000) {
    const k = `${this.profile?.id}:${this.accountId}:${key}`;
    const hit = this._cache.get(k);
    if (hit && Date.now() - hit.t < maxAgeMs) return hit.v;
    const v = await loader();
    this._cache.set(k, { v, t: Date.now() });
    return v;
  },
  invalidate(key) {
    for (const k of this._cache.keys()) if (!key || k.endsWith(`:${key}`)) this._cache.delete(k);
  },

  async workersSubdomain() {
    return this.cached("subdomain", async () => {
      try {
        const res = await cf(`accounts/${this.requireAccount()}/workers/subdomain`);
        return res?.subdomain || null;
      } catch {
        return null;
      }
    }, 10 * 60_000);
  },

  navigate(hash) {
    if (location.hash === hash) route();
    else location.hash = hash;
  },

  /** Schutz vor Verlassen mit ungespeicherten Änderungen. fn() => true wenn "dirty". */
  setLeaveGuard(fn) {
    this.leaveGuard = fn;
  },

  setTitle(title) {
    document.title = title ? `${title} · Edge Studio` : "Edge Studio";
  },

  async switchProfile(id) {
    store.setActiveProfile(id);
    store.setActiveAccountId(null);
    this._cache.clear();
    location.hash = "#/";
    await boot();
  },

  switchAccount(id) {
    if (this.leaveGuard && this.leaveGuard() && !confirm("Ungespeicherte Änderungen verwerfen?")) {
      renderShell();
      return;
    }
    this.leaveGuard = null;
    this.accountId = id;
    store.setActiveAccountId(id);
    location.hash = "#/";
    route();
    renderAccountSelect();
  },

  boot: () => boot(),
};

const root = document.getElementById("app");
let viewEl = null;
let accountSelectHost = null;

function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = raw.split("?");
  return { path: path || "/", query: new URLSearchParams(qs || "") };
}

async function route() {
  if (!viewEl) return;
  const { path, query } = parseHash();
  for (const a of document.querySelectorAll(".nav a")) {
    const item = NAV.find((n) => n.hash === a.getAttribute("href"));
    a.classList.toggle("active", Boolean(item && item.match.test(path)));
  }
  document.body.classList.remove("nav-open");

  if (typeof app.cleanup === "function") {
    try {
      app.cleanup();
    } catch {
      /* egal */
    }
  }
  app.cleanup = null;
  app.leaveGuard = null;
  app._lastHash = location.hash;

  const fresh = h("div.view");
  viewEl.replaceWith(fresh);
  viewEl = fresh;

  for (const [re, fn] of ROUTES) {
    const m = re.exec(path);
    if (!m) continue;
    const params = m.slice(1).map((p) => decodeURIComponent(p));
    fresh.append(spinner());
    try {
      const cleanup = await fn(fresh, params, query);
      if (fresh === viewEl && typeof cleanup === "function") app.cleanup = cleanup;
      else if (typeof cleanup === "function") cleanup();
    } catch (err) {
      if (fresh !== viewEl) return;
      fresh.innerHTML = "";
      fresh.append(errorState(err, () => route()));
    }
    return;
  }
  fresh.innerHTML = "";
  fresh.append(h("div.empty", h("div.empty-title", "Seite nicht gefunden"), h("a", { href: "#/" }, "Zur Übersicht")));
}

window.addEventListener("hashchange", () => {
  if (app._skipNextRoute) {
    app._skipNextRoute = false;
    return;
  }
  if (app.leaveGuard && app.leaveGuard()) {
    if (!confirm("Es gibt ungespeicherte Änderungen. Trotzdem verlassen?")) {
      app._skipNextRoute = true;
      history.replaceState(null, "", app._lastHash || "#/");
      app._skipNextRoute = false;
      return;
    }
  }
  route();
});

window.addEventListener("beforeunload", (e) => {
  if (app.leaveGuard && app.leaveGuard()) {
    e.preventDefault();
    e.returnValue = "";
  }
});

function renderAccountSelect() {
  if (!accountSelectHost) return;
  accountSelectHost.innerHTML = "";
  if (!app.accounts.length) {
    accountSelectHost.append(h("span.muted.small", "Kein Kontozugriff"));
    return;
  }
  const select = h(
    "select.input.input-sm",
    { "aria-label": "Konto wählen", onChange: (e) => app.switchAccount(e.target.value) },
    app.accounts.map((a) => h("option", { value: a.id }, a.name)),
  );
  select.value = app.accountId;
  accountSelectHost.append(h("span.muted.small", "Konto"), select);
}

function renderShell() {
  root.innerHTML = "";
  const profiles = store.getProfiles();
  const profileSelect = h(
    "select.input.input-sm",
    {
      "aria-label": "Token wählen",
      onChange: (e) => {
        if (e.target.value === "__manage") {
          e.target.value = app.profile.id;
          location.hash = "#/tokens";
        } else app.switchProfile(e.target.value);
      },
    },
    profiles.map((p) => h("option", { value: p.id }, p.name)),
    h("option", { value: "__manage" }, "➕ Token verwalten …"),
  );
  profileSelect.value = app.profile.id;

  accountSelectHost = h("div.topbar-group");
  renderAccountSelect();

  const sidebar = h(
    "aside.sidebar",
    h("a.brand", { href: "#/" }, h("span.brand-mark", icon("bolt", 18)), h("span", "Edge Studio")),
    h(
      "nav.nav",
      NAV.map((n) => h("a", { href: n.hash }, icon(n.icon, 17), h("span", n.label))),
    ),
    h(
      "div.sidebar-foot",
      h("div.small.muted", "Angemeldet mit"),
      h("div.profile-name", app.profile.name),
      app.session?.protected
        ? btn("Seite sperren", {
            small: true,
            kind: "ghost",
            icon: "lock",
            title: "Abmelden von dieser Seite – zum Öffnen braucht man wieder das Passwort",
            onClick: lockPage,
          })
        : null,
      btn("Token abmelden", {
        small: true,
        kind: "ghost",
        icon: "logout",
        onClick: () => {
          if (!app.profile.remember) store.removeProfile(app.profile.id);
          localStorage.removeItem("edgestudio.activeProfile");
          sessionStorage.removeItem("edgestudio.activeProfile");
          location.hash = "#/";
          boot({ forceLogin: true });
        },
      }),
    ),
  );

  const topSearch = h("input.input.input-sm", { type: "search", placeholder: "Suchen … z. B. admin", "aria-label": "Überall suchen", spellcheck: "false" });
  const searchForm = h(
    "form.top-search",
    {
      onSubmit: (e) => {
        e.preventDefault();
        const q = topSearch.value.trim();
        app.navigate(q ? `#/suche?q=${encodeURIComponent(q)}` : "#/suche");
        topSearch.value = "";
        topSearch.blur();
      },
    },
    h("div.search", icon("search", 14), topSearch),
  );
  const topbar = h(
    "header.topbar",
    h("button.btn.btn-ghost.menu-btn", { type: "button", "aria-label": "Menü", onClick: () => document.body.classList.toggle("nav-open") }, icon("menu", 18)),
    accountSelectHost,
    searchForm,
    h("div.topbar-spacer"),
    h("div.topbar-group", h("span.muted.small", "Token"), profileSelect),
  );

  viewEl = h("div.view");
  const unprotected =
    app.session && !app.session.protected && !isLocalHost()
      ? h("div.sec-banner", "⚠ Diese Seite ist nicht durch ein Passwort geschützt – jeder mit dem Link kann sie öffnen. ", h("a", { href: "#/sicherheit" }, "Jetzt Passwort festlegen →"))
      : null;
  root.append(h("div.app", sidebar, h("div.main-col", topbar, unprotected, h("main.main", viewEl))), h("div.nav-backdrop", { onClick: () => document.body.classList.remove("nav-open") }));
}

async function lockPage() {
  try {
    await fetch("/api/logout", { method: "POST" });
  } finally {
    location.href = "/login";
  }
}

async function loadSession() {
  try {
    const res = await fetch("/api/session", { headers: { accept: "application/json" } });
    checkLogin(res);
    app.session = res.ok ? await res.json() : null;
  } catch {
    app.session = null;
  }
}

function isLocalHost() {
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
}

async function boot({ forceLogin = false } = {}) {
  if (app.session === undefined) await loadSession();
  app.cleanup && app.cleanup();
  app.cleanup = null;
  app.leaveGuard = null;
  viewEl = null;
  const meta = forceLogin ? null : store.getActiveProfile();
  if (!meta) {
    renderLogin(root, { onConnected: () => boot() });
    return;
  }
  root.innerHTML = "";
  root.append(h("div.boot", spinner(`Verbinde mit „${meta.name}“ …`)));
  try {
    const profile = await store.unlockActive(meta);
    if (profile.locked) {
      renderLogin(root, {
        onConnected: () => boot(),
        error: `„${meta.name}“ ist auf diesem Gerät gespeichert, lässt sich aber nicht mehr entschlüsseln (z. B. nach dem Löschen der Browserdaten). Bitte das Token neu eingeben.`,
      });
      return;
    }
    const { accounts } = await verifyProfile(profile);
    app.profile = profile;
    app.accounts = accounts;
    const saved = store.getActiveAccountId();
    app.accountId = accounts.find((a) => a.id === saved)?.id || accounts[0]?.id || null;
    store.setActiveProfile(profile.id);
    renderShell();
    route();
  } catch (err) {
    renderLogin(root, {
      onConnected: () => boot(),
      error: `Anmeldung mit „${meta.name}“ fehlgeschlagen: ${describeError(err)}`,
    });
  }
}

window.addEventListener("unhandledrejection", (e) => {
  const reason = e.reason;
  const msg = reason && reason.message;
  // Monaco meldet beim Schließen von Editoren "Canceled" – das ist kein echter Fehler.
  if (!msg || msg === "Canceled" || reason.name === "Canceled" || reason.name === "AbortError") {
    e.preventDefault();
    return;
  }
  toast(msg, "error");
});

boot();
