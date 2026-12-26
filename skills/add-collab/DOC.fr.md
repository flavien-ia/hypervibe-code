# /add-collab

Invite ou retire des collaborateurs sur votre projet sans leur ouvrir de compte chez votre hébergeur. Tout passe par la forge qui garde votre code (GitHub, par défaut) : ses automatismes déploient le site à chaque push, avec une clé qui ne peut déployer que ce site.

## Quand l'utiliser

- Vous voulez **inviter un développeur** à travailler sur votre projet sans payer de place supplémentaire chez votre hébergeur
- Vous voulez **retirer un collaborateur** (départ d'un employé, fin de mission, etc.)
- Vous voulez juste voir la liste actuelle de vos collaborateurs

## Comment ça se passe

1. **Mise en place, la première fois** : Hypervibe Code voit que la chaîne de déploiement par les **automatismes du dépôt** (par exemple GitHub Actions, chez GitHub, la forge par défaut) n'est pas encore en place, et la pose :
  - Une **clé limitée à votre site** est créée : elle déploie ce site et rien d'autre de votre compte. Si votre connexion à l'hébergeur ne permet pas de la fabriquer (le cas le plus courant), Hypervibe vous guide pour la créer vous-même en une minute, et vous la collez dans une fenêtre qui s'ouvre sur votre écran, jamais dans la conversation.
  - Cette clé et les identifiants du site sont rangés dans les secrets du dépôt
  - Deux automatismes sont ajoutés au projet : chaque `git push` vers la branche principale du dépôt met en production, chaque autre branche crée un aperçu
  - L'hébergeur cesse de déployer le dépôt de lui-même : plus de double déploiement, **aucun réglage à faire de votre côté**

   Cette mise en place ne se fait qu'**une fois par projet** : les fois suivantes, Hypervibe passe directement à la gestion des collaborateurs. Si le projet avait été équipé par une version précédente, qui rangeait votre jeton personnel dans le dépôt, Hypervibe la remplace et vous dit comment supprimer cet ancien jeton.

2. **Liste actuelle** : Hypervibe affiche les collaborateurs en place ; sur le dépôt d'une organisation, avec leur rôle (sur votre dépôt personnel, tous ont le même droit, celui de pousser).

3. **Vos actions** : vous dites en langage naturel ce que vous voulez faire :
  - *"Ajoute alice"*, invitation envoyée au compte `alice` chez la forge : sur votre dépôt personnel, chaque collaborateur reçoit le même droit, celui de pousser (sur le dépôt d'une organisation, un rôle peut être choisi)
  - *"Retire bob"*, bob est retiré des collaborateurs immédiatement
  - *"Ajoute charlie et retire dave"*, plusieurs actions en une seule phrase
  - *"Ajoute eve en admin"*, un rôle précis, sur le dépôt d'une organisation (vous pouvez aussi demander `pull`, `triage`, `push`, `maintain`)

4. **Vérification + récap** : Hypervibe relit les collaborateurs après chaque action pour que vous voyiez l'état à jour. Il ne dit « retiré » qu'une fois que la forge le confirme : une invitation encore en attente est annulée, et une liste qui n'a pas pu être lue est dite comme telle.

## Ce que ça crée pour vous

- Au premier passage : la **chaîne des automatismes du dépôt** complète (deux automatismes, la clé limitée au site et ses identifiants en secrets du dépôt), qui permet de déployer sans compte chez l'hébergeur
- Au fil de l'eau : **invitations envoyées** aux collaborateurs (ils reçoivent un email de la forge à accepter)
- **Suppressions immédiates** quand vous retirez quelqu'un

## Prérequis

- Le projet doit avoir son **dépôt chez la forge** (GitHub, par défaut), et son site en ligne chez votre hébergeur (typiquement après `/bootstrap`)
- Vous devez être le propriétaire (ou avoir les droits admin) du repo

## Astuces

{{callout:tip|Pourquoi les automatismes du dépôt plutôt que l'intégration de l'hébergeur}}
L'intégration native de l'hébergeur déploie chaque push, mais elle demande que chaque personne qui déploie soit membre de son équipe, souvent une **place payante** par personne. Avec les automatismes du dépôt, **n'importe quel collaborateur du dépôt** déploie simplement en poussant son code. Vous restez seul titulaire du compte chez l'hébergeur, et la clé rangée dans le dépôt ne peut toucher qu'à ce site.
{{/callout}}

{{callout:warning|Un push = un déploiement}}
Une fois la chaîne en place, **tout push** vers la branche principale du dépôt (par n'importe quel collaborateur autorisé) déclenche une mise en production. Les pushs sur d'autres branches créent des aperçus. Si vous voulez l'empêcher pour certains contributeurs, protégez la branche principale dans les réglages du dépôt chez la forge (relecture obligatoire avant fusion).
{{/callout}}

{{callout:info|Sur un site construit chez son hébergeur}}
Sur la pile européenne, votre site est mis en ligne par Hypervibe depuis votre ordinateur, avec la clé de votre compte chez l'hébergeur. Vos collaborateurs n'ont pas cette clé : ils peuvent pousser du code vers votre dépôt, et c'est vous qui publiez. `/add-collab` vous l'explique avant de changer quoi que ce soit. Il faut pour cela que le projet ait un dépôt chez une forge : un projet créé sans forge n'en a pas, et `/add-collab` vous le dit tout de suite.
{{/callout}}

{{callout:info|Retirer un collaborateur n'annule pas ses déploiements}}
Quand vous retirez quelqu'un, **les déploiements qu'il a déjà faits restent en ligne** : rien n'est annulé automatiquement. Si vous voulez retirer un déploiement précis, faites-le depuis la page de votre site chez l'hébergeur.
{{/callout}}
