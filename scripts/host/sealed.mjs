// sealed.mjs - A site's variables written and read SEALED, through the automations of the project's
// repository: on a machine that holds no key of the host (an organisation's collaborator), and for
// an administrator who reads a project without opening its site. The values are sealed by
// scripts/host/transport.mjs; the forge's MODULE starts the automation, and THIS run is followed by
// the identifier the forge gives back for it, never found again among the latest runs (lot 7, 5b:
// C8). No provider is named here: the automations' files are those the module declares
// (meta.ciLayout.files), the transport key a variable of the repository.
//
// `fg`: an opened forge (scripts/forge/forge.mjs, openForge), with the harness's identity.

import { randomUUID } from "node:crypto";
import { workBranch } from "../forge/contract.mjs";
import { EXIT, ProviderError } from "../stack/contract.mjs";
import { PUBLIC_KEY_VARIABLE, isPublicKey, makeKeyPair, open, sealWrite } from "./transport.mjs";

/** How long a sealed run is given to end, by default. */
const RUN_SECONDS = 300;

const notReady = (message) => new ProviderError(EXIT.NOT_CONFIGURED, message);

/** The forge reached by this machine, before anything is started: said as the forge says it (signed
 *  out, a key refused, a vault closed), never found out from a run that fails. */
export async function requireReach(fg) {
  const reach = await fg.module.status().catch((e) => ({ signedIn: false, reason: "unreachable", detail: e?.message ?? String(e) }));
  if (reach.signedIn) return reach;
  if (reach.reason === "vault-closed") throw new ProviderError(EXIT.LOCKED, `${reach.detail ?? "The vault is closed."} Nothing was started.`);
  if (reach.reason === "not-signed-in") throw notReady(`The forge's command line is not signed in on this machine (${reach.detail ?? "no account"}): /start-hypervibe-code signs it in, then retry. Nothing was started.`);
  if (reach.reason === "key-refused") throw notReady(`The forge refused the organisation's key (${reach.detail ?? "no detail"}): it may have been revoked or may have expired, and the administrator sets it again with the start skill of their harness. Nothing was started.`);
  if (reach.reason === "not-configured") throw notReady(`${reach.detail ?? "The organisation's key of the forge is set up nowhere."} Nothing was started.`);
  throw new ProviderError(EXIT.ERROR, `The forge could not be reached (${reach.detail ?? reach.reason ?? "no answer"}). Nothing was started; retry in a moment.`);
}

/** The file of one of the automations the harness writes (production, preview, write, read). */
function fileOf(fg, role) {
  const layout = fg.module.meta.ciLayout ?? {};
  const name = layout.files?.[role];
  if (!name || !layout.workflows) throw notReady(`${fg.displayName} declares no automation for "${role}": nothing was done.`);
  return { name, path: `${layout.workflows}/${name}` };
}

/** Whether the repository carries that automation, read at the forge (on `ref`, a branch, when
 *  given): a read that fails throws, never taken for an absence (rule 4). */
export async function hasAutomation(fg, repo, role, ref = null) {
  return (await fg.module.readFile(repo, fileOf(fg, role).path, ref ? { ref } : undefined)) !== null;
}

/** The branch a sealed run is started on: the default one (null), unless the forge reserves a run
 *  there to those who may publish (meta.defaultBranchRuns) and this harness acts as a person
 *  (a collaborator): then their own working branch, which carries the automations (lot 7, 5f-3b).
 *  `reach`: the forge's status, which names the account. */
export function runBranchOf(fg, reach) {
  if (fg.module.meta?.defaultBranchRuns !== "publishers" || fg.identity !== "session") return null;
  if (!reach?.account) throw notReady(`${fg.displayName} starts no run on the default branch for a collaborator, and the account this machine is signed in with was not read: nothing was started.`);
  return workBranch(reach.account);
}

async function requireAutomation(fg, repo, role, ref = null) {
  if (ref && !(await fg.module.branch(repo, ref))) {
    throw notReady(`${fg.displayName} starts a collaborator's runs on their working branch, and ${ref} is not on ${repo}: /install-project creates it, then retry. Nothing was started.`);
  }
  if (await hasAutomation(fg, repo, role, ref)) return;
  if (ref) throw notReady(`Your working branch ${ref} does not carry ${fileOf(fg, role).name} yet: bring it up to date with the organisation's work (the _sync-branch skill does it), then retry. Nothing was started.`);
  throw notReady(`${repo} has no ${fileOf(fg, role).name}: either the administrator has not migrated this project yet (provision-project.mjs migrate-ci, which the administrator's /rotate-tokens and the update of their harness run), or it is not a project of the organisation. Nothing was done.`);
}

