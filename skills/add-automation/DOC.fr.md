# /add-automation

Fait tourner quelque chose tout seul : une **tâche de votre app** à heure fixe, ou une **mission récurrente pour vous**, faite par votre propre Claude. Vous décrivez ce que vous voulez, Hypervibe Code choisit la bonne forme et vous dit pourquoi.

## Quand l’utiliser

- Votre app doit faire quelque chose **régulièrement** : nettoyer la base chaque nuit, envoyer une lettre chaque lundi, synchroniser des données toutes les heures
- Quelque chose doit se passer **quand un événement arrive** : un formulaire est envoyé, un document est déposé, un paiement est reçu
- Vous voulez une **mission pour vous-même** : un brief le matin, une analyse le vendredi, une veille qui vous alerte

Vous savez déjà ce que vous voulez ? `/add-cron` (une tâche planifiée de l’app), `/add-routine` (une mission pour vous) et `/add-ai` (de l’IA dans l’app) se lancent aussi directement.

## Comment ça se passe

1. **Une question ouverte** : ce qui doit se faire tout seul, et quand.

2. **Pour votre app, ou pour vous ?** C’est la seule distinction qui compte. Hypervibe la déduit de votre phrase et ne vous la pose que si c’est vraiment ambigu.

3. **La bonne forme**, expliquée avant de commencer :
  - **Votre app à heure fixe** → une tâche planifiée (`/add-cron`). Elle peut faire appel à l’IA.
  - **Votre app, quand un événement arrive, avec de l’IA** → un enchaînement de quelques étapes dans votre app (`/add-ai`) : lire, classer, prévenir la bonne personne. Un appel raté est retenté, et chaque passage laisse une trace.
  - **Votre app, quand un événement arrive, sans IA** → c’est du code ordinaire : Hypervibe l’écrit directement, sans rien installer.
  - **Vous** → une routine : votre propre Claude fait la mission, dans le cloud (même ordinateur éteint) ou sur cet ordinateur quand l’app est ouverte, selon votre installation.

4. **La mise en place après votre accord**, par la commande concernée, sans vous reposer les mêmes questions.

## Ce que ça crée pour vous

- **Une tâche planifiée** : une adresse protégée de votre site, appelée au bon moment par votre horloge partagée
- **Un enchaînement** : ses étapes dans votre app, et la trace de chaque passage dans votre base
- **Une routine** : une mission sur votre propre compte. Aucun code, aucune infrastructure

## Prérequis

- Pour votre app : un projet Next.js (typiquement initialisé par `/bootstrap`)
- Pour une mission personnelle : votre abonnement Claude, rien d’autre

## Astuces

{{callout:info|Votre app ou vous ?}}
Ce dont votre **app** a besoin tourne avec votre site, et continue même si vous changez d’outils ou d’abonnement. Ce qui est pour **vous** peut être une routine : chaque passage consomme un peu de votre abonnement Claude, et la routine s’arrête avec lui. C’est pour cela qu’un travail de votre app ne part jamais sur une routine.
{{/callout}}

{{callout:tip|« Je veux un agent »}}
Derrière ce mot, il y a presque toujours l’une de ces formes : des étapes connues qui se déroulent quand quelque chose arrive, ou une mission qui revient chaque semaine. Décrivez le résultat que vous attendez, pas la technique.
{{/callout}}

{{callout:warning|Ce que cette commande ne construit pas}}
Un programme qui ne s’arrête jamais (une connexion permanente, un robot de discussion à l’écoute), un agent autonome avec son propre serveur, ou un traitement trop long pour votre site, comme convertir des vidéos. Quand le travail peut se découper, Hypervibe vous le propose : votre app note ce qu’il y a à faire, et une tâche planifiée en traite quelques-uns à chaque passage.
{{/callout}}
