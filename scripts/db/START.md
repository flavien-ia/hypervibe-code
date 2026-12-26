# What /start-hypervibe-code does for the database

The database provider's key, and the part of the account that holds the projects. Read by `/start-hypervibe-code` when `scripts/stack/readiness.mjs check` names one of its sections (`procedure`, or the capability's `start`). Nothing here names a provider: each facade says which one answers, and its module's own sheet says what is particular to it. `${CLAUDE_SKILL_DIR}/../../` is the plugin's root, as in the skill that sent you here. Speak to the person in their language, in plain words.

## The database provider's key {#key}

The database provider's key is used for provisioning (`/add-db`) and **automatic backups** (`add-backup-db`). We store it in the vault, **once per machine**. Optional here - if the user is not planning to do a DB right away, they can skip it (it will be requested at the first `/add-db`).

Which provider it is, where its key is created and where it is kept are not yours to know by heart. Ask the database facade:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/db/db.mjs" requirements
```

It answers `displayName` (the name to say to the user), `setup` (the provider's setup sheet, a path from the plugin's root: read it at `${CLAUDE_SKILL_DIR}/../../<setup>`), `credential` (`item` and `fields`: where the key is kept in the vault) and `vaultWindow` (the arguments of the vault's window).

### Is the key there, and may it do what a database needs?

Never by the presence of an item in the vault: a key filed for another service of the same account is there, and may not create a database (a storage's key answered "already in your vault" here, and the first `/add-db` was refused: first European run, review of 19/11/2026). The check asks the facade, which asks the provider:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/db/db.mjs" status
```

- `signedIn: true`, `missing` empty → display *"✅ Your database key (<displayName>) is in your vault, with what a database needs"* and go on. `untried` not empty: say "in your vault" only, and what could not be checked (`rightsNote`).
- `signedIn: true` with rights in `missing` → the key works and lacks them: it is the SAME key to complete, never a second one (`scripts/stack/START.md#key`, the key's `to-complete` state; the module's `procedure` says where to add them). Then `status` again.
- `signedIn: false` → no key of this provider on this machine, or one it refuses (`reason`, `detail`): the steps below.
- **Exit 2 or 3** → the vault closed meanwhile: open it (`_ensure-vault`), then read again. **Never treat a closed vault as a missing key**: a new key filed over the old one would replace it in the vault, and the old one would stay valid at the provider.

No key → when the check lists this key under `keys` with other capabilities (`serves`), it is the account's one key: make it once for all of them (`scripts/stack/START.md#key`). Otherwise read the `#key` section of the setup sheet: it says where the key is created, screen by screen. Before anything is created at a provider that has no free plan, say what its sheet's "Before you start" says of the cost (`#prepare`). Open the page it names (best-effort, only when it is an `https` address) and guide:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/open-url.mjs" "<the page the setup sheet names>" 2>/dev/null
```

> **In order to be able to create databases**, I need a key from <displayName> (just once - I store it in your vault).
>
> 1. On the page that just opened, <the steps of the setup sheet, in plain words>, and name the key `claude-code`.
> 2. **Copy the key** (displayed only once).
> 3. A window will open: paste it in (masked input, I never see it).
>
> *(No need right now if you are not planning to create a DB right away - I will ask you for it again at your first `/add-db`.)*

Store it in the vault, with the arguments `vaultWindow` returned, as they are:
```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/vault/launch.mjs" add --lang <LANG> <vaultWindow...>
```

## Which part of the account holds the projects {#scope}

A database provider's key can see several parts of an account (organisations), and one that
names none is answered for the account's **default** one. Left undecided, a database can be
created somewhere else than expected and the name-collision guard sees no existing project,
with nothing looking broken. Settle it once, right after the key:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/db/db.mjs" scope
```

Read `source` in the JSON (`note` says the same thing in plain words):
- **`configured`** → already recorded. Tick, say nothing.
- **`unique`** → only one, no ambiguity. Record it without asking (an identifier is not a
  secret, so no window opens):
  ```bash
  node "${CLAUDE_SKILL_DIR}/../../scripts/db/db.mjs" scope --set <the-id-returned>
  ```
- **`ambiguous`** → the account belongs to **several** organisations, possibly other people's.
  Never choose for them: show the names in `candidates` and ask which one holds their projects,
  then run the `--set` above with that id. An id the account does not show is refused.
- **`none`** → personal account, nothing to record. Move on without a word.
- **`key` / `unreachable`**, or **exit code 7** (the key is not in the vault yet) → nothing to
  settle (such a key scopes itself) or the provider did not answer. One line, then move on.
- **exit code 6** → this provider has no such notion: nothing to do.

`--set` **merges**: it adds the identifier next to the key already stored, it does not replace it.

Confirm:

> ✅ Your database key (<displayName>) is in your vault. You will never have to retype it. The automatic backups will activate on their own at each `/add-db`.
