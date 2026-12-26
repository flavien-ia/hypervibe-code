# /new-email-address

Crée une **nouvelle adresse de réception** sur un domaine déjà connecté (par exemple `support@monsite.fr` redirigé vers votre Gmail).

## Quand l'utiliser

- Vous avez connecté votre domaine via `/add-domain` et vous voulez créer plusieurs adresses (`contact@`, `support@`, `hello@`, `info@`…)
- Vous voulez recevoir des emails sur votre domaine sans créer une vraie boîte mail
- Vous voulez créer un **catch-all** (`*@monsite.fr` qui redirige tout vers une seule boîte)

## Comment ça se passe

1. **Vérification de l'hébergeur de zone** (Cloudflare par défaut) : Hypervibe Code vérifie que sa clé répond. Sinon, elle vous renvoie vers `/start-hypervibe-code`.

2. **Identification du domaine** : Hypervibe regarde dans le `CLAUDE.md` de votre projet pour récupérer le domaine déjà connecté. Si elle ne le trouve pas, elle vous le demande.

3. **Activation du routage d'emails** sur la zone de votre domaine (sans effet s'il est déjà actif). Au premier passage, l'hébergeur de zone ajoute lui-même les enregistrements MX et SPF nécessaires. Si votre domaine reçoit déjà son courrier chez un fournisseur de messagerie (Google Workspace, Microsoft 365...), rien n'est activé : le routage lui prendrait son courrier, et l'adresse se crée chez ce fournisseur.

4. **Préfixe de l'alias** : Hypervibe vous demande le préfixe que vous voulez (la partie avant le `@`), par exemple `support`, `hello`, `info`, `contact`, `bonjour`, `moi`. Vous pouvez aussi répondre `*` ou "toutes" pour créer un catch-all.

5. **Destination** :
  - Si Hypervibe a déjà été appelée depuis `/add-domain` et que vous avez fourni une adresse de destination, elle est réutilisée.
  - Sinon, Hypervibe liste vos destinations déjà vérifiées (s'il y en a) et vous propose de les réutiliser, ou d'en ajouter une nouvelle.
  - Si c'est une nouvelle destination, l'hébergeur de zone lui envoie un email de vérification, vous devez cliquer sur le lien dans votre boîte mail, puis dire à Hypervibe "c'est fait".

6. **Création de la règle** : Hypervibe crée la règle de redirection, la relit, et l'inscrit au manifeste du projet (`/delete-project` saura la montrer). À partir de maintenant, les emails reçus sur `<préfixe>@<domaine>` sont redirigés instantanément vers votre boîte cible.

7. **Test** : Hypervibe vous propose de tester en envoyant un email vers la nouvelle adresse depuis une autre boîte. Si plusieurs adresses à créer, Hypervibe reboucle pour gagner du temps.

## Ce que ça crée pour vous

- Une **nouvelle règle de redirection** chez l'hébergeur de zone (Cloudflare Email Routing par défaut), inscrite au manifeste du projet
- Si c'est la première fois sur ce domaine : **le routage activé**, et ses enregistrements MX/SPF posés automatiquement
- Si c'est une nouvelle destination : un email à vérifier dans votre boîte

## Prérequis

- Votre domaine doit déjà être servi par l'hébergeur de zone (typiquement après `/add-domain`)
- L'hébergeur de zone connecté à votre ordi (`/start-hypervibe-code` s'en occupe)

## Astuces

{{callout:tip|Catch-all = utile pour ne rien rater}}
Si vous voulez **tout recevoir** sur votre domaine (`n'importe.quoi@monsite.fr` → votre boîte), répondez `*` quand Hypervibe vous demande le préfixe. C'est pratique si vous donnez votre adresse sous différentes formes à différents services (`amazon@monsite.fr` pour Amazon, `netflix@monsite.fr` pour Netflix, etc.). Vous savez instantanément qui a partagé votre email si vous recevez du spam.
{{/callout}}

{{callout:info|Vous répondez depuis votre boîte habituelle}}
Email Routing ne **reçoit** que les emails. Pour **envoyer** depuis votre domaine (`contact@monsite.fr`), il faut configurer un service comme Resend (`/add-email`) ou ajouter votre domaine dans Gmail/Outlook comme alias d'envoi.
{{/callout}}

{{callout:warning|Vérifiez vos spams au premier ajout}}
La première fois que vous utilisez une destination, Cloudflare envoie un email de vérification, il atterrit parfois dans le dossier spam de votre boîte mail. Pensez à vérifier avant de dire à Hypervibe "c'est fait", sinon la règle ne fonctionnera pas.
{{/callout}}

{{callout:warning|Pas sur la pile européenne}}
Cette commande s'appuie sur un service qui redirige les adresses d'un domaine vers une boîte existante. La pile européenne n'en a pas : votre domaine reste chez son registrar. Hypervibe vous le dit dès le début, et vous indique quoi faire à la place : ouvrir une boîte chez votre registrar ou chez un fournisseur de mail, ou utiliser la redirection de courrier que beaucoup de registrars proposent.
{{/callout}}
