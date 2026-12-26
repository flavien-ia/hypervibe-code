# /add-storage

Ajoute le **stockage de fichiers** (images, PDF, vidéos, documents) à votre app, dans un espace gardé **dans l'Union européenne** par défaut. Le fournisseur par défaut est Cloudflare R2 ; une autre pile peut en utiliser un autre.

## Quand l'utiliser

- Vos utilisateurs doivent pouvoir **envoyer** des fichiers (photo de profil, photos de produits, documents, exports)
- Vous voulez garder des images et les afficher publiquement (par exemple un site qui vend des produits avec des galeries)
- Vous voulez offrir des **téléchargements privés** (rapports, factures, contrats)

## Comment ça se passe

1. **Vérification** : si le stockage est déjà en place sur le projet, Hypervibe Code vous propose un menu pour changer d'espace de stockage, refaire les clés, servir les fichiers depuis votre propre domaine, ou déplacer les fichiers dans l'Union européenne s'ils n'y sont pas.

2. **Votre compte** : Hypervibe vérifie que votre compte de stockage est connecté à votre ordinateur, et que sa clé a les droits qu'il faut. Sinon, il vous renvoie vers `/start-hypervibe-code`. Si le service n'a jamais été activé sur ce compte, il vous guide pour l'activer.

3. **Ce que vous allez stocker** : Hypervibe vous demande **ce que vos utilisateurs vont envoyer** (photos de profil, photos de produits, documents, exports, autre). Selon votre réponse, il choisit un espace **public** (une adresse directe pour chaque fichier) ou **privé** (des adresses temporaires, données seulement à qui a le droit).

4. **Le coût annoncé d'abord** : Hypervibe vous dit ce que coûte le stockage chez votre fournisseur avant de créer quoi que ce soit : son plan gratuit quand il en a un, sinon un ordre de grandeur, avec la date à laquelle le prix a été relevé.

5. **Création de l'espace de stockage** : un espace `<projet>-assets` (un « bucket ») est créé **dans l'Union européenne** (les fichiers n'en sortent jamais), et noté dans le projet avec cet emplacement. S'il est privé, il est réglé pour accepter les envois depuis votre site. S'il est public, son adresse vous est donnée, avec le conseil de passer par votre propre domaine avant d'ouvrir le site au public quand cette adresse est une adresse d'essai.

6. **Le code** : Hypervibe installe ce qu'il faut à votre projet et crée le fichier `src/server/storage.ts`, avec des fonctions prêtes à l'emploi pour envoyer, supprimer et retrouver un fichier.

7. **Les réglages du projet** : l'adresse du stockage et le nom de l'espace sont écrits dans le fichier local de votre projet et chez votre hébergeur (Vercel, par défaut).

8. **Les deux clés du site** : le site a ses propres clés, limitées à ce seul espace. Quand votre fournisseur le permet, Hypervibe les crée lui-même, sans rien vous faire cliquer, vérifie qu'elles ouvrent bien cet espace et aucun autre, puis les range dans le projet. Si elles ont une date de fin, il vous prévient par mail un mois avant. Ailleurs, vous les créez vous-même, guidé pas à pas, puis vous **tapez les deux valeurs dans une fenêtre masquée**. Dans les deux cas, elles vont directement dans le projet et chez l'hébergeur, sans jamais passer par la conversation.

9. **Vérification** : Hypervibe s'assure que l'espace répond vraiment avec ces clés avant de dire que tout fonctionne.

10. **L'interface (si vous le voulez)** : Hypervibe vous propose de construire l'écran adapté à votre cas (champ d'envoi, aperçu, galerie, liste personnelle de fichiers), avec la vérification de qui a le droit de voir quoi.

## Ce que ça crée pour vous

- Un **espace de stockage** à votre nom (`<projet>-assets`), dans l'Union européenne
- Les réglages du stockage (son adresse, son nom, les deux clés du site) dans le fichier local du projet et chez votre hébergeur
- `src/server/storage.ts`, avec les fonctions prêtes à l'emploi
- Si vous le voulez : l'interface (envoi, galerie, liste de fichiers)

## Prérequis

- Le projet doit être un projet Next.js (typiquement créé par `/bootstrap`)
- Votre compte de stockage connecté à votre ordinateur (`/start-hypervibe-code` s'en occupe)

## Astuces

{{callout:tip|Ce que ça coûte}}
Avec le fournisseur par défaut (Cloudflare R2), le plan gratuit couvre 10 Go de fichiers par mois, et le téléchargement des fichiers n'est pas facturé ; une carte bancaire est demandée à l'activation, sans débit tant que vous restez dans le gratuit. Avec le stockage de la pile européenne, il n'y a pas de plan gratuit : vous payez ce que vous utilisez, quelques centimes par mois pour les fichiers d'un site ordinaire. Dans tous les cas, Hypervibe vous donne le chiffre et sa date avant de créer l'espace.
{{/callout}}

{{callout:info|Public ou privé}}
**Public** : n'importe qui avec l'adresse peut télécharger le fichier (photos de profil, photos de produits, contenu éditorial, rien de confidentiel). **Privé** : chaque téléchargement passe par une adresse temporaire que votre site ne donne qu'à qui a le droit (factures, contrats, rapports nominatifs). Si vous hésitez, Hypervibe choisit « privé », plus sûr.
{{/callout}}

{{callout:warning|Qui a le droit de voir quoi}}
En privé, votre site doit vérifier que la personne qui demande un fichier en a bien le droit avant de lui donner son adresse. Si Hypervibe construit l'interface pour vous, ces vérifications y sont. Si vous écrivez votre propre code, ne les retirez pas.
{{/callout}}
