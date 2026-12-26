// drift.mjs - What the drift watch probes, as a module (meta.drift) or a facade (DRIFT) declares it:
// the shape the dns, registrar and email contracts ask for (amended on 20/10/2026, lot 8 step 8j).
// hypervibe-watch, the maintainer's weekly watch outside the harness, uses these probes as they are
// written: a probe it cannot use is a probe that silently never runs, hence the check.

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FIELDS = new Set(["id", "label", "url", "expect", "note", "headers", "capture"]);
/** A name that would carry a key: the watch calls WITHOUT one, and writes its probes in a file. */
const SECRET_NAME = /auth|key|token|secret|cookie|pass|signature|consumer|login/i;

/** What is wrong with a list of probes, [] when nothing is. `hosts`: the hosts its addresses may
 *  name (a module's API, as its meta.guard says it; the addresses a facade reads itself). */
export function driftProblems(probes, { hosts = null } = {}) {
  if (!Array.isArray(probes) || probes.length === 0) return ["no probe"];
  const out = [];
  for (const [i, p] of probes.entries()) {
    const at = `probe ${i + 1}${typeof p?.id === "string" ? ` (${p.id})` : ""}`;
    if (!p || typeof p !== "object") {
      out.push(`${at}: not an object`);
      continue;
    }
    for (const k of Object.keys(p)) if (!FIELDS.has(k)) out.push(`${at}: "${k}" is no field the watch reads`);
    if (typeof p.id !== "string" || !ID.test(p.id)) out.push(`${at}: an id in lowercase words joined by hyphens`);
    if (typeof p.label !== "string" || !p.label.trim()) out.push(`${at}: a label`);
    let url = null;
    try {
      url = new URL(p.url);
    } catch {
      url = null;
    }
    if (!url || url.protocol !== "https:") out.push(`${at}: an https address`);
    else {
      if (hosts && !hosts.includes(url.hostname)) out.push(`${at}: ${url.hostname} is not ${hosts.join(" nor ")}`);
      if (url.username || url.password || [...url.searchParams.keys()].some((k) => SECRET_NAME.test(k))) out.push(`${at}: no key in its address`);
    }
    if (!Array.isArray(p.expect) || p.expect.length === 0 || !p.expect.every((s) => Number.isInteger(s) && s >= 100 && s <= 599)) {
      out.push(`${at}: the HTTP statuses that prove the address still answers`);
    }
    if (p.note !== undefined && (typeof p.note !== "string" || !p.note.trim())) out.push(`${at}: a note, when there is one, in words`);
    if (p.headers !== undefined) {
      const entries = p.headers && typeof p.headers === "object" ? Object.entries(p.headers) : null;
      if (!entries || entries.some(([, v]) => typeof v !== "string")) out.push(`${at}: headers are names and words`);
      else if (entries.some(([k]) => SECRET_NAME.test(k))) out.push(`${at}: no key in its headers`);
    }
    if (p.capture !== undefined) {
      const readable = (c) => c && typeof c.as === "string" && c.as && ((c.from === "json" && typeof c.path === "string" && c.path) || (c.from === "header" && typeof c.name === "string" && c.name));
      if (!Array.isArray(p.capture) || p.capture.length === 0 || !p.capture.every(readable)) out.push(`${at}: a capture is {from: "json", path, as} or {from: "header", name, as}`);
    }
  }
  const ids = probes.map((p) => p?.id);
  for (const id of new Set(ids)) if (ids.filter((x) => x === id).length > 1) out.push(`the id "${id}" twice`);
  return out;
}
