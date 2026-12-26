#!/usr/bin/env node
// setup-stripe.mjs - Scaffold Stripe Checkout server code for a Next.js project.
//
// Usage:
//   node setup-stripe.mjs [--web-dir .] [--api-version 2025-04-30.basil]
//
// What it creates:
//   1. <web-dir>/src/server/stripe.ts
//      Server Stripe client reading STRIPE_SECRET_KEY from env.
//   2. <web-dir>/src/app/api/webhooks/stripe/route.ts
//      POST handler that verifies the signature via STRIPE_WEBHOOK_SECRET and
//      dispatches by event.type (checkout.session.completed handled, others logged).
//   3. <web-dir>/src/server/api/routers/payment.ts (IF tRPC is detected)
//      Example tRPC procedure creating a Checkout session from a priceId.
//      Only created when <web-dir>/src/server/api/trpc.ts exists.
//
// The Stripe API version is READ FROM THE INSTALLED SDK, never hardcoded.
// stripe-node types the `apiVersion` option as the literal of its own latest
// version, so writing a version string older than the installed SDK makes
// `tsc --noEmit` fail in the generated project. The skill installs the major
// this template was written against (`pnpm add stripe@^23`), and inside a major
// the SDK's own API version still moves: any hardcoded default here rots at
// Stripe's release pace. We read <web-dir>/node_modules/stripe/cjs/apiVersion.js
// instead, and fall back to omitting the option entirely (the SDK then uses its
// own version, which always typechecks). --api-version still forces a specific value.
//
// The Checkout session does NOT name its payment methods: stripe-node 23
// (2026-09-30) removed `payment_method_types` from the session's parameters,
// and the generated router no longer typechecked (TS2561). Without it, the
// methods offered are the ones the Stripe account enables in its dashboard.
// The template typechecks with stripe 22 and 23.
//
// What it does NOT do (Claude handles):
//   - Ask the user for publishable / secret keys (they can't be created via API).
//   - Push env vars (invoke _push-env-vars after this script).
//   - Run `stripe listen` for local webhook secret capture.
//   - Register paymentRouter in src/server/api/root.ts (Claude does this).
//   - Create /cgv page (stays in SKILL.md prose - legal content needs user input).
//
// The payment's return pages (success_url, cancel_url) read the site's address in src/lib/site-url.ts
// (_site-url.mjs, written here when the router is): the project's own address, else the production
// address its host publishes, localhost last. A bare `NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"`
// sent a buyer back to localhost from a site whose production address was not set (revue finale 8.M3).
//
// Idempotent: skips any file that already exists (warns, does not overwrite).

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ensureSiteUrl, hostDeployment, SITE_URL_IMPORT } from "./_site-url.mjs";

// ─── args ─────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let webDir = ".";
let apiVersion = null;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--web-dir" && args[i + 1]) webDir = args[++i];
  else if (a === "--api-version" && args[i + 1]) apiVersion = args[++i];
  else {
    console.error(`Unknown arg: ${a}`);
    process.exit(1);
  }
}

// ─── Stripe API version: read it from the SDK that was just installed ──
// stripe-node ships the constant in cjs/apiVersion.js (esm/ mirrors it).
function detectStripeApiVersion(dir) {
  for (const rel of ["cjs/apiVersion.js", "esm/apiVersion.js"]) {
    const p = join(dir, "node_modules", "stripe", rel);
    if (!existsSync(p)) continue;
    const m = /(?:Latest)?ApiVersion\s*=\s*['"]([^'"]+)['"]/.exec(readFileSync(p, "utf8"));
    if (m) return m[1];
  }
  return null;
}

let apiVersionSource = "forced via --api-version";
if (!apiVersion) {
  apiVersion = detectStripeApiVersion(webDir);
  apiVersionSource = apiVersion ? "read from the installed stripe SDK" : null;
}

const actions = [];

function createIfAbsent(path, content) {
  if (existsSync(path)) {
    actions.push(`↷ ${path} already exists (left as-is)`);
    return false;
  }
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  actions.push(`✓ ${path}`);
  return true;
}

