// record-names.mjs - The full name of a record a sender asks for, from the name it gives (lot 8,
// step 8l). A sender names a sending domain's records relative to a domain it does not say: for a
// subdomain, one names them against the REGISTERED domain (`send.updates` for updates.example.fr,
// seen on 20/10/2026 in a real trial, where the names had been completed with the sending domain
// and written twice: send.updates.updates.example.fr); for the registered domain itself, the two
// are the same. The name of the DKIM key tells which: it is always `<selector>._domainkey`, followed
// by the labels the sending domain adds to the base the sender names against, if any. A sender
// that names against the sending domain itself gives `<selector>._domainkey` alone, and nothing
// changes for it. Nothing here names a sender: the modules call it.

const plain = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");

/** The domain a sender's relative names are written against, read in its DKIM key's name: the
 *  sending domain itself, unless the key's name carries the labels the sending domain adds to a
 *  shorter one. Without a DKIM key among the names, the sending domain. */
export function nameBase(names, domain) {
  const d = plain(domain);
  for (const raw of names ?? []) {
    const rel = plain(raw);
    const m = /^[^.]+\._domainkey(?:\.(.+))?$/.exec(rel);
    if (!m) continue;
    // `<selector>._domainkey` alone, or a name already full: named against the domain itself.
    if (!m[1] || rel.endsWith(`.${d}`)) return d;
    if (d.startsWith(`${m[1]}.`)) return d.slice(m[1].length + 1);
  }
  return d;
}

/** A name a sender gives, made full: "" and "@" are the sending domain; a name already full (at the
 *  sending domain, or at the base it is named against) is kept; anything else is completed with the
 *  base. */
export function fullName(rel, domain, base = domain) {
  const r = plain(rel);
  const d = plain(domain);
  const b = plain(base);
  if (!r || r === "@") return d;
  if (r === d || r.endsWith(`.${d}`) || (b !== d && (r === b || r.endsWith(`.${b}`)))) return r;
  if (b === d) {
    // One sender can mix the two ways within a domain: one names a subdomain's DKIM key against
    // the subdomain (`<selector>._domainkey`) and its other records against the registered domain
    // (`mail.app`, `_dmarc.mail.app` for mail.app.example.fr), so the base read in the DKIM key is
    // the subdomain and those names were written twice (bench of the solo harness, 04/11/2026:
    // _dmarc.mail.solo-0411.mail.solo-0411...). A name whose last labels are the first labels of
    // the sending domain is named against an ancestor of it: completed at the sending domain.
    const labels = r.split(".");
    for (let i = 0; i < labels.length; i += 1) {
      const tail = labels.slice(i).join(".");
      // The ancestor must be a domain one can name records under, never a bare suffix (`fr`):
      // `send` for send.fr is named against send.fr itself.
      if (d.startsWith(`${tail}.`) && d.slice(tail.length + 1).split(".").length >= 2) return [...labels.slice(0, i), d].join(".");
    }
  }
  return `${r}.${b}`;
}
