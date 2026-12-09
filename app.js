import { count, statsAllowed, setStatsAllowed, onStatsChange } from "./count.js";
import { decode, encodeUtf8, CANDIDATES, MAX_FILES, MAX_TOTAL } from "./core.js";
import { readBatch } from "./batch.js";

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const withBom = () => document.querySelector('input[name="bom"]:checked').value === "1";
const KIND = {
  "utf8-bom": "UTF-8 with BOM",
  "utf16-bom": "UTF-16 with BOM",
  utf8: "UTF-8 (no BOM)",
  ascii: "plain ASCII (already valid UTF-8)",
  legacy: "legacy code page (not UTF-8)",
  "invalid-utf8-bom": "starts with a UTF-8 BOM but the rest is not valid UTF-8",
};
let req = 0,
  items = [],
  urls = [];

function render() {
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
  $("list").innerHTML = items
    .map((it, i) => {
      if (it.error)
        return `<div class="card file"><b>${esc(it.name)}</b><div class="error" role="alert">${esc(it.error)}</div></div>`;
      // every BOM-less file gets an encoding choice (valid UTF-8 bytes do not prove the file was written as UTF-8)
      const list =
        it.a.kind === "legacy"
          ? it.a.ranked.map((r, k) => ({ label: r.label, name: r.name + (k === 0 ? " — best guess" : "") }))
          : it.bomless
            ? [
                { label: "utf-8", name: "UTF-8 — valid UTF-8 bytes" },
                ...CANDIDATES.map((c) => ({ label: c.label, name: c.name })),
              ]
            : [];
      const opts = list
        .map(
          (o) =>
            `<option value="${o.label}"${o.label === it.source ? " selected" : ""}>${esc(o.name)}</option>`,
        )
        .join("");
      const needsConfirm = it.source !== "utf-8" && it.source !== "auto-bom";
      let text = "",
        err = "";
      try {
        text = decode(it.bytes, it.source);
      } catch (e) {
        err = e.message;
      }
      const out = err ? null : encodeUtf8(text, withBom());
      const same = out && out.length === it.bytes.length && out.every((v, k) => v === it.bytes[k]);
      let link = "";
      if (out && !same) {
        if (needsConfirm && !it.confirmed)
          link = `<p style="margin:8px 0"><label><input type="checkbox" data-c="${i}"> The preview above reads correctly with this encoding</label></p>`;
        else {
          const u = URL.createObjectURL(new Blob([out], { type: "text/plain;charset=utf-8" }));
          urls.push(u);
          link =
            (needsConfirm
              ? `<p style="margin:8px 0"><label><input type="checkbox" data-c="${i}" checked> The preview above reads correctly with this encoding</label></p>`
              : "") +
            `<a class="btn" href="${u}" download="${esc(it.name)}">Download UTF-8${withBom() ? " with BOM" : ""} copy</a>`;
        }
      }
      const preview = text
        .split(/\r\n|\n|\r/)
        .slice(0, 6)
        .join("\n");
      return `<div class="card file"><b>${esc(it.name)}</b> — ${esc(KIND[it.a.kind] || it.a.kind)}
      ${opts ? `<p style="margin:8px 0"><label>Read it as: <select data-i="${i}">${opts}</select></label></p>` : ""}
      ${err ? `<div class="error" role="alert">${esc(err)}</div>` : `<pre class="pv">${esc(preview)}</pre>`}
      ${same ? `<p class="empty">Already in the chosen format; nothing to change.</p>` : link}</div>`;
    })
    .join("");
  document.querySelectorAll("select[data-i]").forEach((s) =>
    s.addEventListener("change", () => {
      const it = items[+s.dataset.i];
      it.source = s.value;
      it.confirmed = false;
      render();
    }),
  );
  document.querySelectorAll("input[data-c]").forEach((c) =>
    c.addEventListener("change", () => {
      items[+c.dataset.c].confirmed = c.checked;
      render();
    }),
  );
}
document.querySelectorAll('input[name="bom"]').forEach((r) => r.addEventListener("change", render));

$("files").addEventListener("change", async () => {
  const my = ++req;
  const files = [...$("files").files];
  items = [];
  $("list").innerHTML = "";
  $("status").innerHTML = "";
  if (!files.length) return;
  const total = files.reduce((s, f) => s + f.size, 0);
  if (files.length > MAX_FILES || total > MAX_TOTAL) {
    $("status").innerHTML =
      `<div class="error" role="alert">Please choose at most ${MAX_FILES} files and ${MAX_TOTAL / 1048576} MB in total at a time.</div>`;
    return;
  }
  const batch = await readBatch(files, () => my === req);
  if (!batch) return; // a newer selection replaced this one
  items = batch;
  render();
  $("status").innerHTML =
    `<div class="empty" role="status">${items.length} file(s) checked. Check each preview before downloading.</div>`;
  count("textenc", items.some((x) => x.a && x.a.kind === "legacy") ? "run-legacy" : "run-ok");
});
const statsBox = $("stats");
if (statsBox) {
  statsBox.checked = statsAllowed();
  onStatsChange((v) => {
    statsBox.checked = v;
  });
  statsBox.addEventListener("change", () => {
    setStatsAllowed(statsBox.checked);
    if (statsBox.checked) count("textenc", "view");
  });
}
count("textenc", "view");
