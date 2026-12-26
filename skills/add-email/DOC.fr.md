# /add-email

Active **l'envoi d'emails transactionnels** depuis votre app, par un expéditeur comme Brevo, Resend ou Scaleway Transactional Email. Quand aucun n'est encore choisi, Hypervibe Code propose Brevo d'abord ; Resend reste au choix, pour qui préfère la connexion par GitHub. Sur la pile européenne, un projet qui a son propre nom de domaine se voit proposer d'abord l'envoi de Scaleway, Brevo restant au choix. Pour les formulaires de contact, les confirmations, les notifications, les emails de bienvenue, etc.

## Quand l'utiliser

- Vous voulez ajouter un **formulaire de contact** sur votre site
- Vous voulez envoyer des emails automatiques à vos utilisateurs (confirmation d'inscription, mot de passe oublié, notification d'événement)
- Vous voulez envoyer des emails depuis votre propre domaine (`contact@monsite.fr`) plutôt que depuis une adresse de test

## Quel expéditeur ?

La skill regarde d'abord ce que le projet utilise déjà, et ne change jamais d'expéditeur en silence :

- **Le projet envoie déjà** (sa clé ou son paquet est là) : il le garde, et la skill vous propose de régler l'adresse d'expédition, le destinataire ou la page de contact.
- **Votre organisation a choisi un expéditeur** : c'est lui, et la skill le dit.
- **Sur la pile européenne, un projet qui a son propre domaine** (une adresse comme `contact@monsite.fr`) : la skill **propose** d'abord Scaleway Transactional Email, sur le compte Scaleway que la pile utilise déjà (aucun autre compte à ouvrir, aucune adresse postale à donner), et Brevo pour qui le préfère. Un projet sans domaine envoie par Brevo, comme avant : Scaleway n'envoie que depuis un domaine vérifié. Quand le domaine du projet est ajouté, le service est activé pour le projet sur l'offre à l'usage de Scaleway (Essential) : 300 mails par mois compris, sans engagement, et la skill vous le dit.
- **Rien n'est encore choisi** : la skill vous **propose** un expéditeur avec sa raison (par exemple : chaque projet y reçoit une clé à lui, qui ne peut qu'envoyer), et vous confirmez ou en choisissez un autre.
- **Le projet porte les clés de deux expéditeurs** sans que rien ne les départage : la question vous est posée.

{{callout:info|Une clé à lui pour chaque projet}}
Un projet ne reçoit jamais la clé de votre compte d'envoi : elle ouvrirait tout le compte à quiconque lit l'environnement du projet, et la révoquer couperait tous vos projets d'un coup. Chaque projet reçoit **sa propre clé**. Chez un expéditeur qui sait limiter une clé à l'envoi (Resend, par exemple), Hypervibe la fabrique et la range sans jamais l'afficher. Chez Brevo, cette clé est une application d'envoi du projet, faite par Hypervibe, qui ne sait qu'envoyer : elle n'ouvre ni les contacts, ni les campagnes, ni le compte. Chez Scaleway, c'est une application propre au projet, autorisée à envoyer depuis le Project Scaleway du projet, et rien d'autre. Un projet mis en place avec une version précédente, qui tient encore une clé d'API Brevo, se voit proposer le passage au prochain `/add-email`, sans coupure de ses emails. Si Brevo refusait un jour de faire l'application, la clé serait créée par vous dans son tableau de bord, une fois que la personne qui gère le compte l'a accepté par écrit, et collée dans une fenêtre masquée.
{{/callout}}

## Comment ça se passe

1. **L'expéditeur** : comme ci-dessus. Si le projet envoie déjà, un menu vous propose de changer l'adresse d'expédition, le destinataire, de créer une page `/contact`, ou de tout refaire, sans changer d'expéditeur.

2. **Le compte de l'expéditeur** : sa clé de compte, rangée dans votre coffre-fort, sert à Hypervibe (fabriquer la clé du projet, lire vos quotas) et ne va jamais dans un projet. Si elle manque, la skill vous guide pour la créer et la ranger.

3. **Le code** : le SDK de l'expéditeur quand son code en a besoin (celui de Brevo n'en a pas), un fichier `src/server/mail.ts` avec une fonction `sendMail()` et ses garde-fous (dont l'échappement que réclame Brevo, qui interprète en silence tout `{{` d'un email), et, quand l'envoi sert à un formulaire de contact et que le projet a déjà sa limite de débit, un routeur tRPC `contact` pour le formulaire (anti-spam, limite de débit, nettoyage des champs) ; sinon, la page de contact l'ajoute plus tard.

4. **La clé propre au projet** : fabriquée par Hypervibe, ou créée par vous selon l'expéditeur (voir l'encadré), rangée dans l'environnement du projet (`.env` et l'hébergeur du site), jamais affichée.

5. **La politique de confidentialité** : l'expéditeur rejoint la liste des sous-traitants de votre site.

