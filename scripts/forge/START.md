# What /start-hypervibe-code does for the forge

A forge that has no command line: its address and the person's key. Read by `/start-hypervibe-code` when `scripts/stack/readiness.mjs check` names one of its sections (`procedure`, or the capability's `start`). Nothing here names a provider: each facade says which one answers, and its module's own sheet says what is particular to it. `${CLAUDE_SKILL_DIR}/../../` is the plugin's root, as in the skill that sent you here. Speak to the person in their language, in plain words.

## A forge with no command line {#no-command-line}

**A forge with no command line** answers `clis: []`: nothing is installed for it, never say it is
to install (by hand or otherwise), and it has no row in the audit. It is ready once what its
`secrets` name is filed in the vault (each entry: its `item`, its `fields`, the `page` where the key
is made and the `rights` it needs) and `node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" status`
answers `"signedIn": true`, never before. For such a forge, every line below about `<forge>'s command
line` reads `<forge>` (its address and your key), and "installed and connected" reads "filed, and
`status` says `signedIn: true`". `setup` in `requirements` gives its sheet from the plugin's root:
its `#install` section says what ready means there, `#sign-in` how the key is made.

Only when `forge.mjs requirements` answers `clis: []`. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" status`:

- `signedIn: true` → the key opens the instance. What its `automations` say (whether a repository's automation can run now) is read by the check with the site's host: when the host deploys a site ONLY through the repository's automation, a forge where none can run (`automations.ready: false`) is **blocking**, said with the section its `procedure` names, since a first project would create everything and then wait for ever; what the forge cannot say of itself (`builds: "unverified"`: whether an automation can build an image) is said to the person once, to confirm with whoever runs the forge BEFORE the first project. With a host that deploys by itself, it is one sentence (its automations would wait), not blocking. Then **git's own access** to it: such a forge has no command line to sign git in, so a push would wait on the system's credential window, which this session never shows. Run `node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" git-sign-in` (it reads only):
  - `state: "ready"` → ✅ **<forge> - ready** (its `account`, the `instance` and its `version`).
  - `"missing"` or `"other"` → say in one sentence that git will reach the forge through the harness's helper, for that address alone, which reads the key in the vault when git pushes (never written on the disk), then `node "${CLAUDE_SKILL_DIR}/../../scripts/forge/forge.mjs" set-git-sign-in` (the guardrail asks: that question is the user's yes). `"other"`: something else was set for that address, say it is replaced. Answer `state: "ready"` → ✅. An error → report it with its `procedure`: ⚠️, never ✅ (every push of the projects would fail).
  - `"not-applicable"` → nothing to set (✅ on the status alone).
- `reason: "not-configured"` → read the section its `procedure` names in the sheet (the instance's address, or the key) and say it in plain words. **The person may have no instance at all**: the section says to ask first, and where the sheet explains the ways to have one, with what each costs; explain them and wait, never stop there, never create one for them. The `page` of `secrets` is where the key is made: open it with `open-url.mjs` only when it is an `https` address (a forge that lives at an address of the person's own says it in words: nothing to open before they give it). Say what the window asks, field by field, in order, then file the item through the masked window, the fields as `secrets` names them (`<field>:<text|secret>`, comma-separated), never in the chat: `node "${CLAUDE_SKILL_DIR}/../../scripts/vault/launch.mjs" add --lang <LANG> --name <item> --service <displayName> --fields "<fields>"`. Then `status` again.
- `reason: "not-signed-in"` → the forge refused the key: made again as its `#sign-in` section says, then the window again.
- `reason: "vault-closed"` → open the vault, then `status` again: **never "to configure" on a closed vault**.
- `reason: "unreachable"` → not verified (⚠️, never ✅): say so, offer to check again.

The CLIs script then installs nothing for it, and counts it ready only on this same answer.
