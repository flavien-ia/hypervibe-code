# What /start-hypervibe-code does for the whole stack

The keys several modules share, and the tools the modules declare. Read by `/start-hypervibe-code` when `scripts/stack/readiness.mjs check` names one of its sections (`procedure`, or the capability's `start`). Nothing here names a provider: each facade says which one answers, and its module's own sheet says what is particular to it. `${CLAUDE_SKILL_DIR}/../../` is the plugin's root, as in the skill that sent you here. Speak to the person in their language, in plain words.

## A key of an account, made once with every right {#key}

Several capabilities often work with **one key of one account**, stored in the vault: the zone host, the file storage and the shared clock on one stack; the site's host, the database, the storage and the clock on another. A key is made ONCE, with every line every module of the stack needs: made with one module's lines only, it sends the person back to the provider's console at the next step (the first European run needed up to five visits, review of 19/11/2026). Which key, and every line it must be allowed, are not yours to know by heart: each module declares its own, and this script puts them together, for the key the check named (`keys[].item`):
```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/stack/account-keys.mjs" --no-project --item <item> --name "Claude Code"
```
Its one entry of `keys` is that key: its vault item (`item`) and field (`field`, or `fields` for a key in several parts), the service's name (`service`, below `<service>`), the lines it must be allowed (`rights`, every module's together, in the order to tick them), what a module says in plain words instead (`needs`), the page where it is made (`page`), who needs what (`from`, each with the `procedure` of its setup sheet) and the facades that check it (`checks`). A stack has as many such keys as it has accounts: one on the default stack, more on another; say how many, and what each one serves, before the first.

