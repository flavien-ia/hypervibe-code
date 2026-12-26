// sheet.mjs - What GitHub is, for the forge's module (index.mjs): where a repository keeps its
// automations and the scripts they call, the automations the harness writes there, the page where
// an application's installation on an account is set, what it needs on a machine, its scheduler
// (for the clock that goes through the forge) and the clock's watch. Read in GitHub's
// documentation on the days the entries say. Nothing here reaches GitHub (lot 7, 5e: what the
// module took from the old run.mjs, which is gone).

/** The workflows the administrator's harness puts in every project's repository (the person's
 *  harness puts the last two, which deploy). */
export const WORKFLOWS = Object.freeze({ write: "set-env.yml", read: "pull-env.yml", production: "deploy.yml", preview: "preview.yml" });

/** Where a repository keeps its automations, and the scripts they call (the host's CI_SCRIPT,
 *  and what the forge pushes beside it). */
export const CI_LAYOUT = Object.freeze({ workflows: ".github/workflows", scripts: ".github/scripts" });

/** The page where an application's installation on an account is set (its repositories): a
 *  person's own settings, or an organisation's. Without its number, the list of installations. */
export function appInstallationPage({ account, ownerType, installationId, app } = {}) {
  // Not installed yet: GitHub's own page for that application, where the person picks the account
  // and the repositories (13/11/2026: the host's page for GitHub led to
  // GitHub's home page; this one worked at once).
  if (installationId == null && typeof app === "string" && /^[a-z0-9][a-z0-9-]*$/i.test(app)) return `https://github.com/apps/${app}/installations/new`;
  const id = /^\d+$/.test(String(installationId ?? "")) ? `/${installationId}` : "";
  return ownerType === "user" ? `https://github.com/settings/installations${id}` : `https://github.com/organizations/${encodeURIComponent(account ?? "")}/settings/installations${id}`;
}

/** What this forge needs on a machine: its command line, signed in. `installs`: how it installs on
 *  each system, a command where one installs it, the page otherwise, and, on Windows, the folder
 *  it lands in (read before the PATH of a session opened earlier knows it); read in GitHub's
 *  documentation on 2026-10-13 (cli/cli: docs/install_windows.md, docs/install_macos.md,
 *  docs/install_linux.md). `signIn`: the command that signs in, and what to choose in it, in its
 *  own words (the choices /start-hypervibe-code has given since its first version). */
export function requirements() {
  return {
    clis: [
      {
        name: "gh",
        label: "GitHub CLI",
        install: "https://cli.github.com",
        version: "gh --version",
        login: "gh api user --jq .login",
        why: "the repository's automations reach the site's host for this machine, which holds no key of it",
        installs: {
          win32: { command: "winget install --id GitHub.cli --source winget --accept-package-agreements --accept-source-agreements", dir: "%ProgramFiles%\\GitHub CLI" },
          darwin: { command: "brew install gh" },
          linux: { page: "https://github.com/cli/cli/blob/trunk/docs/install_linux.md" },
        },
        signIn: { command: "gh auth login", choices: ["GitHub.com", "HTTPS", "Login with a web browser"] },
      },
    ],
  };
}

const SCHEDULER_DOCS = "https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows";
const BILLING_DOCS = "https://docs.github.com/en/billing/concepts/product-billing/github-actions";

/** What this forge's scheduler is and does, for the clock's module, which repeats it without
 *  knowing it. Read in the forge's documentation on the day `checked` says. */
