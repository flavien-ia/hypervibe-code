# /add-backup-db

Active les **sauvegardes automatiques** de la base de données de votre projet. Une nouvelle sauvegarde toutes les 2 semaines, conservée intelligemment dans le temps, sur l’horloge partagée qui fait tourner toutes vos tâches planifiées.

## Quand l’utiliser

{{callout:info|Vous n’avez probablement pas besoin de lancer cette commande}}
`/add-backup-db` est lancé **automatiquement** à la fin de `/add-db`, dans le flux normal. Vous n’avez rien à faire. Vous ne devriez avoir à le lancer directement que si la sauvegarde a été ignorée pour une raison technique (votre horloge, ou la clé du fournisseur de votre base, n’était pas en place au moment du `/add-db`).
{{/callout}}

- Vous avez ajouté une base de données via `/add-db` et vous voulez vous assurer qu’elle est sauvegardée (c’est en fait **activé automatiquement** par `/add-db`)
- Vous voulez remettre en place la sauvegarde d’un projet où elle est cassée (une clé manquante, une horloge pas en place au moment du `/add-db`, etc.)
- Vous voulez changer la fréquence des sauvegardes

## Comment ça se passe

1. **Vérifications** : Hypervibe Code vérifie qu’une base est bien branchée à votre projet, que votre horloge partagée est en place (`/start-hypervibe-code` s’en occupe), et que la clé du fournisseur de votre base est dans votre coffre-fort.

2. **Votre horloge partagée** : une seule horloge sert tous vos projets (tâches planifiées, sauvegardes de base, surveillance des quotas), chez le fournisseur que vous avez choisi pour elle. Hypervibe ne touche jamais ses fichiers à la main : tout passe par l’horloge, relue chez son fournisseur avant qu’une tâche soit dite inscrite.

3. **Inscription du projet** : la sauvegarde de la base de votre projet devient une tâche de plus sur l’horloge. Par défaut, le 1er et le 15 du mois à 3h UTC, elle fait une copie datée de votre base et fait le ménage dans les anciennes.

4. **Ce qu’est une copie** dépend du fournisseur de votre base : une copie que le fournisseur garde de la base, ou, chez un fournisseur qui n’en garde aucune que vous puissiez atteindre, un export rangé dans un espace de stockage du projet, avec une clé faite pour la seule sauvegarde.

5. **Politique de rétention** : pour chaque projet, la sauvegarde garde un mélange intelligent de copies :
  - **Rolling** (les 2 dernières) : créées à chaque passage, on garde toujours les 2 plus récentes
  - **Aging** (jusqu’à 3 points d’historique) : un nouveau point de contrôle environ tous les 3 mois, conservé 9 mois maximum
  - **Total** : 5 copies maximum par projet

## Ce que ça crée pour vous

- La **tâche de sauvegarde** de votre projet sur votre horloge partagée
- À partir de maintenant, votre base est sauvegardée toutes les 2 semaines, sans intervention
- Une seule horloge pour tous vos projets, quel que soit leur nombre

## Prérequis

- Une base de données en place (via `/add-db`)
- Votre horloge partagée en place et la clé du fournisseur de votre base sauvegardée (les deux via `/start-hypervibe-code`)

## Astuces

{{callout:tip|Une seule horloge pour tous vos projets}}
Les sauvegardes n’ont pas de machinerie à elles : ce sont une tâche parmi d’autres sur votre **horloge partagée**, qui fait aussi tourner vos tâches planifiées et votre surveillance des quotas. Avant d’inscrire quoi que ce soit, Hypervibe lit ce que l’horloge permet et ce qu’il reste à votre compte : il ne devine jamais.
{{/callout}}

{{callout:warning|Pour retrouver des données dans une sauvegarde}}
Ne recopiez jamais une sauvegarde par-dessus votre base de production à la main. Là où le fournisseur de votre base garde lui-même les copies, chacune a sa propre adresse de connexion : ouvrez-la pour y lire ce qu’il vous faut, la production n’est pas touchée. Là où la sauvegarde est un export, Hypervibe remet la copie que vous choisissez dans une **nouvelle** base, par un passage de votre horloge, et vous dit comment la lire : votre base de production n’est jamais écrite. Ramener des données dans la production est une étape délibérée, à faire avec Claude.
{{/callout}}

{{callout:info|Une copie hors du fournisseur de votre base}}
Ces sauvegardes vivent chez le fournisseur de votre base, dans le même compte qu’elle. Si ce compte ferme ou si ce fournisseur tombe, elles partent avec lui. Hypervibe Code vous propose donc d’en garder une copie ailleurs : une sauvegarde complète du projet chaque semaine, prise par votre Claude sur cet ordinateur et copiée dans votre stockage, sans rien à créer. Votre dépôt de code peut aussi copier les données chaque semaine, ordinateur éteint : il vous faut alors créer une clé pour lui. Dans les deux cas, seules les tables qui ont changé sont relues.
{{/callout}}
