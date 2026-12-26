// hypervibe:client-ip {{CLIENT_IP_HEADER}} {{CLIENT_IP_TAKE}}
//
// The visitor's address, as THIS project's host gives it, and the counts that hang on it.
// Written by the Hypervibe harness when the project was set up, from what its host's module
// declares ({{CLIENT_IP_HOST}}): the ONE header the host fills itself, and which of its values
// is the host's own. Never "the first value of x-forwarded-for" by habit: at a host that adds
// its value after what the visitor sent, the first one is the visitor's to write, and a count
// per address then started again at every request (review of 19/11/2026).
//
// Changing host changes the two constants below: the harness rewrites this file while it is
// still as it wrote it (scripts/_client-ip.mjs), and leaves it alone once it was edited.

const HEADER = "{{CLIENT_IP_HEADER}}";
const TAKE = "{{CLIENT_IP_TAKE}}" as string;

type HeadersLike = { get(name: string): string | null } | null | undefined;

// An address of a private or local network is a proxy's, never a visitor's: counted as "no
// address", so that a host declared wrongly never puts every visitor in one count of five.
const NOT_A_VISITOR =
  /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1?$|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i;

/** The four first groups of an IPv6 address, written whole: a visitor holds the 64 bits after them. */
function network64(ip: string): string {
  const [head = "", tail] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * The visitor's address, or null when the host gave none (local development, a header this
 * host does not fill, a private address). An IPv6 address is given as its /64: one visitor
 * holds all of it, and a count per full address would never fill.
 */
export function clientIp(headers: HeadersLike): string | null {
  const raw = headers?.get(HEADER);
  if (!raw) return null;
  const values = raw.split(",").map((v) => v.trim()).filter(Boolean);
  let ip = (TAKE === "last" ? values[values.length - 1] : values[0])?.toLowerCase() ?? "";
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (mapped?.[1]) ip = mapped[1];
  if (!ip || ip.length > 45 || !/^[0-9a-f:.]+$/.test(ip) || NOT_A_VISITOR.test(ip)) return null;
  return ip.includes(":") ? network64(ip) : ip;
}

/** How many counts the requests that carry no address are spread over (see addressKey). */
const NO_ADDRESS_COUNTS = 20;
/** How many counts one account's attempts are spread over (see accountKey). */
const ACCOUNT_COUNTS = 4;

/**
 * The key of a count per visitor address, for checkRateLimit (~/lib/rate-limit): `scope` and
 * the address. Without an address, the request falls in one of twenty counts drawn at random:
 * no single count of five closes the door on everyone (the old "unknown" did), and a flood
 * still meets a ceiling, twenty times wider.
 */
export function addressKey(headers: HeadersLike, scope = ""): string {
  const ip = clientIp(headers);
  return ip ? `${scope}${ip}` : `${scope}no-address:${Math.floor(Math.random() * NO_ADDRESS_COUNTS)}`;
}

/**
 * The key of a count per ACCOUNT, whatever address asks: what stops a password being guessed
 * from many addresses at once. One account's attempts are spread over four counts, chosen by
 * the visitor's address: the account takes four times what one address may try, and whoever
 * fills a count from their own address closes it for that count's addresses, not for the
 * account's owner on another one.
 */
export function accountKey(headers: HeadersLike, scope: string, account: string): string {
  const ip = clientIp(headers) ?? "";
  let slot = 0;
  for (let i = 0; i < ip.length; i += 1) slot = (slot * 31 + ip.charCodeAt(i)) % ACCOUNT_COUNTS;
  return `${scope}${account.trim().toLowerCase().slice(0, 320)}:${slot}`;
}
