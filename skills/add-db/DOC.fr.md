# /add-db

Ajoute une **base de données** à votre projet pour y garder des informations dans le temps. Hypervibe Code crée une base PostgreSQL hébergée en Europe, la relie à votre code et s'assure qu'elle est sauvegardée.

## Quand l'utiliser

- Quand votre app a besoin de garder des informations : utilisateurs, commandes, articles, fiches clients, réservations, contenu éditorial, etc.
- Souvent appelée automatiquement par `/bootstrap` à la création du projet. Vous pouvez aussi la lancer plus tard pour ajouter une base à un projet existant.

## Comment ça se passe

1. **Vérification** : Hypervibe regarde si une base de données est déjà reliée à ce projet.
  - Si oui, un petit menu vous propose : envoyer la dernière structure de vos tables, passer à une nouvelle base, vider les tables, ou relier de nouveau le code. Pas de risque de doublon.
  - Sinon, on enchaîne.
2. **Votre clé d'accès** : la base se crée avec la clé de votre fournisseur de base de données (Neon, par défaut), rangée dans votre coffre-fort. Hypervibe vérifie que la clé permet vraiment de créer une base, et vous guide pour la compléter s'il lui manque un droit.
3. **Le coût annoncé d'abord** : avec le fournisseur par défaut, un plan gratuit suffit à la plupart des projets. Avec un fournisseur sans plan gratuit (celui de la pile européenne, par exemple), Hypervibe vous dit ce que coûte la base, avec la date à laquelle le prix a été relevé, et attend votre accord avant de créer quoi que ce soit.
4. **Création** : la base est créée sous votre compte, en Europe.
5. **Liaison avec votre code** : Hypervibe installe ce qu'il faut à votre projet pour parler à la base, et règle Drizzle, l'outil qui fait l'intermédiaire entre votre code et la base.
6. **Vos tables** : la structure de vos tables est envoyée à la base. À partir de là, votre code peut y lire et y écrire.
7. **La connexion rangée pour vous** : l'adresse et le mot de passe de la base sont écrits dans le fichier local de votre projet et chez votre hébergeur (Vercel, par défaut). Vous n'avez rien à copier, et ils n'apparaissent jamais dans la conversation.
8. **Sauvegardes** : Hypervibe met en place les sauvegardes que votre fournisseur permet, et vous dit lesquelles vous avez (voir plus bas).

## Ce que ça crée pour vous

- Une **base de données** à votre nom, prête à recevoir des données
- Le **fichier qui décrit vos tables** (`src/server/db/schema.ts`), où vous (ou Hypervibe) les définirez
- La connexion configurée dans `src/server/db/index.ts`
- Les commandes utiles : `pnpm db:push` (pour envoyer un changement de vos tables) et `pnpm db:studio` (pour parcourir vos données dans une interface visuelle)
- Les **sauvegardes**, telles que votre fournisseur les permet

## Prérequis

- Le projet doit être un projet Next.js (typiquement créé par `/bootstrap`)
- La clé de votre fournisseur de base de données dans votre coffre-fort. `/start-hypervibe-code` la range ; si elle manque, Hypervibe vous guide pour la créer

## Astuces

{{callout:tip|Gratuit ou payé à l'usage}}
Avec le fournisseur par défaut (Neon), le plan gratuit suffit à la grande majorité des projets : ses plafonds vous sont donnés à la fin de la commande, avec la date à laquelle ils ont été relevés. Avec la base de la pile européenne, il n'y a pas de plan gratuit : vous ne payez que pendant que la base est éveillée, et elle s'endort après cinq minutes sans activité. Un petit site coûte quelques euros par mois ; une base que quelque chose interroge jour et nuit peut en coûter une centaine. Hypervibe vous le dit avant de la créer, et vous prévient avant d'ajouter une tâche qui la garderait éveillée.
{{/callout}}

{{callout:info|Des sauvegardes sans réglage}}
Avec le fournisseur par défaut, Hypervibe ajoute la sauvegarde de votre base à l'horloge partagée par tous vos projets, qui en fait une copie toutes les 2 semaines (les 2 dernières et 3 plus anciennes sont gardées, sur 9 mois). Avec un fournisseur qui garde lui-même une sauvegarde par jour, Hypervibe vous dit pendant combien de jours, et ajoute ses propres copies au-delà quand la pile le permet.
{{/callout}}

{{callout:warning|Données en Europe}}
La base est volontairement créée en Europe, pour garder vos données sous les règles européennes. Vous n'avez rien à faire pour ça.
{{/callout}}