// ─── 1. src/server/stripe.ts ─────────────────────────────────────────
const stripeClientPath = join(webDir, "src/server/stripe.ts");
createIfAbsent(
  stripeClientPath,
  `import Stripe from "stripe";

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {${
    apiVersion ? `\n  apiVersion: "${apiVersion}",` : ""
  }
  typescript: true,
});
`,
);

// ─── 2. src/app/api/webhooks/stripe/route.ts ────────────────────────
const webhookPath = join(webDir, "src/app/api/webhooks/stripe/route.ts");
createIfAbsent(
  webhookPath,
  `import { headers } from "next/headers";
import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe } from "~/server/stripe";

export async function POST(req: Request) {
  const body = await req.text();
  const headersList = await headers();
  const signature = headersList.get("stripe-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET!,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      // TODO: handle successful payment (fulfil order, send email, etc.)
      console.log("Payment successful:", session.id);
      break;
    }
    default:
      console.log(\`Unhandled event type: \${event.type}\`);
  }

  return NextResponse.json({ received: true });
}
`,
);

// ─── 3. tRPC payment router (only if tRPC is present) ───────────────
const trpcPath = join(webDir, "src/server/api/trpc.ts");
if (existsSync(trpcPath)) {
  // Who may ask for a payment page: a signed-in person when the project has accounts; otherwise
  // anyone, counted per address (rateLimitedProcedure, which setup-security.mjs adds). Each call
  // creates a session at Stripe, so a public route without a limit could be run in a loop. Up to
  // 12/12/2026 the limited procedure was announced here and never looked for.
  const trpcSource = readFileSync(trpcPath, "utf8");
  const hasProtected = trpcSource.includes("protectedProcedure");
  const hasLimited = /export\s+const\s+rateLimitedProcedure\b/.test(trpcSource);
  const procedure = hasProtected ? "protectedProcedure" : hasLimited ? "rateLimitedProcedure" : "publicProcedure";
  const paymentRouterMissing = !existsSync(join(webDir, "src/server/api/routers/payment.ts"));
  const paymentRouterPath = join(webDir, "src/server/api/routers/payment.ts");
  if (!existsSync(paymentRouterPath)) {
    const made = ensureSiteUrl(webDir, { deploymentEnv: await hostDeployment(webDir) });
    actions.push(`${made === "created" ? "✓" : "↷"} ${join(webDir, "src/lib/site-url.ts")}: ${made === "created" ? "created (the site's address, read by the return pages)" : "already exists"}`);
  }
  createIfAbsent(
    paymentRouterPath,
    `import { z } from "zod";
import { createTRPCRouter, ${procedure} } from "~/server/api/trpc";
import { stripe } from "~/server/stripe";
${SITE_URL_IMPORT}

export const paymentRouter = createTRPCRouter({
  createCheckoutSession: ${procedure}
    .input(
      z.object({
        priceId: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      const appUrl = siteUrl();
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [{ price: input.priceId, quantity: 1 }],
        success_url: \`\${appUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}\`,
        cancel_url: \`\${appUrl}/payment/cancel\`,
      });
      return { url: session.url };
    }),
});
`,
  );
  actions.push(`  (tRPC detected → paymentRouter uses ${procedure})`);
  if (paymentRouterMissing && procedure === "publicProcedure") {
    actions.push("⚠️  RATE_LIMIT_MISSING: this project has no rateLimitedProcedure, so the payment route is public without a limit (SKILL.md, Step 6)");
  }
} else {
  actions.push(`↷ No src/server/api/trpc.ts - skipping paymentRouter creation`);
}

// ─── summary ─────────────────────────────────────────────────────────
console.log("");
for (const a of actions) console.log(`  ${a}`);
console.log(`
✅ Stripe scaffold done (API version: ${
  apiVersion ? `${apiVersion}, ${apiVersionSource}` : "left to the SDK default - stripe/ not found under node_modules"
}).

Next (Claude handles):
  - Push env vars via _push-env-vars: NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY + STRIPE_SECRET_KEY
  - Register paymentRouter in src/server/api/root.ts (if tRPC was detected)
  - Run \`stripe listen --forward-to localhost:3000/api/webhooks/stripe\` for local dev,
    capture the whsec_... output, push it as STRIPE_WEBHOOK_SECRET (local .env only)
  - Create the production webhook after the site's first deployment (see add-stripe SKILL.md)
`);
