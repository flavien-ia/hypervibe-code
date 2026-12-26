# {{PROJECT_NAME}}

{{DESCRIPTION}}

## Stack
- **Framework**: Next.js 15 (App Router) - T3 Stack
- **Langage**: TypeScript
- **Styling**: Tailwind CSS v4 + shadcn/ui (composants dans `src/components/ui/`)
- **Fonts**: Geist Sans (paquet `geist`, embarqué dans le projet, importé dans `src/app/layout.tsx`)
- **API**: tRPC v11
- **ORM**: Drizzle
- **Déploiement**: {{HOST_NAME}}

## Project structure
```
src/
├── app/             ← App Router (pages, layouts)
├── server/
│   ├── api/         ← tRPC routers (root.ts + routers/*.ts)
│   └── db/          ← Drizzle schema + connection
├── components/ui/   ← shadcn/ui + LinkButton
├── styles/          ← globals.css (Tailwind + CSS vars + Geist wiring)
└── trpc/            ← tRPC client setup
```

## Key Commands
- `pnpm dev` - dev server (port 3000). **Ne pas lancer `pnpm db:studio`** - outil de debug avancé, pas nécessaire en usage normal.
- `pnpm lint` - ESLint
- `pnpm tsc --noEmit` - type-check sans émettre

## Conventions
- **Design** : toujours lire `src/styles/globals.css` avant de créer un composant - les CSS variables de palette, fonts et espacements y sont définies. Ne jamais utiliser de couleurs Tailwind par défaut. Police par défaut : Geist Sans.
- **UI** : toujours utiliser les composants shadcn/ui de `~/components/ui/` avant de créer des composants custom. Installer de nouveaux composants avec `npx shadcn@latest add <name>` (toujours `npx`, jamais `pnpm dlx` - ce dernier échoue avec ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND).
- **Boutons-liens** : utiliser `<LinkButton href="..." variant="...">` depuis `~/components/ui/link-button`. JAMAIS `<Button asChild><Link>...</Link></Button>` - shadcn v4 n'expose pas `asChild` et ça casse le build.
- **Police Geist** : Geist (paquet `geist` : `import { GeistSans } from "geist/font/sans"`, puis `const geist = GeistSans`) est wirée dans `<html className={geist.variable}>` (`src/app/layout.tsx`) + rule `--font-sans` dans `globals.css`. Ne JAMAIS retirer ces éléments en modifiant `layout.tsx` ou `globals.css` - sans ça, l'app tombe sur Times New Roman. La police est embarquée dans le projet : aucune construction ne dépend de Google. Pour changer de police, préférer une police embarquée (`next/font/local`, ou le paquet npm de la police) à `next/font/google`, en préservant la structure (import → instance → variable sur html → rule CSS).
- **Images** : toujours utiliser le composant `<Image>` de `next/image` au lieu de `<img>`. Toujours inclure un attribut `alt` descriptif.
- **Feedback** : utiliser les composants `toast` / `sonner` de shadcn/ui pour les messages de succès, erreur, et information. Ne jamais utiliser `alert()` ou `window.confirm()`.
- **Formulaires** : toute route tRPC publique qui accepte des données utilisateur (formulaire de contact, inscription, etc.) doit utiliser `rateLimitedProcedure` au lieu de `publicProcedure`.
- **API** : toute communication client-serveur passe par tRPC (routeurs dans `src/server/api/routers/`, enregistrés dans `root.ts`). Ne jamais créer de route API Next.js (`src/app/api/`) sauf pour les webhooks de services externes (Stripe, OAuth callbacks).
- **Server vs client tRPC** : server components → `import { api } from "~/trpc/server"` puis `await api.router.procedure()`. Client components → `import { api } from "~/trpc/react"` puis hooks `api.router.procedure.useQuery()`.

## Deploy
{{DEPLOY}}

## Pousser des variables d'environnement
Pour tout ajout/modification d'env var (local `.env` + hébergement), invoquer la skill interne `_push-env-vars`. Elle gère le `.env` local ET l'hébergement (production / preview / development) en une seule opération, de façon idempotente, et évite le piège `echo` (qui ajoute un `\n` invisible).
Ne JAMAIS écrire une variable directement avec l'outil de l'hébergeur.
Vérifier en fin de chaîne avec la skill interne `_pull-env-vars` (mode JSON, sur les clés concernées) : un secret en place y vaut `null`, sa valeur n'est jamais affichée. Jamais de fichier de production écrit dans le dépôt.

## Variables d'environnement
- `DATABASE_URL` - placeholder pour l'instant. Remplacé par la vraie URL de la base quand `/add-db` est invoqué.
- `NEXT_PUBLIC_APP_URL` - URL publique du site (l'adresse que donne l'hébergeur en prod/preview, jamais une adresse composée d'après le nom ; http://localhost:3000 en dev).
