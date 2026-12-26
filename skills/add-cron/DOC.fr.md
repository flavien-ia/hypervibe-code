# /add-cron

Ajoute une tâche qui s’exécute automatiquement à heure fixe dans votre projet. Idéal pour un envoi de newsletter chaque nuit, un nettoyage hebdomadaire, ou un rapport mensuel.

## Quand l’utiliser

- Envoyer une **newsletter quotidienne** à heure fixe
- **Nettoyer** la base de données la nuit (supprimer des fichiers temporaires, des sessions expirées…)
- **Synchroniser** vos données avec une API externe toutes les heures
- Générer un **rapport hebdomadaire** automatique

## Comment ça se passe

1. **Description de la tâche** : vous décrivez en une phrase ce que doit faire la tâche (ex: *"envoyer un rapport SEO hebdomadaire par email"*, *"réinitialiser les quotas utilisateur à minuit"*).

2. **Quand l’exécuter** : vous indiquez l’horaire en langage naturel (*"tous les jours à 9h"*, *"chaque lundi matin"*, *"toutes les heures"*). Hypervibe Code le traduit pour l’horloge, fuseau horaire compris.

3. **Nom court** : vous donnez un nom court pour la tâche, en minuscules avec des tirets (`rapport-hebdo`, `sync-clients`, `nettoyage`).

4. **Choix automatique de l’horloge** : Hypervibe décide elle-même quelle horloge utiliser (vous n’avez aucun choix à faire) :
  - **Votre horloge partagée** (le défaut, pour presque tout) : un mécanisme unique qui sert **tous** vos projets. Précise à la minute. Sur la pile par défaut, elle ne coûte rien de plus, quel que soit le nombre de tâches ; sur une pile payée à l’usage, comptez quelques centimes par mois, et Hypervibe vous prévient avant d’accepter une tâche qui garderait votre base éveillée. C’est la même horloge qui gère déjà vos sauvegardes de base de données et votre surveillance de quotas.
  - **Le planificateur du dépôt de votre projet** (secours) : utilisé seulement si aucune horloge partagée n’est en place sur votre ordi. La forge qui garde votre code (GitHub, par défaut) lance elle-même la tâche depuis le dépôt du projet. Gratuit sur un dépôt public ; sur un dépôt privé, chaque passage compte au moins une minute du forfait mensuel d’automatismes. Un passage peut partir **en retard aux heures chargées** (jusqu’à une heure).

5. **Configuration automatique** : Hypervibe met tout en place, l’adresse protégée `/api/cron/<nom>` côté Next.js, la clé `CRON_SECRET` (générée si manquante), l’inscription de l’horaire sur l’horloge choisie (et, sur le planificateur du dépôt, la clé posée dans les secrets du dépôt, puis la tâche publiée). Avant de vous dire que la tâche est en place, Hypervibe la lance une fois et suit ce passage jusqu’au bout.

6. **Récap** : Hypervibe vous explique en une phrase **quelle horloge a été choisie et pourquoi** (par exemple : *"je l’ai mise sur votre horloge partagée : précise à la minute, elle sert tous vos projets"*).

7. **À vous de coder la logique** : la tâche est en place mais ne fait rien encore. Hypervibe a préparé le fichier où vous (ou Claude) écrirez ce qu’elle doit exécuter.

## Ce que ça crée pour vous

- Une **route protégée** `/api/cron/<nom>` côté Next.js (avec vérification du `CRON_SECRET`)
- La tâche **inscrite sur la bonne horloge** (votre horloge partagée par défaut ; le planificateur du dépôt du projet quand aucune horloge partagée n’est en place)
- Sur l’horloge partagée : l’horaire gardé par l’horloge elle-même, relue chez son fournisseur avant que la tâche soit dite inscrite
- La clé `CRON_SECRET` dans `.env` et chez votre hébergeur
- Mise à jour de `CLAUDE.md` avec le récap de la tâche

## Prérequis

- Le projet doit être une application Next.js mise en ligne par Hypervibe (typiquement par `/bootstrap`)
- Pour l’horloge partagée : votre horloge en place (`/start-hypervibe-code` s’en occupe). Sans elle, Hypervibe passe automatiquement par le planificateur du dépôt du projet (le projet doit alors être sur sa forge : `/bootstrap` s’en occupe).

## Astuces

{{callout:tip|Vous pouvez piloter en langage naturel}}
Une fois la tâche en place, dites simplement à Hypervibe :
- *"lance la tâche tout de suite pour tester"*, déclenchement manuel
- *"montre-moi les derniers déclenchements"*, historique
- *"change l’horaire pour 10h"*, modification du cron
- *"supprime cette tâche"*, suppression complète
- *"déplace cette tâche sur mon horloge partagée"*, une fois votre horloge en place, pour une tâche lancée par le dépôt du projet

Vous n’avez **rien** à taper dans un terminal.
{{/callout}}

{{callout:info|Une seule horloge pour tout}}
En coulisses, tous vos projets partagent **une seule horloge**, chez le fournisseur que vous avez choisi pour elle. Elle gère vos tâches planifiées, vos sauvegardes de base de données et votre surveillance de quotas, que vous ayez 1 tâche ou 50 réparties sur 10 projets. Elle garde elle-même la liste de ses tâches, et Hypervibe la relit chez son fournisseur avant de dire qu’une tâche est inscrite.
{{/callout}}

{{callout:warning|Mauvais candidat pour /add-cron}}
Une tâche planifiée tourne dans votre site : elle doit se terminer dans le temps que votre hébergeur lui accorde. Un travail plus long se découpe : votre app note ce qu’il y a à faire, et la tâche en traite quelques-uns à chaque passage. Un programme qui ne s’arrête jamais (connexion permanente, 24h/7j) n’est pas une tâche planifiée, et Hypervibe n’en construit pas. Si c’est un événement qui doit déclencher le travail, et non une heure, lancez `/add-automation`.
{{/callout}}
