# /start-hypervibe-code

Gets your computer ready to build applications with Hypervibe.

## When to use it

It is the **very first command** to run after installing the plugin. You can run it again at any time: it looks at where you stand and picks up there, without asking anything twice.

## How it works

1. **The computer's foundations**: if Node.js, Git or pnpm are missing, they are installed on their own, with a protection that keeps a key from being saved into your code by mistake.
2. **Your stack**: the set of services your projects will run on. A host puts the site online, a database keeps your information, a storage keeps your files, a clock runs the scheduled tasks, a forge keeps your code, a sending service handles the emails. With nothing said, you get the default stack (GitHub, Vercel, Neon, Cloudflare). If the download page gave you a line such as `/start-hypervibe-code pile=euro`, you get the European stack, described below.
3. **Your vault**: an encrypted place where your access keys are kept. You choose a master password, to write down offline: nobody can recover it for you.
4. **The list of what to prepare**: before asking you for anything, Hypervibe Code tells you which accounts you need, which ones ask for a payment method, an order of magnitude of what each service costs (with the day the price was read), and how long the setup takes.
5. **One service after the other**: for each service of your stack, Hypervibe checks whether it is ready. If it is not, you are guided step by step: open the account, make an access key, paste it into a small masked window (never into the conversation). A key that serves several services is made once, with all its rights.
6. **A check at every step**: nothing is called "ready" on someone's word. Each key is tried, and its rights are read at the provider when it allows it. What could not be checked is told to you as such.
7. **Your shared clock and its watch**: one clock carries the scheduled tasks of all your projects (database backups, alerts, tasks). Hypervibe sets it up, then offers once a watch that tells you if it ever stops. Nothing is put in place without your word.
8. **Claude's rules**: a small rules file (`~/.claude/CLAUDE.md`) is created so that Claude Code keeps the same habits on all your projects (nothing put online without your word, keys in the vault, and so on).
9. **The updates**: if you added the plugin by uploading its archive, one question asks whether new versions should install themselves. You can change your mind at any time.

## What it creates for you

- Node.js, pnpm and Git installed and working
- Your vault, with the keys of your services: you will not have to type them again
- Each service of your stack connected and checked
- Your shared clock, and its watch if you accepted it
- A rules file for Claude Code (`~/.claude/CLAUDE.md`)

## Prerequisites

Nothing to install beforehand. The exact list of accounts is given by the command, before it asks you for anything. In short:

- **Default stack**: free accounts at a forge (GitHub, by default), a host (Vercel, by default), a database provider (Neon, by default), Cloudflare for the domain names, the files and the clock (a payment card is asked for the storage, not charged while you stay within the free allowance), and an email sending service.
- **European stack**: a Scaleway account with a payment method (no free plan: you pay for what you use, a few euros a month for a small site) and a Brevo account for the emails. No account more for your domain name: it stays at the registrar where you bought it.

{{callout:info|Why all these services}}
To build a complete application, Hypervibe makes several services work together: one keeps the code, another puts the site online, another keeps the data, another sends the emails. The `/start-hypervibe-code` command connects them **once**: after that you no longer think about it.
{{/callout}}

{{callout:warning|What the European stack asks for on top}}
Your site is built at the host, by a task Hypervibe starts from your computer: nothing more to bring. Putting online is therefore a gesture of Hypervibe (it asks for your agreement, as it does before sending code), not the effect of a `git push`. Putting a site online takes 3 to 8 minutes. Your code lives on your computer, and the host keeps a copy of each version put online: back up your computer. To go back to the default stack after a trial: `/start-hypervibe-code pile=perf`; the projects made meanwhile keep their services. Your domain name stays at its registrar, nothing is moved: your site answers on `www.yourdomain.com`, and the address without `www` sends there. This stack does not forward email addresses to a mailbox: to receive mail at your domain, you open a mailbox at your registrar or at a mail provider. The vault is at Bitwarden (European server).
{{/callout}}

{{callout:info|If you are taking a Hypervibe training}}
Run the command with the code your training module gives you (`/start-hypervibe-code hvi-…`). At the very end, and only if everything is green, `/start-hypervibe-code` tells your training space that the installation is done: your checklist ticks itself. It sends only that code, nothing else about you or your computer. Without a code, nothing is sent.
{{/callout}}

{{callout:tip|If something goes wrong}}
A window closed too early, a sign-in refused, an account not opened yet: no problem. Just run `/start-hypervibe-code` again. The command finds what is already in place and tells you what is left to do. And if a screen does not look like what is described, send Claude a screenshot: it will tell you where to click.
{{/callout}}
