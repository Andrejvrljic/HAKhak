// Sicherheit: Status, Passwort ändern, Zwei-Faktor (Code aus der Passwörter-App), alle Geräte abmelden.
// Die Einstellungen sind Secrets des Edge-Studio-Workers selbst und werden mit deinem Cloudflare-Token gesetzt.
import { cf, cfRaw, enc, describeError, checkLogin } from "../api.js";
import { h, btn, toast, pageHeader, confirmDialog, modal, spinner, fmtDate } from "../ui.js";
import { app } from "../main.js";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(s) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of s.replace(/[\s=]/g, "").toUpperCase()) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

async function totpAt(secret, counter) {
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const buf = new ArrayBuffer(8);
  const v = new DataView(buf);
  v.setUint32(0, Math.floor(counter / 2 ** 32));
  v.setUint32(4, counter >>> 0);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, buf));
  const o = sig[sig.length - 1] & 15;
  const n = ((sig[o] & 0x7f) << 24) | (sig[o + 1] << 16) | (sig[o + 2] << 8) | sig[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

async function checkCode(secret, code) {
  const c = String(code).replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return false;
  const t = Math.floor(Date.now() / 30000);
  for (const d of [-1, 0, 1]) if ((await totpAt(secret, t + d)) === c) return true;
  return false;
}

function randomSecret(bytes = 32) {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replace(/[+/=]/g, "").slice(0, 43);
}

/** Findet den Edge-Studio-Worker im Konto des aktiven Tokens. */
async function findSelf(session) {
  const guess = session.worker || /^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/i.exec(location.hostname)?.[1];
  if (!guess) throw new Error("Der Name des Edge-Studio-Workers ist unbekannt.");
  const order = [app.accountId, ...app.accounts.map((a) => a.id)].filter((v, i, arr) => v && arr.indexOf(v) === i);
  for (const acc of order) {
    const res = await cfRaw(`accounts/${acc}/workers/scripts/${enc(guess)}/secrets`);
    if (!res.ok) continue;
    const data = await res.json().catch(() => null);
    const names = (data?.result || []).map((s) => s.name);
    if (session.protected && !names.includes("DASHBOARD_PASSWORD")) continue;
    return { acc, name: guess, secrets: names };
  }
  throw new Error(`Mit dem aktiven Token („${app.profile.name}“) wurde der Worker „${guess}“ nicht gefunden. Wähle oben das Token des Kontos, in dem Edge Studio läuft (es braucht „Workers Scripts: Bearbeiten“).`);
}

async function putSecret(self, name, text) {
  await cf(`accounts/${self.acc}/workers/scripts/${enc(self.name)}/secrets`, { method: "PUT", json: { name, text, type: "secret_text" } });
}

function goToLoginSoon(message) {
  toast(message, "success", 6000);
  setTimeout(() => (location.href = "/login"), 4000);
}

export async function renderSecurity(root) {
  app.setTitle("Sicherheit");
  root.replaceChildren();
  root.append(pageHeader("Sicherheit", "Wer diese Seite öffnen darf – und was jemand mit Link und Passwort tun könnte."));
  const body = h("div.stack");
  root.append(body);
  body.append(spinner("Lade Status …"));

  let session;
  try {
    const res = await fetch("/api/session", { headers: { accept: "application/json" } });
    checkLogin(res);
    session = await res.json();
  } catch (err) {
    body.replaceChildren(h("div.error-box", `Status nicht ladbar: ${describeError(err)}`));
    return;
  }

  const row = (ok, title, text) =>
    h("div.sec-row", h("span", { class: `sec-dot ${ok ? "ok" : "warn"}` }, ok ? "✓" : "!"), h("div", h("strong", title), h("div.small.muted", text)));

  const status = h(
    "div.card.card-pad.stack",
    h("h3", "Status"),
    row(session.protected, session.protected ? "Passwortschutz aktiv" : "Kein Passwortschutz", session.protected ? "Ohne Passwort sieht niemand diese Seite." : "Jeder mit dem Link kann die Seite öffnen (deine Tokens sieht er trotzdem nicht)."),
    row(session.totp, session.totp ? "Zwei-Faktor aktiv" : "Zwei-Faktor aus", session.totp ? "Zum Anmelden braucht man zusätzlich den 6-stelligen Code aus deiner Passwörter-App." : "Wer Link und Passwort kennt, kann sich anmelden. Mit Zwei-Faktor braucht er zusätzlich dein Gerät."),
    row(true, "Tokens nur auf deinem Gerät", "API-Tokens werden nie auf dem Server gespeichert – wer sich anmeldet, sieht ohne eigenen Token keine Projekte."),
    session.expires ? h("div.small.muted", `Diese Anmeldung gilt bis ${fmtDate(new Date(session.expires).toISOString())}${session.remember ? " (angemeldet bleiben)" : ""}.`) : null,
  );
  body.replaceChildren(status);

  // ---------- Aktionen ----------
  let self = null;
  const actionsBox = h("div.card.card-pad.stack", h("h3", "Einstellungen ändern"));
  body.append(actionsBox);
  const selfInfo = h("div.small.muted", spinner("Suche den Edge-Studio-Worker …"));
  actionsBox.append(selfInfo);
  try {
    self = await findSelf(session);
    selfInfo.replaceChildren(`Worker „${self.name}“ im Konto „${app.accounts.find((a) => a.id === self.acc)?.name || self.acc}“. Änderungen gelten nach wenigen Sekunden.`);
  } catch (err) {
    selfInfo.replaceChildren(h("div.error-box", describeError(err)));
  }

  const disabled = !self;
  actionsBox.append(
    h(
      "div.sec-actions",
      btn("Passwort ändern", { icon: "key", disabled, onClick: () => changePassword(self) }),
      btn(session.totp ? "Zwei-Faktor neu einrichten" : "Zwei-Faktor einrichten", { kind: session.totp ? "ghost" : "primary", icon: "shield", disabled: disabled || !session.protected, title: session.protected ? undefined : "Erst ein Passwort festlegen", onClick: () => setupTotp(self) }),
      session.totp ? btn("Zwei-Faktor ausschalten", { kind: "ghost", disabled, onClick: () => disableTotp(self) }) : null,
      btn("Alle Geräte abmelden", { kind: "ghost", icon: "logout", disabled: disabled || !session.protected, onClick: () => logoutEverywhere(self) }),
    ),
  );

  body.append(
    h(
      "div.card.card-pad.stack",
      h("h3", "Gut zu wissen"),
      h(
        "ul.sec-tips",
        h("li", "Hast du das Passwort jemandem gegeben? Ändere es hier – danach sind alle anderen sofort abgemeldet."),
        h("li", "Gib API-Tokens nur so viele Rechte wie nötig, und lösche Tokens, die du nicht mehr brauchst (dash.cloudflare.com → Profil → API-Tokens)."),
        h("li", "Nutzt jemand anderes dein Gerät? Tippe unten links auf „Seite sperren“."),
        h("li", "Zeig niemandem die Token-Zeichenkette, dein Passwort oder Secrets (z. B. ADMIN_CODE)."),
      ),
    ),
  );
}

async function changePassword(self) {
  const pw1 = h("input.input", { type: "password", autocomplete: "new-password" });
  const pw2 = h("input.input", { type: "password", autocomplete: "new-password" });
  const err = h("div.error-box", { hidden: true });
  const m = modal({
    title: "Passwort ändern",
    body: h(
      "div.stack",
      h("p.muted", "Mindestens 12 Zeichen. Danach sind alle Geräte abgemeldet – auch dieses – und du meldest dich mit dem neuen Passwort an."),
      h("div.field", h("label", "Neues Passwort"), pw1),
      h("div.field", h("label", "Wiederholen"), pw2),
      btn("Sicheres Passwort erzeugen", {
        small: true,
        kind: "ghost",
        onClick: () => {
          const words = randomSecret(18).replace(/[^A-Za-z0-9]/g, "").slice(0, 20);
          const pretty = words.match(/.{1,5}/g).join("-");
          pw1.value = pw2.value = pretty;
          pw1.type = pw2.type = "text";
        },
      }),
      err,
    ),
    actions: [
      { label: "Abbrechen", value: false },
      {
        label: "Passwort speichern",
        kind: "primary",
        onClick: async () => {
          if (pw1.value.length < 12) throw new Error("Bitte mindestens 12 Zeichen.");
          if (pw1.value !== pw2.value) throw new Error("Die beiden Eingaben sind nicht gleich.");
          await putSecret(self, "DASHBOARD_PASSWORD", pw1.value);
          return true;
        },
      },
    ],
  });
  if ((await m.done) === true) goToLoginSoon("Passwort geändert. Gleich zur Anmeldung – merk dir das neue Passwort (z. B. in der Passwörter-App).");
}

async function setupTotp(self) {
  const secret = base32Encode(crypto.getRandomValues(new Uint8Array(20)));
  const label = encodeURIComponent(`Edge Studio:${location.hostname}`);
  const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent("Edge Studio")}&algorithm=SHA1&digits=6&period=30`;
  const grouped = secret.match(/.{1,4}/g).join(" ");
  const code = h("input.input.mono.code-input", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7", placeholder: "123456" });
  const keyEl = h("code.totp-key", grouped);
  const m = modal({
    title: "Zwei-Faktor einrichten",
    wide: true,
    body: h(
      "div.stack",
      h("p", "Danach brauchst du zum Anmelden dein Passwort ", h("b", "und"), " einen 6-stelligen Code, der sich alle 30 Sekunden ändert. Wer nur Link und Passwort kennt, kommt nicht mehr hinein."),
      h(
        "ol.sec-steps",
        h(
          "li",
          h("b", "iPhone/iPad: "),
          "Tippe auf ",
          h("a.btn.btn-sm", { href: uri }, "In Passwörter-App öffnen"),
          " und wähle den Eintrag für diese Seite. ",
          h("span.muted", "Oder: Passwörter-App → Eintrag dieser Seite → „Code für Bestätigung einrichten“ → „Einrichtungsschlüssel eingeben“."),
        ),
        h("li", h("b", "Andere Apps "), "(Google Authenticator, Microsoft Authenticator, 1Password …): Konto hinzufügen → Schlüssel manuell eingeben:", h("div", keyEl, " ", btn("Kopieren", { small: true, kind: "ghost", onClick: () => navigator.clipboard?.writeText(secret).then(() => toast("Schlüssel kopiert", "success", 1500)) }))),
        h("li", "Gib zur Kontrolle den aktuellen Code aus der App ein:", h("div", code)),
      ),
      h("p.small.muted", "Wichtig: Ohne die App kommst du nicht mehr hinein. Notfall: Bei Cloudflare im Worker „", self.name, "“ unter Einstellungen → Variablen das Secret DASHBOARD_TOTP_SECRET löschen."),
    ),
    actions: [
      { label: "Abbrechen", value: false },
      {
        label: "Code prüfen & einschalten",
        kind: "primary",
        onClick: async () => {
          if (!(await checkCode(secret, code.value))) throw new Error("Der Code stimmt nicht. Prüfe, ob die Uhrzeit des Geräts stimmt, und nimm den aktuellen Code.");
          await putSecret(self, "DASHBOARD_TOTP_SECRET", secret);
          return true;
        },
      },
    ],
  });
  setTimeout(() => code.focus(), 50);
  if ((await m.done) === true) goToLoginSoon("Zwei-Faktor ist an. Melde dich gleich mit Passwort und Code neu an.");
}

async function disableTotp(self) {
  if (!(await confirmDialog({ title: "Zwei-Faktor ausschalten?", message: "Danach reicht wieder das Passwort allein. Alle Geräte werden abgemeldet.", danger: true, confirmLabel: "Ausschalten" }))) return;
  try {
    await cf(`accounts/${self.acc}/workers/scripts/${enc(self.name)}/secrets/DASHBOARD_TOTP_SECRET`, { method: "DELETE" });
    goToLoginSoon("Zwei-Faktor ist aus.");
  } catch (err) {
    toast(describeError(err), "error");
  }
}

async function logoutEverywhere(self) {
  if (!(await confirmDialog({ title: "Alle Geräte abmelden?", message: "Jede Anmeldung endet – auch auf diesem Gerät. Gespeicherte API-Tokens bleiben auf den Geräten, sind aber erst nach erneuter Anmeldung nutzbar.", confirmLabel: "Alle abmelden" }))) return;
  try {
    await putSecret(self, "SESSION_SECRET", randomSecret());
    goToLoginSoon("Alle Geräte werden abgemeldet.");
  } catch (err) {
    toast(describeError(err), "error");
  }
}

