# /save-project

Crée une **sauvegarde complète** d'un projet Hypervibe Code sous forme de zip horodaté. Utile avant `/delete-project`, avant un gros refactor, en fin de mission, ou pour une archive perso.

## Quand l'utiliser

- Avant de lancer **`/delete-project`** sur un projet : ceinture + bretelles, juste au cas où
- Avant un **gros refactor** : un point de retour clair si le refactor part en vrille
- En **fin de mission** : livrer un dump complet au client, ou garder pour vous comme archive
- **Avant une expérimentation risquée** : changement de DB, migration de stack, refonte d'auth...
- Comme **archive annuelle** : un snapshot stocké hors-ligne, déconnecté des services cloud

## Comment ça se passe

1. **Préflight** : Hypervibe détecte le projet (depuis le dossier courant ou l'argument), vérifie que c'est bien un projet Hypervibe (un site enregistré chez son hébergeur, un dépôt git, Next.js), et présente un récap de ce qui sera inclus.

2. **Questions** :
   - **Inclure les fichiers stockés ?** Si le projet stocke des fichiers (images, vidéos, documents envoyés), Hypervibe vous demande si vous les voulez dans le zip. Ils sont lus dans le stockage du projet, celui que sa pile a choisi, quelle que soit la pile. Si le contenu est volumineux, ça peut prendre du temps.
   - **Où sauvegarder le zip ?** Par défaut votre dossier Téléchargements, sinon le dossier courant ou un chemin de votre choix.

3. **Exécution** : Hypervibe lance en séquence :
   - **Le code** : un git bundle complet (toute l'histoire), les modifications non commitées capturées en patch, les fichiers non suivis par git copiés à côté, et tout ce que vous avez mis de côté avec git stash. Un fichier trop gros (plus de 50 Mo) ou impossible à lire est nommé dans le compte rendu, jamais laissé de côté en silence. Un projet sans dépôt en ligne est sauvegardé pareil : le code vit sur votre ordinateur, et c'est lui que le bundle emporte.
   - **Les variables d'environnement** : lues chez l'hébergeur du site, un fichier par environnement qu'il garde (production et prévisualisation ; développement aussi chez un hébergeur qui en garde un, alors que chez un hébergeur qui n'en garde pas, comme sur la pile européenne, c'est le `.env` local du projet qui en tient lieu), plus une copie des fichiers `.env` locaux du projet. Un hébergeur ne rend jamais la valeur d'un secret : son nom est noté en tête du fichier.
   - **La base de données** : le schéma et un fichier JSON par table, lus par le module de base de données que la pile du projet a choisi
   - **Les fichiers stockés** (si choisi) : chaque compartiment du projet, dans son propre dossier, avec sa résidence (dans l'UE ou non) pour que la restauration les remette au même endroit
   - **La mémoire Claude** du projet
   - **Les configurations** : le site chez son hébergeur, les tâches planifiées du projet sur son horloge, le dépôt chez sa forge s'il en a un, la zone du domaine, chacun quand le projet en a un. S'y ajoutent, seulement pour un projet qui les a, la configuration d'un worker propre au projet, le fichier de description qu'un projet plus ancien gardait pour ses processus, et les webhooks Stripe (adresses et événements, **sans les secrets `whsec_...`**)

4. **Zip final** : tout est compressé en `<projet>-snapshot-<TS>.zip` avec un `MANIFEST.md` à la racine qui décrit le contenu, ce qui a pu manquer, et la procédure de restauration.

Ce qui n'a pas pu être lu est dit, jamais compté comme sauvegardé : une horloge illisible, une table de la base refusée, un fichier du code qui n'a pas pu être pris apparaissent dans le compte rendu et dans le `MANIFEST.md` du zip.

## Ce que ça crée pour vous

Un zip avec cette structure :

```
<projet>-snapshot-YYYYMMDD-HHMMSS/
├── MANIFEST.md           ← date, contenu, ce qui manque, procédure de restauration
├── code/                 ← git bundle + package.json + working-changes.patch + fichiers non suivis + stashs
├── db/                   ← schema.json + une JSON par table
├── env/                  ← un .env par environnement que l'hébergeur garde + local/ (vos .env)
├── storage/              ← les fichiers stockés (si inclus)
├── memory/               ← fichiers mémoire Claude du projet
└── config/               ← le site chez son hébergeur, l'horloge, le dépôt, la zone du domaine (aucun secret)
```

## Prérequis

- Le projet doit avoir un dossier local sur la machine (au minimum un `package.json`)
- Les services du projet connectés à votre ordi (`/start-hypervibe-code` s'en occupe) : la skill saute ce qu'elle ne peut pas lire, et le dit, sans planter

## Astuces

{{callout:warning|Le zip contient des secrets en clair}}
Le dossier `env/` contient les variables d'environnement du projet, donc vos clés API en clair (DATABASE_URL, la clé de votre fournisseur d'e-mails, celle de Stripe, etc.). Gardez le zip en lieu sûr comme un document confidentiel : pas de partage par e-mail non chiffré, pas de stockage public, suppression dès qu'il n'est plus utile.
{{/callout}}

{{callout:info|Pas de restauration automatique}}
La skill ne propose pas de `/restore-project`. C'est volontaire : restaurer un environnement complet (la base, les fichiers stockés, le site chez son hébergeur, l'horloge, le domaine, les webhooks) est une opération sensible qui mérite des yeux humains à chaque étape. Le `MANIFEST.md` à l'intérieur du zip décrit la procédure étape par étape, et vous pouvez toujours rouvrir Claude Code dans le dossier extrait pour vous faire guider.
{{/callout}}

{{callout:tip|Le filet de sécurité avant /delete-project}}
Le réflexe : avant de supprimer définitivement un projet avec `/delete-project`, lancez d'abord `/save-project`. Vous avez votre zip de secours, puis vous pouvez supprimer en toute sérénité.
{{/callout}}

{{callout:warning|Beaucoup de fichiers stockés prennent du temps}}
Si vos compartiments contiennent beaucoup de fichiers volumineux (vidéos, images haute résolution), le téléchargement peut prendre plusieurs minutes voire des heures. Si vous êtes pressé ou que vous n'avez pas besoin du contenu, choisissez de ne pas inclure les fichiers stockés : le snapshot inclura quand même tout le reste.
{{/callout}}

{{callout:tip|Une sauvegarde chaque semaine sans y penser}}
Dites « planifie mes sauvegardes » : votre Claude prend alors une sauvegarde complète du projet chaque semaine sur cet ordinateur (les quatre dernières sont gardées, et toujours la dernière complète, même quand les suivantes ont des trous) et en envoie une copie allégée dans votre stockage, sans vos réglages secrets ni vos fichiers stockés. Elle tourne quand l'application Claude est ouverte, et utilise un peu de votre abonnement Claude à chaque passage. Si elle cesse de tourner, Hypervibe Code vous le dit à l'ouverture d'une session. « Arrête ma sauvegarde planifiée » la retire, sans toucher aux sauvegardes déjà prises.
{{/callout}}
