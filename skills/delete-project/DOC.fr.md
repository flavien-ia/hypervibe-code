# /delete-project

Supprime proprement et définitivement un projet Hypervibe Code et toute son infrastructure cloud associée. Avant toute action, un gros avertissement et une double confirmation, car l'opération est **irréversible** (base de données, hébergement, fichiers stockés, sauvegardes, webhooks de paiement, services cloud). Ce qu'il laisse dans le DNS et l'email est montré un par un et gardé, sauf ce que vous nommez.

## Quand l'utiliser

- Vous abandonnez un projet (test, prototype, app obsolète) et vous voulez **tout nettoyer** pour ne pas laisser traîner d'infrastructure cloud
- Vous voulez **éviter de payer** pour des services restés actifs (un processus continu, Stripe live, Neon hors free tier, etc.)
- Vous voulez **libérer des quotas** sur vos plans gratuits (le stockage, la base de données, l'hébergement) pour vos prochains projets
- Vous voulez **décommissionner** une app qui ne sera plus utilisée (fin de mission, départ d'un client, refonte complète)
- Vous voulez débarrasser un vieux dossier ou une maquette **sans aucune infrastructure** dans le cloud : rien n'est supprimé pour vous, mais Hypervibe vous dit si son code serait perdu (jamais commité, jamais poussé, mis de côté avec git stash, pas de dépôt du tout), s'il peut partir sans perte (le dépôt en ligne, interrogé directement, le contient en entier), ou qu'il ne peut pas le savoir (le dépôt en ligne ne répond plus), propose d'abord une sauvegarde, retrouve les notes et les skills qui le nomment encore, et vous donne le dossier à supprimer

## Comment ça se passe

La suppression se fait en **4 phases**, avec un point de validation explicite à chaque étape critique.

**Phase 1 : Identification + gros avertissement**

1. Hypervibe trouve de quel projet vous parlez : le nom que vous avez donné, ou le projet du dossier où vous êtes. Il ne demande que s'il ne peut pas le savoir, et liste les projets au choix quand plusieurs correspondent.
2. Un avertissement plein écran s'affiche, listant tout ce qui va être supprimé : données, sauvegardes, site en ligne, fichiers stockés, abonnements payants éventuels.
3. **Première confirmation** : Hypervibe vous propose 3 options :
  - Oui, je confirme la suppression définitive
  - Non, juste mettre en pause (suspendre le site chez son hébergeur, mettre la base en veille, sans rien supprimer)
  - Non, j'annule
4. **Seconde confirmation** : Hypervibe vous demande de **retaper le nom exact** du projet (sensible à la casse) pour valider. Si la chaîne ne matche pas, la skill s'arrête.

**Phase 2 : Inventaire complet**

Hypervibe lance un scan parallèle sur **17 surfaces** pour identifier tout ce qui appartient au projet :
- Hébergement (Vercel par défaut)
- Base de données (Neon par défaut)
- Stockage de fichiers (Cloudflare R2 par défaut, dans toutes ses résidences)
- La zone du domaine, les enregistrements écrits pour le projet et la redirection d'emails (chez l'hébergeur de zone, Cloudflare par défaut)
- Le domaine d'envoi et la clé d'envoi propre au projet (chez l'expéditeur d'emails)
- Les Workers qu'une version antérieure avait créés pour le projet (Cloudflare)
- Sauvegardes automatiques (la tâche de sauvegarde du projet sur votre horloge partagée, et les copies qu'elle a faites, gardées à part chez le fournisseur de la base : montrées avec leur nombre avant que vous choisissiez, elles partent avec la base, et l'espace propre au projet chez ce fournisseur part en dernier, une fois vide)
- Tâches planifiées (les tâches du projet sur votre horloge partagée, qui sinon continueraient d'appeler une adresse morte ; sur le planificateur de son propre dépôt, elles sont mises en pause, et partent avec le dépôt)
- Paiements (webhooks Stripe)
- Caches et files d'attente (Upstash)
- Variables d'environnement locales et chez l'hébergeur
- Dossier de code local + dépendances
- Mémoire Claude du projet
- Dépôt de code (chez la forge, GitHub par défaut ; un projet sans forge, comme sur la pile européenne, n'en entend pas parler du tout) : supprimé par la skill quand c'est `/bootstrap` qui l'a créé pour ce projet et que la forge permet à la clé d'Hypervibe de supprimer un dépôt (une forge installée sur votre propre instance vous laisse ce geste : vous recevez son adresse et la marche à suivre)

Sur la **pile européenne** (tout chez un même fournisseur européen), la même passe couvre, brique par brique :
- Le site et son registre d'images chez l'hébergeur
- La base Postgres, avec les copies que sa sauvegarde gardait à part, la clé de son export hebdomadaire et le bucket de ces exports
- Le stockage de fichiers S3, et ses clés
- Les tâches du projet sur l'horloge
- Les clés propres au projet (celle du site, de la base, de la sauvegarde, la clé d'envoi)
- L'espace propre au projet chez le fournisseur lui-même, retiré en dernier une fois vide
- Le DNS chez le registrar : gardé, sauf si vous nommez un enregistrement
- Le domaine d'envoi chez l'expéditeur d'emails : gardé sauf si vous le nommez ; quand il ne sert qu'à ce projet, le nommer le révoque, et l'espace du projet part ensuite avec le reste. Gardé, il retient cet espace, qui reste avec lui

Le scan détecte aussi **les services tiers** branchés hors stack Hypervibe (Sentry, OpenAI, Mapbox, Notion, etc.) en analysant vos variables d'environnement.

La détection est précise au mot près : chaque ressource est attribuée au projet le plus spécifique (supprimer `bistro` ne touche à rien de ce qui appartient à `bistro-chic`), et l'horloge partagée qui porte vos sauvegardes et vos tâches planifiées n'est jamais listée.

Chez l'hébergeur, le site est cherché dans **tous vos espaces** (chez Vercel : l'équipe gratuite qu'il crée d'office, celle de votre entreprise, celle d'un client), et désigné par son identifiant et son espace, pas seulement par son nom. Si deux de vos sites portent le même nom dans deux espaces différents, Hypervibe vous demande lequel supprimer au lieu de choisir à votre place.

**Phase 3 : Choix de la portée**

Hypervibe vous présente un récap clair en 5 sections :

- **🔵 Infrastructure Hypervibe** que la skill peut supprimer automatiquement
- **🟠 Services tiers détectés** à supprimer vous-même (Hypervibe vous donne pour chacun l'URL exacte et les étapes clic-par-clic)
- **🟡 Actions manuelles obligatoires** (suppression du dossier local, d'un dépôt de code que `/bootstrap` n'a pas créé, des clients OAuth Google/GitHub) que la skill ne peut pas faire pour vous
- **🟣 Ce que le projet laisse dans le DNS et l'email** : la zone du domaine, les enregistrements écrits pour le projet, les adresses redirigées, le domaine d'envoi (que vous ne pouvez nommer que s'il ne sert qu'à ce projet, comme sur la pile européenne), les Workers d'une version antérieure. Tout est **gardé par défaut** : retirer un enregistrement ou une redirection peut faire rebondir le courrier du domaine, et un domaine sert souvent à autre chose que le projet.
- **⚪ Volontairement non touché** (le compte de l'expéditeur d'emails et sa clé de compte, produits Stripe)

Vous choisissez : tout supprimer, ou garder certaines briques (la base de données, le dépôt de code). Puis, si vous le voulez, vous nommez ce qui doit partir de la section 🟣, un par un : une zone se confirme à part, par son nom exact, car elle emporte tout le courrier du domaine. La skill ne lance rien tant que ces choix ne sont pas validés.

**Phase 4 : Exécution + rapport**

Hypervibe enchaîne les suppressions en parallèle où c'est possible (le site, le stockage, les webhooks Stripe, Upstash, la clé d'envoi du projet, et ce que vous avez nommé du DNS et de l'email) puis en série là où il y a des dépendances (la base, puis la sauvegarde et les tâches planifiées du projet sur l'horloge partagée, puis mémoire Claude, et le dépôt de code en dernier). Si la base ne peut pas être supprimée, sa sauvegarde et ses rappels restent avec elle, et le rapport le dit.

Si votre coffre-fort s'est refermé entre-temps (sa session dure douze heures, et confirmer peut prendre une soirée), rien n'est supprimé du tout, le site compris : Hypervibe vous demande de rouvrir le coffre, puis reprend avec le même inventaire. Un projet ne reste jamais à moitié supprimé faute d'une clé qui n'a pas pu être lue.

À la fin, un rapport vous montre :
- ✅ Ce qui a été supprimé automatiquement
- 🟡 Les actions manuelles qu'il vous reste à faire (dossier local, dépôt de code, OAuth, services tiers détectés), avec pour chacune le chemin exact et les clics à faire
- ℹ️ Ce qui a été volontairement laissé en place

## Ce que ça fait pour vous

- Supprime **toute l'infrastructure Hypervibe** automatisable du projet en une seule passe
- Détecte **proactivement les services tiers** que vous avez branchés en cours de route et qui pourraient continuer à facturer
- Vous donne pour chaque action restante **l'URL exacte et les instructions clic-par-clic**
- Préserve **les services partagés** (le compte de l'expéditeur d'emails, ce que le projet laisse dans le DNS et l'email sans que vous l'ayez nommé, les sauvegardes automatiques des autres projets) sans rien y toucher
- Ne laisse **aucune ressource orpheline** du projet dans vos comptes cloud en dehors de ce qu'il vous montre : ce que vous avez choisi de garder, ce qu'il ne peut pas supprimer pour vous (chacune dans le rapport, avec le geste qui la retire), et ce qui contient ce que vous gardez (sur la pile européenne, l'espace du projet chez le fournisseur reste tant qu'un domaine d'envoi gardé ou des fichiers stockés y vivent)

## Ce que ça crée pour vous

Rien dans votre projet : cette commande supprime. Voici ce qu'elle vous laisse entre les mains :

- **Une sauvegarde complète, si vous dites oui** : avant la double confirmation, Hypervibe propose d'en faire une tout de suite (un zip avec le code et son historique, la base de données, les variables d'environnement, les fichiers stockés, la mémoire Claude et les configs), et vous donne son chemin et sa taille
- **L'inventaire complet**, affiché avant toute suppression : ce qui va partir, ce qui reste, ce qui vous revient, et ce qui n'a pas pu être vérifié
- **Un verdict sur le code de votre dossier** : supprimable sans perte, code perdu si supprimé, ou inconnu, avec les raisons
- **Le rapport final** : ce qui a été supprimé, les actions manuelles dans l'ordre à suivre (chacune avec son adresse et ses clics), et ce qui a été volontairement laissé en place
- **Ce que vous avez choisi de garder** (la base de données, le dépôt de code), et votre dossier local, qu'Hypervibe ne supprime jamais

Le zip de sauvegarde contient des secrets en clair : traitez-le comme un document confidentiel. Si vous l'avez demandé et qu'il échoue, la suppression s'arrête là ; s'il revient incomplet, Hypervibe nomme ce qui manque (fichiers de votre code compris) et attend votre réponse.

## Prérequis

- Le projet doit être un projet Hypervibe (créé via `/bootstrap`)
- Vous devez être connecté aux services concernés (`/start-hypervibe-code` s'en occupe pour la forge, l'hébergeur du site, l'hébergeur de zone et la base de données)
- Vous devez avoir le droit administrateur sur le projet (typiquement le cas si vous l'avez créé)

## Astuces

{{callout:info|Protégez les comptes partagés entre vos projets}}
Si plusieurs de vos projets utilisent le même compte personnel (une clé d’API, un CRM), inscrivez-le une fois dans `~/.hypervibe/delete-project-keep.json` sur votre ordinateur : `/delete-project` le gardera alors toujours, quel que soit le projet supprimé. Claude peut écrire la règle pour vous. Si ce fichier devient illisible, la suppression le signale avant de proposer quoi que ce soit.
{{/callout}}

{{callout:warning|L'opération est strictement irréversible}}
Une fois la suppression lancée, **aucune donnée ne peut être récupérée**. Si votre projet contient des informations importantes (vraies commandes, comptes utilisateurs, photos uploadées par des clients...), prenez d'abord une sauvegarde (`/save-project` le fait en une fois : code, base, fichiers stockés, zone du domaine) avant de lancer la skill. La double confirmation existe précisément pour ça.
{{/callout}}

{{callout:tip|Vous pouvez juste mettre en pause}}
Si vous hésitez à supprimer définitivement, choisissez l'option "juste mettre en pause" à la première confirmation. Hypervibe suspend le site chez son hébergeur et met la base en veille : aucune dépense, aucun trafic, mais rien n'est perdu. Vous pourrez réactiver plus tard si besoin, ou relancer `/delete-project` pour supprimer pour de bon.
{{/callout}}

{{callout:info|Garde le contrôle sur ce qui est supprimé}}
À la Phase 3, vous n'êtes pas obligé de tout supprimer en bloc. Vous pouvez par exemple garder la base de données (pour récupérer les données plus tard) tout en supprimant l'hébergement. Le DNS et l'email restent en place tant que vous ne nommez pas ce qui doit partir : le domaine peut resservir à un nouveau projet. Hypervibe vous propose chaque option à la carte.
{{/callout}}

{{callout:info|Le dépôt de code : seulement celui que /bootstrap a créé}}
Hypervibe supprime un seul dépôt, et seulement celui-là : le dépôt que `/bootstrap` a créé pour ce projet, celui vers lequel pousse le dossier du projet. L'inventaire le dit clairement avant que vous choisissiez, et vous pouvez le garder. Tout autre dépôt (créé à la main, adopté, ou trouvé seulement par son nom) reste à supprimer par vous : vous recevez à la fin son adresse chez la forge, avec le geste qui le supprime (chez GitHub, la forge par défaut : dans Settings, Danger Zone). Certaines forges demandent un droit de plus avant que Claude puisse supprimer un dépôt (chez GitHub, supprimer des dépôts) : Hypervibe vous le demande avant toute suppression, et vous collez un code court sur la page de la forge. Si vous refusez, le dépôt devient simplement une étape manuelle. Une fois le dépôt supprimé, Hypervibe propose de rendre ce droit, avec le même code court : sans quoi la forge le garderait. Certaines forges gardent aussi un dépôt supprimé quelque temps, que son propriétaire peut encore restaurer, avant qu'il parte pour de bon : le rapport vous dit jusqu'à quand.
{{/callout}}

{{callout:info|Le dossier local reste à votre charge}}
Pour des raisons de sécurité, Hypervibe ne supprime jamais le dossier de code sur votre ordinateur. Vous recevez à la fin du processus le chemin exact à ouvrir dans l'explorateur Windows pour le supprimer. C'est une étape consciente pour éviter de perdre du code par erreur : tant que vous ne l'avez pas supprimé, le code y reste, même une fois le dépôt parti.
{{/callout}}
