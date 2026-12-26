# What /start-hypervibe-code does for the site's host

The host's application on the forge, checked once the forge and the host are both connected. Read by `/start-hypervibe-code` when `scripts/stack/readiness.mjs check` names one of its sections (`procedure`, or the capability's `start`). Nothing here names a provider: each facade says which one answers, and its module's own sheet says what is particular to it. `${CLAUDE_SKILL_DIR}/../../` is the plugin's root, as in the skill that sent you here. Speak to the person in their language, in plain words.

## The host's application on the forge {#repository-app}

Only once the forge's command line is `ready` and `host.mjs status` answers `"signedIn": true`. Some hosts link a repository to its site through their own application on the forge (a native integration, used by `/bootstrap`): without it, or limited to some repositories, the first `/bootstrap` puts the site online but the following `git push`es do not deploy it, and it was only found out then. Check it now, once:

```bash
node "${CLAUDE_SKILL_DIR}/../../scripts/host/host.mjs" repository-app
```

Read only, on the forge's account this machine is signed in to (the one `/bootstrap` creates the repositories in):

- **Exit code 6** (not supported) → this host links no repository (it is deployed by the repository's automations): nothing to check, say nothing.
- `state: "installed"` → ✅ **<host>'s application on the forge: installed, all repositories**.
- `state: "missing"` or `"restricted"` → ⚠️ read the procedure the answer names (`procedure`, a section of the host's setup sheet: read it at `${CLAUDE_SKILL_DIR}/../../<setup>`, `setup` coming from `host.mjs requirements`), and guide the user through it in their language: open `installUrl` (missing) or `configureUrl` (restricted) with `node "${CLAUDE_SKILL_DIR}/../../scripts/open-url.mjs" "<url>"`, and have them choose **All repositories**. It is an authorization in the browser: never done in the user's place. Say the two traps: signing in to the host with the forge's account does not install the application (a sign-in, not the right to read the repositories); an installation limited to some repositories does not see the projects created later. Then **"done"**, and check again. If it stays so (a `restricted` that stays with All repositories chosen is stuck on the host's side), keep the ⚠️ line and move on: it does not block `/start-hypervibe-code`.
- `state: "unknown"`, or any other exit → not verifiable (`reason` says why): say it in one sentence, give the guide as an **optional point**, move on. **Never tick ✅ without this proof.**
