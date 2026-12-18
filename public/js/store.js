// Lokaler Zustand: gespeicherte Tokens (Profile), aktives Profil/Konto, Einstellungen.
// "Merken" = localStorage (bleibt nach Neustart), sonst sessionStorage (nur dieser Tab).
//
// Die eigentlichen Geheimnisse (API-Token bzw. globaler Schlüssel) werden NICHT im
// Klartext gespeichert, sondern mit einem Geräteschlüssel verschlüsselt. Dieser Schlüssel
// liegt als nicht-exportierbarer Schlüssel in IndexedDB und verlässt das Gerät nie –
// kopierter Browser-Speicher ist auf einem anderen Gerät damit wertlos.

const KEY_PROFILES = "edgestudio.profiles";
const KEY_ACTIVE = "edgestudio.activeProfile";
const KEY_ACCOUNT = "edgestudio.activeAccount";
const KEY_SETTINGS = "edgestudio.settings";

function read(storage, key, fallback) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function write(storage, key, value) {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    /* Speicher voll oder gesperrt */
  }
}

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/** Geheimnis für die Anzeige verdecken (wie in der Token-Liste). */
function maskSecret(s = "") {
  if (!s) return "••••";
  if (s.length <= 8) return "••••";
  return `${s.slice(0, 4)}••••••${s.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// Verschlüsselung mit geräte-eigenem Schlüssel
// ---------------------------------------------------------------------------
const IDB_NAME = "edgestudio-secure";
const IDB_STORE = "keys";
const DEVICE_KEY_ID = "deviceKey";
let keyPromise = null;

/** Nur in einer sicheren Umgebung (https oder localhost) verfügbar. */
function secureCrypto() {
  try {
    return Boolean(globalThis.isSecureContext && globalThis.crypto?.subtle && typeof indexedDB !== "undefined");
  } catch {
    return false;
  }
}

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(k) {
  const db = await openIdb();
  try {
    return await new Promise((resolve, reject) => {
      const r = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(k);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}
async function idbPut(k, v) {
  const db = await openIdb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(v, k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Den (nicht-exportierbaren) Geräteschlüssel holen bzw. einmalig erzeugen. */
function deviceKey() {
  if (!keyPromise) {
    keyPromise = (async () => {
      let key = await idbGet(DEVICE_KEY_ID).catch(() => null);
      if (!key) {
        key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        await idbPut(DEVICE_KEY_ID, key);
      }
      return key;
    })().catch((err) => {
      keyPromise = null; // bei Fehler erneut versuchen
      throw err;
    });
  }
  return keyPromise;
}

const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function encryptStr(text) {
  const key = await deviceKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  return `${toB64(iv)}.${toB64(ct)}`;
}
async function decryptStr(blob) {
  const key = await deviceKey();
  const [ivB, ctB] = String(blob).split(".");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(ivB) }, key, fromB64(ctB));
  return new TextDecoder().decode(pt);
}

const secretField = (profile) => (profile?.type === "global" ? "key" : "token");

// Aktives Profil mit entschlüsseltem Geheimnis – nur im Arbeitsspeicher, nie auf der Platte.
let activeUnlocked = null;

export const store = {
  getProfiles() {
    const map = (p, remember) => ({ ...p, remember, hint: p.hint || maskSecret(p.type === "global" ? p.key : p.token) });
    const persistent = read(localStorage, KEY_PROFILES, []).map((p) => map(p, true));
    const session = read(sessionStorage, KEY_PROFILES, []).map((p) => map(p, false));
    return [...persistent, ...session];
  },

  /**
   * Profil speichern. Ist ein Geheimnis im Klartext dabei (neues/geändertes Token),
   * wird es verschlüsselt und der Klartext nicht auf die Platte geschrieben.
   * Fehlt das Geheimnis (z. B. beim Umbenennen), bleibt das vorhandene verschlüsselte erhalten.
   */
  async saveProfile(profile) {
    const clean = { ...profile };
    delete clean.remember;
    delete clean.locked;
    const field = secretField(profile);
    const plain = clean[field];
    delete clean.token;
    delete clean.key;

    if (plain) {
      clean.hint = maskSecret(plain);
      if (secureCrypto()) {
        try {
          clean.sec = await encryptStr(plain);
        } catch {
          delete clean.sec;
        }
      }
      if (!clean.sec) clean[field] = plain; // Rückfall: wie bisher im Klartext
    }

    for (const storage of [localStorage, sessionStorage]) {
      const list = read(storage, KEY_PROFILES, []).filter((p) => p.id !== profile.id);
      if ((storage === localStorage) === Boolean(profile.remember)) list.push(clean);
      write(storage, KEY_PROFILES, list);
    }
    // Aktives Profil im Speicher mit dem Klartext aktuell halten
    if (activeUnlocked && activeUnlocked.id === profile.id) {
      activeUnlocked = { ...activeUnlocked, ...profile };
    }
    return clean;
  },

  /** Liefert eine Kopie des Profils mit entschlüsseltem Geheimnis (ohne Nebenwirkung). */
  async ensureSecret(meta) {
    if (!meta) return meta;
    const field = secretField(meta);
    if (meta[field]) return meta; // schon Klartext (altes Format oder im Speicher)
    if (meta.sec) {
      try {
        return { ...meta, [field]: await decryptStr(meta.sec) };
      } catch {
        return { ...meta, [field]: "", locked: true };
      }
    }
    return meta;
  },

  /** Profil als aktiv setzen und entschlüsselt im Speicher bereithalten. */
  async unlockActive(meta) {
    const full = await this.ensureSecret(meta);
    activeUnlocked = full;
    // Alte Klartext-Profile beim ersten Entsperren nachträglich verschlüsseln
    if (full && !full.locked && full.sec === undefined && secureCrypto() && full[secretField(full)]) {
      this.saveProfile({ ...full }).catch(() => {});
    }
    return full;
  },

  /** Frisch angelegtes/verbundenes Profil (mit Klartext) sofort aktiv halten. */
  useProfile(profile) {
    this.setActiveProfile(profile.id);
    activeUnlocked = profile;
  },

  removeProfile(id) {
    for (const storage of [localStorage, sessionStorage]) {
      write(storage, KEY_PROFILES, read(storage, KEY_PROFILES, []).filter((p) => p.id !== id));
    }
    if (activeUnlocked && activeUnlocked.id === id) activeUnlocked = null;
    if (this.getActiveProfileId() === id) {
      localStorage.removeItem(KEY_ACTIVE);
      sessionStorage.removeItem(KEY_ACTIVE);
      localStorage.removeItem(KEY_ACCOUNT);
    }
  },

  getActiveProfileId() {
    return localStorage.getItem(KEY_ACTIVE) || sessionStorage.getItem(KEY_ACTIVE);
  },

  getActiveProfile() {
    const id = this.getActiveProfileId();
    if (activeUnlocked && activeUnlocked.id === id) return activeUnlocked;
    const profiles = this.getProfiles();
    return profiles.find((p) => p.id === id) || profiles[0] || null;
  },

  setActiveProfile(id) {
    localStorage.setItem(KEY_ACTIVE, id);
    sessionStorage.setItem(KEY_ACTIVE, id);
  },

  getActiveAccountId() {
    return localStorage.getItem(KEY_ACCOUNT);
  },

  setActiveAccountId(id) {
    if (id) localStorage.setItem(KEY_ACCOUNT, id);
    else localStorage.removeItem(KEY_ACCOUNT);
  },

  getSettings() {
    return { autoDeploy: false, autoDeployDelay: 1500, previewOpen: true, ...read(localStorage, KEY_SETTINGS, {}) };
  },

  setSetting(key, value) {
    const settings = this.getSettings();
    settings[key] = value;
    write(localStorage, KEY_SETTINGS, settings);
  },
};
