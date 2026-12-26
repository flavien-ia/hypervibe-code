# /update-hypervibe-code

Updates Hypervibe Code to the latest published version, without leaving your conversation.

## When to use it

{{callout:info|It depends on how you installed Hypervibe}}
If you installed the plugin **with a command** (`/plugin marketplace add flavien-ia/hypervibe-code`), Claude Code updates it, with its own commands. This command tells you whether a version is out and offers to run them for you, rather than doing anything behind its back.
{{/callout}}

- You installed Hypervibe by **uploading the zip** into Claude Desktop, and you want to know whether a newer version is out
- A new version has been announced and you want it without redoing the manual installation
- You simply want to check which version you are running

## How it works

1. **It works out how you installed the plugin.** Claude Code keeps a registry of where each plugin comes from. Hypervibe reads it rather than guessing.

2. **It compares versions.** Your local version against the one published in the public repository. If they match, it tells you, still brings this computer's Claude rules and machine-wide git hooks in step (writing nothing in your repositories), then goes on to the steps that also run when you are already up to date.

3. **It downloads the new version** from hypervibe.fr. No account, no key: the plugin is open source (Apache 2.0).

4. **It checks the archive before touching anything.** The new version is unpacked to a side folder and inspected: is it a genuine complete plugin, is the version the expected one, is nothing trying to write outside its own folder. Your working installation is not touched until those checks pass.

5. **It swaps the folders and keeps a backup.** The old version is set aside as `hypervibe-backup-<version>`. If any step fails, it is put straight back: you never end up without a plugin. On Claude Desktop, that backup only serves during the swap itself: Desktop deletes it on its own a few minutes later, so the command never promises it there.

6. **It brings your shared clock in step.** If your shared clock runs code Hypervibe gives it (the default clock does, behind database backups, quota alerts and scheduled tasks), it checks that the clock runs the code of the version you now have, and updates it if not. A clock left behind keeps its old defects, even under an up-to-date plugin. This check also runs when you are already up to date.

7. **It offers to close the admin space of your existing projects.** Until 3.4.17, a page of the admin space that `/add-auth` creates could let its content be read by someone who asked for it without being signed in. The command looks for the projects of your computer that still have this defect, lists them, and repairs the ones you choose: each admin page then checks for itself that it is you, and the project's rules stop teaching Claude the old way. Nothing is written before your answer. The repair protects your live site only once it is online again: the command offers to save the change and to publish it, and the publication remains your yes. A project kept in several folders (working copies of one repository, each on its branch) is listed once, the folder of the branch your site goes online from first. Its other folders are never repaired by this step: when they still have the old pages, the command says so in one line, with whether they hold work in progress, and you can bring them up to date or remove them. In the same pass, and with the same yes, it also repairs the sign-in and notification links that still check the address they bring back to with a filter that a link to another site gets through. A line you changed by hand is left as it is, and named: `/security` in that project fixes it. In the same pass again, it repairs the sign-in that froze after five failed attempts: the button stayed stuck and no message appeared. The limit moves to where next-auth reads it, and the sign-in page now says "too many attempts" and gives its button back. Only the files still written as the plugin wrote them are changed; the others are named, and `/security` fixes them. This also runs when you are already up to date.

8. **It offers a few upkeep gestures on the project you are in.** Depending on what it finds there: write down the project's services in a small file the other commands read, repair the code check that runs before the site goes online, and give the site the base of its content security policy (what tells a browser where a page may load its scripts and images from; that base blocks nothing a site already loads). If an agent of this project still runs all the time (an agent made before 3.5.0), it offers to let it sleep between its passes, and your database too: Claude puts the new one online beside the old one, and removes the old one only after a first pass that went through. Each one is said first, and done only on your yes.

9. **It asks you to type `/reload-plugins`** (or to open a new conversation), which is what actually loads the new version, guardrails included. On Claude Desktop, the Plugins screen keeps showing the number of the version you uploaded: that is normal, and the command tells you which version runs. To know it at any time, ask "which version is running?": the answer is read in the plugin Claude loaded. On a computer where the secret scan was never installed, nothing is written in your repositories, and none is ever trusted to run its git hooks on your behalf.

## Updates that install themselves

If you uploaded the zip, the plugin can keep itself up to date. You are asked once, at the end of `/start-hypervibe-code`.

- **Yes**: about once a day, at the start of a conversation, it looks for a new version and installs it in the background, without making you wait. It is installed only if its author signed it. The next conversation tells you in one sentence.
- **No**: one sentence tells you a version is out, and you run `/update-hypervibe-code` when you like.

To change your mind, say so: "install the updates by themselves", "just tell me", or "stop looking for updates". What needs your agreement (your shared clock, your projects) is never done without you: Claude offers it after the update.

## What it creates for you

- The plugin updated in place, at the same path
- The previous version kept as a backup next to it, until you decide to delete it (except on Claude Desktop, which deletes it on its own)
- The local plugin catalogue kept in step with the new version number
- Your shared clock running the same version as the plugin, if you have one
- The admin space of the projects you chose closed, on your live site once they are published again

## Prerequisites

- Node.js 18 or later on your computer
- An internet connection: without it, the command tells you it cannot reach the update server, and stops there
- No account and no key: the published version is read in the public repository, and the archive is downloaded without a token
- Hypervibe installed by uploading the zip, for the update itself: a plugin installed with a command is updated by Claude Code
- Your vault open if your shared clock has to be brought in step: the command asks you to open it when it is closed

## Good to know

- **The backup is not deleted automatically** (outside Claude Desktop). Reload, check that everything works, then ask to have it removed.
- **A failed update costs you nothing**: the previous version is restored on its own, and the command tells you what went wrong.
- **Nothing is sent to Hypervibe.** The check reads a public file, the download is anonymous. The only upload is your shared clock's code, to your own account at the clock's provider, and only when it was behind.
