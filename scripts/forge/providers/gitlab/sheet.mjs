// sheet.mjs - What GitLab is, for the forge's module (index.mjs): where a project keeps its
// automations and the scripts they call, the ONE file GitLab reads and how it reaches the harness's
// automations, what a pipeline the harness starts carries, how a job's script speaks to the harness
// in its log, what it needs on a machine, and what its plans include. Read in GitLab's
// documentation on the days the entries say. Nothing here reaches GitLab.

/** The automations the harness puts in a project (the administrator's harness puts the first two,
 *  the person's harness the last two, which deploy): one file each, in CI_LAYOUT.workflows. */
export const WORKFLOWS = Object.freeze({ write: "set-env.yml", read: "pull-env.yml", production: "deploy.yml", preview: "preview.yml" });

/** Where a project keeps its automations and the scripts they call. GitLab reads ONE file of
 *  automations, at the root (`root`): the harness keeps its own in `workflows`, which that file
 *  includes. */
export const CI_LAYOUT = Object.freeze({ workflows: ".gitlab/ci", scripts: ".gitlab/scripts", root: ".gitlab-ci.yml" });

/** Where a value the administrator posts for every collaborator lives (the transport's public key),
 *  one file per value, on the default branch: GitLab reserves the whole API of a project's variables
 *  to its Maintainers (`admin_cicd_variables`, lib/api/ci/variables.rb, read on 2026-10-11), and a
 *  collaborator is a Developer of the projects opened to them (a Reporter of the group, décision 8).
 *  Every Developer reads a file there, a Reporter too; only those who may publish
 *  change it (the barrier). */
export const SHARED = ".gitlab/shared";

/** What a pipeline the harness starts carries, as INPUTS of the pipeline (GitLab recommends them
 *  over the variables of a pipeline, which a project made on GitLab.com since its 17.7 refuses by
 *  default; read on 2026-10-10): the automation it runs (its file's name), and its inputs (JSON,
 *  in base64, which no YAML can misread). The root file turns them into the variables the jobs
 *  read. */
export const RUN = Object.freeze({
  inputs: Object.freeze({ automation: "hv_automation", inputs: "hv_inputs" }),
  variables: Object.freeze({ automation: "HV_AUTOMATION", inputs: "HV_INPUTS" }),
});

/** The root file as the harness writes it (unmarked: the module marks it): the inputs of a
 *  pipeline the harness starts, the variables the jobs read them by, the pipeline named after the
 *  automation it runs (what the list of the runs under way shows), and the include of every
 *  automation of the harness's folder. */
export function rootText() {
  const { inputs: i, variables: v } = RUN;
  return [
    `# GitLab reads this file only. The automations of this project live in ${CI_LAYOUT.workflows},`,
    "# one file each, and this file includes them. A pipeline the harness starts names the one it",
    "# runs, and its inputs.",
    "spec:",
    "  inputs:",
    `    ${i.automation}:`,
    '      description: "The automation a pipeline started by the harness runs: its file\'s name."',
    '      default: ""',
    `    ${i.inputs}:`,
    '      description: "Its inputs, as the harness sends them (JSON, in base64)."',
    '      default: ""',
    "---",
    "workflow:",
    `  name: "$${v.automation}"`,
    "",
    "variables:",
    `  ${v.automation}: "$[[ inputs.${i.automation} ]]"`,
    `  ${v.inputs}: "$[[ inputs.${i.inputs} ]]"`,
    "",
    "include:",
    `  - local: "${CI_LAYOUT.workflows}/*.yml"`,
    "",
  ].join("\n");
}

/** Whether a root file someone wrote does what the harness's does (such a file is kept as it is):
 *  it includes the harness's folder, and turns the inputs of a pipeline into the variables the
 *  jobs read. The comments are left out. */
export function includesAutomations(text) {
  const live = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, ""))
    .join("\n");
  const folder = CI_LAYOUT.workflows.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const included = /(^|\n)include\s*:/.test(live) && new RegExp(`["']?/?${folder}/\\*{1,2}(?:/\\*)?\\.ya?ml["']?`).test(live);
  const mapped = Object.entries(RUN.variables).every(([k, name]) => new RegExp(`(^|\\n)\\s+${name}\\s*:\\s*["']?\\$\\[\\[\\s*inputs\\.${RUN.inputs[k]}\\s*\\]\\]`).test(live));
  return included && mapped;
}

/** The job of each automation that publishes: THE deployment of a commit is the run of that job
 *  in a pipeline of that commit. */
export const JOBS = Object.freeze({ production: "hv-deploy", preview: "hv-preview" });

/** The variable of the project that puts an automation to sleep (its jobs then never run), named
 *  after its file: deploy.yml, HV_PAUSED_DEPLOY. A variable of the project, not of a pipeline: no
 *  setting of GitLab refuses it. */
