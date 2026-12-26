// contract.mjs - The host capability: where a project's SITE runs, whichever provider runs it.
//
// FROZEN on 30/09/2026 (lot 5 of docs/conception-stack-modulaire.md, step 6). AMENDED on 04/10/2026
// by a decision of the plan (section 10, point 16 a, granted by the author that day): an optional
// meta field, injectedEnvPrefixes, beside the exact list injectedEnv, read through
// isInjectedVar. AMENDED again on 08/10/2026 (lot 7, step 4d: decision 5 of the lot, granted by
// The author on 06/10/2026, a project made by a person enters an organisation without anything being
// copied): one optional verb, detachDomain. AMENDED on 15/10/2026 (lot 8, step 7a: the installers
// read the host's command line from its module): what requirements() may say of it, below. AMENDED
// on 23/10/2026 (decision 2 of the pass before lot 9, granted by the author on 20/10/2026): a status
// may complete an attachment that the host makes only once the record is in place (domainStatus,
// below), and is therefore never among the verbs of a person's own key
// (scripts/stack/own-account.mjs). AMENDED on 20/11/2026 (decision of the author that day, after a
// real trial: a site built at the host by a task started from the person's machine, without
// Docker nor a forge automation): one optional meta field, selfBuild; rule 1 names the third path
// it opens, for a person's project only (the facade says whose harness it is, and says
// `selfBuild` in its status only there); and runtime().pipelineRequired says false there.
// Nothing else moved. Drafted on 27/09/2026
// from the inventory
// of 27/09/2026 (_outils/lot5/INVENTAIRE.md of the working copy: what the three harnesses do
// with today's host) and from the contract proposal the author decided on the same day
// (_outils/lot5/PROJET-CONTRAT.md): two capabilities, not one. This one is the SITE (the web
// application of the project, its public address, its server functions). The processes that
// run beside it (an agent, an automation the clock wakes) are another capability, with its
// own lot: they read the site's address from here, and nothing else.
// It froze, like the database and the storage did, once a second provider had passed on a real
// account: the default host, tried in real with the person's and an organisation's harnesses
// (groups 1 to 7, 27-28/09/2026), then a host that builds nothing and runs an image (25 steps out
// of 25 on 30/09/2026, and the organisation's whole path the same day). A contract drawn from one
// implementation looks like it.
//
// Frozen means: a verb, a rule or a list below changes here only by a decision written in the
// plan, with every module and the recette moved in the same change. The recette holds the frozen
// lists (test-host-contract.mjs, "the contract is the frozen one"): a verb added in passing makes
// it fail. What a provider cannot do is never a reason to change the contract: it answers "not
// supported", with its procedure (code 6). Every module also declares what it costs
// (meta.costs, scripts/stack/contract.mjs) and what it does by itself (meta.implicit, IMPLICIT).
//
// TWO WAYS OF BUILDING, and a module says which (meta.build):
//   "source"  the host builds from the code: it is sent the code, or linked to the repository;
//   "image"   the host runs an image built elsewhere. The image is built by the forge's
//             continuous integration, never on the person's machine (no Docker there): the
//             module ships the recipe and the script the CI calls (`pipeline`).
//             Amended 20/11/2026: a host of this kind may ALSO build the image itself, in a task
//             it runs, started from the person's machine by `deploy` (meta.selfBuild). A person's
//             project then needs no forge automation and no Docker anywhere: `deploy` sends ONE
//             commit's archive (never the working tree) and starts the task, `waitFor` follows
//             it to the site that serves that commit. An organisation's project keeps the CI.
//
// A SITE belongs to a project. The harness designates it by its identifier and its space, as
// the project's manifest records them (kind "host-app", or the module's own kind for sites
// created before the contract), and by the project's name only to find it the first time.
//
// Ten rules every provider keeps, because they are what the harness promises. Each one closes
// a defect the inventory found.
//   1. One deployment path per site. Either the host's native integration or the forge's CI,
//      never both in silence. In an organisation it is the CI (its checks: who may publish,
//      the recette, the schema), and the module turns the native deployments off. A person's
//      project at a host that builds by itself (meta.selfBuild, amended 20/11/2026) has a third
//      one: the harness's own command, from the person's machine. It is a publication, and the
//      guardrail asks before it as before a push.
//   2. A value never travels in clear outside the vault, the project's environment files and
//      the host: not as an argument, not in a log, not as a workflow input, not in an
//      artifact, not in the conversation. Reading values back is a named gesture (a backup),
//      never a default output. Where the host tells secrets apart, every value that is not
//      public is written as a secret, in every environment the host allows it in, and the
//      answer names the environments where it could not be (rather than hiding it).
//   3. What changes production follows the rule of publication. In an organisation, writing a
//      production variable is for those who may publish (the list deploy.yml reads); a
//      collaborator's writes go to the previews by default.
//   4. "Absent" (code 4) only after a lookup that succeeded. A failed list, an unreadable
//      plan, a closed vault say so: an unknown plan is "unknown", never "free".
//   5. Nothing is guessed. The account's space is chosen and recorded; a site is designated
//      by its identifier and its space; its address is READ at the host, never composed
//      (`<name>.<host's domain>`), never "the first of the list".
//   6. A write stays in the project. Updating a variable, a webhook or a service touches only
//      what the project owns, named by its manifest, never everything in the account that
//      "looks concerned".
//   7. Waiting is one command, and it waits for THIS deployment: by its commit, never "the
//      latest run"; ready, failed, canceled or timed out, said as such. Canceled: a later
//      deployment took its place. Waiting never puts an older version back over a newer one; going
//      back is a deployment of the older commit, asked for.
//   8. What the plan allows and forbids is said in one place, dated (`limits()`): ceilings,
//      commercial use, a data processing agreement or not, scale to zero, the longest a
//      request may run, whether the cache survives. The privacy registry, /add-stripe,
//      /quotas and the projects' rules read it.
//   9. An access handed out is bounded to what it serves. A CI receives the narrowest key the
//      host can make (a project); where it cannot make narrower than the account, the module
//      says so (meta.narrowestAccess), and the texts written for an organisation say it too.
//  10. Where the site runs is recorded. Created in the region asked for (the EU by default),
//      the region written to the manifest and read back, never assumed for an existing site.
//
// Errors are thrown as ProviderError (scripts/stack/contract.mjs): 4 absent, 6 unsupported
// (with its manual procedure), 7 not set up, 1 anything else.