export const SCHEDULER = Object.freeze({
  displayName: "GitHub Actions",
  checked: "2026-10-01",
  minIntervalSeconds: 300,
  timezones: true,
  // The runs happen on the forge's own machines; their region is not documented.
  region: null,
  /** The repository's secret a scheduled task reads to call the site. */
  secretName: "CRON_SECRET",
  /** How late a run may start under load, in seconds: what a watch waits before worrying. */
  lateSeconds: 3600,
  perRunSeconds: 900,
  implicit: Object.freeze({
    catchUp: "never: a run the forge delayed too long or dropped under load is not run later, the next due one runs",
    retries: "no: a run that failed is not started again",
    overlap: "alongside: each scheduled run is its own, whatever the previous one is still doing",
  }),
  delays: "Under load, mostly at the start of an hour, a run can start late (up to an hour) and a run kept waiting too long can be dropped: schedule off the hour, and write tasks that catch up on a missed run.",
  notifies: "A run that fails is notified by the forge itself, by email, to the person who last changed the task's schedule in the repository.",
  sleeps: "On a public repository the forge puts scheduled tasks to sleep after 60 days without any activity in the repository; a private repository is not concerned.",
  /** Where the above applies, for the clock (lot 7, 5f-4): a public repository's tasks sleep when
   *  idle, and only a private repository's runs count. */
  sleepsWhenIdle: "public",
  monthly: "Private repository: each run counts at least one minute of the account's monthly automation minutes (2,000 on the Free plan, 3,000 on Pro and Team), shared with every automation of its private repositories, the deployments included. Public repository: free.",
  sources: Object.freeze([
    SCHEDULER_DOCS,
    "https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule",
    BILLING_DOCS,
    "https://docs.github.com/en/rest/actions/workflows",
  ]),
  costs: Object.freeze({
    checked: "2026-09-30",
    source: BILLING_DOCS,
    free: "Public repository: free. Private repository: 2,000 minutes of automation a month on the Free plan (3,000 on Pro and Team), shared with every automation of the account's private repositories; each run counts at least one minute.",
    billedWhen: ["the account has a payment method and goes past the month's included minutes (without one, the automations stop until the next month)"],
    prices: [{ item: "A minute of automation beyond the included ones (Linux, 2 cores)", amount: 0.006, currency: "USD", per: "minute", source: "https://docs.github.com/en/billing/reference/actions-runner-pricing" }],
    options: [],
  }),
  subprocessor: Object.freeze({
    key: "github-actions",
    entry: {
      key: "github-actions",
      name: "GitHub, Inc.",
      address: "88 Colin P. Kelly Jr. Street, San Francisco, CA 94107, USA",
      country: "US",
      purpose: "Exécution des tâches planifiées du site (planification du dépôt du projet) : appel des routes planifiées",
      dataTypes: ["Adresses des routes planifiées", "Journaux d'exécution des tâches"],
      retention: "Journaux d'exécution conservés 90 jours par défaut (réglable dans les paramètres du dépôt)",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: false,
      transferMechanism: "Clauses contractuelles types (CCT)",
      privacyUrl: "https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement",
      i18n: {
        en: {
          purpose: "Running the site's scheduled tasks (the schedule of the project's repository): scheduled routes",
          dataTypes: ["Addresses of the scheduled routes", "Execution logs of the tasks"],
          retention: "Execution logs kept 90 days by default (set in the repository's settings)",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
          transferMechanism: "Standard Contractual Clauses (SCC)",
        },
      },
    },
  }),
});

/** The clock's watch at GitHub: ONE workflow, in a private repository of its own, that runs the
 *  clock module's script with a key that can only read (index.mjs, the verbs of the watch). */
export const WATCH = Object.freeze({
  /** The repository a watch lives in, when none is named. */
  repository: "hypervibe-clock-watch",
  description: "Hypervibe: the watch of this account's clock. It reads, on a schedule, when the clock last ran, and fails when it is silent. Written by the harness.",
  /** The automation's file, in CI_LAYOUT.workflows. */
  file: "clock-watch.yml",
  /** Every three hours, off the hour: the forge delays what is due at minute 0 (SCHEDULER.delays). */
  schedule: "17 */3 * * *",
  /** The secret of the watch's repository that the automation hands to the script. */
  secret: "CLOCK_TOKEN",
  /** Who hears a watch that fails, and on what condition: read in the forge's documentation on
   *  01/10/2026. The email is an opt-in of the person's own account: nothing here can read it. */
  notifies: "The forge tells ONE person of a watch that fails: whoever set its schedule last, or woke it last. And only if that person's own notification settings ask for it.",
  notificationsPage: "https://github.com/settings/notifications",
  notificationsSetting: "Notifications, System, Actions: by email, failed workflows only",
  /** What gives the forge's command line the right to write automations, when it lacks it. */
  writeRight: "gh auth refresh -s workflow",
});

/** The weekly export of a project's database at GitHub (lot 7, step 6): ONE workflow in the
 *  project's repository, its schedule in the file (index.mjs, the verbs of the export). */
export const EXPORT = Object.freeze({
  /** The automation's file, in CI_LAYOUT.workflows. */
  file: "db-export.yml",
});
