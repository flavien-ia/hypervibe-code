# Hypervibe Code

> 🇬🇧 [Read in English](README.md)

Hypervibe Code est un plugin Claude Code qui crée des projets web complets (stack T3) avec des addons modulaires. Conçu pour les non-techs qui veulent créer et déployer des apps web en décrivant ce qu'ils veulent en français.

Découvrez tout l’univers Hypervibe sur [hypervibe.fr](https://hypervibe.fr).

> 📘 **Première fois ? Suivez le [guide d'installation pas à pas](https://hypervibe.fr/plugin/installation).** Il couvre les prérequis, les comptes à créer et votre premier projet, de bout en bout.

## Installation

Il vous faut d'abord [Claude Code](https://claude.com/claude-code). Il est inclus dès l'abonnement **Claude Pro** (ou supérieur ; la version gratuite ne suffit pas), et est livré avec l'application Claude pour Mac et Windows, ou en ligne de commande. Pas encore de compte ? [Créez-le et prenez votre abonnement ici](https://claude.ai/referral/BtZlSHizAA). Ensuite, dans Claude Code, lancez :

```
/plugin marketplace add flavien-ia/hypervibe-code
/plugin install hypervibe-code@hypervibe-harness
```

**Vous venez d’une version 3.4 ou antérieure ?** Le plugin s’appelait `hypervibe` jusqu’à la 3.4, et une mise à jour ne peut pas renommer un plugin installé : la 4.0.0 s’installe à la main, une fois. Retirez l’ancien plugin, installez celui-ci, puis lancez `/start-hypervibe-code`. Vos projets, votre coffre et vos tâches planifiées ne sont pas dans le plugin : rien n’est perdu.

Vous mettez à jour depuis une version antérieure à la 2.5 ? Après avoir mis à jour le plugin, relancez simplement `/start-hypervibe-code` dans Claude Code : il détecte vos anciens mécanismes de tâches de fond et les regroupe pour vous dans le nouveau mécanisme unifié, en toute sécurité et avec votre accord à chaque étape (sans effet si vous n’avez rien à migrer). Plus de contexte dans [MIGRATION.md](MIGRATION.md).

Puis tapez `/start-hypervibe-code` : il installe tout le reste pour vous (Node.js, pnpm, Git, et les outils de chaque service) et vérifie que vos connexions fonctionnent.

**Pour mettre à jour** : `/update-hypervibe-code`. Si vous avez ajouté le plugin en téléversant son archive dans l’app Claude, les nouvelles versions peuvent aussi s’installer toutes seules : `/start-hypervibe-code` vous pose la question à la fin. Seule une version signée par l’auteur est installée, et vous êtes prévenu à chaque fois.

Vous préférez une version guidée, étape par étape ? Suivez le guide complet sur **[hypervibe.fr/plugin/installation](https://hypervibe.fr/plugin/installation)**.

### Windows : un antivirus qui supprime des fichiers du plugin

Certains antivirus jugent les programmes à leur comportement, et peuvent prendre un script du plugin qui lit le `.env` d’un projet pour un voleur de mots de passe : ils le suppriment du dossier du plugin, parfois après une alerte restée sans réponse (vu avec la Surveillance du système de Kaspersky). Le plugin s’arrête alors en disant que son installation est abîmée, plutôt que de continuer avec une étape en moins. Le remède : dans l’antivirus, ajouter une exclusion pour le dossier où Claude range ses plugins, et pour Node.js dans sa surveillance du comportement, puis réinstaller le plugin (son archive ajoutée à nouveau dans Claude). `/start-hypervibe-code` et la mise à jour vérifient que tous les fichiers sont là.

## Codex, OpenCode et Antigravity

Hypervibe est écrit pour Claude Code, mais le même plugin tourne aussi sur **OpenAI Codex**, sur **OpenCode** et sur **Google Antigravity** : les mêmes skills, le même garde-fou, le même serveur MCP. hypervibe.fr sert une version convertie pour chaque hôte et explique comment l'installer sans écrire une ligne de code :

- [Hypervibe pour Codex](https://hypervibe.fr/plugin/codex)
- [Hypervibe pour OpenCode](https://hypervibe.fr/plugin/opencode)
- [Hypervibe pour Antigravity](https://hypervibe.fr/plugin/antigravity)

Les développeurs peuvent aussi convertir ce dépôt eux-mêmes avec les convertisseurs open source derrière ces téléchargements, [claude-plugin-to-codex](https://www.npmjs.com/package/claude-plugin-to-codex), [claude-plugin-to-opencode](https://www.npmjs.com/package/claude-plugin-to-opencode) et [claude-plugin-to-antigravity](https://www.npmjs.com/package/claude-plugin-to-antigravity) (un seul moteur, [claude-plugin-port](https://github.com/flavien-ia/claude-plugin-port)) :

```bash
git clone https://github.com/flavien-ia/hypervibe-code.git
npx claude-plugin-to-codex --source ./hypervibe-code            # Codex
npx claude-plugin-to-opencode --source ./hypervibe-code         # OpenCode
npx claude-plugin-to-antigravity --source ./hypervibe-code      # Antigravity
```

Ce qui change par rapport à Claude Code : le fichier de règles est `AGENTS.md` (sur Codex et OpenCode, votre `CLAUDE.md` existant sur une machine qui fait aussi tourner Claude Code ; Antigravity ne lit que `AGENTS.md`), une question vous est posée en texte sur Codex et par l'outil `question` sur OpenCode, une commande qui demande votre accord est refusée sur Codex tant que vous n'avez pas répondu dans la conversation (il n'ouvre pas de fenêtre de confirmation), les routines tournent dans le planificateur des applications de bureau de Codex et d'Antigravity, et quelques skills décrivent encore des menus propres à Claude Code. Tout le reste, coffre-fort compris, ce sont les mêmes scripts.

## Par où commencer

| Première fois ? | Déjà à l'aise ? |
|---|---|
| `/start-hypervibe-code` - vérifie votre config et présente le plugin | `/bootstrap` - lancez-vous directement |
| `/prof` - explique comment tout fonctionne | |

## Comment ça marche

Décrivez simplement ce que vous voulez construire. Claude analyse votre description et déduit les addons nécessaires (base de données, auth, paiements, etc.), puis vous présente le plan pour validation avant de construire.

```
/bootstrap Mon site vitrine de photographe
/bootstrap Mon app de gestion de leads avec comptes utilisateurs
/bootstrap Mon SaaS de facturation en ligne avec paiements Stripe
```

### Trois façons de définir votre projet

Quand vous lancez `/bootstrap`, vous choisissez comment décrire votre app :

- **A - Construire un cahier des charges ensemble** (`/spec`) : Claude vous guide étape par étape à travers 5 blocs (projet, pages, design, fonctionnalités, contraintes) et produit un `cahier-des-charges.md`
- **B - Fournir un cahier des charges existant** : donnez à Claude un fichier `.md`, il le lit et en déduit l'infrastructure
- **C - Description courte uniquement** : Claude pose les questions d'infrastructure en une fois et construit une app simple

## Toutes les skills

### Skills de workflow

| Skill | Ce que ça fait |
|---|---|
| `/bootstrap` | Créer un nouveau projet de zéro |
| `/start-hypervibe-code` | Premier lancement : vérifie les prérequis, présente toutes les commandes |
| `/prof` | Explique comment tout fonctionne simplement (mode pédagogique) |
| `/seo` | Audit SEO et corrections (métadonnées, sitemap, image de partage, structure, URLs/slugs, accessibilité, lisibilité, couverture du sujet, fraîcheur du contenu, commerce local), plus ce que seul le site en ligne montre (un noindex involontaire, une adresse en double, des redirections temporaires, des liens cassés, les erreurs du sitemap). Un score calculé sur une grille fixe, gardé dans le projet pour comparer les passages |
| `/seo-perf` | Mesure la vitesse réelle du site avec PageSpeed Insights : des notes, les Core Web Vitals, et des corrections triées par impact mesuré |
| `/geo` | Audit et optimisation pour les moteurs IA (ChatGPT, Claude, Perplexity, Gemini, Copilot) : d'abord, les robots d'IA peuvent-ils lire les pages (texte sans JavaScript, pare-feu qui les refoule, règles robots.txt construites depuis une liste datée et sourcée des robots d'IA), puis citabilité, E-E-A-T, format Q&A. llms.txt et balisage FAQ proposés pour ce qu'ils sont : des paris. Complémentaire à `/seo`. |
| `/gsc` | Connecte le site à Google Search Console, vérifie le DNS automatiquement, soumet le sitemap, puis audite ce que Google voit vraiment - couverture d'indexation, top requêtes, opportunités (positions 11-20), CTR à améliorer, pages zombies, lues aussi par `/seo` ; propose de brancher Bing Webmaster Tools en important la propriété. Complémentaire à `/seo` (données Google externes). |
| `/security` | Audit de sécurité (secrets, auth, headers, dépendances, RGPD) |
| `/accessibility` | Audit d'accessibilité : lit le code (images, boutons, champs, clavier, focus, zoom), mesure les pages en ligne, explique chaque problème simplement, puis applique les corrections que vous approuvez |
| `/eco-audit` | Audit d'écoconception du site en ligne : mesure des pages représentatives, calcule le score EcoIndex (de A à G) et l'impact par visite (gCO2e, eau), repère le gaspillage (images, JavaScript inutilisé, cache, scripts tiers), puis propose des corrections validées une à une et mesure à nouveau après le déploiement |
| `/rgpd-audit` | Audit de conformité RGPD - détecte les services tiers utilisés, met à jour le registre des sous-traitants, génère ou rafraîchit la page de politique de confidentialité |
| `/clean` | Trouve les fichiers inutilisés, le code mort, les env vars et tables DB orphelines - revue + suppression sur une branche |
| `/optimize` | Trouve ce qui coûte cher côté serveur (requêtes trop larges, écrans qui interrogent la base en boucle, cache absent, fichiers servis depuis la base), chiffré et classé par coût réel, corrigé seulement si vous validez |
| `/rotate-secret` | Renouvelle une clé secrète (Stripe, Brevo, Google…) partout où elle vit - local + Vercel |
| `/quotas` | Affiche votre consommation actuelle face aux plafonds gratuits de chaque service (Neon, Cloudflare, Brevo, Resend, Vercel) avec verdicts par jauge |
| `/save-project` | Sauvegarde complète d'un projet en zip horodaté, avant `/delete-project`, avant un gros refactor, ou pour une archive |
| `/delete-project` | Supprime définitivement un projet et toute son infrastructure cloud, après un inventaire et une double confirmation (irréversible) |
| `/update-hypervibe-code` | Met le plugin lui-même à jour vers la dernière version publiée (regarde comment il a été installé ; garde une sauvegarde, sauf sous Claude Desktop, qui l'efface de lui-même) |

### Skills addon

Chaque addon peut être activé pendant `/bootstrap` ou utilisé seul sur un projet existant.

| Skill | Ce que ça ajoute |
|---|---|
| `/add-db` | Neon PostgreSQL + Drizzle ORM (DB provisionnée à Frankfurt, `aws-eu-central-1`) |
| `/add-auth` | NextAuth v5 - interface admin uniquement OU comptes utilisateurs (email+mot de passe avec inscription, page compte, suppression, et mot de passe oublié si email configuré). Google/GitHub OAuth proposés en add-ons optionnels en mode utilisateurs. |
| `/add-google-auth` | Active la connexion via Google OAuth (se greffe sur `/add-auth`) |
| `/add-github-auth` | Active la connexion via GitHub OAuth (se greffe sur `/add-auth`) |
| `/add-2fa` | Double authentification au login : un code à 6 chiffres depuis une appli d'authentification, en plus du mot de passe |
| `/add-role` | Un système de rôles utilisateurs, pour réserver des pages ou des fonctions à certains comptes |
| `/add-email` | Les emails transactionnels, par l'expéditeur du projet (Brevo, Resend ou Scaleway Transactional Email, par exemple), chaque projet avec sa propre clé |
| `/add-stripe` | Stripe Checkout pour les paiements |
| `/add-i18n` | Internationalisation avec next-intl |
| `/add-storage` | Stockage de fichiers avec Cloudflare R2 |
| `/add-analytics` | Google Analytics (GA4) avec bannière cookies RGPD |
| `/add-map` | Carte interactive vectorielle (MapLibre + OpenFreeMap, gratuit sans clé API, EU). Single pin, multi-pin, itinéraire ou map-first |
| `/add-dark-mode` | Mode sombre (clair / sombre / système) avec sélecteur prêt à l'emploi |
| `/add-pwa` | Application installable (PWA) sur mobile et ordinateur : manifeste, service worker avec un petit cache hors ligne, icônes tirées du favicon, invitation à installer |
| `/add-push-notification` | Notifications push (Web Push), avec un bouton « Activer les notifications » et un outil d'envoi côté serveur (demande `/add-pwa`, `/add-db` et les comptes utilisateurs) |
| `/add-notification-center` | Centre de notifications dans l'application : une cloche avec le nombre de notifications non lues, la liste, l'état lu ou non lu (demande `/add-db` et les comptes utilisateurs) |
| `/add-test` | Tests automatisés (vitest) + cahier de recette lisible par tous, avec un hook avant publication et une CI qui refusent de publier une fonctionnalité sans sa vérification |
| `/add-module` | Brancher un service que le plugin ne connaît pas (un autre expéditeur d'emails, un autre hébergeur, un autre stockage...) : Claude écrit le module hors du plugin, une mise à jour n'y touche jamais, et rien ne tourne sans votre accord. Expérimental |
| `/add-domain` | Connecter un nom de domaine personnalisé (guidé) |
| `/new-email-address` | Crée une adresse de réception (`contact@monsite.fr`) redirigée vers votre boîte mail (le routage de l'hébergeur de zone, Cloudflare Email Routing par défaut) |
| `/add-cron` | Tâche planifiée - sur votre horloge partagée (précise), ou sur le planificateur du dépôt du projet quand aucune horloge partagée n'est en place |
| `/add-automation` | Tout ce qui doit se faire tout seul : une tâche planifiée de l'app, ou une mission récurrente pour vous. Vous décrivez, elle choisit la bonne forme. |
| `/add-routine` | Une mission récurrente pour votre propre Claude (un brief le matin, une analyse le vendredi), sans code ni infrastructure |
| `/add-ai` | Ajouter de l'IA dans l'app (assistant conversationnel, analyse et classification, generation de contenu) via OpenRouter. Le cout est estime et valide AVANT tout code, la cle est plafonnee cote fournisseur, et chaque appel est journalise avec son cout reel. |
| `/add-collab` | Ajouter des collaborateurs chez la forge, qui peuvent déployer (par les automatismes du dépôt, avec une clé limitée au site, sans place chez l'hébergeur) |
| `/add-backup-db` | Sauvegardes automatiques de la DB Neon (Cloudflare Worker partagé, snapshots rolling + aging) |

Pour utiliser un addon seul, demandez simplement à Claude Code :
> "Ajoute l'authentification à mon projet" → utilise add-auth
> "Configure Stripe pour les paiements" → utilise add-stripe
> "Je veux connecter mon nom de domaine" → utilise add-domain

### Helpers internes

Le plugin embarque aussi des skills internes préfixées `_`, invoquées automatiquement par les skills publiques ci-dessus (jamais par l'utilisateur directement). Elles gèrent les préoccupations partagées : push des env vars (`_push-env-vars`), détection de dépendances (`_check-deps`), génération de secrets, hash de mots de passe, sous-branches de setup auth, installation automatique des CLIs, etc. Tu n'as jamais besoin de les invoquer toi-même.

## Stack technique

Les projets créés avec ce plugin utilisent :

- **Next.js** (App Router) avec TypeScript
- **tRPC** pour les routes API typées
- **Drizzle ORM** pour l'accès à la base de données
- **Tailwind CSS** pour le style
- **shadcn/ui** pour les composants UI
- **Inter** comme police par défaut (via next/font)
- **GitHub** (par défaut) pour le contrôle de version
- **Vercel** (par défaut) pour l'hébergement et le déploiement (fonctions configurées en région `fra1` - Frankfurt)
- **Neon** (par défaut) pour la base de données PostgreSQL (provisionnée à Frankfurt, `aws-eu-central-1` - quand l'addon DB est activé)
- **Brevo ou Resend** (par défaut) pour les emails transactionnels (quand l'addon email est activé) ; sur la pile européenne, Brevo, et Scaleway Transactional Email proposé d'abord pour un projet qui a son propre nom de domaine
- **Stripe** pour les paiements (quand l'addon stripe est activé)
- **Cloudflare R2** (par défaut) pour le stockage de fichiers (quand l'addon storage est activé)
- **Google Analytics** pour le suivi du trafic (quand l'addon analytics est activé)
- **next-intl** pour l'internationalisation (quand l'addon i18n est activé)
- **Bitwarden** (par défaut) comme **coffre-fort de clés** - vos clés d'accès transverses (Cloudflare, Neon, email…) sont rangées **chiffrées** dans un coffre-fort, jamais en clair sur le disque ni en variable d'environnement. `/start-hypervibe-code` le met en place (compte gratuit, région EU) ; vous tapez un mot de passe maître quand le coffre est fermé, il reste ouvert douze heures puis se referme vraiment, et entre-temps Claude récupère les clés tout seul quand il en a besoin.

## Ce que le bootstrap configure automatiquement

Chaque projet reçoit, quel que soit le mode :

- Scaffold T3 (Next.js + TypeScript + Tailwind + tRPC)
- Bibliothèque de composants shadcn/ui
- SEO de base (métadonnées, robots.txt, sitemap.ts, placeholder OG, HTML sémantique)
- Un dépôt privé chez la forge (GitHub par défaut)
- Déploiement chez l'hébergeur (Vercel par défaut) **avec fonctions en région `fra1` (Frankfurt)** - meilleure latence pour les visiteurs européens, données qui restent en UE
- Page 404 personnalisée
- Mentions légales + **page de politique de confidentialité data-driven** : alimentée par un registre central des sous-traitants (`src/lib/subprocessors.json`) qui se met à jour automatiquement à chaque ajout de service via les skills `/add-*`
- CLAUDE.md avec toutes les conventions du projet

## Garde-fous

Une règle écrite est une influence. Un hook est un mécanisme. L'écart a été mesuré sur les transcripts d'un utilisateur : une semaine après avoir transformé un comportement coûteux en règle du CLAUDE.md, le même motif représentait encore 17 des 40 appels en échec. Passé en hook `PreToolUse`, il a cessé immédiatement, parce que l'appel ne peut plus être produit et que le modèle reçoit à la place la bonne alternative.

Les opérations irréversibles sont donc gardées, pas seulement déconseillées :

| Commande | Ce qui se passe | Pourquoi |
|---|---|---|
| `git add -A`, `git add .`, `git add :/`, `git add ':(top)'`, `git add '*'`, `git add -u`, `git commit -a`, `git commit --all` | **refus** | Un balayage a déjà emporté dans un commit le travail non commité d'une autre session. Indexer nommément : `git add <fichier>`. |
| `git push` | **confirmation** | Pousser publie. Le consentement vit dans la conversation, donc un humain confirme. La question nomme les commits qui partent quand le push envoie sa branche vers sa branche amont (`git log @{u}..HEAD`) ou une branche vers son distant (`git push origin main` : `origin/main..main`) : les commits d'une autre session ne partent plus sans être vus. Pour un push forcé (`--force`, `-f`, `--force-with-lease`, un refspec en `+`), elle nomme aussi les commits que la branche du distant perd (`main..origin/main`), tels que la copie a vu le distant la dernière fois. |
| `gh pr merge`, `gh run rerun` | **confirmation** | Une fusion vers la branche principale publie (la branche principale, c'est la production), et relancer un déploiement aussi. Lu comme gh le lit : avec l'option du dépôt avant le verbe (`gh pr -R propriétaire/dépôt merge`) ou par `gh api`, la même question. |
| `gh repo delete`, `gh secret delete`, `gh variable delete`, `gh api` en `DELETE`, `gh release delete`, `gh repo rename`, un dépôt créé ou rendu public, ou transféré | **confirmation** | Supprime, expose ou déplace quelque chose sur la forge : un dépôt, une publication (release), un secret, un accès, une branche, par la commande comme par `gh api`. Un dépôt créé par `gh api` sans dire qu'il est privé compte comme public, puisque GitHub le crée public. Les lectures, `gh pr create` et `gh secret set` passent. |
| `glab mr merge`, `glab ci retry`, `glab repo delete`, `glab repo transfer`, `glab variable delete`, `glab api` en `DELETE`, un projet rendu public ou interne | **confirmation** | Les mêmes questions sur la ligne de commande de GitLab, lues comme glab les lit : ses autres noms (`glab mr accept`, `glab pipeline retry`, `glab project delete`), l'option du dépôt avant le verbe, et les mêmes gestes par `glab api`. Un fichier sécurisé retiré, un jeton révoqué et une clé de déploiement supprimée demandent aussi ; lancer un pipeline passe, comme `gh workflow run`. |
| `forge.mjs` `merge`, `rerun`, `push`, `remove`, `remove-member`, `member-role`, `delete-branch`, `delete-secret`, `archive`, `delete-repository`, `transfer`, `set-git-sign-in` | **confirmation** | Les mêmes gestes par la façade de la forge : publier ou envoyer du code (une fusion vers la branche principale, une relance, un envoi), retirer un accès ou un membre, changer un rôle, supprimer une branche (son travail gardé sous une étiquette d'abord), retirer un secret, archiver le dépôt (ce qui y tourne seul sur un horaire mis en pause et ses secrets retirés d'abord), supprimer le dépôt archivé d'une organisation au second temps de la suppression de son projet, le donner à un autre compte, régler l'accès de git à une forge qui n'a pas de ligne de commande (une aide liée à son adresse, écrite dans la configuration git de la personne). Les lectures, une invitation, une branche créée et un secret posé passent. Un verbe que la ligne de commande ne montre pas demande aussi. |
| `vercel --prod`, `--target production`, `promote`, `rollback` | **confirmation** | Les déploiements passent normalement par `git push`. `vercel build --prod` ne déploie rien et n'est pas demandé. |
| `wrangler deploy`, `wrangler secret put` (pas `--dry-run`) | **confirmation** | Le worker partagé tourne avec les clés du compte ; un déploiement publie du code qui les détient. |
| `vercel rm`, `vercel env rm`, `vercel project rm`, `wrangler delete`, `wrangler r2 bucket delete`, `wrangler r2 object delete`, `scw ... delete`, `aws s3 rb`, `aws s3 rm`, `aws s3api delete-...`, `stripe ... delete` | **confirmation** | Retirer un site, une de ses variables ou un de ses domaines, un worker, un seau et ses fichiers, une base, une clé ou un webhook de paiement par la ligne de commande d'un fournisseur. Les lectures, les créations, `--help` et un essai à blanc passent. Les scripts du plugin ne tapent jamais ces commandes : ils appellent les fournisseurs eux-mêmes, derrière leur propre confirmation. |
| Le même programme écrit autrement : `git.exe push`, `"C:/Program Files/Git/cmd/git.exe" push`, `wrangler.cmd deploy`, `winpty git push`, `npm exec -- vercel --prod`, `npm x`, `bun x`, `pnpm vercel --prod`, `bun run db:push` | la décision de sa forme nue | Un suffixe (`.exe`, `.cmd`, `.bat`), un chemin entre guillemets qui contient un espace, un lanceur ou un gestionnaire de paquets devant ne changent rien à ce qui s'exécute. L'outil Bash est Git Bash sous Windows, où les programmes se nomment souvent ainsi. |
| `pnpm db:push`, `pnpm --filter web db:push`, `drizzle-kit push` | **confirmation** | Sur cette stack, la base que vous atteignez EST la production. |
| `node execute-deletions.mjs` | **confirmation** | Suppressions cloud irréversibles. Lire le fichier n'en est pas une. |
| `host.mjs deploy` en production, `suspend`, `destroy`, `delete-preview`, `vars remove`, `domain detach`, `disconnect`, `always-on --on` | **confirmation** | Le site publié directement, mis hors ligne ou détruit, un aperçu, une variable ou une adresse retirés, son lien au dépôt retiré, une instance gardée allumée avec son coût mensuel. Un déploiement d'aperçu et les lectures passent. Un verbe que la ligne de commande ne montre pas demande aussi. |
| `db.mjs destroy`, `archive`, `delete-copy`, `remove-access`, `remove-backup-access`, `renew-password`, `restore-backup --copy`, `restore-export --from` (sans `--dry-run`) | **confirmation** | Une base ou une de ses copies détruite avec ses données, une base mise hors service, un accès en service coupé (celui de ses sauvegardes aussi), un mot de passe renouvelé (coupure brève), ou une sauvegarde ou un export remis (dans une base NEUVE, ou avec `--into-project` PAR-DESSUS celle du projet : une copie gardée d'abord). Lire et créer passent. Un verbe que la ligne de commande ne montre pas demande aussi. |
| `storage.mjs destroy`, `remove-access`, `revoke` | **confirmation** | Un bucket vidé puis supprimé, sans retour possible ; les clés d'un projet sur son bucket retirées, ou un principal sorti de la politique d'un bucket : ce qui lit ou écrit ses fichiers avec elles s'arrête. Lire et créer passent. Un verbe que la ligne de commande ne montre pas demande aussi. |
| `ai/ai-setup.mjs revoquer` | **confirmation** | Une clé d'IA révoquée : le site qui appelle un modèle avec elle s'arrête jusqu'à en avoir une nouvelle. |
| `ai/ai.mjs revoke`, `remove` | **confirmation** | Une clé d'IA révoquée, ou toutes celles d'un projet (quel que soit le fournisseur qui les a faites) : le site qui appelle un modèle avec elles s'arrête jusqu'à en avoir une nouvelle. |
| `run-sql.mjs` avec `DROP` / `TRUNCATE` | **refus** sans `--destructif` | Entre deux sauvegardes, rien ne ramène une table supprimée. Le hook lit la même garde que le script, dans le même fichier : un mot-clé cité dans une chaîne (`INSERT INTO log VALUES ('DROP TABLE')`) ne refuse rien. |
| `run-sql.mjs` avec `DELETE`/`UPDATE` sans `WHERE` | **confirmation** | Réécrit toutes les lignes. |
| `curl -X DELETE` vers une API de gestion que le plugin pilote (Neon, Vercel, Cloudflare, GitHub, GitLab, Render, Upstash, Stripe, Brevo, Resend, Bitwarden, Google, Scaleway, Supabase), vers le stockage d'objets (`s3.<région>.scw.cloud` de Scaleway, `<compte>.r2.cloudflarestorage.com` de Cloudflare R2), vers l'API d'une forge à soi (`/api/v1/repos`, `orgs`... de Forgejo, `/api/v4/projects`... de GitLab, et l'hôte de la forge du projet quand le manifeste de la machine le nomme), et `PUT` / `PATCH` là où ils écrasent (Neon, Vercel, Cloudflare, Scaleway, Supabase), et le `POST` qui révoque un domaine d'envoi chez Scaleway Transactional Email | **confirmation** | Un projet, une branche de base avec ses données, un enregistrement DNS : les scripts du plugin vérifient les réponses du fournisseur, un curl nu non. Lire et créer passent. Lu comme curl le lit : options groupées (`-sX DELETE`), la configuration qu'il prend sur son entrée standard, par laquelle les skills lui passent une clé, et une adresse rangée dans une variable que la ligne pose. |
| Un changement chez le registraire d'un domaine (LWS, Hostinger, Gandi, OVHcloud, Porkbun, Namecheap, IONOS, Infomaniak) : ses serveurs de noms, ou les enregistrements qu'il garde | **confirmation** | Tout le domaine se déplace avec, son site et son courrier. Les lectures passent, telles que chaque registraire les dit : Porkbun lit par un POST, Namecheap change par un GET. Chez LWS, lire le code de transfert d'un domaine (`/authcode`) demande aussi : ce simple GET l'envoie par courrier au titulaire. |
| `registrar.mjs` `set-name-servers`, `put-record`, `delete-record` : tout verbe de la façade du registraire sauf ses lectures (`providers`, `detect`, `check`, `name-servers`, `records`, `procedure`) | **confirmation** | Le même changement par la façade du plugin : les serveurs de noms d'un domaine, ou un enregistrement que son registraire garde. Un verbe que la ligne ne montre pas demande aussi. |
| `dns.mjs` `delete-record`, `delete-zone`, `remove-route`, `forwarding catch-all --off`, `put --replace` | **confirmation** | Ce qui répond à un nom dans la zone d'un domaine, retiré (un enregistrement, une règle de routage, l'adresse qui prend le courrier des autres, la zone elle-même) : son site ou son courrier peuvent cesser de répondre. Lire, ajouter, et reprendre les enregistrements d'un domaine dans sa zone avant une bascule restent libres. Un verbe que la ligne ne montre pas demande aussi. |
| `email.mjs` `revoke-project-key`, `rotate-project-key`, `renew-project-secret`, `relax` | **confirmation** | La clé d'envoi d'un projet, révoquée, remplacée, ou renouvelée sur place pour une clé qui a fuité (son ancienne valeur refusée tout de suite) (le remplacement révoque l'ancienne une fois la nouvelle rangée) : le projet, ou un processus qui garde l'ancienne, cesse d'envoyer. Et l'assouplissement de la règle « une clé limitée par projet » pour un fournisseur qui ne sait pas limiter une clé : chaque projet y tient alors une clé qui ouvre tout le compte. Lire, ajouter un domaine d'envoi, publier ses enregistrements, faire et ranger la clé d'un projet restent libres. Un verbe que la ligne ne montre pas demande aussi. |
| `own-modules.mjs` `approve`, `remove` | **confirmation** | Un module à vous (un service que le plugin ne connaît pas, ajouté avec `/add-module`) : `approve` laisse son code s'exécuter sur votre ordinateur à partir de là, tel qu'il est et pas autrement ; `remove` le met hors d'usage. Un `curl -X DELETE` vers une adresse qu'il déclare demande aussi. Lister, préparer et contrôler passent. |
| Un appel brut aux applications de Brevo (`api.brevo.com/v3/app-store/apps`, quelle que soit la méthode : liste, lecture, création, suppression, renouvellement d'un secret), par `curl`, `wget` ou un script passé à un interpréteur sur sa ligne de commande | **confirmation** | Une lecture y rend en clair le secret d'envoi de chaque projet, dans la conversation ; les autres appels font, suppriment ou renouvellent l'application d'envoi d'un projet. La façade de l'envoi fait ces appels elle-même sans montrer de secret (`email.mjs project-keys`, `project-key`, `revoke-project-key`, `renew-project-secret`), et sa liste des applications retire chaque secret. |
| `git reset --hard`, `git checkout .`, `git clean -f` | **confirmation** | Jette du travail non commité, peut-être celui d'un autre. |
| `git config hypervibe.hooks true`, `ensure-hooks-chain.mjs --trust` | **confirmation** | Faire confiance aux hooks versionnés d'un dépôt, c'est exécuter du code arrivé avec un clone. Une personne décide, dépôt par dépôt. Retirer l'accord (`false`, ou `--unset`) reste libre. |
| Un secret lu au coffre dont la valeur reste à l'écran : `vault.mjs get <ITEM> <champ>` tapé comme la commande entière, quand rien ne capture, ne redirige ni ne passe à un tube ce qu'il imprime | **refus** | Ce qu'une commande imprime revient dans la conversation, et un secret ne doit jamais s'y trouver. Lu dans une variable du shell (`VAL=$(...)`), comme le font les skills, il passe ; un champ qui est un nom, un identifiant ou une date (`org_name`, `client_id`, `rotated_at`) passe aussi. |
| `git config user.email <autre chose qu'une adresse>` | **refus** | Chaque commit la porte, et un push la publie : un mot de passe saisi là par erreur partirait chez la forge. Le refus ne répète jamais la valeur. |
| `clock/clock.mjs` `setup`, `update`, `register`, `retarget`, `migrate`, `retire` (sans `--dry-run`), `unregister`, `remove`, `pause`, `resume`, `put-secret`, `remove-secret`, `refresh-secrets`, `renew-keys` ; `clock/schedule-route.mjs` (sans `--dry-run`) | **confirmation** | Chacun déploie l'horloge ou écrit l'un de ses secrets : du code qui tourne avec les clés du compte, comme `wrangler deploy`. Un drapeau qu'un verbe ne lit pas n'épargne jamais la question, et un verbe que la ligne de commande ne montre pas demande aussi. |
| `clock/clock.mjs` `watch-setup` (sans `--dry-run`), `watch-notify` | **confirmation** | Pose un veilleur sur l'horloge, ou change qui en est prévenu : un dépôt privé chez la forge, une clé qui ne peut que lire l'horloge, un automatisme qui tourne avec elle. Lire où en est le veilleur (`watch-status`) et le lancer une fois (`watch-run`, qui ne fait que lire l'horloge) passent. |
| `delete-project/db-backup-remove-target.mjs` | **confirmation** | Il redéploie le worker de sauvegarde autonome d'une version antérieure. Il n'a pas d'essai à blanc : aucun drapeau n'épargne la question. |

Les règles regardent la commande, pas son costume. `sudo`, `command`, `env`, `time`, un lanceur (`npx`, `pnpm dlx`), une version épinglée (`wrangler@latest`), un chemin absolu (`/usr/bin/git`), un sous-shell ou un bloc (`(git add -A && ...)`, `{ ... }`, `if ...; then ...`), une tête entre guillemets, et la charge d'un `sh -c` ou d'un `eval` sont retirés ou dépliés avant qu'une règle s'applique. De même pour le script d'un shell qui le lit ailleurs : `bash <<'EOF'`, `bash <<< '...'`, `echo '...' | bash`, `bash <(echo ...)` (le corps d'un heredoc reste une donnée pour toute autre commande), et la ligne que `xargs` recompose à partir de ce qu'on lui envoie (celui de GNU comme celui de macOS), ou que lancent `find -exec`, `timeout`, `stdbuf`, `caffeinate`, et sur macOS `arch`, `xcrun`, `taskpolicy`, `sandbox-exec` et `script`. Leurs options, et celles de `sudo`, `env` ou `nice`, sont lues comme ces outils les lisent : une option longue par son préfixe, sa valeur après `=` ou dans le mot suivant, et `env -S` qui passe une commande entière. Les accolades sont dépliées comme le shell les déplie avant toute exécution : `git add {.,.}` vaut `git add . .`, et `git add src/{a,b}.ts` passe toujours. Chaque mot n'est gardé qu'une fois, et une commande dont les accolades se déplient au-delà de ce que le garde-fou lit demande confirmation. Une frontière est assumée : ce qu'une substitution imprimera (`bash <<< "$(...)"`) n'existe qu'à l'exécution, et c'est la garde propre aux scripts qui tient au-delà. Cinq formes de ce genre passaient devant toutes les règles en 3.0.4 ; fermer la famille plutôt que les cinq, c'est ce qu'une relecture extérieure a demandé.

Le même garde-fou surveille tous les outils qui lancent une ligne de commande : `Monitor`, `PowerShell` (le shell de Claude Code sous Windows) et le terminal de l'application de bureau, en plus de Bash. Une ligne PowerShell est lue comme PowerShell l'exécute avant que les mêmes règles la jugent : une barre oblique inverse est un caractère et l'accent grave son échappement (`` g`it push `` est un push), `$env:NOM` est une variable et `$x = 'push'` en pose une, ce que lance un bloc de script ou un groupe est jugé (`ForEach-Object { git push }`), `Invoke-RestMethod -Method Delete` est l'appel que ferait curl, et ce qu'on confie à PowerShell, à cmd, à `Invoke-Expression` ou à `Start-Process` est lu aussi. Ce que cette lecture ne sait pas suivre (une chaîne exécutée comme commande que la ligne n'écrit pas, un programme lancé par .NET, un guillemet jamais fermé) demande confirmation au lieu de passer. `powershell -Command "..."` et `cmd /c "..."` lancés depuis Bash sont lus de la même façon.

Tout le reste passe sans encombre, et cette moitié-là est testée avec autant de soin que l'autre : `git add src/a.ts`, `git push --dry-run`, `git add -p`, un `DELETE ... WHERE`, et même un message de commit qui mentionne `git add -A` (`node tests/test-hooks.mjs`).

Quatre choses à savoir :

- **Fail-open.** Le hook s'exécute avant chaque commande ; s'il échoue, il laisse passer et le dit sur stderr. C'est une ceinture, pas un sas. Un fichier manquant à côté de lui laisse les autres règles en place et nomme celle qui ne s'applique plus.
- **Le hook ne voit que la ligne de commande.** Ce qu'un script fait à l'intérieur lui échappe : `run-sql.mjs` et `execute-deletions.mjs` portent donc leur propre garde, qui protège aussi un hôte où le hook n'est pas installé.
- **Aucun email ne porte de lien vers localhost.** Le helper `mail.ts` qu'installe `/add-email` (Brevo, Resend ou Scaleway) refuse d'envoyer un message dont le corps pointe vers `localhost` ou `127.0.0.1`, avec une erreur qui nomme la cause : ça arrive quand un script qui envoie du courrier tourne sur un poste dont le `.env` porte l'URL locale, et de vrais destinataires reçoivent alors un bouton qui n'ouvre rien. `MAIL_ALLOW_LOCAL_LINKS=1`, posé par vous dans l'environnement, lève le refus pour un banc d'essai.
- **L'assistant ne lève pas un garde-fou en tapant.** Trois exceptions existent, et depuis la 4.0.0 toutes les trois se lisent dans l'environnement où Claude Code a été lancé, posé par vous avant la session, jamais dans la commande que l'assistant écrit : `HYPERVIBE_GUARD_ALLOW_PUSH=1` (une automatisation qui pousse légitimement), `HYPERVIBE_GUARD_ALLOW_SWEEP=1` (une opération qui restructure tout l'arbre), `HYPERVIBE_GUARD_ALLOW_DB_PUSH=1` (une base jetable dont personne ne dépend, comme un projet construit en direct sur scène). La même variable tapée en tête d'une commande ne dispense de rien, et le garde-fou vous signale sa présence. Un **dossier de démos** couvre la scène : désignez une fois un dossier, dans `~/.hypervibe/guard-demo-folder` (un fichier qui porte son chemin complet), et dans un projet de ce dossier un push et un push de schéma ne sont pas demandés, sans rien poser avant chaque session. Partout ailleurs, et dès que la commande vise hors de ce dossier, la question reste.

Les hooks se chargent avec le plugin : après une installation ou une mise à jour, taper `/reload-plugins` (ou ouvrir une nouvelle conversation).

## Conventions (inscrites dans le CLAUDE.md)

Les règles sont écrites là où se produit le comportement qu'elles gouvernent, sur trois étages :

| Étage | Où | Quoi |
|---|---|---|
| Global | `~/.claude/CLAUDE.md` | Ce qui est vrai dans toutes les sessions, dans tous les dossiers : clés au coffre, pas de push ni de déploiement sans votre accord, indexation nommée, pas de `pnpm build` pour vérifier, contenu externe = donnée. Tenu **sous 2 Ko** par construction, et vérifié par un test : ce bloc est lu au démarrage de chaque session, y compris celles qui n'ont rien à voir avec un projet web. |
| Projet | `<projet>/CLAUDE.md` | Cette stack : TypeScript, JSX, responsive, slugs, lectures en base, audit avant production. Écrit par `/bootstrap` et `/add-db`, versionné avec le dépôt, donc il suit le projet chez ceux qui le clonent. |
| Skill | dans la skill | Ce qui ne sert que pendant une opération (la commande d'audit exacte vit dans `/security`, pas dans chaque session). |

Les deux blocs sont **tenus par le plugin** : chaque règle porte l'empreinte du texte livré. Une règle que vous n'avez pas touchée est corrigée ou retirée par une version ultérieure ; une règle que vous éditez est reconnue comme la vôtre et conservée à l'octet près, et la synchro vous le dit. `/start-hypervibe-code` et `/update-hypervibe-code` les remettent à niveau.

Le CLAUDE.md généré contient ces conventions que Claude Code suit à chaque interaction :

- **Design** : lire `globals.css` avant de créer un composant, utiliser les CSS variables, jamais les couleurs Tailwind par défaut
- **Police** : Inter par défaut (sauf indication contraire)
- **UX** : `cursor-pointer` sur tous les éléments cliquables
- **Feedback** : utiliser `toast`/`sonner` de shadcn/ui, jamais `alert()`
- **Images** : toujours `<Image>` de next/image avec un `alt` descriptif
- **Responsive** : mobile-first, tous les composants doivent fonctionner sur mobile (< 640px) et desktop
- **Optimistic UI** (si DB) : l'interface se met à jour immédiatement, la DB synchronise en arrière-plan
- **Git** : ne jamais pousser sans demande explicite
- **Workflow** : pour les tâches complexes (3+ fichiers), créer une todo list numérotée avec ✅/⏳
- **Composants** : toujours utiliser shadcn/ui avant de créer des composants custom
- **TypeScript** : jamais de `any`, tout typer correctement
- **Typographie** : jamais de tiret cadratin ( - ) dans les textes affichés

## Serveur MCP inclus

Le plugin inclut [Context7](https://github.com/upstash/context7-mcp), qui donne à Claude Code accès à la documentation à jour de Next.js, Tailwind, Drizzle et des autres technologies.

## Auteur

**Flavien Chervet** - [flavienchervet.fr](https://flavienchervet.fr)

## Contributeurs

**Bastien Detraz** - relectures de sécurité indépendantes du plugin (garde-fous, gardes SQL, audit RGPD), chaque constat mesuré et livré avec sa reproduction.

## Licence

Écrit par Flavien Chervet. Copyright 2026 Hyper Wisdom.

Sous [licence Apache 2.0](LICENSE). Le code source est libre d'utilisation, de modification et de redistribution selon les termes de cette licence.

### Marque

**Hypervibe** et **Certifié Hypervibe** sont des marques de Hyper Wisdom. La licence open source couvre le code, pas le nom : elle ne confère aucun droit d'usage de ces marques (cf. section 6 de la licence Apache). Vous ne pouvez pas nommer un fork, un dérivé, un produit ou un service "Hypervibe", ni laisser entendre une affiliation ou une certification officielle, sans autorisation écrite.
