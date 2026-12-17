// Lokaler Zustand: gespeicherte Tokens (Profile), aktives Profil/Konto, Einstellungen.
// "Merken" = localStorage (bleibt nach Neustart), sonst sessionStorage (nur dieser Tab).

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

export const store = {
  getProfiles() {
    const persistent = read(localStorage, KEY_PROFILES, []).map((p) => ({ ...p, remember: true }));
    const session = read(sessionStorage, KEY_PROFILES, []).map((p) => ({ ...p, remember: false }));
    return [...persistent, ...session];
  },

  saveProfile(profile) {
    const clean = { ...profile };
    delete clean.remember;
    for (const storage of [localStorage, sessionStorage]) {
      const list = read(storage, KEY_PROFILES, []).filter((p) => p.id !== profile.id);
      if ((storage === localStorage) === Boolean(profile.remember)) list.push(clean);
      write(storage, KEY_PROFILES, list);
    }
  },

  removeProfile(id) {
    for (const storage of [localStorage, sessionStorage]) {
      write(storage, KEY_PROFILES, read(storage, KEY_PROFILES, []).filter((p) => p.id !== id));
    }
    if (this.getActiveProfileId() === id) {
      localStorage.removeItem(KEY_ACTIVE);
      localStorage.removeItem(KEY_ACCOUNT);
    }
  },

  getActiveProfileId() {
    return localStorage.getItem(KEY_ACTIVE) || sessionStorage.getItem(KEY_ACTIVE);
  },

  getActiveProfile() {
    const profiles = this.getProfiles();
    const id = this.getActiveProfileId();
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