/** The repository's transport key (a public key: shown, never secret), where the forge keeps a value
 *  every collaborator reads (readSharedValue: a collaborator may read none of the repository's
 *  variables on some forges, lot 7, 5f-3b-3). Absent only after a read that succeeded; a key that
 *  could not be read is said, never "no key" (C20). */
export async function transportKeyOf(fg, repo) {
  const v = await fg.module.readSharedValue(repo, PUBLIC_KEY_VARIABLE);
  if (!v.exists) {
    throw notReady(`${repo} has no transport key (${PUBLIC_KEY_VARIABLE}): its administrator sets it (provision-project.mjs ensure-transport-key, or the migration). Nothing was sent.`);
  }
  if (!isPublicKey(v.value)) {
    throw new ProviderError(EXIT.ERROR, `${repo}'s ${PUBLIC_KEY_VARIABLE} is not a public key: nothing was sent. Its administrator sets it again (provision-project.mjs ensure-transport-key).`);
  }
  return v.value;
}

/** Starts the automation with its inputs (on `ref` when given), and follows THIS run to its end: a
 *  refusal is said in the run's own words. */
async function runSealed(fg, repo, role, inputs, timeoutSeconds, ref = null) {
  const { name } = fileOf(fg, role);
  const started = await fg.module.runAutomation(repo, name, { ...(ref ? { ref } : {}), inputs: { ...inputs, correlation_id: randomUUID() } });
  const end = await fg.module.waitRun(repo, started.id, { timeoutSeconds });
  if (end.state === "success") return end;
  if (end.state === "timeout") {
    throw new ProviderError(EXIT.ERROR, `The run of ${name} did not end in ${timeoutSeconds} s (${end.reason ?? "still running"})${end.url ? `: ${end.url}` : ""}. Nothing is said done.`);
  }
  throw new ProviderError(EXIT.ERROR, end.reason ? `The run refused: ${end.reason}` : `The run of ${name} ended "${end.state}"${end.url ? ` (${end.url})` : ""}.`);
}

/** The values, sealed for the repository, written at the host by its automation. Names only come
 *  back. */
export async function writeVarsSealed(fg, repo, { vars, environments, timeoutSeconds = RUN_SECONDS }) {
  const ref = runBranchOf(fg, await requireReach(fg));
  await requireAutomation(fg, repo, "write", ref);
  const key = await transportKeyOf(fg, repo);
  const payload = sealWrite({ vars, environments, repository: repo }, key);
  const end = await runSealed(fg, repo, "write", { payload }, timeoutSeconds, ref);
  return { runId: end.id, written: Object.keys(vars), environments };
}

/** What the read automation found at the host, sealed for a key made for this read alone: its
 *  private half never leaves this process, the run's artifact and log hold no clear value. */
async function readSealed(fg, repo, inputs, timeoutSeconds = RUN_SECONDS) {
  const ref = runBranchOf(fg, await requireReach(fg));
  await requireAutomation(fg, repo, "read", ref);
  const pair = makeKeyPair();
  const end = await runSealed(fg, repo, "read", { ...inputs, recipient: pair.publicKey }, timeoutSeconds, ref);
  const sealed = await fg.module.artifact(repo, end.id, "sealed");
  if (!sealed) throw new ProviderError(EXIT.ERROR, `What the run read could not be found among its artifacts (${end.url ?? `run ${end.id}`}).`);
  return open(Buffer.from(sealed).toString("utf8"), pair.privateKey, "read-vars");
}

/** @returns {Promise<{values: Record<string, string>, unreadable: string[]}>} */
export async function readVarsSealed(fg, repo, environment) {
  const data = await readSealed(fg, repo, { target: environment, what: "vars" });
  return { values: data.values ?? {}, unreadable: data.unreadable ?? [] };
}

/** @returns {Promise<{url: string, aliases: string[]}|null>} null: never deployed to production */
export async function readAddressSealed(fg, repo) {
  return (await readSealed(fg, repo, { what: "address", target: "production" })).address ?? null;
}
