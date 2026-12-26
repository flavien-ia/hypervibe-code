# /add-2fa

Adds **two-factor authentication** to your app's login: a 6-digit code from an authenticator app (Google Authenticator, Authy, 1Password...) on top of the password, a big security upgrade against stolen passwords.

## When to use it

- Your app has a login (an admin space or user accounts) and you want to harden it.
- You handle sensitive data (customers, orders, payments) and want a second layer beyond the password.
- A client, or your own security policy, requires strong authentication.

## How it works

1. **App choice**: Hypervibe Code asks which authenticator app you (or your users) will use.

2. **Auth detection**: it detects how your project handles login and adapts:
  - **Admin space** (a single fixed login): 2FA is made **mandatory** for that admin. The secret key and the backup codes are stored safely in your password vault, never shown in the chat.
  - **User accounts**: 2FA becomes **optional for each user**, and everyone turns it on from their own account page. Each person's secret and backup codes live in the database, tied to their account.

3. **Setup**: Hypervibe installs everything needed: the code generation, the login flow with the extra step, a "trusted device" option so the code is not asked on every visit, and an automatic logout after inactivity. It also prepares the QR code (or key) to enroll your app.

4. **Backup codes**: a set of one-time backup codes is generated in case you lose your phone. They are stored safely (vault or account), never displayed in plain text in the chat.

## What it creates for you

**In admin mode** (2FA mandatory):
- A sign-in in two steps for your admin space: the password, then the 6-digit code.
- Your secret key and your 8 backup codes, stored in your vault (item `<PROJECT>_2FA`), never shown in the chat.
- The `ADMIN_TOTP_SECRET` and `ADMIN_2FA_BACKUP_HASHES` environment variables (the backup codes are kept there in an unreadable form only).
- A QR code to scan with your authenticator app, in a `.2fa-setup/` folder that git ignores and that you delete once your app is enrolled.
- A "trusted device" of 24 hours on your browser (only the password is asked again), and an automatic logout after 30 minutes of inactivity.
- A section in the project's `CLAUDE.md` that describes the new sign-in.

**In users mode** (2FA optional for each account):
- Two tables in your database, `user_two_factor` and `user_backup_code`: each person's key and backup codes, tied to their account.
- A "Security" section on the account page, where each user turns 2FA on (they scan a QR code and confirm a code), turns it off, or regenerates their backup codes.
- 8 backup codes per user, shown once in their browser when they turn 2FA on.
- A sign-in that asks for the code after the password, only for the accounts that turned it on. The others keep signing in with the password alone.
- A section in the project's `CLAUDE.md` that describes the new sign-in.

## Prerequisites

- The project must be in Next.js.
- A login already in place (via `/add-auth`). If there is none, Hypervibe offers to set one up first, then adds 2FA right after.
- Admin mode: your vault open, since the key and the backup codes are stored there. On a computer with no vault at all, they go in a file that git ignores, and Hypervibe tells you so.
- Admin mode: a login that is the admin's alone. On a site whose sign-in combines the admin login and user accounts, only the user accounts can receive the code for now.
- Users mode: a database in place (via `/add-db`).
- An authenticator app, on your phone or in your password manager. Any of them works: the QR code is the same for all.
