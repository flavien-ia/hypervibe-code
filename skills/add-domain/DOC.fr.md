# /add-domain

Connecte un **nom de domaine personnalisé** à votre app : `monsite.fr` au lieu de l'adresse que l'hébergeur lui donne (`monsite.vercel.app`, par exemple).

## Quand l'utiliser

- Vous voulez que votre site soit accessible sur **votre propre adresse** (plus pro, mieux référencé, plus crédible)
- Vous venez d'acheter un domaine et vous voulez le connecter à votre projet
- Votre site vitrine vit déjà ailleurs, et vous voulez mettre l'app sur un **sous-domaine** (`app.monsite.fr`)
- Vous voulez aussi recevoir des emails sur votre domaine (`contact@monsite.fr`) sans créer une vraie boîte mail

## Comment ça se passe

Trois acteurs, que Hypervibe Code fait travailler ensemble : **le registrar** (là où le domaine est acheté), **l'hébergeur de zone** (celui qui répond aux questions DNS du domaine, Cloudflare par défaut) et **l'hébergeur du site** (Vercel par défaut). Les valeurs viennent toujours de l'hébergeur du site : rien n'est tapé de mémoire.

1. **Domaine acheté ou non ?** Si vous n'en avez pas encore, Hypervibe vous recommande Hostinger (UI/support FR, .fr pris en charge, automatisation facile). Si vous êtes en Suisse, ou si vous voulez un domaine en `.ch`, elle vous propose aussi **Infomaniak** (registrar suisse, infrastructure en Suisse).

2. **Domaine ou sous-domaine ?** Pour un sous-domaine (`app.monsite.fr`), rien ne bascule : un seul enregistrement est posé chez celui qui sert déjà la zone du domaine, par son API quand Hypervibe en a un module, sinon dicté pour que vous l'ajoutiez ; l'hébergeur du site le vérifie ensuite quand Hypervibe y rattache le nom. Les étapes 3 à 6 ne concernent que le domaine entier.

3. **Qui fait quoi aujourd'hui** : Hypervibe identifie le registrar du domaine et l'hébergeur qui sert sa zone, en lisant le DNS public. Elle gère par leur API Hostinger, OVH, Namecheap, Gandi, Porkbun et LWS, et vous guide à la main chez Infomaniak, IONOS, Squarespace et GoDaddy, dont l'API ne permet pas cette opération.

4. **La zone** : Hypervibe vérifie la clé de l'hébergeur de zone (sinon elle vous renvoie vers `/start-hypervibe-code`), puis trouve ou crée la zone de votre domaine et récupère ses **serveurs de noms**.

5. **Reprise de ce que porte déjà le domaine** : avant la bascule, Hypervibe relève ce que votre domaine porte déjà (sa messagerie, ses vérifications, un blog ou une boutique sur un sous-domaine) et le recopie dans la nouvelle zone : votre courrier continue d'arriver. Si quelque chose n'a pas pu être relu, la bascule attend. Si le domaine est **signé** (DNSSEC), elle attend aussi que vous ayez coupé la signature chez le registrar (Hypervibe dit où elle se trouve d'ordinaire : les réglages DNSSEC, ou DS, du domaine) et que le registre l'ait retirée : basculer un domaine signé le rendrait injoignable.

6. **Changement des serveurs de noms chez le registrar** : par son API quand il en a une (avec votre clé rangée dans votre coffre-fort ; chez LWS, vous autorisez en plus une fois l'adresse de votre ordinateur), sinon à la main, instructions claires fournies.

7. **Le site sur le domaine** : Hypervibe rattache le domaine au site chez son hébergeur, et `www` avec une redirection permanente vers le domaine. Elle écrit dans la zone les enregistrements que l'hébergeur lui rend, et les relit. Ils sont inscrits dans le manifeste du projet : `/delete-project` saura les montrer un par un.

8. **L'adresse du site dans le code** : l'adresse publique du projet est mise à jour partout (sitemap, métadonnées, JSON-LD, robots.txt, pages légales), ce qui compte pour le SEO.

9. **Les emails (optionnel)** : pour recevoir sur votre domaine, Hypervibe délègue à `/new-email-address` (par exemple `contact@monsite.fr` → votre Gmail). Si votre domaine reçoit déjà son courrier chez un fournisseur de messagerie (Google Workspace, Microsoft 365...), elle n'y touche pas : l'adresse se crée chez ce fournisseur. Pour envoyer depuis votre domaine, elle passe la main à `/add-email`.

10. **Les tâches planifiées suivent** : celles que l'horloge du projet appelle sont réinscrites sur la nouvelle adresse du site.

11. **Commit + déploiement** : les modifications de code sont commitées et poussées pour redéployer.

## Ce que ça crée pour vous

- La **zone** de votre domaine chez l'hébergeur de zone, les serveurs de noms du registrar pointant dessus (ou, pour un sous-domaine, un seul enregistrement là où la zone est déjà servie)
- Les **enregistrements** que l'hébergeur du site demande, écrits, relus et inscrits au manifeste du projet
- Le domaine **et `www`** rattachés au site, avec certificat HTTPS automatique
- L'adresse du site mise à jour chez l'hébergeur et dans le code source (votre `.env` local garde l'adresse de développement, pour que ce que vous testez sur votre ordinateur y reste)
- Si vous le voulez : la **réception d'emails** sur votre domaine, et leur **envoi** depuis votre domaine

## Prérequis

- Un projet déployé (typiquement par `/bootstrap`)
- L'hébergeur de zone connecté à votre ordi (`/start-hypervibe-code` s'en occupe)
- Un nom de domaine (acheté maintenant ou déjà existant)

## Astuces

{{callout:tip|Propagation DNS = entre 5 min et 24h}}
Après le changement des serveurs de noms, le DNS peut mettre **5 à 30 minutes** (et rarement jusqu'à 24h) pour se propager partout dans le monde. Ne paniquez pas si votre site n'est pas immédiatement accessible, patience. Ça arrive. Le certificat HTTPS est posé automatiquement par l'hébergeur du site dès que le DNS est en place.
{{/callout}}

{{callout:warning|N'oubliez pas vos OAuth après changement de domaine}}
Si vous avez déjà configuré Google ou GitHub OAuth, vous devez **ajouter** la nouvelle URL de callback (`https://votre-domaine/api/auth/callback/google` ou `/github`) dans les consoles correspondantes. Sinon le login plante en prod avec `redirect_uri_mismatch`. Hypervibe vous le rappelle à la fin du processus.
{{/callout}}

{{callout:info|Recevoir sans vraie boîte mail}}
Le routage d'emails de l'hébergeur de zone (Cloudflare Email Routing par défaut) permet de recevoir des emails sur `contact@monsite.fr` (ou `support@`, `hello@`, etc.) et de les rediriger vers une boîte existante (Gmail, Outlook, etc.). C'est **gratuit**, et pas besoin de créer une vraie boîte mail. Vous répondez juste depuis votre boîte habituelle.
{{/callout}}

{{callout:info|Sur la pile européenne, votre domaine ne bouge pas}}
La pile européenne n'a pas de gestionnaire de DNS à part : votre domaine reste chez le registrar où vous l'avez acheté, avec ses réglages et son courrier. Hypervibe y écrit seulement ce dont votre site a besoin. Votre site répond sur `www.votredomaine.fr`, et l'adresse sans `www` y renvoie. Chez certains registrars, Hypervibe fait tout lui-même ; chez les autres, il vous donne une seule liste à recopier dans votre espace client, puis vérifie que tout répond. Rien à payer en plus de votre domaine.
{{/callout}}