export const pausedVariable = (file) => `HV_PAUSED_${String(file).replace(/\.ya?ml$/i, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/** How a job's script speaks to the harness in its log, each on a line of its own: a note the
 *  harness reads once the run succeeded ("HV-NOTICE" then {"title", "message"} in JSON), the reason
 *  it failed ("HV-ERROR" then the reason), a warning ("HV-WARNING" then its words). */
export const MARKERS = Object.freeze({ notice: "HV-NOTICE", error: "HV-ERROR", warning: "HV-WARNING" });

/** What a run of the harness's automations hands on: a value for what follows it, in the dotenv
 *  report its jobs declare (`HV_OUTPUT_<NAME>=value`, one line each, 5 KB in all; never a secret:
 *  whoever reads the pipeline reads it; GitLab sets the environment's address from it), and the
 *  files the harness reads back (`artifact`), each under its name in one folder of the job. Read in
 *  GitLab's documentation and code on 2026-10-11. */
export const OUTPUT = Object.freeze({ file: "hv-output.env", prefix: "HV_OUTPUT_" });
export const ARTIFACTS = "hv-artifacts";

/** The image the harness's jobs run in: GitLab's default one is Ruby's, without Node. Node 22, like
 *  the automations of the default forge. A host that builds an image during the run gets the Docker
 *  service its jobs reach over TLS (GitLab.com's own runners allow it), and Docker's command line
 *  installed in the job, from an image of Node that has it in its packages. */
export const IMAGE = "node:22";
export const CONTAINER = Object.freeze({ image: "node:22-alpine", service: "docker:27-dind", host: "tcp://docker:2376", certs: "/certs", packages: "docker-cli docker-cli-buildx" });

/** The project's recette at every push (lot 7, step 7a): /add-test's automation, a file of
 *  CI_LAYOUT.workflows (unmarked: the caller marks it). In French, like the file of the person's
 *  project it lands in. `dir`: the app's folder, checked by the module (workingDirOf). */
export function testsText(dir) {
  return [
    "# Tests et recette, installés par /add-test (Hypervibe). À chaque envoi (push) : les tests",
    "# passent, puis chaque fonctionnalité a sa vérification dans le cahier de recette",
    "# (scripts/check-recette.mjs). Un pipeline en échec : quelque chose n'est pas recetté. Le hook",
    "# pre-push du dépôt fait la même chose sur le poste, avant l'envoi ; ici, c'est la trace que",
    "# tout le monde voit.",
    "#",
    "# La liste des paquets autorisés à exécuter un script d'installation est celle du projet",
    "# (pnpm.onlyBuiltDependencies dans package.json, ou allowBuilds dans pnpm-workspace.yaml),",
    "# jamais « tous ».",
    "",
    "recette:",
    "  stage: test",
    `  image: ${IMAGE}`,
    "  rules:",
    '    - if: $CI_PIPELINE_SOURCE == "push"',
    "  # Une recette bloquée s'arrête ici, pas après des heures des minutes du mois.",
    "  timeout: 20 minutes",
    "  variables:",
    "    # La clé du passage ne reste pas dans la copie : rien ici ne pousse.",
    '    FF_GIT_URLS_WITHOUT_TOKENS: "true"',
    "  script:",
    `    - cd "${dir}"`,
    "    - corepack enable",
    "    - pnpm install --frozen-lockfile",
    "    - pnpm test",
    "    - node scripts/check-recette.mjs",
    "",
  ].join("\n");
}

/** Where a person sees, and takes back, what they granted another service on GitLab: a host that
 *  deploys from GitLab asks for the "api" scope, and the Maintainer role on the project (and on its
 *  group, for a group's project). GitLab has no installation of an application of its own. */
export const APPLICATIONS_PAGE = "https://gitlab.com/-/user_settings/applications";

/** The automation that deploys a person's project (unmarked: the module marks it): `kind`
 *  "production" (a push to the default branch, as GitLab names it, or the harness starting it) or
 *  "preview" (a push to any other branch, or the harness starting it there). One job, GitLab's
 *  deployment recorded (`environment`), one at a time, its log lines without the time GitLab puts
 *  before them, the run's key never left in the copy, and the value the host's script hands on read
 *  back from the job's report. `container`: the host builds an image during the run (Docker). */
export function deployText(kind, { container = false } = {}) {
  const production = kind === "production";
  const file = production ? WORKFLOWS.production : WORKFLOWS.preview;
  const job = production ? JOBS.production : JOBS.preview;
  const paused = pausedVariable(file);
  const branch = production ? "$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH" : "$CI_COMMIT_BRANCH && $CI_COMMIT_BRANCH != $CI_DEFAULT_BRANCH";
  const lines = [
    `# ${production ? "Deploy to production" : "Preview"}.`,
    "#",
    production
      ? "# On a push to the project's default branch (as GitLab names it), or when the harness starts it:"
      : "# On a push to any branch except the default one, or when the harness starts it there:",
    production
      ? "# deploy the site to production at its host, through the host's own script"
      : "# deploy a PREVIEW of the site at its host, through the host's own script",
    `# (${CI_LAYOUT.scripts}/host-ci.mjs, shipped by the project's host module: it knows that host's ways).`,
    production ? "# The host never deploys the repository by itself: this is the only way to production." : "# A preview reads the host's preview variables, never production's.",
    "#",
    "# The project's CI/CD variables it needs (set by /add-collab, never by hand in this file):",
    "#   HOST_TOKEN   a key limited to THIS site at its host, masked and hidden",
    "#   HOST_SPACE   the site's space at its host",
    "#   HOST_SITE    the site's identifier",
    "#",
    production
      ? "# Whoever may merge into the default branch publishes: GitLab reserves it to the Maintainers once"
      : "# A paused automation runs nothing: the project's variable below, set to 1.",
    ...(production ? ["# the branch is protected. A paused automation runs nothing: the project's variable below, set to 1."] : []),
    "",
    `${job}:`,
    "  stage: deploy",
    `  image: ${container ? CONTAINER.image : IMAGE}`,
    ...(container ? ["  services:", `    - name: ${CONTAINER.service}`, "      alias: docker"] : []),
    "  rules:",
    `    - if: $${paused} == "1"`,
    "      when: never",
    `    - if: $CI_PIPELINE_SOURCE == "push" && ${branch}`,
    `    - if: $CI_PIPELINE_SOURCE == "api" && ${branch} && $${RUN.variables.automation} == "${file}"`,
    production ? "  # One deployment at a time, never cut halfway." : "  # One preview at a time per branch; a newer push may stop an older one.",
    `  resource_group: ${production ? "production" : "preview/$CI_COMMIT_REF_SLUG"}`,
    ...(production ? [] : ["  interruptible: true"]),
    "  # A run that hangs stops here, not after three hours of the month's minutes.",
    "  timeout: 30 minutes",
    "  variables:",
    "    # The run's key is not left in the copy, and the log's lines carry no time before them.",
    '    FF_GIT_URLS_WITHOUT_TOKENS: "true"',
    '    FF_TIMESTAMPS: "false"',
    ...(container ? [`    DOCKER_HOST: "${CONTAINER.host}"`, `    DOCKER_TLS_CERTDIR: "${CONTAINER.certs}"`, `    DOCKER_CERT_PATH: "${CONTAINER.certs}/client"`, '    DOCKER_TLS_VERIFY: "1"'] : []),
    "  environment:",
    `    name: ${production ? "production" : "preview/$CI_COMMIT_REF_SLUG"}`,
    `    deployment_tier: ${production ? "production" : "development"}`,
    `    url: $${OUTPUT.prefix}URL`,
    "  script:",
    ...(container ? [`    - apk add --no-cache ${CONTAINER.packages}`] : []),
    production
      ? '    - echo "Deploying commit $CI_COMMIT_SHA (branch $CI_COMMIT_BRANCH), started by $GITLAB_USER_LOGIN"'
      : '    - echo "Preview of branch $CI_COMMIT_BRANCH (commit $CI_COMMIT_SHA), started by $GITLAB_USER_LOGIN"',
    `    - node ${CI_LAYOUT.scripts}/host-ci.mjs deploy --environment ${production ? "production" : "preview"}`,
    "  artifacts:",
    "    access: developer",
    "    reports:",
    `      dotenv: ${OUTPUT.file}`,
    "",
  ];
  return lines.join("\n");
}

