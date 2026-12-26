# /add-2fa

Ajoute la **double authentification** au login de votre app : un code à 6 chiffres depuis une appli d'authentification (Google Authenticator, Authy, 1Password...) en plus du mot de passe, un vrai gain de sécurité contre les mots de passe volés.

## Quand l'utiliser

- Votre app a un login (un espace admin ou des comptes utilisateurs) et vous voulez le renforcer.
- Vous manipulez des données sensibles (clients, commandes, paiements) et voulez une seconde couche au-delà du mot de passe.
- Un client, ou votre propre politique de sécurité, exige une authentification forte.

## Comment ça se passe

1. **Choix de l'appli** : Hypervibe Code demande quelle appli d'authentification vous (ou vos utilisateurs) allez utiliser.

2. **Détection de l'authentification** : il détecte comment votre projet gère le login et s'adapte :
  - **Espace admin** (un login unique fixe) : la 2FA est rendue **obligatoire** pour cet admin. La clé secrète et les codes de secours sont rangés en sécurité dans votre coffre-fort de mots de passe, jamais affichés dans le chat.
  - **Comptes utilisateurs** : la 2FA devient **optionnelle pour chaque utilisateur**, et chacun l'active depuis sa propre page de compte. La clé et les codes de secours de chaque personne vivent dans la base de données, liés à son compte.

3. **Installation** : Hypervibe met tout en place : la génération des codes, le parcours de connexion avec l'étape supplémentaire, une option « appareil de confiance » pour ne pas redemander le code à chaque visite, et une déconnexion automatique après inactivité. Il prépare aussi le QR code (ou la clé) pour enrôler votre appli.

4. **Codes de secours** : un jeu de codes de secours à usage unique est généré au cas où vous perdriez votre téléphone. Ils sont rangés en sécurité (coffre ou compte), jamais affichés en clair dans le chat.

## Ce que ça crée pour vous

**En mode admin** (2FA obligatoire) :
- Une connexion en deux étapes pour votre espace admin : le mot de passe, puis le code à 6 chiffres.
- Votre clé secrète et vos 8 codes de secours, rangés dans votre coffre-fort (élément `<PROJET>_2FA`), jamais affichés dans le chat.
- Les variables d'environnement `ADMIN_TOTP_SECRET` et `ADMIN_2FA_BACKUP_HASHES` (les codes de secours n'y figurent que sous une forme illisible).
- Un QR code à scanner avec votre appli d'authentification, dans un dossier `.2fa-setup/` que git ignore et que vous supprimez une fois votre appli enrôlée.
- Un « appareil de confiance » de 24 heures sur votre navigateur (seul le mot de passe est redemandé), et une déconnexion automatique après 30 minutes d'inactivité.
- Une section dans le `CLAUDE.md` du projet, qui décrit la nouvelle connexion.

**En mode utilisateurs** (2FA optionnelle pour chaque compte) :
- Deux tables dans votre base de données, `user_two_factor` et `user_backup_code` : la clé et les codes de secours de chaque personne, liés à son compte.
- Une section « Sécurité » sur la page de compte, où chaque utilisateur active la 2FA (il scanne un QR code et confirme un code), la désactive ou régénère ses codes de secours.
- 8 codes de secours par utilisateur, affichés une seule fois dans son navigateur au moment où il active la 2FA.
- Une connexion qui demande le code après le mot de passe, seulement pour les comptes qui l'ont activée. Les autres continuent de se connecter avec le mot de passe seul.
- Une section dans le `CLAUDE.md` du projet, qui décrit la nouvelle connexion.

## Prérequis

- Le projet doit être en Next.js.
- Un login déjà en place (via `/add-auth`). S'il n'y en a pas, Hypervibe propose d'en installer un d'abord, puis ajoute la 2FA juste après.
- Mode admin : votre coffre-fort ouvert, puisque la clé et les codes de secours y sont rangés. Sur un ordinateur sans aucun coffre, ils vont dans un fichier que git ignore, et Hypervibe vous le dit.
- Mode admin : un login qui n'est que celui de l'admin. Sur un site dont la connexion réunit le login admin et des comptes utilisateurs, seuls les comptes utilisateurs peuvent recevoir le code pour l'instant.
- Mode utilisateurs : une base de données en place (via `/add-db`).
- Une appli d'authentification, sur votre téléphone ou dans votre gestionnaire de mots de passe. Toutes conviennent : le QR code est le même pour toutes.
