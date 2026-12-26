// through-forge.mjs - The host facade on a machine that holds no key of the host: an
// organisation's collaborator (credentials.mjs says REACHES_HOST = "forge").
//
// The site is reached through the project's repository, the forge's module opened with this
// harness's identity (scripts/forge/forge.mjs): its variables written and read SEALED for the
// repository and for this machine (scripts/host/sealed.mjs, scripts/host/transport.mjs), its
// address and THE deployment of a commit read in the runs of its automations, with the site's
// own key that only the continuous integration holds (rule 9). The rule of publication is kept
// here too (rule 3): without the right to publish, a variable goes to the previews, and a
// production one is refused before anything is sent (the run's gate refuses it anyway).
//
// What only the organisation's key can do (create a site, read its plan, attach a domain, suspend
// it...) is the administrator's: said so, with the command they run (6).

import { resolve as resolvePath } from "node:path";
import { EXIT, ProviderError } from "../stack/contract.mjs";
import { loadModule } from "../stack/resolve.mjs";
import { sheetOf } from "../stack/modules.mjs";
import { ENVIRONMENTS, isPublicVar } from "./contract.mjs";
import { applySubprocessor, manifestApp, parseVars } from "./host.mjs";
import { hasAutomation, readAddressSealed, readVarsSealed, transportKeyOf, writeVarsSealed } from "./sealed.mjs";
import { openForge, projectRepository } from "../forge/forge.mjs";

/** The administrator's command for what a collaborator's machine cannot do. */
const ADMINISTRATOR = {
  create: "/new-project",
  record: "/new-project",
  sites: "/manage-infra",
  scope: "/start-hypervibe-code",
  limits: "/quotas",
  dashboard: "/manage-infra",
  owns: "/add-domain",
  retarget: "/add-domain",
  domain: "/add-domain",
  previews: "/manage-infra",
  "delete-preview": "/manage-infra",
  suspend: "/delete-project",
  destroy: "/delete-project",
  inventory: "/manage-infra",
  connect: null,
};

const publicApp = (app) => ({ id: app.id, name: app.name, scope: app.scope ?? null });

function refused(cmd) {
  if (cmd === "deploy") {
    return new ProviderError(EXIT.UNSUPPORTED, "A collaborator deploys by pushing the code: the repository's automations deploy it (a branch to its preview, main to production for those who may publish). Follow it with `wait --sha <commit>`.");
  }
  const who = ADMINISTRATOR[cmd];
  return new ProviderError(EXIT.UNSUPPORTED, `"${cmd}" needs the organisation's key of the host, which only the administrator holds${who ? ` (${who})` : ""}: a collaborator's machine reaches the site through the repository's automations.`);
}

/** The environments a write goes to: those asked, or by default production and preview for who
 *  may publish, the previews for the others (rule 3). A public variable goes to development too
 *  by default: it is in the page the browser receives anyway. Only among those the host keeps
 *  (`kept`, its module's meta.environments): at a host where development is the project's local
 *  .env, the host is never asked for it, its automation would refuse the whole write. */
function targetsFor(name, asked, may, kept) {
  if (asked) return asked;
  const base = (may === true ? ["production", "preview"] : ["preview"]).filter((e) => kept.includes(e));
  return isPublicVar(name) && kept.includes("development") ? [...base, "development"] : base;
}

/** The forge's refusals come in the facade's codes already: a forge that is not ready (its
 *  sign-in, the repository's automation or transport key) is "not set up" (7). `inject.forgeModule`:
 *  recettes only, a forge kept in memory. */
export async function throughForge(args, inject = {}) {
  return verb(args, inject);
}

/** THE deployment of a commit as the forge's run of it says it: a run that succeeded is ready, its
 *  address what the run printed for its reader (its notes), the run's own page `runUrl`. */
function deploymentOf(d) {
  const notes = d.notes ?? {};
  return {
    state: d.state === "success" ? "ready" : d.state,
    ...(notes.Deployment ? { url: notes.Deployment } : {}),
    ...(notes["Site address"] ? { address: notes["Site address"] } : {}),
    // A preview's address that stays the same from push to push (Enterprise 2.5.16).
    ...(notes["Fixed address"] ? { fixedAddress: notes["Fixed address"] } : {}),
    ...(d.url ? { runUrl: d.url } : {}),
    ...(d.reason ? { reason: d.reason } : {}),
  };
}