/** The four automations of an organisation's project (unmarked: the module marks them), lot 7,
 *  5f-3b: `kind` "production" (who may publish, the project's recette, the database's schema, then
 *  the deployment), "preview" (through the branch's own copy of the database, where the database
 *  makes one), "write" and "read" (the site's variables, sealed: started by the harness on any
 *  branch, since a collaborator starts nothing on the protected default branch). `database`: what
 *  the database module declares (databaseCi of the forge's contract), null for none; `words`: its
 *  arguments as words of a shell (commandWords). `container`: as for deployText; the deployment
 *  to production then also installs git, which the schema step reads. */
export function organisationText(kind, { database = null, words, container = false } = {}) {
  const script = (name) => `${CI_LAYOUT.scripts}/${name}`;
  const error = (text) => `echo "${MARKERS.error} ${text}"`;
  const paused = (file) => [`    - if: $${pausedVariable(file)} == "1"`, "      when: never"];
  const common = ['    FF_GIT_URLS_WITHOUT_TOKENS: "true"', '    FF_TIMESTAMPS: "false"'];
  const docker = container ? [`    DOCKER_HOST: "${CONTAINER.host}"`, `    DOCKER_TLS_CERTDIR: "${CONTAINER.certs}"`, `    DOCKER_CERT_PATH: "${CONTAINER.certs}/client"`, '    DOCKER_TLS_VERIFY: "1"'] : [];
  const image = (deploys) => (deploys && container ? [`  image: ${CONTAINER.image}`, "  services:", `    - name: ${CONTAINER.service}`, "      alias: docker"] : [`  image: ${IMAGE}`]);
  const block = (lines) => ["    - |", ...lines.map((l) => (l ? `      ${l}` : ""))];

  if (kind === "write" || kind === "read") {
    const write = kind === "write";
    const file = write ? WORKFLOWS.write : WORKFLOWS.read;
    return [
      write ? "# Write variables of the project's site at its host, for a machine that holds no key of the host." : "# Read the variables of one environment of the project's site (or its production address), for a",
      write ? "# Started by the harness of a collaborator, or of the administrator, never by hand." : "# machine that holds no key of the host. Started by the harness, never by hand.",
      "#",
      write
        ? "# The values arrive SEALED for this repository (transport.mjs): the pipeline's input holds no clear"
        : "# What is read is SEALED for the requester alone (a public key made for this read, whose private",
      write
        ? "# value, not even the variables' names; only this repository's private key (TRANSPORT_PRIVATE_KEY)"
        : "# half never leaves the requesting machine). The run leaves only that sealed message (kept one day,",
      write
        ? "# opens them, in the job. A PRODUCTION variable is written only for those who may publish"
        : "# readable by the project's developers), and its log holds no value.",
      ...(write ? ["# (PROD_ALLOWLIST); the others write to the previews. A payload is good for an hour."] : []),
      "#",
      "# Any branch: GitLab starts no run on the protected default branch for a collaborator, who starts",
      "# this one on their own working branch. The site's key and identifiers are variables of the project",
      "# (HOST_TOKEN, HOST_SPACE, HOST_SITE), never protected for that reason.",
      "",
      `hv-${file.replace(/\.ya?ml$/i, "")}:`,
      "  stage: deploy",
      `  image: ${IMAGE}`,
      "  rules:",
      ...paused(file),
      `    - if: $CI_PIPELINE_SOURCE == "api" && $${RUN.variables.automation} == "${file}"`,
      "  # A run that hangs stops here, not after three hours of the month's minutes.",
      "  timeout: 15 minutes",
      "  variables:",
      ...common,
      "  script:",
      ...(write ? [`    - node ${script("transport.mjs")} write-vars`] : [`    - mkdir -p ${ARTIFACTS}`, `    - node ${script("transport.mjs")} read-vars --out ${ARTIFACTS}/sealed`]),
      ...(write ? [] : ["  artifacts:", "    paths:", `      - ${ARTIFACTS}/`, "    expire_in: 1 day", "    access: developer"]),
      "",
    ].join("\n");
  }

  const production = kind === "production";
  if (!production && kind !== "preview") throw new Error(`No automation of the organisation is called "${kind}".`);
  const file = production ? WORKFLOWS.production : WORKFLOWS.preview;
  const job = production ? JOBS.production : JOBS.preview;
  const branch = production ? "$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH" : "$CI_COMMIT_BRANCH && $CI_COMMIT_BRANCH != $CI_DEFAULT_BRANCH";
  const guard = database?.schemaGuard ?? null;
  const copy = database?.branchCopy ?? null;
  const deploy = `node ${script("host-ci.mjs")} deploy --environment ${production ? "production" : "preview"}`;
  const head = production
    ? [
        "# Deploy to production. On a push to the project's default branch (as GitLab names it), or when the",
        "# harness starts it: three gates, then the host's own script (host-ci.mjs).",
        "#   1. Who may publish: the variable of the project PROD_ALLOWLIST lists who may publish. An",
        "#      anti-error guard: GitLab's real barrier is the protected default branch, merged by its",
        "#      Maintainers. The administrator grants and takes back the right with /manage-collabs.",
        "#      The same gate refuses a commit that is no longer the head of the published branch: an",
        "#      earlier job started again would bring the code AND the database's schema back to it.",
        "#   2. The project's recette (/add-test), when it has one: nothing goes out while a test fails.",
        "#   3. The database's schema: an addition is applied by itself; a change that removes something is",
        "#      tried first on a throwaway copy of the database, where its module makes one, and a loss of",
        "#      data waits for a person (/confirm-db-change); without such a copy it is never applied by",
        "#      itself. The schema is read BEFORE the deployment, which may remove the copy's git history.",
        "#",
        "# The variables of the project it needs (set by the administrator's harness):",
        "#   HOST_TOKEN, HOST_SPACE, HOST_SITE    the site's key (limited to THIS site) and identifiers",
        "#   DATABASE_URL_PROD                    the production database, for the schema step",
        "#   PROD_ALLOWLIST                       who may publish",
        "#   and the database module's own, for the guard of its schema, where it ships one.",
      ]
    : [
        "# Preview. On a push to any branch except the default one, or when the harness starts it there:",
        "# deploy a PREVIEW of the site, through the host's own script (host-ci.mjs), backed by that",
        "# branch's OWN database where the organisation's database module makes copies (its script makes",
        "# it, and hands its address to the deployment in ITS environment only: never on a command line,",
        "# never in the log, never in a report).",
        "#",
        "# The variables of the project it needs: HOST_TOKEN, HOST_SPACE, HOST_SITE (the site's key and",
        "# identifiers), and the database module's own, where it makes a branch its copy.",
      ];
  const gate = [
    "# Who may publish (PROD_ALLOWLIST, a variable of the project): an anti-error guard.",
    'ALLOW=",$PROD_ALLOWLIST,"',
    'case "$ALLOW" in',
    '  *",$GITLAB_USER_LOGIN,"*)',
    '    echo "OK: $GITLAB_USER_LOGIN est autorise a publier en production." ;;',
    "  *)",
    `    ${error("$GITLAB_USER_LOGIN n'est pas autorise a publier en production. Demande le droit a ton administrateur (il te l'accorde avec la commande /manage-collabs).")}`,
    "    exit 1 ;;",
    "esac",
    "# Only the commit the published branch points at is published. A job of an earlier pipeline",
    "# started again would put an earlier code back online, and its schema step would bring the",
    "# production database back to that commit's schema: whatever was added since would be dropped.",
    "# (Who started it again is already the account read above: GitLab names only that one.) The",
    "# branch's head is read at the forge; a head that could not be read is never taken for this commit.",
    'HEAD_NOW=$(git ls-remote origin "refs/heads/$CI_COMMIT_BRANCH" | cut -f1) || HEAD_NOW=""',
    'if [ -z "$HEAD_NOW" ]; then',
    `  ${error("La tete de la branche $CI_COMMIT_BRANCH n'a pas pu etre lue : par securite rien n'est publie. Relance ce passage dans un instant.")}`,
    "  exit 1",
    "fi",
    'if [ "$HEAD_NOW" != "$CI_COMMIT_SHA" ]; then',
    `  ${error("Ce passage publie un commit ($CI_COMMIT_SHA) qui n'est plus la tete de la branche $CI_COMMIT_BRANCH ($HEAD_NOW) : une ancienne mise en ligne relancee remettrait en production un ancien code et l'ancien schema de la base. Rien n'a ete publie. Pour republier la version en cours, lance un nouveau passage sur cette branche.")}`,
    "  exit 1",
    "fi",
    'echo "OK: ce commit est la tete de la branche $CI_COMMIT_BRANCH."',
  ];
  const recette = [
    "# The project's recette (/add-test): a project without docs/recette.md has none, and that is no fault.",
    "if [ ! -f docs/recette.md ]; then",
    '  echo "Pas de cahier de recette dans ce projet : etape ignoree."',
    "else",
    "  corepack enable",
    "  pnpm install --frozen-lockfile || { pnpm approve-builds --all || true; pnpm install --frozen-lockfile; }",
    `  pnpm test || { ${error("Des tests echouent : la publication est refusee. Demande a Claude Code « fais passer les tests », puis republie.")}; exit 1; }`,
    `  node scripts/check-recette.mjs || { ${error("Le cahier de recette n'est pas complet (voir ci-dessus) : la publication est refusee. Demande a Claude Code « complete la recette et les tests manquants », puis republie.")}; exit 1; }`,
    "fi",
  ];
  const guardLines = guard
    ? [
        'echo "Le schema retire des elements : verification anti-destructif (copie jetable de la base)."',
        "set +e",
        ['DATABASE_URL="$DATABASE_URL_PROD"', "node", script(guard.script), ...words(guard.args, { run: "$CI_PIPELINE_ID" })].join(" "),
        "GUARD=$?",
        "set -e",
        `if [ "$GUARD" = "${guard.destructive}" ]; then`,
        `  ${error("Ce changement de base SUPPRIME des elements existants (perte de donnees possible). Par securite il n'est pas applique automatiquement. Un responsable doit le valider avec la commande /confirm-db-change, puis ce deploiement repartira.")}`,
        "  exit 1",
        'elif [ "$GUARD" != "0" ]; then',
        `  ${error("Verification du schema impossible (voir le journal ci-dessus). Par securite le deploiement est stoppe.")}`,
        "  exit 1",
        "fi",
      ]
    : [
        error("Ce changement de base retire peut-etre des elements, et la base de ce projet ne sait pas l'essayer sur une copie jetable : par securite il n'est pas applique automatiquement. Applique-le a la main sur la base de production, puis republie."),
        "exit 1",
      ];
  const schema = [
    "# Did this push touch the schema? Read BEFORE the deployment, which may remove the git history.",
    "# A base this copy does not hold (a first push, a run started by hand, a history pushed over) is",
    "# unknown, and checked as a change: a diff that could not be read never means \"no change\".",
    'BEFORE="$CI_COMMIT_BEFORE_SHA"',
    "KNOWN=1",
    'if [ -z "$BEFORE" ] || [ "$BEFORE" = "0000000000000000000000000000000000000000" ] || ! git cat-file -e "$BEFORE^{commit}" 2>/dev/null; then',
    "  KNOWN=0",
    "fi",
    'if [ "$KNOWN" = "0" ]; then',
    "  CHANGED=1",
    "elif git diff --name-only \"$BEFORE\" \"$CI_COMMIT_SHA\" | grep -E 'src/server/db/schema|drizzle' >/dev/null; then",
    "  CHANGED=1",
    "else",
    "  CHANGED=0",
    "fi",
    'if [ "$CHANGED" = "1" ]; then',
    '  echo "Changement de schema detecte."',
    "  corepack enable",
    "  pnpm install --frozen-lockfile || { pnpm approve-builds --all || true; pnpm install --frozen-lockfile || true; }",
    "  # Only a change that REMOVES lines of the schema can lose data: an unknown base, or such a change, is checked first.",
    "  NEEDS_GUARD=0",
    '  if [ "$KNOWN" = "0" ]; then',
    "    NEEDS_GUARD=1",
    "  elif git diff \"$BEFORE\" \"$CI_COMMIT_SHA\" -- 'src/server/db/schema*' 'src/**/schema*' 'drizzle*' 2>/dev/null | grep -E '^-' | grep -vE '^---' | grep -E '[A-Za-z0-9_]' >/dev/null; then",
    "    NEEDS_GUARD=1",
    "  fi",
    '  if [ "$NEEDS_GUARD" = "1" ]; then',
    ...guardLines.map((l) => `    ${l}`),
    "  else",
    '    echo "Changement purement additif (aucune suppression) : application directe, sans copie d\'essai."',
    "  fi",
    '  DATABASE_URL="$DATABASE_URL_PROD" pnpm drizzle-kit push --force',
    "else",
    '  echo "Pas de changement de schema dans ce push."',
    "fi",
  ];
  const previewDeploy = copy
    ? [
        "# The branch's own database: the copy's name derives from the branch (\"/\" is illegal in it).",
        "SLUG=$(echo \"$CI_COMMIT_REF_NAME\" | tr '/' '-')",
        ["node", script(copy.script), ...words(copy.args, { branch: "$SLUG" }), deploy, "--pass-env", "DATABASE_URL"].join(" "),
      ]
    : [deploy];
  return [
    ...head,
    "",
    `${job}:`,
    "  stage: deploy",
    ...image(true),
    "  rules:",
    ...paused(file),
    `    - if: $CI_PIPELINE_SOURCE == "push" && ${branch}`,
    `    - if: $CI_PIPELINE_SOURCE == "api" && ${branch} && $${RUN.variables.automation} == "${file}"`,
    production ? "  # One deployment at a time, never cut halfway." : "  # One preview at a time per branch; a newer push may stop an older one.",
    `  resource_group: ${production ? "production" : "preview/$CI_COMMIT_REF_SLUG"}`,
    ...(production ? [] : ["  interruptible: true"]),
    production ? "  # A run that hangs stops here (tests, schema and deployment included), not after three hours." : "  # A run that hangs stops here, not after three hours of the month's minutes.",
    "  timeout: 30 minutes",
    "  variables:",
    ...common,
    ...(production ? ['    # The whole history: the schema step compares this push with the previous one.', '    GIT_DEPTH: "0"'] : []),
    ...docker,
    "  environment:",
    `    name: ${production ? "production" : "preview/$CI_COMMIT_REF_SLUG"}`,
    `    deployment_tier: ${production ? "production" : "development"}`,
    `    url: $${OUTPUT.prefix}URL`,
    "  script:",
    ...(container ? [`    - apk add --no-cache ${production ? "git " : ""}${CONTAINER.packages}`] : []),
    ...(production
      ? [...block(gate), ...block(recette), ...block(schema), '    - echo "Deploying commit $CI_COMMIT_SHA (branch $CI_COMMIT_BRANCH) - author $GITLAB_USER_LOGIN"', `    - ${deploy}`]
      : ['    - echo "Preview de la branche $CI_COMMIT_REF_NAME (commit $CI_COMMIT_SHA)"', ...(copy ? block(previewDeploy) : [`    - ${deploy}`])]),
    "  artifacts:",
    "    access: developer",
    "    reports:",
    `      dotenv: ${OUTPUT.file}`,
    "",
  ].join("\n");
}

