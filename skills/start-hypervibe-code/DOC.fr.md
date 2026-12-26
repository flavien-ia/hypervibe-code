# /start-hypervibe-code

Prépare votre ordinateur pour qu'il puisse créer des applications avec Hypervibe.

## Quand l'utiliser

C'est la **toute première commande** à lancer après avoir installé le plugin. Vous pouvez la relancer à tout moment : elle regarde où vous en êtes et reprend là, sans rien vous redemander.

## Comment ça se passe

1. **Les bases de l'ordinateur** : si Node.js, Git ou pnpm manquent, ils sont installés tout seuls, avec une protection qui empêche d'enregistrer une clé par erreur dans votre code.
2. **Votre pile** : c'est l'ensemble des services sur lesquels tourneront vos projets. Un hébergeur met le site en ligne, une base de données garde vos informations, un stockage garde vos fichiers, une horloge lance les tâches planifiées, une forge garde votre code, un service d'envoi s'occupe des emails. Sans rien préciser, vous avez la pile par défaut (GitHub, Vercel, Neon, Cloudflare). Si la page de téléchargement vous a donné une ligne comme `/start-hypervibe-code pile=euro`, vous aurez la pile européenne, décrite plus bas.
3. **Votre coffre-fort** : un endroit chiffré où sont rangées vos clés d'accès. Vous choisissez un mot de passe maître, à noter hors ligne : personne ne peut le retrouver à votre place.
4. **La liste de ce qu'il faut préparer** : avant de vous demander quoi que ce soit, Hypervibe Code vous dit quels comptes il vous faut, lesquels demandent un moyen de paiement, un ordre de grandeur de ce que chaque service coûte (avec la date à laquelle le prix a été relevé), et le temps que la mise en place prend.
5. **Un service après l'autre** : pour chaque service de votre pile, Hypervibe vérifie s'il est prêt. S'il ne l'est pas, vous êtes guidé pas à pas : ouvrir le compte, créer une clé d'accès, la coller dans une petite fenêtre masquée (jamais dans la conversation). Une clé qui sert plusieurs services se crée une seule fois, avec tous ses droits.
6. **Une vérification à chaque étape** : rien n'est dit « prêt » sur parole. Chaque clé est essayée, et ses droits sont relus chez le fournisseur quand il le permet. Ce qui n'a pas pu être vérifié vous est dit tel quel.
7. **Votre horloge partagée et son veilleur** : une seule horloge porte les tâches planifiées de tous vos projets (sauvegardes des bases, alertes, tâches). Hypervibe la met en place, puis vous propose une fois un veilleur, qui vous prévient si elle s'arrête un jour. Rien n'est posé sans votre accord.
8. **Les règles de Claude** : un petit fichier de règles (`~/.claude/CLAUDE.md`) est créé pour que Claude Code suive les mêmes habitudes sur tous vos projets (pas de mise en ligne sans votre accord, les clés au coffre, etc.).
9. **Les mises à jour** : si vous avez ajouté le plugin en téléversant son archive, une question vous demande si les nouvelles versions doivent s'installer toutes seules. Vous pouvez changer d'avis à tout moment.

## Ce que ça crée pour vous

- Node.js, pnpm et Git installés et opérationnels
- Votre coffre-fort, avec les clés de vos services : vous n'aurez plus à les retaper
- Chaque service de votre pile connecté et vérifié
- Votre horloge partagée, et son veilleur si vous l'avez accepté
- Un fichier de règles pour Claude Code (`~/.claude/CLAUDE.md`)

## Prérequis

Rien à installer avant. La liste exacte des comptes vous est donnée par la commande, avant qu'elle ne vous demande quoi que ce soit. En résumé :

- **Pile par défaut** : des comptes gratuits chez une forge (GitHub, par défaut), un hébergeur (Vercel, par défaut), un fournisseur de base de données (Neon, par défaut), Cloudflare pour les noms de domaine, les fichiers et l'horloge (une carte bancaire est demandée pour le stockage, sans débit tant que vous restez dans le gratuit), et un service d'envoi d'emails.
- **Pile européenne** : un compte Scaleway avec un moyen de paiement (pas de plan gratuit : vous payez ce que vous utilisez, quelques euros par mois pour un petit site) et un compte Brevo pour les emails. Aucun compte de plus pour votre nom de domaine : il reste chez le registrar où vous l'avez acheté.

{{callout:info|Pourquoi tous ces services}}
Pour créer une application complète, Hypervibe fait travailler ensemble plusieurs services : l'un garde le code, un autre met le site en ligne, un autre garde les données, un autre envoie les emails. La commande `/start-hypervibe-code` les connecte **une seule fois** : ensuite vous n'y pensez plus.
{{/callout}}

{{callout:warning|Ce que la pile européenne demande en plus}}
Votre site est construit chez l'hébergeur, par une tâche que Hypervibe lance depuis votre ordinateur : rien de plus à apporter. Mettre en ligne est donc un geste d'Hypervibe (il vous demande votre accord, comme pour un envoi de code), et non l'effet d'un `git push`. Une mise en ligne prend 3 à 8 minutes. Votre code vit sur votre ordinateur, et l'hébergeur garde une copie de chaque version mise en ligne : sauvegardez votre ordinateur. Pour revenir à la pile par défaut après un essai : `/start-hypervibe-code pile=perf` ; les projets créés entre-temps gardent leurs services. Votre nom de domaine reste chez son registrar, rien n'est déplacé : votre site répond sur `www.votredomaine.fr`, et l'adresse sans `www` y renvoie. Cette pile ne redirige pas d'adresses e-mail vers une boîte : pour recevoir du courrier à votre domaine, vous ouvrez une boîte chez votre registrar ou chez un fournisseur de mail. Le coffre-fort est chez Bitwarden (serveur européen).
{{/callout}}

{{callout:info|Si vous suivez une formation Hypervibe}}
Lancez la commande avec le code que vous donne votre module de formation (`/start-hypervibe-code hvi-…`). À la toute fin, et seulement si tout est au vert, `/start-hypervibe-code` prévient votre espace de formation que l'installation est faite : votre checklist se coche toute seule. Il n'envoie que ce code, rien d'autre sur vous ni sur votre ordinateur. Sans code, rien ne part.
{{/callout}}

{{callout:tip|Si quelque chose se passe mal}}
Une fenêtre fermée trop tôt, une connexion refusée, un compte pas encore ouvert : aucun problème. Relancez simplement `/start-hypervibe-code`. La commande retrouve ce qui est déjà en place et vous dit ce qui reste à faire. Et si un écran ne ressemble pas à ce qui est décrit, envoyez une capture d'écran à Claude : il vous dira où cliquer.
{{/callout}}
