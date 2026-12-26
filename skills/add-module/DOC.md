# /add-module

Plugs in a **service Hypervibe Code does not know**: another email sender, another host, another storage. Claude writes the module that talks to this service, checks it, and turns it on only with your approval. This is **experimental**: the module is yours, and you are the first to try it.

## When to use it

- You already have an account with a service the plugin does not offer ("I want to send my emails with Mailjet")
- Your company requires a given provider
- An update of the plugin told you that one of your modules needs adapting

It works for emails, AI, file storage, the database, hosting, the code repository, scheduled tasks and DNS.

## How it works

1. **What you need**: you say which service you want, and what for. If the plugin can already do it, Claude tells you and there is nothing to write.

2. **The writing**: Claude reads the service's official documentation and writes the module. What the service does not let anyone automate is written as a step to do by hand, with instructions.

3. **The check**: the module is checked apart, in a space where it cannot change anything on your computer.

4. **Your approval**: Claude shows you which addresses the module talks to, which keys of your vault it reads and what stays by hand. Nothing runs before your yes.

5. **The real trial**: you type the service's key in a masked window, then Claude tries the module, first by reading, then on a small example.

6. **The choice**: you use it for one project, or for all your new projects.

## What it creates for you

- A module of your own, kept on your computer **outside the plugin**: an update never erases it
- Its sheet: the account to open, the key to create, the cost with its date
- The service's key in your vault

## Prerequisites

- An account with the service
- Your vault in place (`/start-hypervibe-code` takes care of it)

## Tips

{{callout:warning|A module is a program}}
Once approved, a module runs with your rights, like any software you install. Do not approve a module found online or received from someone without going through it with Claude. A project you download can never turn one on.
{{/callout}}

{{callout:info|Your approval is for one exact version}}
If a file of the module changes, it stops being used until you approve it again. And if an update of the plugin asks more of your modules, you are told: no other service silently takes its place.
{{/callout}}

{{callout:tip|Going back}}
Ask Claude to go back to the former service, or to remove your module. It is set aside, never destroyed, and nothing is deleted at the service itself.
{{/callout}}

{{callout:info|What stays closed}}
The vault and your domain name's registrar take no personal module. The vault opens all your keys: no outside code goes in.
{{/callout}}
