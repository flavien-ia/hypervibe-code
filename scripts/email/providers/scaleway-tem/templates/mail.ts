/**
 * Sending through Scaleway Transactional Email with the project's own key (Hypervibe 3.5.0): a key
 * that can only send mail, from the domains of the project's own Scaleway Project, never a key that
 * opens the account. One call to Scaleway's API per message, with fetch: no package.
 *
 * Nothing is read when this module loads: every router that sends mail imports it, and a project
 * whose key is not set yet must keep the rest of its API. What is missing is said by the send
 * itself (the same rule as every sender's, Hypervibe 3.4.11). The key is never written to a log nor
 * put into an error.
 *
 * Scaleway sends only from an address of a domain it has checked (SPF and DKIM), refuses a subject,
 * a text or an HTML shorter than 10 characters, and takes 10 recipients and 2 MB per message.
 */
const API = "https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails";

function credentials(): { secretKey: string; projectId: string } {
  const secretKey = process.env.SCALEWAY_TEM_SECRET_KEY?.trim();
  const projectId = process.env.SCALEWAY_TEM_PROJECT_ID?.trim();
  if (!secretKey || !projectId) {
    throw new Error("sendMail: SCALEWAY_TEM_SECRET_KEY and SCALEWAY_TEM_PROJECT_ID are not both set, email is not configured for this project yet.");
  }
  return { secretKey, projectId };
}

/**
 * Escape HTML special characters to prevent injection in email templates.
 * MUST be applied to all user-provided data before inserting into HTML emails.
 */
export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface SendMailOptions {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  /** The sender's name, else SCALEWAY_TEM_FROM_NAME. */
  fromName?: string;
  /**
   * This mail carries what a VISITOR wrote, and no link of the site's own (the contact form): the
   * refusal of links to the development machine does not read it. A visitor who quotes such an
   * address ("your link points to http://localhost:3000") must reach the site's owner, where the
   * refusal turned their message into an error and lost it.
   */
  allowLocalLinks?: boolean;
}

/**
 * A link to the development machine has no place in an email: nobody can open
 * it. It happens when a script that sends mail runs on a workstation with a
 * `.env` whose public URL is `http://localhost:3000`, and it reached real
 * recipients once (Hypervibe 3.1.5 announcement, 2026-09-13). The send is
 * refused with an error that names the cause. `MAIL_ALLOW_LOCAL_LINKS=1`, set
 * by a person in the environment, lifts the refusal for a test bench. It reads the
 * site's own mails only: one that carries a visitor's words says so (allowLocalLinks).
 */
const LOCAL_LINK = /https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?/i;

function refuseLocalLinks(subject: string, ...bodies: (string | undefined)[]): void {
  if (process.env.MAIL_ALLOW_LOCAL_LINKS === "1") return;
  if (bodies.some((body) => body !== undefined && LOCAL_LINK.test(body))) {
    throw new Error(
      `sendMail refused: "${subject}" contains a link to localhost. Send from production, or set MAIL_ALLOW_LOCAL_LINKS=1 for a test bench.`,
    );
  }
}

/** The text Scaleway requires beside the HTML, when the caller gave none: the HTML without its tags. */
function textOf(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

export async function sendMail(options: SendMailOptions): Promise<{ id: string | null; messageId: string | null }> {
  if (options.allowLocalLinks !== true) refuseLocalLinks(options.subject, options.html, options.text);
  const { secretKey, projectId } = credentials();
  const from = (options.from ?? process.env.SCALEWAY_TEM_FROM_EMAIL ?? "").trim();
  if (!from) throw new Error("sendMail: no sender address (SCALEWAY_TEM_FROM_EMAIL is not set).");
  const name = (options.fromName ?? process.env.SCALEWAY_TEM_FROM_NAME ?? "").trim();
  const res = await fetch(API, {
    method: "POST",
    headers: { "X-Auth-Token": secretKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      from: name ? { email: from, name } : { email: from },
      to: (Array.isArray(options.to) ? options.to : [options.to]).map((email) => ({ email })),
      subject: options.subject,
      html: options.html,
      text: options.text ?? textOf(options.html),
      project_id: projectId,
    }),
  });
  const body = (await res.json().catch(() => null)) as { emails?: { id?: string; message_id?: string }[]; message?: unknown; type?: unknown } | null;
  if (!res.ok) {
    const said = typeof body?.message === "string" ? body.message : `HTTP ${res.status}`;
    throw new Error(`sendMail: Scaleway refused the message (${res.status}${typeof body?.type === "string" ? ` ${body.type}` : ""}: ${said}).`);
  }
  const first = body?.emails?.[0];
  return { id: first?.id ?? null, messageId: first?.message_id ?? null };
}