The check says where each key stands (`keys[].state`): `to-make` (the vault holds none, or the provider refuses it and has no gesture to make it again), `to-renew` (the vault holds one that its provider refuses: it ended, or was deleted) or `to-complete` (the key works and lacks the lines in `missing`: they are added to the SAME key at the provider, as its modules' `procedure` say; its value does not change, and nothing goes into the vault again). A closed vault is never "to make": the check then ends in 2 or 3 and asks nothing else. **Never "to configure" on a closed vault**: a new key filed over the old one would replace it in the vault, and the old one would stay valid at its provider.

⚠️ Collect it **before** running the CLIs script: what works with it reads it from the vault each time it runs, the command lines included.

**When the key is `to-make` and has a `make`** (its provider makes the key itself once the person signs in; a key `to-complete` is completed as its procedure says, never made again), the person ticks nothing and copies nothing: say first, in one sentence, what will happen (`make.says`, in the person's words: a tool of the provider is installed, its sign-in page opens in the browser, the key is made with every line and goes straight into the vault, and the sign-in's own key is deleted), then run it, in the foreground, with the longest timeout a command may have (10 minutes, 600000 ms: the script itself waits 8 minutes at most for the sign-in, `--timeout-minutes`, so that it always ends in time to delete the sign-in's key):
```bash
node "${CLAUDE_SKILL_DIR}/../../<make.script>" --item <item> --service "<service>"
```
> A <service> page opens in your browser: sign in there (create the account first if you have none, as its sheets' "Before you start" says, payment method included). I make the key myself as soon as you are signed in, and nothing goes through our conversation.

Its answer is one JSON object:
- **exit 0, `made: true`** → the key is in the vault: go on with the validation below. Say in one line what was made (`application`, `policies`) and that the sign-in's key was deleted (`signInKey`).
- **exit 9, `already: true`** → the vault already holds this key: validate it below, make nothing. With `refused: true` as well, the provider refuses it: it is a key `to-renew`, just below.
- **exit 2 or 3** → the vault is closed: open it (`_ensure-vault`), then run it again.
- **exit 1** → say its `reason` in one sentence, then go on with the `prefilled` page or the recipe by hand just below (the key is made the usual way). When `signInKey` is not `deleted`, say what it says too: the person deletes that key in the provider's console.

Never print the key, never ask the person to copy anything from the command line's window.

**When the key is `to-renew`** (its composition then carries a `renew`), nothing is ever removed from the vault by hand: say first what it does (`renew.says`, in the person's words), then run it, in the foreground, with the longest timeout a command may have (600000 ms), as for `make`:
```bash
node "${CLAUDE_SKILL_DIR}/../../<renew.script>" <renew.args> --item <item> --service "<service>"
```
The person signs in to the SAME account as before. The vault keeps the old key until the new one is made and tried.
- **exit 0, `renewed: true`** → the new key is in the vault. Say it in one line, with what `signInKey` and `oldKey` say when it is not `deleted`. Then, when the stack's clock is in place, put the vault's keys on it again, since it may hold a copy of the old one (its alerts, its quota watch): `node "${CLAUDE_SKILL_DIR}/../../scripts/clock/clock.mjs" refresh-secrets --machine` (the guardrail asks, and that question is the person's yes). The check then asks for the reminder of the new key's end, in the clock's step.
- **exit 9, `already: true`** → the provider accepts the key after all: nothing was done; run the check again, and complete the key when `reason` says it lacks rights.
- **exit 4, `absent: true`** → the vault holds none: the `make` above.
- **exit 2 or 3** → the vault is closed: open it, then run it again.
- **exit 1** → nothing was replaced, or `reason` says exactly what stands: say it in one sentence. `unverified: true`: whether the key is refused could not be read, try again later, never make another key by hand for that. Otherwise the recipe by hand of the key's `procedure` remains.

**When the key is `to-complete` and its composition carries a `refresh`** (its provider gives the key the vault already holds the lines it lacks once the person signs in: nothing is made, nothing is filed in the vault), say first what it does (`refresh.says`, in the person's words), then run it, in the foreground, with the longest timeout a command may have (600000 ms), as for `make`:
```bash
node "${CLAUDE_SKILL_DIR}/../../<refresh.script>" <refresh.args> --item <item>
```
Exit 0 (`updated: true`) → say in one line which policies received their lines, then the validation below; exit 4 → the vault holds no such key: it is `to-make`, the `make` above; exit 2 or 3 → the vault is closed: open it, then run it again; exit 1 → its `reason` in one sentence, then the recipe by hand of the key's `procedure`. Without a `refresh`, the missing lines are added at the provider as the modules' `procedure` say.

**When the key has a `prefilled` page** (its modules say how the provider fills its page from its address, and every line has its key there), the person ticks nothing: that page opens with the key already named `Claude Code` and every line already ticked, and the person only checks and confirms. That list, ticked by hand, is where people got stuck (pre-training sessions of November 2026). A provider may drop the pre-filled part when it has to ask for a sign-in first, so the person signs in BEFORE the page opens: ask them to log in on the provider's site (`page`'s address, no account yet: create one, it is free) and to say when it is done, then open `prefilled` (with `--name "Claude Code"` on the script above, so that the page names it so):
```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/open-url.mjs" "<prefilled>" 2>/dev/null
```
> On the page that just opened, the key is already named `Claude Code`, with its lines already ticked, in the blocks the sheets name. <the buttons that confirm, as the sheets name them: the summary first, then the creation>, then copy the value shown: a window opens for you to paste it (I never see it).
>
> If the page does not look like this, take a screenshot and paste it here: I'll guide you.

Always show the address in plain text too: some setups do not open it. The page shows the provider's list of keys instead of a form (the person was not logged in yet, or logged in on the way): open it again, once. The form is there but lines are missing, or the page no longer fills itself in (the provider changed it): go on with the recipe by hand just below, with the screenshot if the person sent one. **No `prefilled`** (`null`, or `unprefilled` names lines no module gives a key for): the recipe by hand, always.

Before writing that message by hand, read the `procedure` of each module in `from` (a section of its setup sheet: the path before the `#`, from the plugin's root, read at `${CLAUDE_SKILL_DIR}/../../<path>`, at that anchor). Together they say how the provider's page makes a key (its buttons, in order, and how it groups the lines when it does: one block per group, each with its own scope), the key's scope (which accounts, which zones it reaches), and what is good to know there (a payment card asked the first time a service is turned on, for one): say it all in plain words. A key with `needs` rather than lines: say them in plain words and follow the module's `procedure`; the provider's own page names its rights, **never guess the name of a right**.

> For <service>, I need **one key** (a single one, used for <what its modules serve, in the person's words: `from`>). Here is how to make it for me (if a page does not look like what I describe, take a screenshot and paste it here: I'll guide you):
>
> 1. Open **<page>** and log in there (no account yet: create one, as its sheets' "Before you start" says, payment method included when they ask for one)
> 2. <the buttons that make a key of your own, as the sheets name them>, named `Claude Code`
> 3. **Its lines**, one block per group (`rights` is already grouped by what precedes the first ` · `). For each group:
>    - <the button that starts its block, as the sheets name it>, then <its scope, as the sheets say it>
>    - <each line of `rights`, in this order>: those of this group, each found and ticked as the sheets say
> 4. <the button that starts the next block, as the sheets name it>, until every group has its block
> 5. <the buttons that confirm, as the sheets name them>, then copy the displayed value: **a window will open for you to paste it** (I never see it)

Store it in the vault (masked input in a window, outside Claude's context):
```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/vault/launch.mjs" add --lang <LANG> --name <item> --service "<service>" --fields "<vaultFields>"
```

A key with no `page` (its provider's console has no one address for it, or the key is made on an instance of the person's own): never hand words to the script that opens an address; the modules' `procedure` say where to click, starting from the provider's console. A key in several parts: say first what the window asks, in order, and what each value is on the provider's page, then open it. The window asks for each value under a label a person reads, in French or in English (`--lang`), never under the field's raw name. For a person who reads another language, or when the provider's page calls the value something of its own, give the label yourself as a third part of the field, without a comma: `--fields "<field>:<text|secret>:<the label, in the person's language>"`. The value is filed under the field's name either way.

Then **validate** it: run the check again (`readiness.mjs check`). It asks every facade that works with the key (its `checks`), each of which reads the key from the vault (never displayed) and tries each of its lines with a read, or reads the key's rights at the provider. For one facade alone, its own status says the same, the zone's for instance:
```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/dns/dns.mjs" status
```
- **`delegates: "registrar"`** → this stack has no zone host: a domain's zone stays at its registrar, and there is no key to make now. Say it in one line, never as a service to connect: "✅ Your domain names: nothing to prepare. Your domain stays at its registrar, your site will answer on www, and I ask for the registrar's key the day you connect a domain (`/add-domain`)." Ask for no key of any zone host on this stack.
- `signedIn: true`, `missing` and `untried` empty → ✅ <service> ready (the key in the vault, with its rights).
- `signedIn: true`, `missing` empty and `untried` not empty → the account has no zone yet, so its rights on a zone could not be tried: ✅ <service>: the key is in the vault, its rights on a zone are tried at the first domain (`/add-domain`). **Never say "with its rights" then**: a line missing from the key shows at that first domain, refused with the procedure that adds it.
- `signedIn: true` with rights in `missing` → the key lacks them: follow the answer's `procedure` (a section of the zone host's setup sheet: add those lines to the key, at the provider), then run `status` again. Without them, the writes of `/add-domain` and `/new-email-address` would be refused.
- `signedIn: false` → read its `reason`: a key copied wrong or refused, re-run the `add` (the window replaces the value) then validate again; a closed vault, open it then validate again.

A facade whose provider lets a key's rights be read says them in its status the same way (`missing`, `untried`); one whose provider does not reads the key when it first works with it: a line missing there is refused by the provider on that gesture only, and the answer names the section of the module's sheet (`procedure`) that says which line to add to the key. Never make a second key for it.

A command line that works with this key never signs in to an account of its own (the clock's, when it has one: `login: null` in the `clis` of `clock.mjs requirements --machine`): the harness hands it the key from the vault each time a skill runs it. Never send the person to that command line's own sign-in: an account signed in there is not the one the harness works with.

## The tools the modules declare {#tools}

When the check names tools that are missing or not signed in (items of kind `tool`: the forge's, the host's and the clock's command lines, each as its module declares it), they are installed and signed in by ONE script, in one window, once: never one tool at a time, never by hand first. A stack whose modules declare no command line has nothing here: say nothing. Propose:

> I can install and connect the missing CLIs automatically:
> - **<forge>'s command line** - to create the projects' code repositories
> - **<host> CLI** - to put your app online (your hosting provider)
> - **<clock tool>** - for the shared clock (its `why`). No separate login when it declares none: it uses the key from the vault.
>
> A script will open in a new window and do everything in order: for each CLI, it installs then connects you before moving on to the next.
>
> **Shall I launch it?**

⚠️ **Wait absolutely for the user's confirmation before continuing.**

Only list the CLIs that are actually missing or not connected. (No email CLI: email goes through its service's API, with the key its own step files in the vault.)

### Launching the script

Once the user has confirmed, run the plugin's dedicated script based on the OS.

Determine the plugin path:
```bash
PLUGIN_DIR="${CLAUDE_SKILL_DIR}/../../"
```

### Windows

```bash
powershell.exe -ExecutionPolicy Bypass -File "${PLUGIN_DIR}/scripts/setup-clis-windows.ps1"
```

The script opens a CMD window that installs + logs in each CLI sequentially (already installed / already connected → skip). Technical details (CMD escaping, sequence) are commented at the top of the `.ps1`.

> A window just opened (a black text window: that is expected, and nothing in it can break). If you do not see it, it is behind this one: click its icon in the taskbar at the bottom of the screen. It installs and connects each tool one by one. Follow the on-screen instructions (a browser will open for each login). Come back here when the window says "Go back to Claude to continue." (or "Go back to Claude - it will tell you what is left to do", when a tool is not ready yet).

### macOS

```bash
chmod +x "${PLUGIN_DIR}/scripts/setup-clis-mac.sh"
bash "${PLUGIN_DIR}/scripts/setup-clis-mac.sh"
```

The script opens a macOS Terminal and handles each CLI sequentially.

> A terminal window just opened (a text window: that is expected, and nothing in it can break). If you do not see it, click the Terminal icon in the Dock at the bottom of the screen. It installs and connects each tool one by one. Follow the on-screen instructions. Come back here when the window says "Go back to Claude to continue." (or "Go back to Claude - it will tell you what is left to do", when a tool is not ready yet).

⚠️ **ABSOLUTE RULE** (Windows & Mac): after launching the script, **DO NOTHING** until the user comes back to explicitly confirm that it is done. The script is autonomous - Claude must not interfere.

### An interrupted script, or a partial installation

If the verification reveals missing tools (typical case: the user did Ctrl+C, closed the window, the script crashed, or a login was refused), proceed as follows:

1. **List precisely** what was done and what remains, following the script's order (the forge's command line → the host's → the clock's):

   > The script was interrupted before the end. Here is where things stand:
   >
   > ✅ <forge>'s command line - installed and connected
   > ⚠️ <host> CLI - installed but not connected
   > ❌ <clock tool> - not yet installed
   >
   > 1 thing remains to do.

2. **Propose a concrete action** - by default, re-run the script (it detects what is already OK and skips it, so it is 100% safe):

   > I can:
   > - **Re-run the script** (it picks up where it stopped, without touching what is already OK) - recommended
   > - OR install/connect the missing tools by hand if you prefer
   >
   > **What do we do?**

3. **Wait for confirmation** before any action. Once the fix is done, **run the check again** (`readiness.mjs check`): never conclude on what the person says the window did.

## Whether the code also lives at the forge {#forge-choice}

On a stack whose site is built at its host from this computer, the forge may be optional (decision of the author, 18/12/2026): the check names it with one item of kind `choice` (`choice: "ask"`, its `provider` and `displayName`) and reads nothing of it before the answer. Read first the forge's own sheet, section `#optional` (`scripts/forge/providers/<provider>/SETUP.md#optional`): who runs it, why no other forge is offered, what it costs. Then ask once, in the person's language, in your own words but saying all of this:

- <forge> keeps the history of the code away from this computer (if the computer is lost, the code is not) and lets others work on it with the person (`/add-collab`). It is recommended, not required: the site is put online from this computer, by its host, whatever the answer.
- Only the code goes there: never a key, never the `.env`, never a visitor's data. The site, its database, its files and its emails stay where the stack keeps them.
- Who runs <forge>, and why no other forge is offered, as its sheet says.
- The question: "Shall your code also go to <forge>, or shall we do without?" <forge> first, as the recommendation; a no is respected and never argued with.

Then write the answer, and run the check again:

```bash
node "<plugin>/scripts/stack/forge-choice.mjs" use    # or: none
```

- `use`: the forge is then prepared as on the default stack (its command line and its sign-in, through the tools step, never blocking). `/bootstrap` creates each new project's repository there, private, and pushes to it; a push never deploys: the site is still put online from this computer.
- `none`: nothing of the forge is said again in this run, nor in the report. Each project stays in this computer's git, and each deployment keeps the archive of its commit at the host. A person who changes their mind later runs `forge-choice.mjs use`, then `/start-hypervibe-code` again; a project created before is pushed by hand then (create the repository, add the remote, push), with the person's yes.

Never propose another forge, and never present this one as required.
