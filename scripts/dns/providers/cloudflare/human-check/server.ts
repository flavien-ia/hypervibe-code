// The contact form's anti-robot check, verified on the server: Cloudflare Turnstile.
// Written by the Hypervibe harness (its contact page); the contact router calls verifyHuman().
//
// A hidden field, or a sum checked in the browser, is passed by any robot that calls the API
// directly. The widget's token, checked here with the widget's secret, is not.
//
// Never blocking, on purpose: the worst case is a form without this check, never a broken form.
//   - no TURNSTILE_SECRET_KEY (local development, previews, before the keys are set): skipped;
//   - Cloudflare unreachable, slow, or saying the fault is on its side or in this site's secret
//     (internal-error, missing-input-secret, invalid-input-secret): the message goes through,
//     and the reason is logged on the server;
//   - only a token Cloudflare refuses (missing, invalid, expired, already used) refuses the post.

export type HumanCheck = {
  ok: boolean;
  why: "passed" | "refused" | "no-secret" | "unverified" | "none";
};

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// What Cloudflare documents as a token's longest.
const MAX_TOKEN = 2048;
// Cloudflare's own fault, or this site's secret: never the visitor's.
const NOT_THE_VISITOR = new Set(["internal-error", "missing-input-secret", "invalid-input-secret"]);

export async function verifyHuman(token: string | undefined, ip?: string): Promise<HumanCheck> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return { ok: true, why: "no-secret" };
  if (!token || token.length > MAX_TOKEN) return { ok: false, why: "refused" };

  const body = new URLSearchParams({ secret, response: token });
  if (ip && ip !== "unknown") body.set("remoteip", ip);

  let data: { success?: boolean; "error-codes"?: string[] };
  try {
    const res = await fetch(SITEVERIFY, { method: "POST", body, signal: AbortSignal.timeout(8000) });
    if (!res.ok) {
      console.error(`[human-check] Cloudflare answered HTTP ${res.status}: the message goes through unverified.`);
      return { ok: true, why: "unverified" };
    }
    data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
  } catch (err) {
    console.error("[human-check] Cloudflare could not be reached: the message goes through unverified.", err);
    return { ok: true, why: "unverified" };
  }
  if (data.success === true) return { ok: true, why: "passed" };
  const codes = Array.isArray(data["error-codes"]) ? data["error-codes"] : [];
  if (codes.length > 0 && codes.every((c) => NOT_THE_VISITOR.has(c))) {
    console.error(`[human-check] the check could not be made (${codes.join(", ")}): the message goes through unverified.`);
    return { ok: true, why: "unverified" };
  }
  console.warn(`[human-check] refused: ${codes.join(", ") || "no reason given"}`);
  return { ok: false, why: "refused" };
}
