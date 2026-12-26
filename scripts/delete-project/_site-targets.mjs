// _site-targets.mjs - Which sites a deletion aims at, whichever host runs them.
//
// A site's name is unique inside ONE space of the host's account (a team, a project...), not
// across the account, and many accounts have several spaces. So a deletion never aims at a bare
// name: on 17/09/2026 one ran in whatever space the host's tool was set to, and missed a site
// living in the account's other space (a same-named site there would have been deleted instead).
//
// `designated`: the site the project's manifest records, or the one its folder is linked to,
// checked at the host by its identifier ({ id, from: "manifest" | "link", status: "found" |
// "missing" | "unknown", app? }). `apps`: every site of the account ({ id, name, scope, space }).
// The designated site, when it resolves, is THE site, whatever its name. Otherwise the exact
// name designates candidates: several of them, or one while the designation could not be
// checked (so it may point elsewhere), is a choice for the person, never for a script.
//   { targets, ambiguous, nameMismatch, homonyms }

import { normalizeName } from "../_match.mjs";

export function pickTargets({ name, designated = null, apps = [] }) {
  const wanted = normalizeName(name);
  const sameName = apps.filter((a) => normalizeName(a.name) === wanted);
  if (designated?.status === "found" && designated.app) {
    const target = { ...designated.app, via: designated.from, ...(designated.from === "manifest" ? { declared: true } : {}) };
    return {
      targets: [target],
      ambiguous: false,
      nameMismatch: normalizeName(target.name) !== wanted,
      homonyms: sameName.filter((a) => a.id !== target.id),
    };
  }
  return {
    targets: sameName.map((a) => ({ ...a, via: "name" })),
    ambiguous: sameName.length > 1 || (designated?.status === "unknown" && sameName.length > 0),
    nameMismatch: false,
    homonyms: [],
  };
}
