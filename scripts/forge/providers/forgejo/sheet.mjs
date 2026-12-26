// sheet.mjs - What Forgejo is, for the forge's module (index.mjs): where a repository keeps its
// automations and the scripts they call, the automations the harness writes there, what each
// version of its API offers, what it needs on a machine, and what it costs. Read on the days the
// entries say, in the descriptions of its API published with its code (templates/swagger/
// v1_json.tmpl of the branches v15.0/forgejo, v16.0/forgejo and v17.0/forgejo, read on
// 2026-11-07), in its code where the description is silent, and in its documentation
// (forgejo/docs, branch v16.0). Nothing here reaches an instance.

/** The automations the harness writes in a repository, by what they do. */
export const WORKFLOWS = Object.freeze({ write: "set-env.yml", read: "pull-env.yml", production: "deploy.yml", preview: "preview.yml" });

/** Where a repository keeps its automations (Forgejo reads every file of `.forgejo/workflows`, and
 *  falls back on another forge's folder only when that one is absent: docs/user/actions/
 *  overview.md), and the scripts they call. */
export const CI_LAYOUT = Object.freeze({ workflows: ".forgejo/workflows", scripts: ".forgejo/scripts" });

/** Where a value every collaborator reads is posted (readSharedValue): a file of the default
 *  branch. The variables of a repository are its owner's alone (`reqOwner(unit.TypeActions)` on
 *  the whole `/actions/variables` group, routers/api/v1/api.go of v16.0, read on 2026-11-07): a
 *  collaborator with the right to write reads none of them. */
export const SHARED = ".forgejo/shared";

/** What a commit message says for Forgejo to start no automation on it (SKIP_WORKFLOW_STRINGS,
 *  modules/setting/actions.go of v16.0: "[skip ci]" is the first of its defaults). */
export const SKIP = "[skip ci]";

/** The variable of the repository an automation's jobs read to know they are paused: Forgejo's
 *  API has no gesture that puts one workflow to sleep (none in the descriptions of v15 to v17). */