6. **Une adresse sur votre domaine (optionnel)** : Hypervibe déclare votre domaine chez l'expéditeur, publie dans sa zone les enregistrements qu'il demande (jamais un second SPF, un second DMARC ni une seconde clé DKIM, qui rendraient les deux invalides ; un DMARC d'observation si le domaine n'en a aucun, et celui que demande l'expéditeur posé lui aussi en observation, `p=none`), attend que l'expéditeur dise le domaine vérifié (jamais avant), pose l'adresse d'expédition, vous envoie un message d'essai pour vérifier comment il est signé, puis limite la clé du projet à ce domaine. Si le DNS du domaine est géré ailleurs, les enregistrements vous sont donnés, un par un, à ajouter à la main.

7. **Page de contact (optionnel)** : un formulaire `/contact` complet (Nom, Email, Message, react-hook-form + zod, responsive). Il vous demande où les messages doivent arriver, de préférence une vraie boîte plutôt qu'une adresse que votre domaine ne fait que relayer ailleurs (ce relais peut les envoyer dans les indésirables) : si vous tenez à une telle adresse, il vous le redit une fois, puis la garde.

## Ce que ça crée pour vous

- La **clé d'envoi propre au projet** (jamais celle de votre compte), dans `.env` et chez l'hébergeur du site
- Le SDK de l'expéditeur, `src/server/mail.ts` avec `sendMail()` et son échappement, un routeur tRPC `contact` (pour un formulaire de contact)
- Les variables d'expédition que déclare l'expéditeur (`RESEND_FROM_EMAIL` chez Resend, `BREVO_SENDER_EMAIL` et `BREVO_SENDER_NAME` chez Brevo, `SCALEWAY_TEM_FROM_EMAIL` et `SCALEWAY_TEM_FROM_NAME` chez Scaleway)
- Les règles propres au service d'envoi (chez Brevo, le piège du templating silencieux), dans le bloc de règles que le plugin tient dans le `CLAUDE.md` de votre projet, et qu'il met à jour
- Si vous le souhaitez : votre **domaine vérifié chez l'expéditeur**, ses enregistrements dans la zone, inscrits au manifeste du projet
- Si vous le souhaitez : une **page `/contact`** complète et fonctionnelle

## Prérequis

- Le projet doit être en Next.js avec tRPC (typiquement initialisé par `/bootstrap`)
- Un compte chez l'expéditeur, sa clé rangée dans le **coffre-fort** (`/add-email` vous guide si elle manque)
- Pour une adresse à votre domaine : le domaine connecté (`/add-domain`), ou son DNS géré ailleurs (les enregistrements vous sont alors donnés)

## Astuces

{{callout:warning|Resend - adresse de test = vous seul recevez les emails}}
Tant qu'aucun domaine n'est vérifié, l'adresse d'expédition est l'adresse de test de Resend (`onboarding@resend.dev`). Avec elle, **les emails ne peuvent partir que vers VOTRE propre adresse** (celle de votre compte Resend). C'est parfait pour vérifier que tout marche, pas pour écrire à vos utilisateurs : pour ça, une adresse à votre domaine (Hypervibe vous la propose à la fin de la skill).
{{/callout}}

{{callout:warning|Brevo - un expéditeur actif}}
Chez Brevo, l'adresse d'expédition (`BREVO_SENDER_EMAIL`) doit être un **expéditeur actif**. Hypervibe le crée par l'API de Brevo quand votre compte ne l'a pas, et lit son état : sur un domaine que Brevo a authentifié, il est actif tout de suite ; sinon, Brevo envoie un message de confirmation à cette adresse, à ouvrir une fois. Sans expéditeur actif, les emails partent en erreur silencieuse : Brevo accepte la requête mais ne livre pas.
{{/callout}}

{{callout:warning|Scaleway n'envoie que depuis un domaine vérifié}}
Scaleway Transactional Email n'a pas d'adresse de test : le projet envoie depuis une adresse de son domaine, une fois que Scaleway a vérifié ses enregistrements (SPF, DKIM). Hypervibe les écrit là où vit le DNS du domaine, et n'ajoute jamais le MX de Scaleway à côté de celui du domaine quand il reçoit déjà du courrier.
{{/callout}}

{{callout:tip|Plans gratuits}}
Relevé le 14 octobre 2026 : sur le plan gratuit de Resend, 3 000 emails par mois et 100 par jour ; sur celui de Brevo, 300 emails par jour. Relevé le 26 novembre 2026 : sur le plan Essential de Scaleway, 300 emails par mois offerts, puis 0,25 EUR les 1 000. Largement suffisant pour démarrer. Les plans changent : `/add-email` donne les chiffres à jour d'un expéditeur, datés, et `/quotas` vous dit où vous en êtes.
{{/callout}}

{{callout:warning|Projets mis en place avant la version 3.4.16}}
Ils peuvent tenir la clé de votre compte d'envoi elle-même. Relancez `/add-email` dans chacun : il le remarque et donne au projet sa propre clé. Une fois que chaque projet a la sienne, renouvelez la clé du compte dans le tableau de bord de l'expéditeur et rangez la nouvelle dans votre coffre-fort : Hypervibe la repose aussi sur l'horloge partagée, qui garde une copie de la clé du compte pour envoyer vos alertes de quotas. Les anciennes copies de la clé du compte (dans des fichiers `.env`, chez l'hébergeur, dans des enregistrements) cessent alors de marcher.
{{/callout}}

{{callout:info|Changer d'expéditeur}}
Pour passer d'un expéditeur à l'autre : supprimez `src/server/mail.ts` et `src/server/api/routers/contact.ts`, relancez `/add-email` et choisissez l'autre. Le projet y reçoit une clé à lui ; celle qu'il avait chez l'ancien expéditeur se révoque ensuite (Claude le fait par la façade d'envoi, et seulement pour une clé que le manifeste du projet lui attribue).
{{/callout}}
