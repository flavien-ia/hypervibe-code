// project-rules.mjs - What the project's sender brings to the rule block the harness keeps in a
// project's CLAUDE.md (lot 8, step 8g, the author's decision 3 of 16/10/2026), for the script that
// writes that block (scripts/rules/update-project-claude-md.mjs).
//
// A sender's quirks are module data: their text comes from the module's rules(), entries of the
// block, so no provider is named in the harness's own catalogue (scripts/rules/rules.mjs) nor in
// /add-email. The project's sender is the one the project itself holds (the email facade's `which`,
// read in its own files): its entries are active. Every other sender this harness ships hands its
// entries as retired, so that a project that changed sender loses the old one's untouched rules (an
// edited one stays the person's, as always). A project that sends no mail gets none, and a sender
// seen only as the organisation's choice is not the project's. No credential is read: rules() is
// pure.

import { everyModule } from "../stack/modules.mjs";
import { which } from "./email.mjs";

/** The entries the senders add to the block of the project in `projectDir`: the project's own
 *  sender's as they are, every other's retired. */
export async function emailRules(projectDir = process.cwd(), { env = process.env } = {}) {
  let own = null;
  try {
    const w = await which({ projectDir, env });
    if (w.how === "project") own = w.provider;
  } catch {
    // An unreadable manifest of the machine says nothing of the project's sender: none is active.
  }
  const entries = [];
  for (const { provider, module: mod } of await everyModule("email")) {
    const rules = typeof mod.rules === "function" ? ((await mod.rules())?.rules ?? []) : [];
    for (const r of rules) {
      if (typeof r?.id !== "string" || typeof r?.text !== "string") continue;
      entries.push(provider === own ? r : { ...r, retired: true });
    }
  }
  return entries;
}