/** What this forge needs on a machine: its command line, signed in.
 *  `installs`: how glab installs on each system, read in its README and its installation options
 *  on 2026-10-13 (gitlab-org/cli): Homebrew is the one way GitLab supports (macOS, Linux); on
 *  Windows, winget's package is the community's, and installed here on 2026-10-13 (5g), into the
 *  folder given, the installer asking for an administrator's rights. `signIn`: the command, and
 *  what was chosen in it that day (Git authenticated as it proposes). `home`: where it keeps its
 *  sign-in on Windows, a folder of the harness outside AppData (GLAB_CONFIG_DIR, read in glab's
 *  documentation): signed in from Claude installed by the Microsoft Store, its sign-in landed in the
 *  app's private folder (%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Local\glab-cli, seen on
 *  14/10/2026), which a terminal outside Claude never sees (scripts/forge/tool-path.mjs). */
export function requirements() {
  return {
    clis: [
      {
        name: "glab",
        label: "GitLab CLI",
        install: "https://docs.gitlab.com/cli/",
        version: "glab --version",
        login: "glab api user --hostname gitlab.com",
        why: "the project's repository, its automations, its secrets and its people are set through it",
        installs: {
          win32: { command: "winget install --id GLab.GLab --exact --accept-package-agreements --accept-source-agreements", dir: "%LOCALAPPDATA%\\Programs\\glab" },
          darwin: { command: "brew install glab" },
          linux: { page: "https://gitlab.com/gitlab-org/cli/-/blob/main/docs/installation_options.md" },
        },
        signIn: { command: "glab auth login", choices: ["gitlab.com", "Web", "HTTPS"] },
        home: {
          win32: {
            variable: "GLAB_CONFIG_DIR",
            dir: "%USERPROFILE%\\.hypervibe\\glab-cli",
            earlier: ["%LOCALAPPDATA%\\glab-cli", "%LOCALAPPDATA%\\Packages\\Claude_*\\LocalCache\\Local\\glab-cli"],
            files: ["config.yml", "aliases.yml"],
          },
        },
      },
    ],
  };
}