/** The environments a site can have. A module says which ones it keeps (meta.environments):
 *  a host without previews has production only. */
export const ENVIRONMENTS = Object.freeze(["production", "preview", "development"]);

/** A variable's name as every host accepts it. */
export const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A variable the site's code sends to the visitor's browser: public by construction, never
 *  written as a secret (the build reads it in clear). Every other one is a secret (rule 2). */
export const isPublicVar = (name) => /^NEXT_PUBLIC_/.test(name);

/** A variable the host sets itself in a deployment (meta.injectedEnv, by its exact name, or
 *  meta.injectedEnvPrefixes, by its prefix): never a leftover of the project, never a third
 *  party. The one reading of both lists, for the inventory and the privacy audit alike. */
export const isInjectedVar = (meta, name) =>
  (meta?.injectedEnv ?? []).includes(name) || (meta?.injectedEnvPrefixes ?? []).some((prefix) => name.startsWith(prefix));

/** The manifest kind of a site created from this contract on. */
export const MANIFEST_KIND = "host-app";

/** The name of the host's script for a project's continuous integration (`pipeline()`), in the
 *  folder where the forge keeps the project's CI scripts: the workflows call it by this name
 *  whatever the host, so that changing host changes this file, never the workflows. */
export const CI_SCRIPT = "host-ci.mjs";

/** What a host does by itself, that a project relies on without asking for it. Each module says,
 *  for each (meta.implicit), "host" (the host does it) or "project" (the project must, and the
 *  module's runtime() says how). Found by replacing one host by another: a host that serves every
 *  container as it is left its previews open to search engines, where the first one kept them out
 *  by itself (trial of 30/09/2026). A new host answers every entry before it is shipped.
 *
 *  signInAddress (amended 20/11/2026, after the first real /bootstrap on a host that runs a
 *  container): the sign-in library the harness installs (Auth.js) answers 500 to every one of its
 *  routes in production unless it is told the site's address, or runs on a platform it recognises by
 *  itself; and a site served by its own Next.js server reads every request as asked at the address
 *  the server listens on, never the one the visitor typed. "host": the platform does both (the
 *  library recognises it, and a request carries the address it was asked at). "project": the site
 *  is GIVEN its address, in the variable the library reads (AUTH_URL), with the address read at the
 *  host, never one a request's headers say (scripts/_auth-url.mjs writes it when sign-in is
 *  installed, when the site's address changes, and before a publication). */
