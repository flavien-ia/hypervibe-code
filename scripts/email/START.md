# What /start-hypervibe-code does for the email service

Which service sends, and its account's key. Read by `/start-hypervibe-code` when `scripts/stack/readiness.mjs check` names one of its sections (`procedure`, or the capability's `start`). Nothing here names a provider: each facade says which one answers, and its module's own sheet says what is particular to it. `${CLAUDE_SKILL_DIR}/../../` is the plugin's root, as in the skill that sent you here. Speak to the person in their language, in plain words.

## The email service and its key {#choose}

An email service sends the emails of the apps (`/add-email`, a contact page, notifications) and, once the shared clock is set up, its alert emails (quota overage, failed backup, failed scheduled task). Its account's key is filed here, once per machine, in the vault; each project then gets a key of its own, made with it by `/add-email`. Everything about a service (its vault item, its page, its free plan) is said by its module, through the email facade: never from memory.

### What is already there

```bash
EMAIL="${CLAUDE_SKILL_DIR}/../../scripts/email/email.mjs"
node "$EMAIL" providers
node "$EMAIL" status --provider <each service of providers that has no proposal.only>
```

`providers` lists the services the harness knows, each with its free plan, dated (`free`, `checked`), and how narrow a project's key can be there (`projectKey.level`: `restricted` is a key that can only send). A service with `proposal.only` is offered by `/add-email` in a case of its own (a project with a domain), on an account the stack already holds: it is not asked here, and its key is never "the choice" of this step. `status --provider` answers, for each of the others:

- `signedIn: true` → display *"✅ Your <displayName> key is already in your vault"* and go on. Do NOT ask the question below: a key present IS the choice. Two services connected: say both are there; which one a project uses is settled by `/add-email`, project by project.
- `signedIn: false` → no key of that service on this machine, or one it refuses (its `reason` says which).
- **Exit 2 or 3** → the vault closed meanwhile: open it (`_ensure-vault`), then read again, **never "no key"**. A new key filed over the old one would replace it in the vault, and the old one would stay valid at the service.

### Choosing the service (only when none is connected)

```bash
node "$EMAIL" which
```

**`provider` is set** (`how: "organisation"`: the stack this machine chose names its email service, or a project's own keys do) → that service IS the choice: ask no question, never offer another one (a stack chosen whole, for where its providers are for instance, is not reopened service by service), and go straight to its key below. The check says the same (`provider`, with no `candidates`).

**`provider` is null** → `proposed` names the service the facade proposes, with its `reason` (for example, that each project there gets a key that can only send). Ask ONE structured question via `AskUserQuestion` ("Which email service do you want to use?"), one option per service of `providers` that has no `proposal.only` (a service offered only in a case of its own, a project with a domain for one, is never an option here: `/add-email` proposes it project by project): the proposed one first, marked (Recommended), with its reason; each option says its free plan as `providers` dates it, and its `proposal.note` when its module has one (for whom it suits better). Whichever is chosen, the others stay available later (`/add-email` supports them).

`which` may also say `withDomain` beside the stack's service: the stack proposes another service for a project that has a domain of its own, on an account this machine already holds. Nothing to file for it here: say nothing of it at this step.

### Its key, filed in the vault

```bash
node "$EMAIL" requirements --provider <the chosen service>
```

`secrets[0]` describes the account's key: its `item` and `field` in the vault, the rights it must have (`rights`), the `page` of the service's dashboard where it is made, and the section of the service's setup sheet that walks through it (`procedure`: a file and its anchor). Read that section, open the page, and guide the person from the sheet, never from memory:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/open-url.mjs" "<the page>" 2>/dev/null
```

> **In order to be able to send emails from your apps**, I need a <displayName> key (just once, I store it in your vault). <The sheet's steps, in the person's language.> A window will open: paste the key there (masked input, I never see it).

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/vault/launch.mjs" add --lang <LANG> --name <item> --service "<displayName>" --fields "<field>:secret"
```

Then check it, read from the vault and never shown:

```bash
node "$EMAIL" status --provider <the chosen service>
```

- `signedIn: true` → *"✅ Your <displayName> key is in your vault. `/add-email` will use it directly."*
- `signedIn: false` → say its `reason` (a key refused, a right missing), and follow the sheet's section again.
- Exit 2 or 3 → open the vault, then check again.

The person does not want to set it up now: move on, saying that no project can send emails until it is done, and that running `/start-hypervibe-code` again is enough.

The sheet's section also says what the service asks of the person beyond the key, if anything (an address to verify for the alert emails, a domain to leave for later): say it, and nothing more.