/** What GitLab.com does with a project it is asked to delete, read in its documentation and its
 *  code on 2026-10-10: it schedules it (on every plan, a person's own namespace included, since its
 *  18.0), renames it "<path>-deletion_scheduled-<number>", keeps it read-only and restorable by an
 *  Owner for `days` days counted from the day it was scheduled, then deletes it. Only an Owner of
 *  the project deletes it (or an administrator of the instance). */
export const DELETION = Object.freeze({
  days: 30,
  checked: "2026-10-10",
  source: "https://docs.gitlab.com/api/projects/#delete-a-project",
  // GitLab's answer to a project scheduled already (a second plain deletion is refused).
  alreadyScheduled: /has already been marked for deletion/i,
});

export const PRICING = "https://about.gitlab.com/pricing/";
export const COMPUTE = "https://docs.gitlab.com/ci/pipelines/compute_minutes/";
export const FREE_LIMIT = "https://docs.gitlab.com/user/free_user_limit/";

/** What each plan includes on GitLab.com, for a top-level group or a personal namespace, read on
 *  the pricing page and the documentation on 2026-10-06: compute minutes a month, storage, and the
 *  people of a PRIVATE top-level group (null: not limited, or not read). */
export const PLANS = Object.freeze({
  free: Object.freeze({ minutes: 400, storageGb: 10, people: 5 }),
  premium: Object.freeze({ minutes: 10000, storageGb: null, people: null }),
});

