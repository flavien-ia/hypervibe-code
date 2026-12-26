# Scaleway Serverless Containers as the host of the site

The procedures behind the module's answers. Written on 29/09/2026 from Scaleway's documentation and API reference, and tried on a real account on 30/09/2026 (a person's site, and an organisation's whole path): the screens of the key's rights were walked in the console that day, the other screens are described from the documentation.

## What is particular to this host

- **Scaleway runs an image; the harness has it built there.** Nothing is built on the person's machine, which has no Docker. A **person's project** is built AT Scaleway, by a task the harness starts from the person's machine (`#build`, decision of 20/11/2026): no forge automation, no runner, no Docker anywhere; the forge is a plain repository, or absent. An **organisation's project** is built by its forge's continuous integration, with Docker (`#pipeline`), as before.
- **The values live in Scaleway's Secret Manager**, one secret per environment (`/hypervibe/<project>/production`, `/hypervibe/<project>/preview`). Scaleway replaces a container's whole secrets dictionary at each update and never gives a secret back: the continuous integration reads the environment there at each deployment, gives it to the build, and writes it onto the container with the new image, in one update. A changed value takes effect at the next deployment.
- **Every update of a container redeploys it**, without downtime: the new version takes the traffic once it is ready, and a version that fails to start leaves the previous one serving.
- **Asleep by default**: after 15 minutes without a visit the site stops, and the next visit starts it again: about 25 seconds of waiting for that visitor at the [size](#size) a site is created at (24.6 s reported on 13/12/2026 from a site in use at 0.25 vCPU and 512 MB, then 0.5 s for the next visit; 16 s measured on 30/09/2026 on a new Next.js site at Scaleway's default size, four times bigger). Long enough for a visitor on a phone to take the site for broken: a site meant for the public is better kept awake. Free within the account's monthly allowance; its cache starts empty then, and the pages it renders read the database again. One instance can be kept running instead (see [Asleep, or always on](#always-on)).

## Before you start {#prepare}

What the person needs before the first site, said once, before anything is created (`/start-hypervibe-code` reads it for the stack's list).

- **Account**: a Scaleway account (`console.scaleway.com`), the same as the stack's other services there. Nothing to install on the machine.
- **Payment**: a payment method registered on the account (**Add billing information**, a step for the person alone); nothing to prepay.
- **Cost** (checked 2026-09-30, https://www.scaleway.com/en/pricing/serverless/): no free plan and no subscription, billed by use. A site asleep when idle usually stays within the account's monthly allowance (400 000 GB-s and 200 000 vCPU-s, shared with the clock and the processes): count well under 1 EUR a month for its values in Secret Manager (about 0.16 EUR) and its images (a few cents). One instance kept always on: about 7 EUR excl. VAT a month, the person's choice, never made for them (`#always-on`). A site is created at 0.28 vCPU and 512 MB and billed for that size while it is awake, and robots can keep it awake (`#size`).
- **Time**: a deployment takes 3 to 8 minutes (3 minutes measured on a minimal Next.js site on 20/11/2026: 2 min 12 s for the build task, 21 s for the container; a larger site takes longer). A first project deploys twice (the second build writes the site's address into its pages). In an organisation, where the repository's automation builds the image: 5 to 10 minutes each.
- **Good to know**: a person's site is put online by a command of the harness, never by a push (`#deploy`); each build costs about 0.01 EUR excl. VAT beyond the monthly allowance (`#build`). The first visit after 15 quiet minutes waits about 25 seconds, unless one instance is kept running (about 7 EUR a month).

## The key's rights for a site, checked by a read {#rights}

The module works with the account's API key (`#key`), made ONCE for everything the stack does at Scaleway: the storage's sheet says how, with every module's sets at once (`scripts/storage/providers/s3/SETUP.md#rights`). For a site, the key's application needs:

- on **All Projects** (each site gets a Scaleway Project of its own): `ContainersFullAccess`, `ContainerRegistryFullAccess`, `SecretManagerFullAccess`;
- on the organisation: `ProjectManager` (the site's Project is made or found) and `IAMManager` (the key of the site's build task, `#build`, or of its continuous integration, `#ci-access`);
- on **All Projects** too, in a person's harness: `ServerlessJobsFullAccess` (the site's build task, `#build`). The clock asks for the same set when it runs at Scaleway.

`node "$HOST" status` reads the key's policies at Scaleway and names what is missing (`missing`), or what it could not read (`untried`, with `rightsNote`: a key borne by a person rather than an application, for one). A missing set is added to the application's policy in the console (IAM, tab **Policies**), as the storage's sheet says; it applies at once, and nothing changes in the vault. Then `status` again.

## The API key {#key}

The module uses the account's API key kept in the vault under the item `SCALEWAY`, fields `access_key_id` and `secret_access_key`: the same item as the storage's and the database's (one item per account). Its rights, and the one procedure that gives them all at once: `#rights`.

**Made by the harness** (23/11/2026): `make-key.mjs`, next to this sheet, makes it itself once the person signs in. It installs Scaleway's command line (a pinned version, its SHA-256 checked against the one written in the script, in `~/.hypervibe/bin`), runs `scw login` (Scaleway's sign-in opens in the browser; the command line makes a key of the PERSON, for one day, in a configuration file of its own), and with that key makes the application `hypervibe`, its policies `hypervibe-ressources` (the Projects' lines, on the organisation) and `hypervibe-organisation` (the organisation's lines), and the application's key, filed in the vault (`access_key_id`, `secret_access_key`, `application_id`). The person's key is deleted at the end, whatever happened: it holds every right of the account's owner. `/start-hypervibe-code` runs it (`make` on the module's secret, scripts/stack/START.md); the recipe below is the one by hand, when it fails.

By hand (a key that Scaleway refuses: [Made again](#key-renew) first):

1. Scaleway console, **Organization**, **IAM**, **API keys**, **Generate API key**.
2. Bearer: an application of the organisation's (not a person), whose policy gives, on the organisation: `ProjectManager` (the site's project is made or found), `IAMManager` (the key of a site's continuous integration), and on its projects `ContainersFullAccess`, `ContainerRegistryFullAccess`, `SecretManagerFullAccess`. In the console (**IAM**, **Policies**, **Create policy**, the application as principal): the three last under **Resource management**, where the console files them under their product, categories **Serverless Containers**, **Container Registry** and **Secret Manager**, scope **All projects**; the two first under **Organization management**, categories **Project** and **IAM** (categories read from Scaleway's API on 30/09/2026: the documentation's page of permission sets groups them otherwise, do not go by it). Rights already given for the storage or the database stay: add a policy, never replace one.
3. The two values go into the vault through its window (`node "$PLUGIN_DIR/scripts/vault/launch.mjs" add --lang <LANG> --name SCALEWAY --service Scaleway --fields "access_key_id:secret,secret_access_key:secret"`): never through the conversation.

An answer "the API key may not do this" names what was refused: give the key's bearer the missing permission set, then run the command again.

## A key Scaleway refuses, made again {#key-renew}

A key made for an organisation ends after a year by default, and a key can be deleted in the console: Scaleway then refuses it (`status` says `keyRefused`), and everything the harness does with the account stops. The sites online keep running.

`node "$PLUGIN_DIR/scripts/host/providers/scaleway/make-key.mjs" --renew` makes it again (`/start-hypervibe-code` runs it when its check says `to-renew`). It tries the vault's key first, and goes on only if Scaleway itself refuses it (401): a vault that does not answer, a network down, an error of Scaleway's or a key that only lacks rights change nothing. The person signs in to the same account; the new key is for the same application as before, so the buckets and the policies that name it keep working; it is tried, then put in the vault in one go and read back, the old values staying there until then. The old key is then deleted at Scaleway, and the sign-in's own key as always. Its answer gives the day the new key ends (`expiresAt`).

What holds a copy of the old key gets the new one afterwards: the clock, with `clock.mjs refresh-secrets --machine`. The projects' own keys are separate: nothing to do.

**Before the day it ends**, the key still works and `--renew` leaves it alone. To interrupt nothing: in the console (**IAM**, **API keys**, **Generate API key**), a new key for the SAME application, its two values put in the vault through its window (`node "$PLUGIN_DIR/scripts/vault/launch.mjs" add --lang <LANG> --name SCALEWAY --service Scaleway --fields "access_key_id:secret,secret_access_key:secret"`), `status` to check it, `clock.mjs refresh-secrets --machine`, then the old key deleted in the console.

## Sign in {#sign-in}

The module reads the account's API key in the vault, in the person's harness as in the administrator's: nothing stays signed in on the machine. Scaleway's command line is used once, to make that key (#key), and its own sign-in key is deleted right after. Not signed in means that key is missing from the vault ([The API key](#key) says how to make it and store it), or refused by Scaleway ([made again](#key-renew)).

## The organisation's key {#organisation-key}

In an organisation, the administrator's key is the account's API key, made as [The API key](#key) says and kept in the administrator's vault under `SCALEWAY` (one item per account, the storage's and the database's too). It never goes to a repository: each project's continuous integration holds a key of its own, limited to its site's project ([#ci-access](#ci-access)), which the harness makes with it. To renew it: generate a new key for the same application, store it through the window, check it, then delete the old one in the console (**IAM**, **API keys**). The projects' keys are separate keys: they keep working.

## Environments {#environments}

Scaleway has no environments: the site has a production container, and a container per branch for its previews. There is no "development": the project's local `.env` is it (the harness's helper that pulls the environment's variables fills it from production or the previews).

Scaleway serves every container as it is, a preview included: it keeps no preview out of search engines by itself. The continuous integration builds a preview with `HYPERVIBE_PREVIEW` set, and the project's `next.config` then answers `X-Robots-Tag: noindex` on every response of that build, a line the harness writes into its security headers (or a `headers()` of its own when there are none). Next.js computes its headers when it builds: production, built without the variable, stays indexable. A project with headers of its own gets the line to add by hand.

A preview has its own address, one per branch, and the previews share one set of values: a site that has a sign-in is given its address in `AUTH_URL` for production only (`scripts/_auth-url.mjs`), and each preview receives its OWN in its container's variables when it is deployed (21/11/2026, from the person's machine as by a continuous integration). A branch's first preview learns its address once its container exists, and gets it in one more update (a few seconds). Its sign-in is then read online at the preview's address: `node <plugin>/scripts/_auth-url.mjs --check --environment preview --url <its address>` (`node "$HOST" previews` gives the addresses; `publish.mjs --environment preview` reads it by itself).

## Regions {#regions}

The site runs in Paris (`fr-par`, by default), Amsterdam (`nl-ams`) or Warsaw (`pl-waw`): the three regions where Serverless Containers, its registry and Secret Manager are all offered, all in the EU. A site does not move region: to change it, create a new site in the other region, deploy it, then destroy the old one.

## Deploy {#deploy}

**A person's project** (`node "$HOST" status` says `selfBuild`): a deployment is a command of the harness, never a push. The image is built at Scaleway, but this computer follows the build and gives the container its new image at the end: it stays on and awake until the site is online (a computer set to sleep after a while without a key pressed sleeps in the middle of a wait). After a sleep, `wait --id` with the same identifier picks the deployment up, never a second one.

```bash
node "$HOST" deploy                       # production: the commit at HEAD (a publication: the guardrail asks first)
node "$HOST" deploy --environment preview # the preview of the branch checked out (or --ref <branch>)
node "$HOST" wait --id <the id deploy gave> --timeout 900
```

`deploy` sends ONE commit (its archive, made by `git archive`: never the working tree, so nothing uncommitted and no local `.env` travels), says how many files are not committed, and returns at once with the identifier to wait for, the duration to expect and the cost. `wait` says each step as it ends on its error output (sources, values, tools, install, build, standalone, layer, base-image, push, then the container) and answers ONE JSON object: `ready` with the address, or `failed` with the `step`, the `reason`, the end of what the failing command printed (`output`) and the gesture that follows (`next`). Or `canceled` (exit 1): a later deployment of the same environment (for a preview, of the same branch) exists, online or still building, and an older one is never put back over it by a wait, whichever build ends last; the site was not touched, `replacedBy` names the later one. A later deployment that failed takes nobody's place. To go back to an older version on purpose, deploy its commit again (`deploy --ref <commit>`): it is a new deployment, hence the latest. A wait that times out is asked again with the same identifier: nothing is started twice. To deploy the same code again (after a value changed), run `deploy` again: the same commit is rebuilt with the new values.

**An organisation's project**: deployed by the project's continuous integration, at each push on its branch: push the commit, then follow the run. Nothing is deployed from a machine there. To deploy the same code again, push an empty commit (`git commit --allow-empty -m "Redeploy"`).

## The site built at the host {#build}

What `deploy` sets up for a person's site, in the site's own Scaleway Project, and what each deployment does there. Tried on a real account on 20/11/2026 (a Next.js site with a native dependency: built in 87 s under the task's sandbox, image of five layers pushed without Docker, served by Serverless Containers).

- **The commit's archive** is pushed to the site's own registry, beside its images (`sources:<environment>-<commit>`): that is also the copy of the code outside the machine for a project without a forge.
- **The build task** is ONE Serverless Job of the site's Project, `hv-build`, running the official Node image without any privilege (Scaleway's sandbox drops every capability): it reads the archive, reads the environment's values in Secret Manager, runs `pnpm install --frozen-lockfile` and `pnpm build` (standalone; `HYPERVIBE_PREVIEW` for a preview), then ASSEMBLES the image (the official Node image's layers plus one layer, user `node`, port 8080, `node server.js`) and pushes it through the registry's own protocol. The values are given to the build only, never written into the image.
- **Its key is its own, never the account's**: an application `hypervibe-<project>-build`, whose policy gives, on the site's Project only, `ContainerRegistryFullAccess` (push the image, read the archive), `SecretManagerReadOnly` and `SecretManagerSecretAccess` (read the environment's values). Its secret is kept in Secret Manager (`/hypervibe/<project>/build-key`) and reaches the task by a REFERENCE: it is never in the task's definition, its arguments nor a run's variables, and the commands the task starts (pnpm, next) never see it. **Its life**: Scaleway caps a key's life (a year on a new organisation); the day it expires is written on the task, and the first deployment made within 30 days of it makes a new key beside the old one, moves the reference, then deletes the old one. On request: `node "$HOST" deploy --renew-build-key` (the gesture `wait` names when the registry refused the key).
- **Its size**: 2.24 vCPU and 4 GB by default (the trial used 752 MB at most). A build the provider kills for lack of memory is started again ONCE with 4 vCPU and 8 GB, `wait` says so, and the site remembers it (a tag of its namespace): its later builds start there. At that size a build that still lacks memory is said as it is.
- **A run Scaleway does not start is started again** (20/11/2026): on a real account, 2 of the 4 deployments tried that day ended `interrupted`, reason `technical_error`, with no start date and no message, some twenty seconds after a start that followed the creation or the update of the task or of its reference to the key by less than a second, while five runs started by hand on the untouched task all started within seconds. Nothing ran, so nothing is to undo: `wait` starts the same deployment again by itself, three starts at most (after 5 then 15 seconds), says each one, keeps the identifier `deploy` gave, and only after the third says the failure, with the number of attempts. The task is rewritten only when it changed (a harness update, a new size, a renewed key), and is then read back and left three seconds before a run is started.
- **Then the person's machine** gives the container the image and the environment's values in one update, waits until it serves this commit, writes `NEXT_PUBLIC_APP_URL` after a first production deployment (the address Scaleway gave, for the next build), and prunes: the registry keeps the last five images, archives and reports of each environment, never one a container runs.
- **How long** (measured on 20/11/2026): two deployments of the same minimal site, one file apart, took 183 s then 336 s. The difference was all inside the task (137 s then 283 s by its own report), on its computing steps only (install 12.5 then 28.9 s, build 95.9 then 217.7 s), at the same size: Scaleway's sandbox does not give the same speed from one run to the next. What the machine adds (the task's start, the container, the pruning) took some 50 s both times.
- **What it costs** (Scaleway's public catalogue, read on 19/11/2026): a build is billed like any Serverless Job, 0.00001 EUR per vCPU-second and 0.000002 EUR per GB-second: about 0.01 EUR excl. VAT for five minutes at the default size, and nothing within the account's monthly allowance (200 000 vCPU-s and 400 000 GB-s: some two hundred builds). What stays in the registry: 0.027 EUR per GB and month, a few cents.
- **A preview of a site that has a sign-in** receives its own address in `AUTH_URL` (`#environments`): read in the commit's `package.json`, said by `wait` (`signInAddress`).
- **The same task builds the project's processes** (21/11/2026, `scripts/process/providers/scaleway/SETUP.md#build`): a run told its target (`process-<name>`) and its folder (`apps/<name>`) installs and builds that folder alone, never reads the site's values, and pushes its image beside the site's (`process-<name>:production-<commit>`, with its reports). The same definition, key and registry: nothing is made twice, and a process's build is never taken for a deployment of the site.
- **What it does not do yet**: a monorepo (the commit must carry its `package.json` and its lockfile at its root, as the `Dockerfile` of `#pipeline` asks), and a cache between two builds (each one installs from the lockfile).
- **By hand**, to look: console, **Serverless**, **Jobs**, the site's Project, `hv-build` (its runs and what they printed); **Container Registry**, the site's namespace (`site`, `sources`, `build-report`). Deleting the task, its secret or its application by hand is safe: the next `deploy` makes them again.

## The script a continuous integration calls {#pipeline}

`host-ci.mjs deploy --environment production|preview` builds the image from the project's `Dockerfile` (`docker buildx build --platform linux/amd64`, the only platform Scaleway runs), pushes it to the site's registry under the tag `<environment>-<commit>`, then updates the container with the image and the environment's values. It waits for the container to run this image, ready or in error. The registry keeps the last five images of each environment.

The project carries a `Dockerfile` and a `.dockerignore` written by the harness, and its `next.config` builds Next.js's standalone output when `HYPERVIBE_STANDALONE` is set, which the `Dockerfile` does: `output: process.env.HYPERVIBE_STANDALONE ? "standalone" : undefined`, written by the harness inside the existing config object (the build stops, saying so, without it). A build on a machine (`pnpm build`) keeps Next.js's usual output. The image installs the project with corepack and the version of pnpm that `package.json` names (`packageManager`, written by the harness with the pnpm that made the lockfile): without it, corepack would take the latest pnpm, which the real trial of 30/09/2026 did (12.8.1 for a project made with 11.1.1).

## A key limited to the site's project, for a continuous integration {#ci-access}

The harness makes it: an application `hypervibe-<project>-ci`, a policy of the same name bounded to the site's Scaleway project (`ContainersFullAccess`, `ContainerRegistryFullAccess`, `SecretManagerReadOnly`, `SecretManagerSecretAccess`, `SecretManagerSecretCreate`, `SecretManagerSecretDelete`), and a key whose secret goes to the repository as `HOST_TOKEN`, with `HOST_SPACE` (the project) and `HOST_SITE` (the site). Its expiry follows the organisation's cap on keys, a year on a new organisation.

By hand: console, **IAM**, **Applications**, create `hypervibe-<project>-ci`; **Policies**, create `hypervibe-<project>-ci` for that application, with the six permission sets above on the site's project only; **API keys**, generate a key for that application, its default project the site's project. The secret key is shown once: it goes straight into the repository's secrets.

## A project published from a collaborator's computer {#project-publishing}

An organisation's project on the European stack is published like a person's, from a collaborator's computer, by the site's build task (`#build`), and its forge only keeps and shares the code (decision of the author, 30/11/2026). The collaborator's machine holds no key of the organisation's account: it holds the project's **publishing key**, served by the administrator with the project's secrets, beside the organisation's identifier. That key belongs to an application of its own (`hypervibe-<project>-publish`), whose policy is bounded to the project's Scaleway project, with the sets a publication uses there: `ContainersFullAccess`, `ContainerRegistryFullAccess`, `ServerlessJobsFullAccess`, `SecretManagerReadOnly`, `SecretManagerSecretAccess`, and, as the continuous integration's key, `SecretManagerSecretCreate` and `SecretManagerSecretDelete` (a new version of the environment's values: the site's address after a first publication, a variable a collaborator sets; the older versions pruned). It reads nothing of the account's IAM, so the build task and its own key are prepared once by the administrator, with the organisation's key; with the publishing key, a task not prepared, or whose key expires soon, is said as the administrator's gesture (exit 7), never made.

The administrator's harness makes both in one gesture (`provision-project.mjs mint-publish-key <project>`, from `/new-project` when the organisation publishes from the collaborators' computers): the build task's definition and its key (its own application, `hypervibe-<project>-build`, bounded to the project's Scaleway project, its secret in Secret Manager, valid as long as the organisation lets a key live, a year by default), then the publishing key, filed in the project's space of the organisation's vault as `HOST_PUBLISH_KEY_ID`, `HOST_PUBLISH_KEY` and `HOST_PUBLISH_SPACE` (the organisation's identifier), never shown. Both keys end on a date, which its answer gives (`expiresAt`, `build.expiresAt`): `/new-project` puts a reminder of each on the organisation's clock (`publish-key`, `build-key`), and `/rotate-tokens` renews them (`--rotate` makes a new publishing key next to the one in service, then removes the older one once the new one is filed; `--renew-build-key`, or the same command within 30 days of its end, renews the build key). At the first time of `/delete-project` (the archiving), `remove-publish-key --keep-build` removes the publishing application, its policy and its keys: nobody publishes an archived project, and a project brought back gets a new key by `mint-publish-key`; the build task stays, reachable by nobody without that key, so that a restoration finds it. At the second time, `remove-publish-key` removes what is left: the build task, its key's secret and its application, before the site is destroyed.

Not tried on a real account yet: the rights above are read in Scaleway's documentation of its permission sets, to confirm on the bench.

## Who may open a preview {#preview-access}

A preview here is a container of its own, one per branch, at its own address, which stays the same from push to push. The harness puts no sign-in in front of it: anyone who has the address opens it. A preview that must stay private keeps no real data (its database is a copy of production), or is not made at all: a project whose data must not leave the organisation is put online from a collaborator's computer, without previews.

## AI robots {#ai-robots}

A site the harness puts here is a container that answers at its own address: the harness sets no firewall of the host in front of it, and reads no rule against AI robots there. What AI robots may read is what the site's own `robots.txt` says, and what the zone's host lets through (/geo, 1a-ii). A protection added by hand in the host's console is read there, by the person.

## One deployment path {#one-path}

Scaleway has no link with a repository: there is nothing to link, and nothing to cut. A person's site has one path, the harness's own command (`#deploy`); an organisation's has one too, its project's continuous integration. A person's project that takes collaborators in gets the continuous integration (the harness's skill for it), and from then on deploys by pushing, like an organisation's: never both in silence.

## Link the site to its repository {#connect-repository}

Nothing to link at Scaleway ([One deployment path](#one-path)). In an organisation, pushing to the site's branch deploys it, through the project's continuous integration; a person's site is deployed by the harness's command ([Deploy](#deploy)).

## Logs {#logs}

A container's logs are in Scaleway's Cockpit (console, **Cockpit**, **Logs**, the container), kept 7 days on the free tier. The harness does not read them: Cockpit asks for a token of its own.

A build's log is there too (console, **Serverless**, **Jobs**, `hv-build`, the run, **Logs**), but what matters of it comes back without Cockpit: the build task leaves a report in the site's registry at each step, and `wait` returns the failing step with the end of what its command printed.

## Attach a domain {#domains}

Scaleway adds a domain only once its record leads to the container, and checks it at once (a domain added too early ends in error after 3 minutes). The harness gives the record to create first: a CNAME from the domain to the container's own address (at the apex of a zone, a flattened CNAME, which Cloudflare does, or an ALIAS). Once the record answers, the status of the domain completes the attachment, and the certificate follows.

`$HOST domain detach <domain>` takes a domain off the site, to give it to another one: Scaleway deletes it from the container, and the harness reads the list again before saying it is detached. The record at the DNS host is not touched: the next site gives its own. By hand, the same gesture is made on the container's page of the Scaleway console.

## Suspend a site {#suspend}

Suspending makes every container of the site private: it answers no one without a token, and nothing is destroyed. To bring it back, console, the container, **Settings**, **Privacy**, public (each container of the site).

## Asleep, or always on {#always-on}

A site sleeps after 15 minutes without a visit: that is the default, and within the account's monthly allowance it costs nothing. Scaleway has no free or paid account (every account pays for what it uses, beyond the allowance), so the harness has nothing to read there: keeping the site awake is the project's choice.

`$HOST always-on --on` keeps one instance of production running: no wait of about 25 seconds for the first visitor after a quiet moment, and its cache survives, for about 7 EUR excl. VAT a month (0.28 vCPU, 512 MB, the [size](#size) a site is created at). Its answer gives the cost at the size the site's container really has (`cost`, `size`): about 34 EUR at Scaleway's default, 1 vCPU and 2 GB. A site meant for visitors who come by a link (a message, a search result) is better kept awake: someone who waits 25 seconds on a phone takes the site for broken. `$HOST always-on --off` lets it sleep again; `$HOST always-on` alone reads the choice. It is recorded on the site (a tag of its namespace, `hypervibe-always-on`), and the continuous integration applies it at every production deployment: changing the container's minimum by hand in the console lasts until the next deployment. Previews always sleep.

## The size of a site {#size}

A site's container is created at **0.28 vCPU and 512 MB**, production and previews alike. Scaleway bills the size **reserved** for as long as an instance runs, whatever the site uses of it: the size, not the number of visitors, makes the bill of a site that is awake. And a site sleeps less than its visitors suggest: robots (search engines, scanners) that call it every few minutes keep it awake, since it only stops after 15 minutes without a call.

Until 13/12/2026 the harness created a container without a size, and Scaleway then gives its own default, 1 vCPU and 2 GB: four times as much. Such a container is brought to the harness's size by its next deployment, in the same update, **once**, from a person's machine as through an organisation's continuous integration; the deployment's answer says so (`siteResized`, with the size before and after; a line of the job's log in the continuous integration), and it is to be told to the person, with what it changes for the first visit after a sleep. A container at any other size was sized by somebody: it is kept, then and at every later deployment.

**A smaller container wakes more slowly.** The first visit after a sleep was reported at about 25 s at 0.25 vCPU and 512 MB (13/12/2026, a site in use), against 16 s at 1 vCPU and 2 GB (30/09/2026, a new site): one measure each, on two different sites. A bigger size shortens that wait a little and costs four times as much for every hour awake; what removes the wait is one instance always on ([Asleep, or always on](#always-on)), and at this size it is the cheaper of the two.

A site that needs more (a deployment that fails at the step `container` just after being resized, or a site that restarts under load): Scaleway's console, the container, its resources, then deploy again. The harness never changes a size chosen there. It does not read a site's consumption either: Scaleway's console shows it (the container's metrics), and a budget alert on the account, set in the console's billing pages, is what warns of a bill that grows.

## Change the plan {#plan}

Scaleway has no plan to change: every account pays for what it uses beyond its monthly allowance. What a site costs is chosen site by site, asleep or always on ([Asleep, or always on](#always-on)). The month's consumption is in the console, **Billing**, **Consumption**.

## The dashboard {#dashboard}

What the harness does not read, the person reads in Scaleway's console. `$HOST dashboard` gives the address of the site's containers (its namespace, in its region): each container's state, its versions and its settings (**Settings**: its privacy, its scaling), and the domains attached ([Attach a domain](#domains)). A container's logs are in **Cockpit** ([Logs](#logs)); the month's consumption, in **Billing**, **Consumption**.