export const pausedVariable = (file) => `HV_PAUSED_${String(file).replace(/\.ya?ml$/i, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/** The lines of a job's log the harness reads (ci-context.mjs prints them): Forgejo's API gives no
 *  annotation of a run, only its jobs' logs (and those from v16 on). */
export const MARKERS = Object.freeze({ notice: "HV-NOTICE", error: "HV-ERROR", warning: "HV-WARNING" });

/** What a run's status says, in the words of Forgejo's code (models/actions/status.go of v16.0 and
 *  v17.0: unknown, waiting, running, success, failure, cancelled, skipped, blocked; the done ones
 *  are success, failure, cancelled, skipped), and in the contract's. */
export const RUN_END = Object.freeze({ success: "success", failure: "failed", cancelled: "canceled", skipped: "canceled" });
export const RUN_STATE = Object.freeze({ unknown: "queued", waiting: "queued", blocked: "queued", running: "running", ...RUN_END });

/** What each major version of the API offers beyond the first one the module speaks to (v15, the
 *  LTS of 2026-04-16, supported until 2027-07-15): a run's jobs and their logs (and its artifacts)
 *  from v16, a finished run started again from v17. Read in the three descriptions on 2026-11-07. */
export const FEATURES = Object.freeze({ jobs: 16, logs: 16, artifacts: 16, rerun: 17 });
/** The oldest major version the module speaks to. */
export const OLDEST = 15;

/** A job's log, as Forgejo serves it as text: each line after the time it was written (RFC 3339,
 *  in UTC). To try on a real instance (the trials after F1). */
export const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /;

/** The label a job of the harness asks of a runner: forgejo-runner's own example label, and the one
 *  of every example of the documentation (docs/user/actions/reference.md: `runs-on: docker`). A
 *  runner registered under other labels takes none of these jobs (SETUP.md#runner). */
export const RUNS_ON = "docker";

/** What this forge needs on a machine: no command line (Forgejo has no official one, and the
 *  module speaks to its API itself, http.mjs), the address of the instance and a key, both filed in
 *  the vault once (SETUP.md#sign-in), and a runner registered on the instance for its automations
 *  (SETUP.md#runner). */
export function requirements() {
  return {
    clis: [],
    secrets: [
      {
        item: "FORGEJO",
        fields: { url: "text", token: "secret" },
        label: "the Forgejo instance's address and a key of the person's account",
        // Where the key is made, in words: the instance has its own address, so there is no page
        // to open before the person gives it (never handed to a script that opens an address).
        page: "the account's Settings, Applications, on the instance",
        rights: "read and write on repository, read on user and organization",
        procedure: "scripts/forge/providers/forgejo/SETUP.md#sign-in",
      },
    ],
    runner: "a runner (forgejo-runner) registered on the instance, for the repository, its owner or the whole instance, with the label docker",
  };
}

const DINAO = "https://dinao.com/en/conteneur/forgejo";
const CODEY = "https://www.codey.ch/";

/** What Forgejo costs: the software is free; an instance costs the machine that carries it (one's
 *  own) or an offer of a host, and its runner a machine with Docker, which no managed offer found
 *  includes. The offers were read again on their pages on 2026-11-19 (NOTE-BUILD-SANS-RUNNER.md):
 *  the smallest offer of the first one is not offered for Forgejo, and its managed containers have
 *  no access to Docker, which the reading of 2026-10-06 had not seen. */
export const COSTS = Object.freeze({
  checked: "2026-11-19",
  source: DINAO,
  free: "Forgejo is free software: an instance of one's own costs only the machine that carries it and the machine of its runner, whatever the number of people, repositories or automation minutes; nothing is counted per person or per minute by Forgejo itself. No managed offer found includes a runner able to build an image: the runner's machine is always on top.",
  billedWhen: [
    "an instance hosted by an offer (DINAO in France, Codey in Switzerland), billed by the month whatever the number of people",
    "a machine with Docker for the runner, which neither offer includes, billed by whoever rents it",
    "the machine of an instance of one's own, and that of its runner, billed by whoever hosts them",
  ],
  prices: [
    { item: "DINAO, managed Forgejo instance, Standard offer (2 vCPU, 4 GB, 40 GB), the first one offered for Forgejo, without a runner", amount: 19.9, currency: "EUR", per: "month, excluding VAT", source: DINAO },
    { item: "DINAO, a machine with Docker for the runner (its Docker VPS, to install oneself), from", amount: 11, currency: "EUR", per: "month, excluding VAT", source: DINAO },
    { item: "Codey, dedicated Forgejo instance, Mini (2 people recommended, 10 GiB), without a managed runner", amount: 39, currency: "CHF", per: "month", source: CODEY },
  ],
  options: [{ name: "DINAO, largest offer (Intensive)", amount: 79.9, currency: "EUR", per: "month, excluding VAT", source: DINAO }],
});

/** Where these facts were read. */
export const SOURCES = Object.freeze([
  "https://codeberg.org/forgejo/forgejo/raw/branch/v16.0/forgejo/templates/swagger/v1_json.tmpl",
  "https://codeberg.org/forgejo/forgejo/raw/branch/v15.0/forgejo/templates/swagger/v1_json.tmpl",
  "https://codeberg.org/forgejo/forgejo/raw/branch/v17.0/forgejo/templates/swagger/v1_json.tmpl",
  "https://forgejo.org/docs/latest/user/actions/reference/",
  "https://forgejo.org/docs/latest/admin/release-schedule/",
  DINAO,
  CODEY,
]);

// ── step F2: the organisation's people, the clock, the watch, the export ─────────────────────
/** An organisation's people at Forgejo are the members of its groups ("teams" in its API): the
 *  group whose right is "owner" holds its Owners (Forgejo makes it with the organisation, and
 *  never lets its last member go), and the harness puts a member who is not an administrator in a
 *  group of its own, made when it is first needed, which opens no repository by itself (each
 *  repository is opened to a person as a collaborator). Forgejo adds an account that exists on the
 *  instance, and invites no address: the instance's administrator creates the accounts (the
 *  description of the API, `PUT /teams/{id}/members/{username}`, `POST /admin/users`). */
export const MEMBERS = Object.freeze({
  name: "Members",
  description: "Hypervibe: the organisation's members who are not its administrators. Opens no repository by itself.",
  permission: "read",
  units: Object.freeze(["repo.code"]),
});

/** The automation that runs the project's recette at every push (/add-test), in CI_LAYOUT.workflows. */
export const TESTS = "tests.yml";

const ACTIONS_DOCS = "https://forgejo.org/docs/latest/user/actions/reference/";

/** Forgejo Actions as a scheduler, for the clock that goes through the forge (the verbs of the
 *  task): a workflow that carries its own schedule (`on.schedule`, with a `timezone` under it),
 *  run from the default branch only, and a failure told by email to the repository's owner when the
 *  file asks it (`enable-email-notifications`). Read in its documentation (reference.md of the
 *  branch v16.0) on 2026-11-07. What the documentation does not say is said so, never guessed: the
 *  shortest step its scheduler keeps and how late a run may start are the harness's own floors, to
 *  read again on a real instance. */
export const SCHEDULER = Object.freeze({
  displayName: "Forgejo Actions",
  checked: "2026-11-07",
  // Not documented: the harness asks a run no more often than every 5 minutes.
  minIntervalSeconds: 300,
  timezones: true,
  // The runs happen on the instance's runner, wherever it is: the instance's own place.
  region: null,
  /** The repository's secret a scheduled task reads to call the site. */
  secretName: "CRON_SECRET",
  /** How late a run may start, in seconds: a run waits for a free runner of the instance. Not
   *  documented: what a watch waits before worrying, the harness's own margin. */
  lateSeconds: 3600,
  perRunSeconds: 900,
  implicit: Object.freeze({
    catchUp: "never documented: a time the clock skips when daylight saving time begins is not run (the documentation says such runs are skipped); nothing says a missed run is run later",
    retries: "no: a run that failed is not started again",
    overlap: "not documented: each scheduled run is its own",
  }),
  delays: "A scheduled run waits for a runner registered on the instance: without a free one, it starts late, or never. The documentation advises against the hour of the change of daylight saving time: runs due when the clock jumps forward are skipped, and those due when it moves back may run twice.",
  notifies: "A run that fails is told by Forgejo itself, by email, to the repository's owner (an organisation: the contact address of its settings), when the automation's file asks it (enable-email-notifications, which the harness writes), unless that account turned email notifications off.",
  sleeps: "Not documented: the documentation says nothing of a scheduled workflow put to sleep for want of activity.",
  monthly: "Forgejo counts no minutes: each run uses the instance's runner, whose machine is billed by whoever hosts it.",
  sources: Object.freeze([ACTIONS_DOCS]),
  costs: COSTS,
  subprocessor: Object.freeze({
    key: "forgejo-actions",
    entry: {
      key: "forgejo-actions",
      name: "Hébergeur de l'instance Forgejo et de son exécuteur (à préciser : l'organisation elle-même, ou l'offre qui l'héberge)",
      address: null,
      country: null,
      purpose: "Exécution des tâches planifiées du site (planification du dépôt du projet) : appel des routes planifiées",
      dataTypes: ["Adresses des routes planifiées", "Journaux d'exécution des tâches"],
      retention: "Journaux d'exécution conservés 365 jours par défaut (réglable par l'administrateur de l'instance)",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: null,
      transferMechanism: null,
      privacyUrl: null,
      toComplete: true,
      i18n: {
        en: {
          purpose: "Running the site's scheduled tasks (the schedule of the project's repository): scheduled routes",
          dataTypes: ["Addresses of the scheduled routes", "Execution logs of the tasks"],
          retention: "Execution logs kept 365 days by default (set by the instance's administrator)",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
        },
      },
    },
  }),
});

/** The clock's watch at Forgejo: ONE workflow, in a private repository of its own, that runs the
 *  clock module's script with a key that can only read (index.mjs, the verbs of the watch). A
 *  scheduled run is no one's: Forgejo tells its failure to the repository's owner, the account the
 *  watch's repository is created in. */
export const WATCH = Object.freeze({
  /** The repository a watch lives in, when none is named. */
  repository: "hypervibe-clock-watch",
  description: "Hypervibe: the watch of this account's clock. It reads, on a schedule, when the clock last ran, and fails when it is silent. Written by the harness.",
  /** The automation's file, in CI_LAYOUT.workflows. */
  file: "clock-watch.yml",
  /** Every three hours, off the hour. */
  schedule: "17 */3 * * *",
  /** The secret of the watch's repository that the automation hands to the script. */
  secret: "CLOCK_TOKEN",
  notifies: "Forgejo tells ONE account of a watch that fails: the owner of the watch's repository (a scheduled run is no one's), because its file asks it (enable-email-notifications). And only if that account has not turned email notifications off.",
  notificationsPage: "the account's Settings, Account, on the instance (/user/settings/account)",
  notificationsSetting: "Settings, Account, the preference of email notifications: not turned off",
  /** Forgejo keeps no right to write an automation apart from the right to push: nothing to renew. */
  writeRight: null,
});

/** The weekly export of a project's database at Forgejo: ONE workflow in the project's repository,
 *  its schedule in the file (index.mjs, the verbs of the export). */
export const EXPORT = Object.freeze({
  /** The automation's file, in CI_LAYOUT.workflows. */
  file: "db-export.yml",
});