/** @returns {Promise<{code: number, out: object}>} */
async function verb({ cmd, flags, positional, stdin }, inject) {
  const projectDir = resolvePath(flags["project-dir"] ?? process.cwd());
  const resolved = await loadModule("host", { projectDir });
  const mod = resolved.module;
  const head = { provider: resolved.provider, displayName: mod.meta.displayName, reaches: "forge" };
  let opened = null;
  const theForge = async () => (opened ??= await openForge({ projectDir, ...(inject.forgeModule ? { module: inject.forgeModule, credential: () => null } : {}) }));
  // The project's repository: the one named, else the one the project records or pushes to. Why
  // none was found is said in projectRepository's own words (no repository at all, or one at
  // another forge than the project's), never as the same "none".
  const repo = async () => {
    if (typeof flags.repo === "string") return flags.repo;
    const fg = await theForge();
    try {
      return projectRepository(fg).repo;
    } catch (e) {
      throw new ProviderError(e?.code ?? EXIT.NOT_FOUND, `${String(e?.message ?? e).replace(/\s*Nothing was done\.$/, "")} Run from the project's root, or name it with --repo <owner/name>. Nothing was done.`);
    }
  };
  const recorded = () => manifestApp({ module: mod, projectDir, provider: resolved.provider });
  const region = () => recorded().app?.region ?? mod.regions().find((r) => r.default)?.id ?? null;

  switch (cmd) {
    case "status": {
      const r = await repo();
      const fg = await theForge();
      const reach = await fg.module.status().catch((e) => ({ signedIn: false, detail: e?.message ?? String(e) }));
      if (!reach.signedIn) return { code: 0, out: { ...head, repo: r, signedIn: false, reason: reach.detail ?? reach.reason ?? null } };
      const workflows = {};
      for (const role of Object.keys(fg.module.meta.ciLayout?.files ?? {})) workflows[role] = await hasAutomation(fg, r, role);
      // A key that is absent and a key that could not be read are told apart (C20).
      let transportKey = null;
      let transportKeyProblem = null;
      try {
        transportKey = (await import("./transport.mjs")).fingerprint(await transportKeyOf(fg, r));
      } catch (e) {
        transportKeyProblem = e?.code === EXIT.NOT_CONFIGURED ? "absent" : "unreadable";
      }
      const publish = await fg.module.mayPublish(r);
      return { code: 0, out: { ...head, repo: r, signedIn: true, login: publish.login, mayPublish: publish.may, workflows, transportKey, ...(transportKeyProblem ? { transportKeyProblem } : {}) } };
    }
    case "requirements":
      return {
        code: 0,
        out: {
          ...head,
          clis: (await theForge()).module.requirements().clis,
          credential: null,
          vaultWindow: null,
          setup: sheetOf("host", resolved.provider),
          freeTier: mod.meta.freeTier ?? null,
          sharedDomain: mod.meta.sharedDomain ?? null,
          injectedEnv: mod.meta.injectedEnv ?? [],
          injectedEnvPrefixes: mod.meta.injectedEnvPrefixes ?? [],
        },
      };
    case "regions":
      return { code: 0, out: { ...head, regions: mod.regions() } };
    case "rules":
      return { code: 0, out: { ...head, rules: mod.rules() } };
    case "runtime":
      // The files of a project the CI deploys: the region recorded, the host's own deployments off.
      return { code: 0, out: { ...head, ...mod.runtime({ region: region(), pipeline: true }) } };
    case "find": {
      const r = recorded();
      if (!r.app) throw new ProviderError(EXIT.NOT_FOUND, "No site is recorded in this project's manifest.");
      return { code: 0, out: { ...head, app: publicApp(r.app), from: "manifest" } };
    }
    case "subprocessor": {
      // Where the region comes from is said (rule 10): the one given, or the one the manifest
      // recorded. This machine cannot read the site at the host: without either, the entry says the
      // region is not recorded, never the module's default (final review, 3.7).
      const recordedRegion = recorded().app?.region ?? null;
      const at = typeof flags.region === "string" ? flags.region : recordedRegion;
      const regionSource = typeof flags.region === "string" ? "given" : recordedRegion ? "manifest" : null;
      const sub = await mod.subprocessor({ region: at ?? undefined });
      if (!flags.apply) return { code: 0, out: { ...head, region: at, regionSource, ...sub } };
      return { code: 0, out: { ...head, region: at, regionSource, key: sub.key, ...applySubprocessor(projectDir, sub.entry) } };
    }
    case "address": {
      const a = await readAddressSealed(await theForge(), await repo());
      if (!a) throw new ProviderError(EXIT.NOT_FOUND, "This site has no production address yet: it was never deployed to production.");
      return { code: 0, out: { ...head, ...a } };
    }
    case "wait": {
      if (!flags.sha) throw new ProviderError(EXIT.ERROR, "wait --sha <commit>: THIS deployment, never the latest one (rule 7).");
      const timeoutSeconds = Number(flags.timeout ?? 900);
      if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) throw new ProviderError(EXIT.ERROR, "--timeout <seconds>: a positive number.");
      const environment = flags.environment === "preview" ? "preview" : "production";
      const d = deploymentOf(await (await theForge()).module.waitDeployment(await repo(), { sha: String(flags.sha), environment, timeoutSeconds }));
      return { code: d.state === "ready" ? 0 : EXIT.ERROR, out: { ...head, environment, ...d } };
    }
    case "vars": {
      const [sub, ...names] = positional;
      const r = await repo();
      if (sub === "list") {
        const environment = typeof flags.environment === "string" ? flags.environment : "preview";
        if (!ENVIRONMENTS.includes(environment)) throw new ProviderError(EXIT.ERROR, `Unknown environment "${environment}" (${ENVIRONMENTS.join(", ")}).`);
        const read = await readVarsSealed(await theForge(), r, environment);
        const vars = [...Object.keys(read.values).map((name) => ({ name, environments: [environment], secret: false })), ...read.unreadable.map((name) => ({ name, environments: [environment], secret: true }))];
        return { code: 0, out: { ...head, repo: r, vars } };
      }
      if (sub === "set") {
        if (names.length) throw new ProviderError(EXIT.ERROR, "vars set takes its KEY=VALUE lines on the standard input, never as arguments: nothing was written.");
        const vars = parseVars(stdin());
        if (!Object.keys(vars).length) throw new ProviderError(EXIT.ERROR, "No KEY=VALUE line on the standard input: nothing was written.");
        const requested = flags.environments ? String(flags.environments).split(",").map((e) => e.trim()).filter(Boolean) : null;
        for (const e of requested ?? []) if (!ENVIRONMENTS.includes(e)) throw new ProviderError(EXIT.ERROR, `Unknown environment "${e}" (${ENVIRONMENTS.join(", ")}).`);
        // An environment the host does not keep (development, where the project's local .env is it)
        // is left to the local .env, which push-env-vars.mjs writes, and said in the answer
        // (notKept): asked of the host, it would make its automation refuse the whole write. Asked
        // alone, nothing is sent, and the module's procedure is named.
        const kept = (mod.meta.environments ?? ENVIRONMENTS).filter((e) => ENVIRONMENTS.includes(e));
        const notKept = (requested ?? []).filter((e) => !kept.includes(e));
        const asked = requested ? requested.filter((e) => kept.includes(e)) : null;
        if (requested && !asked.length) {
          throw new ProviderError(EXIT.UNSUPPORTED, `${mod.meta.displayName} keeps no ${notKept.join(", ")} environment: the project's local .env is it. Nothing was sent.`, { verb: `environment ${notKept.join(", ")}`, procedure: mod.meta.procedures?.environments ?? null });
        }
        const fg = await theForge();
        const publish = await fg.module.mayPublish(r);
        if (asked?.includes("production") && publish.may === false) {
          throw new ProviderError(EXIT.ERROR, `${publish.login ?? "This account"} may not publish to production, so may not write a production variable: nothing was sent. Without that right, a variable goes to the previews; the administrator grants it with /manage-collabs.`);
        }
        // One sealed run per group of environments.
        const groups = new Map();
        for (const [name, value] of Object.entries(vars)) {
          const envs = targetsFor(name, asked, publish.may, kept);
          const key = envs.join(",");
          if (!groups.has(key)) groups.set(key, { environments: envs, vars: {} });
          groups.get(key).vars[name] = value;
        }
        const written = {};
        for (const g of groups.values()) {
          await writeVarsSealed(fg, r, { vars: g.vars, environments: g.environments });
          for (const e of g.environments) (written[e] ??= []).push(...Object.keys(g.vars));
        }
        return { code: 0, out: { ...head, repo: r, written, mayPublish: publish.may, ...(notKept.length ? { notKept } : {}) } };
      }
      if (sub === "remove") throw refused("vars remove");
      throw new ProviderError(EXIT.ERROR, "vars list | vars set");
    }
    default:
      throw refused(cmd);
  }
}