export const IMPLICIT = Object.freeze({
  https: "every address of the site is served over HTTPS, with a certificate the host obtains and renews",
  previewsNoindex: "a preview is kept out of search engines (runtime().nextConfig.noindexWhenEnv when the project must)",
  signInAddress: "the sign-in library knows the site's address by itself: it recognises the platform, and a request carries the address it was asked at (the site is given its address in AUTH_URL when the project must)",
});

/** The repository secrets that script reads, neutral: the key limited to the site (rule 9), the
 *  site's space, the site. `projectAccess()` fills them. */
export const CI_SECRETS = Object.freeze({ token: "HOST_TOKEN", space: "HOST_SPACE", site: "HOST_SITE" });

/**
 * @typedef {{id: string, name: string, scope: string|null}} App
 *   id: the host's own identifier; scope: the account's space it lives in (a team, a project
 *   of the provider), null when the account has only one.
 *
 * @typedef {{state: "ready"|"failed"|"canceled"|"timeout", id?: string, url?: string,
 *            sha?: string, logUrl?: string}} Deployment
 */

/** The management plane of the site. Every provider implements all of it; a verb its provider
 *  cannot do throws `unsupported(...)` with the manual procedure. */
export const MANAGEMENT = Object.freeze({
  capability: "host",
  required: [
    // regions(): {id: string, label: string, eu: boolean, default?: boolean}[]
    //   Where this host can run a site. The harness offers an EU one by default (rule 10).
    "regions",

    // createApp(project: {name: string, region?: string}): {app: App, created: boolean, region: string}
    //   Find or create. A region the host does not have is refused before anything is created
    //   (6). An existing site of that name is found, never created twice.
    "createApp",

    // findApp(project: {name: string, id?: string}): App
    //   By its identifier when the manifest has it, by its exact name otherwise. 4 only after
    //   a lookup that succeeded (rule 4).
    "findApp",

    // listApps(): App[]
    //   Every page: a provider's first page is not the list.
    "listApps",

    // setVars(app: App, vars: Record<string, string>, opts: {environments: string[]}):
    //   {written: Record<string, string[]>, readable: Record<string, string[]>}
    //   The values come from the calling process, never from an argument (rule 2). The answer
    //   carries NAMES only: per environment, what was written, and where a secret had to be
    //   stored readable because the host does not allow a secret there.
    "setVars",

    // listVars(app: App): {name: string, environments: string[], secret: boolean}[]
    //   Never a value.
    "listVars",

    // removeVars(app: App, names: string[], opts: {environments: string[]}): {removed: Record<string, string[]>}
    "removeVars",

    // deploy(app: App, opts: {environment: string, ref?: string, folder?: string}): {id: string, url?: string}
    //   `ref`: a branch of the repository the site is linked to. `folder` without `ref`: the
    //   project's folder as it is (its host's own tool deploys it), where the module can.
    //   From the code or from an image, as meta.build says. Starts it; waitFor follows it.
    "deploy",

    // waitFor(app: App, opts: {sha?: string, id?: string, environment?: string, timeoutSeconds: number}): Deployment
    //   THIS deployment (rule 7), found by its commit or its identifier.
    "waitFor",

    // address(app: App, opts?: {environment?: string}): {url: string, aliases: string[]}
    //   The real address, read at the host (rule 5).
    "address",

    // ownsAddress(app: App, url: string): {owned: boolean, kind: "production"|"preview"|"deployment"|null,
    //   onHostDomain: boolean}
    //   Is this address the site's own (its default address, or the address of one of its
    //   deployments or previews)? And is it on the host's own shared domain (onHostDomain), as
    //   opposed to a domain of the person's, even one attached to the site? A new domain repoints
    //   the site's own addresses on the host's domain, and those only: the Stripe webhooks, the
    //   processes' variables. Another site's address at the same host is never the site's.
    "ownsAddress",

    // runtime(opts?: {region?: string, pipeline?: boolean}): {files: {path: string, content: string}[],
    //   nextConfig?: {output: "standalone", whenEnv?: string, noindexWhenEnv?: string},
    //   pinPackageManager?: boolean,
    //   pipelineRequired?: boolean,
    //   maxRequestSeconds: number|null, cacheSurvives: string, nativeCron: boolean}
    //   What a project must carry to run there (the files the module delivers), and what the
    //   code must know about the host. The counterpart of the database's driver(). `pipeline`:
    //   the forge's CI deploys the site (an organisation's project), and the files keep the
    //   host's own deployments from the repository off where the host reads that there (rule 1).
    //   `nextConfig`: what the project's Next.js configuration must say for this host, written
    //   by scripts/host/next-config.mjs wherever the runtime files are written (`whenEnv`: only
    //   when that variable is set, which the host's own build does; `noindexWhenEnv`: a host that
    //   does not keep its previews out of search engines builds a preview with that variable set,
    //   and the project answers X-Robots-Tag: noindex then). `pinPackageManager`: the
    //   host's image installs the project with corepack, so package.json records the pnpm that
    //   made the lockfile (scripts/host/package-manager.mjs, written where nextConfig is). `pipelineRequired`: the
    //   forge's CI is the only way this host deploys, a person's project included (meta.build
    //   "image"): the first deployment goes through it. False where the harness builds from the
    //   person's machine (meta.selfBuild, amended 20/11/2026): the module then delivers no build
    //   recipe unless `pipeline` asks for the CI's.
    "runtime",

    // limits(): {plan: string, checked: string, commercialUse: boolean|null, dpa: boolean|null,
    //   scaleToZero: boolean, sleep?: {afterMinutes: number, byDefault: boolean, wakeSeconds?: number,
    //   alwaysOnCost: string},
    //   ceilings: object, sources: string[]}
    //   Rule 8. `plan` is "unknown" when it could not be read, never a guess. `sleep`: the site
    //   stops when nobody visits it and starts again at the next visit (alwaysOn changes it).
    "limits",

    // suspendApp(app: App): {suspended: boolean}
    // destroyApp(app: App, opts: {confirm: string}): {destroyed: boolean}
    //   What an organisation does (suspend), what a person does (destroy, the name repeated).
    "suspendApp",
    "destroyApp",
  ],
  optional: [
    // readVars(app: App, environment: string): {values: Record<string, string>, unreadable: string[]}
    //   The values the host gives back, for a backup. The caller writes them to a file; they
    //   are never printed (rule 2). A secret the host never gives back is listed in
    //   `unreadable`, never guessed nor written as empty.
    "readVars",

    // listPreviews(app: App): {id: string, branch: string|null, url: string|null, createdAt: string,
    //   state: "ready"|"building"|"failed"|"canceled"|null, stableUrl?: string|null}[]
    //   stableUrl (amended 02/12/2026, Enterprise 2.5.16): the branch's address that stays the same
    //   from push to push, where this deployment carries it (null: it does not); absent when the
    //   module could not say, never null for « could not read ».
    // deletePreview(app: App, id: string): {deleted: boolean, fixedRemoved?: string[], fixedKept?: string[]}
    //   A fixed address that points to this preview goes with it (fixedRemoved), first; one that
    //   could not be removed is said (fixedKept), the preview deleted all the same.
    //   meta.previews says how the host makes them: "native" (every branch), "per-branch"
    //   (one site per branch, made by the CI), or "none".
    "listPreviews",
    "deletePreview",

    // previewAccess(app: App, opts?: {open?: boolean}): {access: "open"|"restricted"|"password"|"unknown",
    //   production: boolean, changed: boolean, openedProduction?: boolean}
    //   (amended 02/12/2026, Enterprise 2.5.16) Who may open the site's previews: anyone who has
    //   the address (open), or the people of the host's space, signed in (restricted;
    //   `production`: the protection covers production too). Without `open`: read only. Set per
    //   site, never for a whole account. A host whose previews have no such setting does not
    //   carry it.
    "previewAccess",

    // aiCrawlers(app: App): {configured: boolean, firewallEnabled: boolean|null, settings: {name: string,
    //   active: boolean, action: string|null}[], turnsAway: boolean, draft: boolean, findings: string[],
    //   procedure: string}
    //   (amended 05/12/2026, corrective 3.4.38) Whether the host's own firewall turns AI robots away
    //   from the site, READ ONLY, as the DNS capability's verb of the same name reads the zone
    //   host's: the setting changes in the host's dashboard, by the person, never through the
    //   harness. turnsAway: a rule against AI robots is active and refuses them (a rule that only
    //   records is not one). A reading that fails is an error, never "nothing turned away"
    //   (rule 4). A host with no such rule declares it in meta.unsupported, with its sheet.
    "aiCrawlers",

    // attachDomain(app: App, domain: string, opts?: {redirectTo?: string}): {records: Record[], verified: boolean, certificate, redirect?}
    // domainStatus(app: App, domain: string): {records: Record[], verified: boolean, certificate: "ready"|"pending"|"error"|null, redirect?}
    //   A status may complete an attachment (amended 23/10/2026, decision 2 of the pass before
    //   lot 9): a host that adds a domain only once its record leads to the site (it checks it at
    //   once) is asked for it by attachDomain, which returns the records; the status asked after
    //   the DNS adds that same domain, the next step of the same attachment, and creates nothing
    //   else. So it is never made with the key of a person's own account.
    //   redirectTo (amended 14/10/2026, lot 8 step 5b): the address answers a permanent redirect
    //   (308) to that domain, its paths kept, where the host keeps redirects (meta.domainRedirect),
    //   read back: redirect {to, status}. A host that keeps none attaches the address as it is;
    //   the facade then says the redirect goes in the project's code (redirectIn: "code").
    //   Record: {type, name, value, for: "apex"|"subdomain"|"verification"}. The DNS records to
    //   create, as the host states them; whether a domain is the apex of its zone is the DNS
    //   side's knowledge, so both answers come, each saying what it is for. Creating them belongs
    //   to the DNS capability (lot 8): no address of the host is written by hand anywhere else.
    "attachDomain",
    "domainStatus",

    // logs(app: App, opts: {deployment?: string, since?: string}): string[]
    "logs",

    // alwaysOn(app: App, opts?: {on?: boolean}): {on: boolean, production: {running: boolean}|null,
    //   cost: string, size?: {mvcpu: number, memoryMB: number}, verified?: boolean}
    //   For a host whose site sleeps when nobody visits it (limits().sleep): keep one instance of
    //   production running (on: true, billed every month: `cost`), or let it sleep (false, the
    //   default: the author's decision of 29/09/2026, free where the host has a free allowance).
    //   Without `on`: read only. Recorded on the site, so that every later deployment keeps it.
    //   A host whose sites never sleep does not carry it.
    "alwaysOn",

    // scope(): {id: string|null, name: string|null, chosen: boolean}
    //   The account's space (a team), chosen once and recorded, like the database's.
    "scope",

    // projectAccess(app: App, opts?: {rotate?: boolean, inspect?: boolean}): ProjectAccess
    // removeProjectAccess(app: App, opts?: {oldKeysOnly?: boolean}): {removed: string[], kept: string[]}
    //   The bounded key of a CI (rule 9), with the shape and the guarantees of the database's
    //   and the storage's: find or create; a key that exists is never read again (a secret is
    //   shown once), the answer says `existing`, unless `rotate` asks for a new one NEXT TO the
    //   one in service; `inspect` creates nothing. ProjectAccess: {scope, bearers, inPlace,
    //   existing, expiresAt, previousKeys, variables: {name, value, secret}[], identifiers,
    //   takeBack()}, the variables under the names of CI_SECRETS. `identifiers`: the ones that are
    //   not secret (the site's space and identifier), in EVERY answer, `inspect` included: a key
    //   made by hand, where the credential may not make one, needs them in the repository too.
    //   The answer carries a secret: it goes to a script that files it in the same process, never
    //   to a command line, and `takeBack()` deletes what the call made when it cannot be filed.
    //   Old keys go only once the new one is filed.
    "projectAccess",
    "removeProjectAccess",

    // pipeline(): {files: {path: string, content: string}[], env: string[]}
    //   `path`: relative to the folder of the project's CI scripts, which the forge's side
    //   chooses. The script the forge's CI calls is CI_SCRIPT: `deploy --environment production|preview
    //   [--pass-env NAME]... [--fixed-address]` (`--fixed-address`, amended 02/12/2026: an
    //   organisation's preview gets its branch's address that stays the same from push to push,
    //   where the host has to make one; a failure there is a warning, never a failed run; a host
    //   whose previews already keep one address per branch accepts it and does nothing more)
    //   (the checked-out code; a value given by its NAME, read in the
    //   step's environment), `address`, and the exported setVars(vars, {environments}),
    //   readVars(environment) and address() that the neutral transport script calls with the
    //   values it opened. It reads CI_SECRETS, and never takes a value as an argument. A host
    //   that runs images builds the image there too. The workflow files are the harness's.
    "pipeline",

    // connectRepository(app: App, repo: {owner: string, name: string}): {connected: boolean}
    //   The native integration, for a module that builds from the code (the person's harness).
    //   Read at the host afterwards: a link the host does not show is not made.
    "connectRepository",

    // repositoryApp(forge: {provider: string, account: string|null}): {state: "installed" |
    //   "restricted" | "missing" | "unknown", account, ownerType?, installationId?, installUrl?,
    //   appName?, reason?, procedure?} (the facade adds configureUrl, the forge's page of a
    //   restricted one, and, in every other state, puts in installUrl the forge's own page that
    //   installs the application named appName, when the forge has one: the host's own page stays
    //   otherwise. installUrl is a page of the host's own dashboard or of the forge, never an
    //   address composed from the forge's name)
    //   The host's application on the forge, through which connectRepository links a repository:
    //   installed on that account, with access to all its repositories? Read only, the account's
    //   (no site), asked by /start-hypervibe-code before any project. "restricted": the host says its access is
    //   restricted (some repositories only, or an installation it can no longer use); "unknown":
    //   not verifiable, never taken for installed. A module without connectRepository has nothing
    //   to check here.
    "repositoryApp",

    // disconnectRepository(app: App): {disconnected: boolean, wasLinked: boolean}
    //   Rule 1 for a site an earlier version linked to its repository: the host's own
    //   deployments stop, the CI stays the only path. Read at the host afterwards.
    "disconnectRepository",

    // dashboard(app: App): {url: string}
    //   The site's page in the host's dashboard, for the person (what the harness does not read).
    "dashboard",

    // linkFolder(app: App, dir: string): {linked: boolean, file: string}
    //   The link the host's own tool reads in a project's folder, so that it acts on THIS site
    //   (for a host whose tool deploys a folder or links a repository).
    "linkFolder",

    // detachDomain(app: App, domain: string): {detached: boolean, wasAttached: boolean}
    //   An address taken off a site, so that another one can carry it: a person's former site,
    //   when the organisation takes the project in (/transfer-project; /adopt-project then attaches
    //   it to the organisation's site). Read at the host afterwards: an address the host still
    //   shows on the site is never said detached. Nothing changes on the DNS side here. On a
    //   person's own former site, it is made with the person's own key, for that gesture alone
    //   (the exception the database contract's rule 7 names).
    "detachDomain",

    // removeEmptyScope(o: {scope: string}, wait?: {tries?: number, every?: number}): {removed: boolean,
    //   absent?: boolean, waitedSeconds?: number, why?: string, holdsOther?: boolean}
    //   (amended 08/12/2026, decision of the author after a real /delete-project of a project
    //   without a database, 07/12/2026) For a host that keeps a site in an envelope of the
    //   project at the account (destroyApp names it in `remains`, with its `scope`), which the
    //   project's storage and database may share: remove that envelope once it is empty. The
    //   host takes a moment to let go of what the site had in it: the verb waits for that (some
    //   minutes at most; `tries` asks, `every` milliseconds apart), then removes the envelope.
    //   Never forced: an envelope that still holds something else stays, said at once
    //   (`holdsOther`, with `why`), as does one the host is still emptying at the end of the wait
    //   (`why`). `absent`: it was already gone. Asked by the deletion of a whole project, after
    //   everything else of the project is gone, never by destroyApp itself. A host whose sites
    //   live in no such envelope does not carry it.
    "removeEmptyScope",
  ],
});

