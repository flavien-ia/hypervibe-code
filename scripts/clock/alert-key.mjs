// alert-key.mjs - The key a clock sends its alerts with (S29, the author's decision of 16/10/2026), and
// how it sends them (C1 of scripts/email/contract.mjs, 27/11/2026): the email service's MODULE
// declares both, as data. The name the key is read under on the clock and where this harness keeps
// it come from the module's alert description (meta.alertDelivery: its `auth.secret`, its
// `key.field`), else from its meta.env.key and meta.secret; the description itself is written with
// the clock's alert channel, and the clock's program fills it without knowing the service. The
// clock's modules read all of it here and never compose any of it from the service's name: a
// service whose vault item is not its name in capitals, or whose key has another name, would
// otherwise be looked for where it is not, and its alerts would never leave.
//
// The clock's program is deployed as one file and imports nothing: it keeps, for a channel written
// before the descriptions, the two services of that time as data (runtime/worker.js,
// LEGACY_DELIVERIES, EMAIL_KEYS). test-clock-contract.mjs holds that table equal to what the email
// modules shipped beside it declare.

import { PROVIDER_NAME } from "../stack/contract.mjs";
import { hasModule, moduleNames, openModule } from "../stack/modules.mjs";
import { alertDeliveryProblems } from "../email/contract.mjs";

async function senderModule(provider, scriptsRoot) {
  const name = String(provider ?? "");
  if (!PROVIDER_NAME.test(name)) return null;
  if (!hasModule("email", name, scriptsRoot)) return null;
  return (await openModule("email", name, { scriptsRoot })).module;
}

/** The alert key of the email service `provider`, as its module declares it: {name, secret}, the
 *  secret as this harness reads it (its vault item and field, the name for the environment, its
 *  label). null when no module of that name is shipped here, when it carries no alerts (C2:
 *  alertChannel unsupported), or when it declares no such key.
 *  @param {string} provider  the service the clock's alert channel names (`emailProvider`)
 *  @param {{scriptsRoot?: string}} [opts]  `scriptsRoot`: a fixture tree, for a recette */
export async function alertKeyOf(provider, { scriptsRoot } = {}) {
  const mod = await senderModule(provider, scriptsRoot);
  if (!mod || mod.meta?.unsupported?.alertChannel) return null;
  const d = mod.meta?.alertDelivery;
  const key = d?.auth?.secret ?? mod.meta?.env?.key;
  const secret = mod.meta?.secret;
  const field = d?.key?.field ?? secret?.field;
  if (typeof key !== "string" || !key || typeof secret?.item !== "string" || typeof field !== "string" || !field) return null;
  return { name: key, secret: { item: secret.item, field, env: [key], label: secret.label ?? `the ${provider} key` } };
}

/** How the clock sends an alert through `provider` (C1): its module's description, checked, or
 *  null when it has none or one the contract refuses. */
export async function alertDeliveryOf(provider, { scriptsRoot } = {}) {
  const mod = await senderModule(provider, scriptsRoot);
  const d = mod?.meta?.alertDelivery;
  if (!d || mod.meta?.unsupported?.alertChannel || alertDeliveryProblems(d).length) return null;
  return JSON.parse(JSON.stringify(d));
}

/** The services this harness can have a clock send its alerts with: [{provider, name}], each with
 *  the name its key has on a clock. */
export async function alertSenders({ scriptsRoot } = {}) {
  const out = [];
  for (const provider of moduleNames("email", { scriptsRoot })) {
    const key = await alertKeyOf(provider, { scriptsRoot });
    if (key && (await alertDeliveryOf(provider, { scriptsRoot }))) out.push({ provider, name: key.name });
  }
  return out;
}

// ── A key bounded to sending, behind a flag that is OFF (decision of the author, 01/12/2026) ──
// The key a clock sends its alerts with is the email ACCOUNT's (alertKeyOf): for the European
// stack's second service, the stack's account key, every capability of the account, kept on the
// clock. Where the service makes a key that may only send, from the Project its channel names
// (`fields.projectId`), the clock could hold that one instead. Written now, to be tried on the
// bench before it is turned on (for the 3.5.0 if the provider accepts it): until then the flag
// stays off, and every clock gets the account's key, as before. The list of what the bench checks
// is in the report of lot B1 Enterprise.
/** Whether a clock is given a key bounded to sending, where its service makes one. Off. */
let bounded = false;
let openSender = null;
export const boundedAlertKey = () => bounded;
/** Recettes only, in-process: the flag, and how the email service is opened (a stand-in). */
export function useBoundedAlertKeyForRecette(on, { open } = {}) {
  bounded = on === true;
  openSender = open ?? null;
}

/**
 * The key a clock's alerts are sent with, bounded to sending from the Project its channel names,
 * when the flag is on and the service's module makes one (its `alertKey`): {name, value, key,
 * takeBack, retireOthers}, the value never printed. null otherwise (the flag off, a service that
 * makes none, a channel without its Project): the caller then reads the account's key, as before.
 * @param {string} provider  the channel's `emailProvider`
 * @param {{fields?: Record<string, string>}} channel
 */
export async function boundedAlertKeyOf(provider, channel, { scriptsRoot } = {}) {
  if (!bounded) return null;
  const sender = await alertKeyOf(provider, { scriptsRoot });
  const projectId = channel?.fields?.projectId;
  if (!sender || typeof projectId !== "string" || !projectId) return null;
  const opened = openSender ? await openSender(provider) : await (await import("../email/email.mjs")).openEmail({ provider });
  if (typeof opened?.module?.alertKey !== "function") return null;
  const made = await opened.module.alertKey({ projectId });
  return { name: sender.name, value: made.value, key: made.key, takeBack: made.takeBack, retireOthers: made.retireOthers };
}

/** A channel as a clock keeps it, with the description of its service when it names one and
 *  carries none (a channel written before 27/11/2026, converted when it is written again), and the
 *  cases its service asks for beyond the message (`fields`) kept as they were given. */
export async function withDelivery(channel, { scriptsRoot } = {}) {
  if (!channel || !channel.emailProvider) return channel;
  const d = await alertDeliveryOf(channel.emailProvider, { scriptsRoot });
  if (!d) return channel;
  const { delivery: _old, ...rest } = channel;
  return { ...rest, delivery: d };
}