// ── the forge as a clock (lot 7, 5f-4) ───────────────────────────────────────
const SCHEDULES_DOCS = "https://docs.gitlab.com/ci/pipelines/schedules/";
const SCHEDULES_API = "https://docs.gitlab.com/api/pipeline_schedules/";
const GITLAB_COM_LIMITS = "https://docs.gitlab.com/user/gitlab_com/#cicd";

/** What GitLab's scheduler is and does, for the clock that goes through it (the verbs of the task),
 *  read in its documentation and its code on 2026-10-11: a schedule is an object of the API beside
 *  the task's file, owned by the account that made it. */
export const SCHEDULER = Object.freeze({
  displayName: "GitLab CI/CD pipeline schedules",
  checked: "2026-10-11",
  // The Free plan runs a schedule at most once an hour, on the hour (24 runs a day); a paid plan,
  // every 5 minutes. The harness keeps to the Free plan's hour, the one it can count on.
  minIntervalSeconds: 3600,
  timezones: true,
  // GitLab's hosted runners, on Google Cloud.
  region: "us-east1",
  /** The project's variable a scheduled task reads to call the site. */
  secretName: "CRON_SECRET",
  /** How late a run may start, in seconds: on the hour on the Free plan, and minutes to over an
   *  hour late under load. What a watch waits before worrying. */
  lateSeconds: 7200,
  perRunSeconds: 900,
  implicit: Object.freeze({
    catchUp: "once: a run GitLab missed (its scheduler held up, the project archived then restored) runs once at its next pass, then the schedule goes on",
    retries: "no: a run that failed is not started again",
    overlap: "alongside: each scheduled run is its own, whatever the previous one is still doing",
  }),
  delays: "GitLab starts a schedule's runs on its own scheduler, every 5 minutes; on the Free plan a schedule runs at most once an hour, on the hour (a quicker one is slowed, never refused), and under load a run can start minutes to over an hour late.",
  notifies: "A run that fails is notified by GitLab itself, by email, to the schedule's owner: the account that made it, or last took it over. The harness makes it in the name of the account it acts with.",
  sleeps: "GitLab puts no schedule to sleep for want of activity; it switches off a schedule whose owner can no longer run pipelines in the project (removed from it, demoted below Developer, blocked).",
  monthly: "Each run counts the seconds of its job against the namespace's monthly compute minutes (400 on the Free plan), shared with every automation of its projects, the deployments included, public projects too.",
  /** Where the above applies, for the clock: a public project's runs count too, and no task sleeps
   *  for want of activity (no `sleepsWhenIdle`). */
  billsPublic: true,
  sources: Object.freeze([SCHEDULES_DOCS, SCHEDULES_API, GITLAB_COM_LIMITS, COMPUTE]),
  costs: Object.freeze({
    checked: "2026-10-11",
    source: COMPUTE,
    free: "The Free plan on GitLab.com: 400 compute minutes a month for a top-level group or a personal namespace, shared by its projects, public ones included; a run counts the seconds of its job.",
    billedWhen: ["compute minutes beyond the monthly allowance, bought ahead (without them, once the month's minutes are spent, GitLab's runners stop taking the namespace's new jobs, the scheduled ones included)"],
    prices: [{ item: "1,000 compute minutes beyond the allowance", amount: 10, currency: "USD", per: "pack, paid once", source: PRICING }],
    options: [],
  }),
  subprocessor: Object.freeze({
    key: "gitlab-ci",
    entry: {
      key: "gitlab-ci",
      name: "GitLab Inc.",
      address: "268 Bush Street no. 350, San Francisco, CA 94104, USA",
      country: "US",
      purpose: "Exécution des tâches planifiées du site (planifications du projet) : appel des routes planifiées",
      dataTypes: ["Adresses des routes planifiées", "Journaux d'exécution des tâches"],
      retention: "Journaux d'exécution gardés avec les passages du projet ; artefacts expirés après 30 jours par défaut",
      legalBasis: "Exécution du contrat (art. 6.1.b RGPD)",
      isEUResident: false,
      transferMechanism: "Data Privacy Framework UE-États-Unis, selon la déclaration de confidentialité de GitLab ; clauses contractuelles types (CCT) en secours",
      privacyUrl: "https://about.gitlab.com/privacy/",
      i18n: {
        en: {
          purpose: "Running the site's scheduled tasks (the project's schedules): scheduled routes",
          dataTypes: ["Addresses of the scheduled routes", "Execution logs of the tasks"],
          retention: "Execution logs kept with the project's pipelines; artifacts expired after 30 days by default",
          legalBasis: "Contract performance (Art. 6.1.b GDPR)",
          transferMechanism: "EU-US Data Privacy Framework, as GitLab's privacy statement says; Standard Contractual Clauses (SCC) as a fallback",
        },
      },
    },
  }),
});

