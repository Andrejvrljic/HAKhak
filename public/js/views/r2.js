// R2-Buckets: anzeigen, erstellen, löschen.
import { cf, enc } from "../api.js";
import { h, btn, pageHeader, table, fmtDate, formModal, confirmDialog, toast, emptyState, badge } from "../ui.js";
import { app } from "../main.js";

export async function renderR2(root) {
  app.setTitle("R2-Buckets");
  const acc = app.requireAccount();
  const res = await cf(`accounts/${acc}/r2/buckets`, { query: { per_page: 1000 } });
  const buckets = res?.buckets || [];

  async function create() {
    const v = await formModal({
      title: "Neuer R2-Bucket",
      fields: [
        { name: "name", label: "Name", required: true, mono: true, placeholder: "meine-dateien", help: "3–63 Zeichen: Kleinbuchstaben, Zahlen, Bindestriche." },
        { name: "locationHint", label: "Region (optional)", type: "select", options: [
          { value: "", label: "Automatisch" },
          { value: "weur", label: "Westeuropa" },
          { value: "eeur", label: "Osteuropa" },
          { value: "wnam", label: "Westl. Nordamerika" },
          { value: "enam", label: "Östl. Nordamerika" },
          { value: "apac", label: "Asien-Pazifik" },
        ] },
      ],
      submitLabel: "Erstellen",
      onSubmit: async (v) => {
        const body = { name: v.name.trim() };
        if (v.locationHint) body.locationHint = v.locationHint;
        await cf(`accounts/${acc}/r2/buckets`, { method: "POST", json: body });
      },
    });
    if (v) {
      toast("Bucket erstellt", "success");
      app.navigate("#/r2");
    }
  }

  root.innerHTML = "";
  root.append(
    pageHeader("R2-Buckets", "Objektspeicher für Dateien, Bilder, Backups", [btn("Neuer Bucket", { kind: "primary", icon: "plus", onClick: create })]),
    buckets.length
      ? table(
          [
            { label: "Name", render: (b) => h("strong", b.name) },
            { label: "Region", render: (b) => (b.location ? badge(b.location) : "–") },
            { label: "Speicherklasse", render: (b) => b.storage_class || "Standard" },
            { label: "Erstellt", render: (b) => fmtDate(b.creation_date) },
            {
              label: "",
              class: "right",
              render: (b) =>
                btn("", {
                  small: true,
                  kind: "ghost",
                  icon: "trash",
                  title: "Löschen",
                  onClick: async () => {
                    if (!(await confirmDialog({ title: "Bucket löschen?", message: "Nur leere Buckets können gelöscht werden.", danger: true, confirmLabel: "Löschen", typeToConfirm: b.name }))) return;
                    await cf(`accounts/${acc}/r2/buckets/${enc(b.name)}`, { method: "DELETE" });
                    toast("Bucket gelöscht", "success");
                    app.navigate("#/r2");
                  },
                }),
            },
          ],
          buckets,
        )
      : emptyState("Keine R2-Buckets"),
    h("p.muted.small", "Dateien in Buckets verwaltest du am einfachsten aus einem Worker über eine R2-Bindung (Worker → Einstellungen → Bindung hinzufügen) oder mit S3-kompatiblen Tools."),
  );
}
