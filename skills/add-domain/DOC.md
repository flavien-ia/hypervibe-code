# /add-domain

Connects a **custom domain name** to your app: `mysite.com` instead of the address its host gives it (`mysite.vercel.app`, for instance).

## When to use it

- You want your site to be accessible at **your own address** (more professional, better ranked, more credible)
- You just bought a domain and you want to connect it to your project
- Your showcase site already lives elsewhere, and you want the app on a **subdomain** (`app.mysite.com`)
- You also want to receive emails on your domain (`contact@mysite.com`) without creating a real mailbox

## How it works

Three players, which Hypervibe Code makes work together: **the registrar** (where the domain is bought), **the zone host** (the one that answers the domain's DNS questions, Cloudflare by default) and **the site's host** (Vercel by default). The values always come from the site's host: nothing is typed from memory.

1. **Domain bought or not?** If you don't have one yet, Hypervibe recommends Hostinger (French UI and support, .fr supported, easy automation). If you are in Switzerland, or want a `.ch` domain, it also suggests **Infomaniak** (a Swiss registrar, infrastructure in Switzerland).

2. **Domain or subdomain?** For a subdomain (`app.mysite.com`), nothing switches: a single record is set where the domain's zone is already served, through its API when Hypervibe has a module for it, otherwise dictated for you to add; the site's host then checks it when Hypervibe attaches the name. Steps 3 to 6 only concern a whole domain.

3. **Who does what today**: Hypervibe identifies the domain's registrar and the host that serves its zone, by reading public DNS. It handles Hostinger, OVH, Namecheap, Gandi, Porkbun and LWS through their API, and guides you by hand at Infomaniak, IONOS, Squarespace and GoDaddy, whose API does not allow this operation.

4. **The zone**: Hypervibe checks the zone host's key (otherwise it sends you to `/start-hypervibe-code`), then finds or creates your domain's zone and gets its **nameservers**.

5. **Carrying over what the domain already carries**: before the switch, Hypervibe reads what your domain already carries (its email, its verifications, a blog or a shop on a subdomain) and copies it into the new zone: your mail keeps arriving. If something could not be read, the switch waits. If the domain is **signed** (DNSSEC), it also waits until you have turned the signature off at the registrar (Hypervibe says where it is usually found: the domain's DNSSEC, or DS records, settings) and the registry has let it go: switching a signed domain would make it unreachable.

6. **Changing the nameservers at the registrar**: through its API when it has one (with your key kept in your vault; at LWS, you also allow your computer's address once), otherwise by hand, with clear instructions.

7. **The site on the domain**: Hypervibe attaches the domain to the site at its host, and `www` with a permanent redirect to the domain. It writes into the zone the records the host gives back, and reads them back. They are recorded in the project's manifest: `/delete-project` will be able to show them one by one.

8. **The site's address in the code**: the project's public address is updated everywhere (sitemap, metadata, JSON-LD, robots.txt, legal pages), which matters for SEO.

9. **Emails (optional)**: to receive on your domain, Hypervibe hands over to `/new-email-address` (for example `contact@mysite.com` → your Gmail). If your domain already receives its mail at an email provider (Google Workspace, Microsoft 365...), it leaves it alone: the address is created at that provider. To send from your domain, it hands over to `/add-email`.

10. **Scheduled tasks follow**: those the project's clock calls are registered again on the site's new address.

11. **Commit + deploy**: the code changes are committed and pushed to redeploy.

## What it creates for you

- Your domain's **zone** at the zone host, the registrar's nameservers pointing to it (or, for a subdomain, a single record where the zone is already served)
- The **records** the site's host asks for, written, read back and recorded in the project's manifest
- The domain **and `www`** attached to the site, with an automatic HTTPS certificate
- The site's address updated at the host and in the source code (your local `.env` keeps the development address, so that what you test on your computer stays on your computer)
- If you want it: **receiving emails** on your domain, and **sending** them from your domain

## Prerequisites

- A deployed project (typically by `/bootstrap`)
- The zone host connected to your computer (`/start-hypervibe-code` takes care of it)
- A domain name (bought now or already existing)

## Tips

{{callout:tip|DNS propagation = between 5 min and 24h}}
After the nameserver change, DNS can take **5 to 30 minutes** (and rarely up to 24h) to propagate everywhere in the world. Don't panic if your site is not immediately reachable, be patient. It happens. The HTTPS certificate is set automatically by the site's host as soon as the DNS is in place.
{{/callout}}

{{callout:warning|Don't forget your OAuth after a domain change}}
If you have already set up Google or GitHub OAuth, you must **add** the new callback URL (`https://your-domain/api/auth/callback/google` or `/github`) in the corresponding consoles. Otherwise login breaks in production with `redirect_uri_mismatch`. Hypervibe reminds you at the end of the process.
{{/callout}}

{{callout:info|Receiving without a real mailbox}}
The zone host's email routing (Cloudflare Email Routing by default) lets you receive emails on `contact@mysite.com` (or `support@`, `hello@`, etc.) and forward them to an existing mailbox (Gmail, Outlook, etc.). It is **free**, and there is no need to create a real mailbox. You simply reply from your usual inbox.
{{/callout}}

{{callout:info|On the European stack, your domain does not move}}
The European stack has no separate DNS manager: your domain stays at the registrar where you bought it, with its settings and its mail. Hypervibe only writes there what your site needs. Your site answers on `www.yourdomain.com`, and the address without `www` sends there. At some registrars Hypervibe does it all itself; at the others it gives you a single list to copy into your customer area, then checks that everything answers. Nothing to pay beyond your domain.
{{/callout}}
