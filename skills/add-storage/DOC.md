# /add-storage

Adds **file storage** (images, PDFs, videos, documents) to your app, in a space kept **in the European Union** by default. The default provider is Cloudflare R2; another stack may use another one.

## When to use it

- Your users must be able to **send** files (profile photo, product photos, documents, exports)
- You want to keep images and show them publicly (for example a site that sells products with galleries)
- You want to offer **private downloads** (reports, invoices, contracts)

## How it works

1. **Check**: if storage is already in place on the project, Hypervibe Code offers a menu to change the storage space, make the keys again, serve the files from your own domain, or move the files into the European Union if they are not there.

2. **Your account**: Hypervibe checks that your storage account is connected to your computer, and that its key has the rights it needs. If not, it sends you to `/start-hypervibe-code`. If the service was never turned on for this account, it guides you to turn it on.

3. **What you are going to store**: Hypervibe asks **what your users will send** (profile photos, product photos, documents, exports, something else). From your answer it picks a **public** space (a direct address for each file) or a **private** one (temporary addresses, given only to whoever has the right).

4. **The cost said first**: Hypervibe tells you what the storage costs at your provider before creating anything: its free plan when it has one, otherwise an order of magnitude, with the day the price was read.

5. **Creating the storage space**: a space `<project>-assets` (a "bucket") is created **in the European Union** (the files never leave it), and noted in the project with that location. If it is private, it is set to accept uploads from your site. If it is public, its address is given to you, with the advice to go through your own domain before opening the site to the public when that address is a trial one.

6. **The code**: Hypervibe installs what your project needs and creates the file `src/server/storage.ts`, with ready-made functions to send, delete and find a file.

7. **The project's settings**: the storage's address and the space's name are written in your project's local file and at your host (Vercel, by default).

8. **The site's two keys**: the site has keys of its own, limited to this one space. Where your provider allows it, Hypervibe makes them itself, with nothing for you to click, checks that they open this space and no other, then files them in the project. If they have an end date, it emails you a month before. Elsewhere you make them yourself, guided step by step, then you **type the two values into a masked window**. Either way, they go straight into the project and to the host, never through the conversation.

9. **Check**: Hypervibe makes sure the space really answers with these keys before saying everything works.

10. **The interface (if you want it)**: Hypervibe offers to build the screen that fits your case (upload field, preview, gallery, personal list of files), with the check of who may see what.

## What it creates for you

- A **storage space** in your name (`<project>-assets`), in the European Union
- The storage's settings (its address, its name, the site's two keys) in the project's local file and at your host
- `src/server/storage.ts`, with the ready-made functions
- If you want it: the interface (upload, gallery, list of files)

## Prerequisites

- The project must be a Next.js project (typically created by `/bootstrap`)
- Your storage account connected to your computer (`/start-hypervibe-code` takes care of it)

## Tips

{{callout:tip|What it costs}}
With the default provider (Cloudflare R2), the free plan covers 10 GB of files a month, and downloading the files is not charged; a payment card is asked when the service is turned on, not charged while you stay within the free allowance. With the European stack's storage, there is no free plan: you pay for what you use, a few cents a month for the files of an ordinary site. Either way, Hypervibe gives you the figure and its date before creating the space.
{{/callout}}

{{callout:info|Public or private}}
**Public**: anyone with the address can download the file (profile photos, product photos, editorial content, nothing confidential). **Private**: each download goes through a temporary address your site gives only to whoever has the right (invoices, contracts, personal reports). If you hesitate, Hypervibe picks "private", which is safer.
{{/callout}}

{{callout:warning|Who may see what}}
In private mode, your site must check that the person asking for a file has the right to it before giving its address. If Hypervibe builds the interface for you, those checks are in it. If you write your own code, do not remove them.
{{/callout}}
