#!/usr/bin/env node
// test-sealed.mjs - A site's variables written and read SEALED through the project's repository
// (scripts/host/sealed.mjs), held against a forge made here, in this process: every way the forge
// can be unready, every refusal of a run, said in its own terms and before anything is sent. Its
// end-to-end twin, against the stand-in of the forge's command line, is test-forge-transport.mjs
// (the organisations' harnesses). No network, no repository, no vault.
//
//   node tests/test-sealed.mjs

import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const load = (...p) => import(pathToFileURL(join(SCRIPTS, ...p)).href);
const { EXIT, ProviderError } = await load("stack", "contract.mjs");
const sealed = await load("host", "sealed.mjs");
const { makeKeyPair, open, seal, isPublicKey } = await load("host", "transport.mjs");

let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "OK  " : "FAIL"} ${label}${ok || !detail ? "" : `   (${String(detail).slice(0, 300)})`}`);
}
const refusal = async (promise) => {
  try {
    await promise;
    return null;
  } catch (e) {
    return e;
  }
};
/** What a call gave, or what it threw, written down: a call that throws fails the checks that
 *  follow by their names, never the recette by a crash (a mutation caught by a crash proves
 *  nothing). */
const settled = (promise) => promise.then(
  (value) => value,
  (e) => ({ thrown: e?.message ?? String(e) }),
);

const REPO = "orga/atelier";
const LAYOUT = { workflows: ".forge/automatismes", files: { production: "mise-en-ligne.yml", preview: "apercu.yml", write: "ecrire.yml", read: "lire.yml" } };

/** A forge module kept here: what sealed.mjs asks of it, and what it was asked. */
function forge({ reach = { signedIn: true, account: "alice" }, statusThrows = null, present = ["ecrire.yml", "lire.yml"], readFails = false, shared, end = { state: "success" }, artifact, layout = LAYOUT, defaultBranchRuns = null, identity, branches = ["collab/alice"], presentOn = null } = {}) {
  const calls = [];
  const repoPair = makeKeyPair();
  let recipient = null;
  const module = {
    meta: { ciLayout: layout, ...(defaultBranchRuns ? { defaultBranchRuns } : {}) },
    async status() {
      calls.push(["status"]);
      if (statusThrows) throw new Error(statusThrows);
      return reach;
    },
    async readFile(repo, path, options) {
      calls.push(["readFile", repo, path, options]);
      if (readFails) throw new ProviderError(EXIT.ERROR, "the forge answered 502");
      // On a branch named, what that branch carries (presentOn), else what the default one does.
      const here = options?.ref && presentOn ? presentOn[options.ref] ?? [] : present;
      return here.includes(path.split("/").pop()) ? "name: x\n" : null;
    },
    async branch(repo, name) {
      calls.push(["branch", repo, name]);
      return branches.includes(name) ? { name, sha: "c1" } : null;
    },
    async readSharedValue(repo, name) {
      calls.push(["readSharedValue", repo, name]);
      return shared ?? { exists: true, value: repoPair.publicKey };
    },
    // A collaborator may read none of the repository's variables on some forges.
    async readVariable(repo, name) {
      calls.push(["readVariable", repo, name]);
      throw new ProviderError(EXIT.ERROR, `reading the variable ${name} of ${repo}: the forge answered 403`);
    },
    async runAutomation(repo, file, options) {
      calls.push(["runAutomation", repo, file, options]);
      recipient = options?.inputs?.recipient ?? null;
      return { id: 41, state: "queued", url: "https://forge.example/runs/41" };
    },
    async waitRun(repo, id, options) {
      calls.push(["waitRun", repo, id, options]);
      return { id, url: "https://forge.example/runs/41", ...end };
    },
    async artifact(repo, id, name) {
      calls.push(["artifact", repo, id, name]);
      if (artifact === null) return null;
      const data = artifact?.data ?? { values: { NEXT_PUBLIC_URL: "https://prod.example" }, unreadable: ["SECRET_KEY"] };
      // A read that sent no key of its own gets what nobody here can open, as a run would.
      const forKey = artifact?.forKey === "other" || !isPublicKey(recipient) ? makeKeyPair().publicKey : recipient;
      return Buffer.from(seal(data, forKey, "read-vars"), "utf8");
    },
  };
  const started = () => calls.filter((c) => c[0] === "runAutomation");
  return { fg: { displayName: "La forge", module, ...(identity ? { identity } : {}) }, calls, started, repoPair };
}

// ── The forge reached, before anything is started ───────────────────────────
{
  const ok = forge();
  const r = await settled(sealed.requireReach(ok.fg));
  check("a forge reached answers as it was read", r.signedIn === true && r.account === "alice", JSON.stringify(r));
  const said = async (reach, statusThrows = null) => refusal(sealed.requireReach(forge({ reach, statusThrows }).fg));
  const closed = await said({ signedIn: false, reason: "vault-closed", detail: "The vault is closed." });
  check("a vault closed is said as such (2), never as a forge signed out", closed?.code === EXIT.LOCKED && /vault is closed/.test(closed.message) && /Nothing was started/.test(closed.message), closed?.message);
  const out = await said({ signedIn: false, reason: "not-signed-in", detail: "no account" });
  check("a command line signed out: not set up (7), /start-hypervibe-code named", out?.code === EXIT.NOT_CONFIGURED && /not signed in/.test(out.message) && /\/start/.test(out.message), out?.message);
  const refused = await said({ signedIn: false, reason: "key-refused", detail: "the forge answered 401" });
  check("the organisation's key refused: said as such (7), the forge's words kept, the administrator's own start skill named, no command of this harness", refused?.code === EXIT.NOT_CONFIGURED && /refused the organisation's key/.test(refused.message) && /401/.test(refused.message) && /start skill of their harness/.test(refused.message) && !/\/start-/.test(refused.message), refused?.message);
  const nowhere = await said({ signedIn: false, reason: "not-configured", detail: "The GitHub key of the organisation was found nowhere." });
  check("a key set up nowhere: the forge's words (7)", nowhere?.code === EXIT.NOT_CONFIGURED && /found nowhere/.test(nowhere.message), nowhere?.message);
  const down = await said({ signedIn: false, reason: "unreachable", detail: "no answer" });
  check("a forge that does not answer is an error to retry (1), never a key to renew", down?.code === EXIT.ERROR && /could not be reached/.test(down.message) && !/\/start/.test(down.message), down?.message);
  const thrown = await said(undefined, "socket hang up");
  check("... and a status that throws is the same, its words kept", thrown?.code === EXIT.ERROR && /socket hang up/.test(thrown.message), thrown?.message);
}

// ── The repository's automation and transport key ──────────────────────────
{
  const f = forge();
  check("an automation present at the forge is found, at the path the module declares", (await settled(sealed.hasAutomation(f.fg, REPO, "write"))) === true && f.calls.some((c) => c[0] === "readFile" && c[2] === ".forge/automatismes/ecrire.yml"));
  check("... an absent one is absent", (await settled(sealed.hasAutomation(forge({ present: [] }).fg, REPO, "read"))) === false);
  const unread = await refusal(sealed.hasAutomation(forge({ readFails: true }).fg, REPO, "write"));
  check("a read that fails throws, never taken for an absence (rule 4)", unread?.code === EXIT.ERROR && /502/.test(unread.message), unread?.message);
  const undeclared = await refusal(sealed.hasAutomation(forge({ layout: { workflows: ".forge", files: { production: "p.yml" } } }).fg, REPO, "write"));
  check("a module that declares no such automation: not set up (7), nothing read", undeclared?.code === EXIT.NOT_CONFIGURED && /declares no automation for "write"/.test(undeclared.message), undeclared?.message);
  const key = await settled(sealed.transportKeyOf(f.fg, REPO));
  check("the repository's transport key is read where every collaborator reads it, never as a variable they may not read, a public key", isPublicKey(key) && f.calls.some((c) => c[0] === "readSharedValue" && c[2] === "TRANSPORT_PUBLIC_KEY") && !f.calls.some((c) => c[0] === "readVariable"), JSON.stringify(key));
  const absent = await refusal(sealed.transportKeyOf(forge({ shared: { exists: false } }).fg, REPO));
  check("no transport key: not set up (7), who sets it named", absent?.code === EXIT.NOT_CONFIGURED && /ensure-transport-key/.test(absent.message), absent?.message);
  const garbage = await refusal(sealed.transportKeyOf(forge({ shared: { exists: true, value: "pas une cle" } }).fg, REPO));
  check("a posted value that is not a public key is an error (1), never a key", garbage?.code === EXIT.ERROR && /not a public key/.test(garbage.message), garbage?.message);
}

// ── A sealed write ──────────────────────────────────────────────────────────
{
  const f = forge();
  // A name long enough never to be read by chance in the sealed payload, which is random: a name of
  // three letters was found there about once in a thousand runs, and the recette failed for nothing
  // (R7, revue finale C5).
  const NAME = "CLE_DE_LA_RECETTE_SCELLEE";
  const w = await settled(sealed.writeVarsSealed(f.fg, REPO, { vars: { [NAME]: "valeur-secrete" }, environments: ["production", "preview"] }));
  const run = f.started()[0];
  const inputs = run?.[3]?.inputs ?? {};
  let opened = null;
  try {
    opened = open(inputs.payload, f.repoPair.privateKey, "write-vars");
  } catch {
    opened = null;
  }
  check("the write automation is started, by the file the module declares", f.started().length === 1 && run[2] === "ecrire.yml" && run[1] === REPO);
  check("... its input holds no clear value, only the payload sealed for the repository and a correlation", !JSON.stringify(inputs).includes("valeur-secrete") && !JSON.stringify(inputs).includes(NAME) && typeof inputs.correlation_id === "string" && Object.keys(inputs).sort().join() === "correlation_id,payload");
  check("... the repository's private key opens it: the value, for that repository, where asked", opened?.vars?.[NAME] === "valeur-secrete" && opened.repository === REPO && opened.environments?.join() === "production,preview", JSON.stringify(opened));
  check("... THIS run is followed, by the identifier the forge gave for it (C8)", f.calls.some((c) => c[0] === "waitRun" && c[2] === 41));
  check("... and only names come back", w.runId === 41 && w.written?.join() === NAME && w.environments?.join() === "production,preview" && !JSON.stringify(w).includes("valeur-secrete"), JSON.stringify(w));
  const again = forge();
  await settled(sealed.writeVarsSealed(again.fg, REPO, { vars: { CLE: "v" }, environments: ["preview"] }));
  check("each start carries a correlation of its own", typeof inputs.correlation_id === "string" && again.started()[0]?.[3]?.inputs?.correlation_id !== inputs.correlation_id);

  const notMigrated = forge({ present: ["lire.yml"] });
  const nm = await refusal(sealed.writeVarsSealed(notMigrated.fg, REPO, { vars: { CLE: "v" }, environments: ["preview"] }));
  check("a repository without the write automation: not set up (7), the administrator's migration named, nothing started", nm?.code === EXIT.NOT_CONFIGURED && /migrate-ci/.test(nm.message) && /ecrire\.yml/.test(nm.message) && notMigrated.started().length === 0, nm?.message);
  const noKey = forge({ shared: { exists: false } });
  const nk = await refusal(sealed.writeVarsSealed(noKey.fg, REPO, { vars: { CLE: "v" }, environments: ["preview"] }));
  check("a repository without its transport key: nothing started", nk?.code === EXIT.NOT_CONFIGURED && noKey.started().length === 0, nk?.message);
  const signedOut = forge({ reach: { signedIn: false, reason: "not-signed-in" } });
  const so = await refusal(sealed.writeVarsSealed(signedOut.fg, REPO, { vars: { CLE: "v" }, environments: ["preview"] }));
  check("a forge signed out: nothing read, nothing started", so?.code === EXIT.NOT_CONFIGURED && signedOut.calls.every((c) => c[0] === "status"), JSON.stringify(signedOut.calls));

  const said = forge({ end: { state: "failed", reason: "The payload was sealed for org/autre, not for this repository: nothing was written." } });
  const fr = await refusal(sealed.writeVarsSealed(said.fg, REPO, { vars: { CLE: "v" }, environments: ["preview"] }));
  check("a run that refused is an error (1), in the run's own words", fr?.code === EXIT.ERROR && /^The run refused: The payload was sealed for org\/autre/.test(fr.message), fr?.message);
  const mute = forge({ end: { state: "canceled" } });
  const mr = await refusal(sealed.writeVarsSealed(mute.fg, REPO, { vars: { CLE: "v" }, environments: ["preview"] }));
  check("... one that ended without a word: how it ended, and where to read it", mr?.code === EXIT.ERROR && /ended "canceled"/.test(mr.message) && /runs\/41/.test(mr.message), mr?.message);
  const slow = forge({ end: { state: "timeout", reason: "still queued" } });
  const sr = await refusal(sealed.writeVarsSealed(slow.fg, REPO, { vars: { CLE: "v" }, environments: ["preview"], timeoutSeconds: 7 }));
  check("a run that did not end in time: an error, never said done, the time given", sr?.code === EXIT.ERROR && /did not end in 7 s/.test(sr.message) && /Nothing is said done/.test(sr.message) && slow.calls.some((c) => c[0] === "waitRun" && c[3]?.timeoutSeconds === 7), sr?.message);
}

// ── A sealed read ───────────────────────────────────────────────────────────
{
  const f = forge();
  const r = await settled(sealed.readVarsSealed(f.fg, REPO, "production"));
  const inputs = f.started()[0]?.[3]?.inputs ?? {};
  check("the read automation is started for that environment, with a key made for this read alone", f.started()[0]?.[2] === "lire.yml" && inputs.target === "production" && inputs.what === "vars" && isPublicKey(inputs.recipient) && typeof inputs.correlation_id === "string");
  check("... what the run sealed is opened here, and only here", r.values?.NEXT_PUBLIC_URL === "https://prod.example" && r.unreadable?.join() === "SECRET_KEY", JSON.stringify(r));
  check("... read in THIS run's artifact", f.calls.some((c) => c[0] === "artifact" && c[2] === 41 && c[3] === "sealed"));
  const again = forge();
  await settled(sealed.readVarsSealed(again.fg, REPO, "production"));
  check("each read makes a key of its own", isPublicKey(inputs.recipient) && again.started()[0]?.[3]?.inputs?.recipient !== inputs.recipient);
  const bare = await settled(sealed.readVarsSealed(forge({ artifact: { data: {} } }).fg, REPO, "preview"));
  check("a read that found nothing: no values, nothing unreadable, never undefined", JSON.stringify(bare) === JSON.stringify({ values: {}, unreadable: [] }), JSON.stringify(bare));
  const lost = await refusal(sealed.readVarsSealed(forge({ artifact: null }).fg, REPO, "preview"));
  check("a run that left nothing to read is an error (1), the run named, never an empty read", lost?.code === EXIT.ERROR && /could not be found among its artifacts/.test(lost.message) && /runs\/41/.test(lost.message), lost?.message);
  const stray = await refusal(sealed.readVarsSealed(forge({ artifact: { forKey: "other" } }).fg, REPO, "preview"));
  check("what was sealed for another key is refused, never read as empty", stray !== null, String(stray?.message));
  const signedOut = forge({ reach: { signedIn: false, reason: "not-signed-in" } });
  const so = await refusal(sealed.readVarsSealed(signedOut.fg, REPO, "preview"));
  check("a read with the forge signed out: nothing read, nothing started", so?.code === EXIT.NOT_CONFIGURED && signedOut.calls.every((c) => c[0] === "status"), JSON.stringify(signedOut.calls));
  const notMigrated = forge({ present: ["ecrire.yml"] });
  const nm = await refusal(sealed.readVarsSealed(notMigrated.fg, REPO, "preview"));
  check("a repository without the read automation: not set up (7), nothing started", nm?.code === EXIT.NOT_CONFIGURED && /lire\.yml/.test(nm.message) && notMigrated.started().length === 0, nm?.message);
  const addr = forge({ artifact: { data: { address: { url: "https://atelier.example.app", aliases: [] } } } });
  const a = await settled(sealed.readAddressSealed(addr.fg, REPO));
  const asked = addr.started()[0]?.[3]?.inputs ?? {};
  check("the site's address, read the same way, for production", a?.url === "https://atelier.example.app" && asked.what === "address" && asked.target === "production", JSON.stringify(a));
  check("... and a site never deployed to production is null, said by the caller", (await settled(sealed.readAddressSealed(forge({ artifact: { data: {} } }).fg, REPO))) === null);
}

// ── A forge that keeps its default branch to those who may publish (GitLab, lot 7, 5f-3b) ─────
{
  const kept = (o = {}) => forge({ defaultBranchRuns: "publishers", identity: "session", ...o });
  const vars = { vars: { CLE: "v" }, environments: ["preview"] };
  const f = kept();
  await settled(sealed.writeVarsSealed(f.fg, REPO, vars));
  const run = f.started()[0];
  check("a collaborator's sealed write starts on their working branch, under the account the forge names", run?.[3]?.ref === "collab/alice" && f.calls.some((c) => c[0] === "branch" && c[2] === "collab/alice"), JSON.stringify(run?.[3]));
  check("... the automation read on that branch, the one that runs", f.calls.some((c) => c[0] === "readFile" && c[3]?.ref === "collab/alice") && !f.calls.some((c) => c[0] === "readFile" && !c[3]?.ref));
  const r = kept();
  await settled(sealed.readVarsSealed(r.fg, REPO, "preview"));
  check("... and the sealed read too, its automation read on that branch", r.started()[0]?.[3]?.ref === "collab/alice" && r.calls.some((c) => c[0] === "readFile" && c[3]?.ref === "collab/alice") && r.calls.some((c) => c[0] === "artifact" && c[3] === "sealed"));
  const noBranch = kept({ branches: [] });
  const nb = await refusal(sealed.writeVarsSealed(noBranch.fg, REPO, vars));
  check("a working branch the forge does not have: not set up (7), /install-project named, nothing started", nb?.code === EXIT.NOT_CONFIGURED && /collab\/alice/.test(nb.message) && /\/install-project/.test(nb.message) && noBranch.started().length === 0, nb?.message);
  const behind = kept({ presentOn: { "collab/alice": ["lire.yml"] } });
  const bh = await refusal(sealed.writeVarsSealed(behind.fg, REPO, vars));
  check("a working branch that does not carry the automation yet: not set up (7), the skill that syncs it named, nothing started", bh?.code === EXIT.NOT_CONFIGURED && /ecrire\.yml/.test(bh.message) && /_sync-branch/.test(bh.message) && behind.started().length === 0, bh?.message);
  const nameless = kept({ reach: { signedIn: true } });
  const nl = await refusal(sealed.writeVarsSealed(nameless.fg, REPO, vars));
  check("an account the forge does not name: nothing started, never a branch guessed", nl?.code === EXIT.NOT_CONFIGURED && nameless.started().length === 0 && !nameless.calls.some((c) => c[0] === "branch"), nl?.message);
  const admin = kept({ identity: "organisation" });
  await settled(sealed.writeVarsSealed(admin.fg, REPO, vars));
  check("the administrator, acting with the organisation's key, starts on the default branch", admin.started().length === 1 && !("ref" in (admin.started()[0]?.[3] ?? {})) && !admin.calls.some((c) => c[0] === "branch"));
  const open = forge({ identity: "session" });
  await settled(sealed.writeVarsSealed(open.fg, REPO, vars));
  check("a forge that does not keep its default branch: a collaborator starts there, as before", open.started().length === 1 && !("ref" in (open.started()[0]?.[3] ?? {})) && !open.calls.some((c) => c[0] === "branch"));
}

console.log(`\n${checks - failures}/${checks} checks`);
process.exitCode = failures ? 1 : 0;