/** What GitLab shows of a schedule the harness made (its description, seen by every reader of the
 *  project and the subject of the mail when its owner leaves): the label, and the automation's file
 *  it starts, by which the harness finds it again. */
export const scheduleDescription = (label, file) => `Hypervibe: ${label} (${file})`;
/** The automation's file a schedule's description names, or null when the harness did not write it. */
export const scheduleFileOf = (description) => /^Hypervibe: .+ \(([A-Za-z0-9._-]+\.ya?ml)\)$/.exec(String(description ?? ""))?.[1] ?? null;

/** The clock's watch at GitLab (lot 7, 5f-4b): ONE automation, in a private project of its own, that
 *  runs the clock module's script with a key that can only read, on a pipeline schedule the harness
 *  makes beside it (armSchedule), whose owner GitLab tells of a failure. Read in GitLab's
 *  documentation and code on 2026-10-11. */
/** The weekly export of a project's database at GitLab (lot 7, step 6): ONE automation in the
 *  project's own folder, its schedule kept apart like a task's (index.mjs, the verbs of the export). */
export const EXPORT = Object.freeze({
  /** The automation's file, in CI_LAYOUT.workflows. */
  file: "db-export.yml",
});

export const WATCH = Object.freeze({
  /** The project a watch lives in, when none is named. */
  repository: "hypervibe-clock-watch",
  description: "Hypervibe: the watch of this account's clock. It reads, on a schedule, when the clock last ran, and fails when it is silent. Written by the harness.",
  /** The automation's file, in CI_LAYOUT.workflows. */
  file: "clock-watch.yml",
  /** Every three hours, on the hour: the Free plan runs a schedule on the hour anyway. */
  schedule: "0 */3 * * *",
  /** The project's variable (masked and hidden) the automation hands to the script. */
  secret: "CLOCK_TOKEN",
  /** Who hears a watch that fails, and on what condition. The email is a setting of the person's own
   *  account: nothing here can read it. */
  notifies: "GitLab tells ONE account of a watch that fails: the owner of its schedule (whoever made it, or took it over last). And only if that account's notification settings ask for it: Participate (the default) or Watch, or Custom with Failed pipeline.",
  notificationsPage: "https://gitlab.com/-/profile/notifications",
  notificationsSetting: "Preferences, Notifications: the global notification level Participate or Watch (or Custom, with Failed pipeline ticked)",
  /** GitLab keeps no right to write an automation apart: nothing to renew for it. */
  writeRight: null,
});