// The common verbs of scripts/stack/contract.mjs, as the host answers them:
//   requirements  the CLI and sign-in the management plane needs, if any. Each of its `clis` may
//                 say (amended 15/10/2026, lot 8 step 7a) its `label`, how it installs on each
//                 system (`installs`: win32, darwin, linux, each a `command` or the `page` that says
//                 how, as the forge's do) and how it signs in (`signIn`: its `command`, and the
//                 `choices` to make there): /start-hypervibe-code's installers read it there (host.mjs tool) and
//                 name no host's tool themselves
//   status        signed in or not, which account, which space
//   quotas        the month's consumption against the plan's ceilings (limits())
//   rules         lines for the CLAUDE.md of a project hosted there
//   subprocessor  the privacy registry entry, which depends on the plan (a DPA or not) and
//                 the region
// and three the FACADE carries for every module (a module lists them in meta.notApplicable):
//   inventory     the project's site, from the manifest and findApp
//   snapshot      the variables' names, and their values where readVars exists (rule 2)
//   remove        destroyApp, after the manifest's shared check
//
// A module also carries, in its meta:
//   secret          the management credential: a vault item and field, and environment names
//                   (each harness reads it where it keeps it, scripts/host/credentials.mjs)
//   build           "source" or "image" (above)
//   selfBuild       (optional, amended 20/11/2026) for a host of build "image" that builds the
//                   image ITSELF for a person's project: {by: "task", estimate, cost, checked},
//                   how it builds (a task the host runs, started from the person's machine), how
//                   long a deployment takes (a measured range, dated, said to the person while
//                   they wait) and what one costs (said before the first one). `deploy` then
//                   takes a commit of the folder's repository, and `waitFor` may be given
//                   `onProgress` (a line per step) and answers a failure with `reason`, `step`,
//                   `output` (the end of what the failing command printed) and `next` (the
//                   gesture that follows). The facade says whose harness it is (the option
//                   `ownMachine`): in an organisation's, the module answers as before the
//                   amendment (deploy unsupported, the CI's pipeline required)
//   environments    the ENVIRONMENTS it keeps
//   previews        "native", "per-branch" or "none"
//   injectedEnv     the variables the host sets itself in a deployment, by their exact name
//   injectedEnvPrefixes  (optional, amended 04/10/2026) the same by their prefix, for a host
//                   that keeps adding its own: what a list of exact names would miss. Both
//                   are read through isInjectedVar, never one without the other
//   clientAddress   (optional, amended 19/11/2026: decision 1 of the review of the solo harness,
//                   granted by the author that day) where a request carries its visitor's address at
//                   this host: {header, take}, the ONE header the host fills itself, in lower case,
//                   and which of its values is the host's own ("first" where the host overwrites
//                   what the visitor sent, "last" where it adds its value after it). Read through
//                   clientAddressOf (scripts/_client-ip.mjs), which writes it into the project's
//                   src/lib/client-ip.ts when the project is set up: every count per address of
//                   the project reads it there, never a header by habit. A host that declares
//                   nothing gets the last value of x-forwarded-for
//   deploymentEnv   (optional, amended 14/10/2026, lot 8 step 5a) what a deployment can read of
//                   itself at the host, for the project's code: {production: {name, value}}, the
//                   variable and the value that say it runs in production, and productionHost, the
//                   variable that holds the production address the host publishes (without its
//                   scheme). Absent: the host sets neither, and the project's own
//                   NEXT_PUBLIC_APP_URL is the only source (scripts/_site-url.mjs)
//   domainRedirect  (optional, amended 14/10/2026, lot 8 step 5b) true when the host can answer
//                   an address of the site with a permanent redirect to another (attachDomain's
//                   redirectTo); absent, the redirect is written in the project's code
//   narrowestAccess what a CI can be given at best: "project" or "account" (rule 9)
//   projectAccessProcedure, pipelineProcedure  where a project's continuous integration is
//                   explained (a refusal, the gesture by hand)
//   keysPage        the host's page where a key is made or revoked by hand
//   siteKeyName     (app) => the name a site's key made by hand should carry, so that the
//                   harness recognises it as the site's
//   legacyCi        what a repository carried before the host's script: {workflows, secrets,
//                   keyProcedure} (the migration removes them; keyProcedure: revoking, by hand,
//                   a person's own token that an earlier version put there)
//   manifest        how the manifest recorded its sites before the contract, when it did
//   unsupported     {verb: procedure} for each optional verb it cannot do
//   procedures      {environments, regions}: what to do by hand when one is asked that this
//                   host does not have
//   notApplicable   the common verbs the facade carries for it
//
// A module may also export `localLogin()`: the credential its own command line left on this
// machine (the person's harness signs in to the host once, in a browser). The harness asks it
// only when the vault does not hold the key, and never in an organisation.
