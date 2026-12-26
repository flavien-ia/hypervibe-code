# /add-module

Branche un **service que Hypervibe Code ne connaît pas** : un autre expéditeur d'emails, un autre hébergeur, un autre stockage. Claude écrit le module qui parle à ce service, le vérifie, et ne l'active qu'avec votre accord. Cette possibilité est **expérimentale** : ce module est le vôtre, et vous êtes le premier à l'essayer.

## Quand l'utiliser

- Vous avez déjà un compte chez un service que le plugin ne propose pas (« je veux envoyer mes emails avec Mailjet »)
- Votre entreprise impose un fournisseur
- Une mise à jour du plugin vous a dit qu'un de vos modules est à adapter

Cela marche pour les emails, l'IA, le stockage de fichiers, la base de données, l'hébergement, le dépôt de code, les tâches planifiées et le DNS.

## Comment ça se passe

1. **Votre besoin** : vous dites quel service vous voulez, et pour quoi faire. Si le plugin sait déjà le faire, Claude vous le dit et il n'y a rien à écrire.

2. **L'écriture** : Claude lit la documentation officielle du service et écrit le module. Ce que le service ne permet pas d'automatiser est écrit comme un geste à faire à la main, avec le mode d'emploi.

3. **Le contrôle** : le module est vérifié à part, dans un espace où il ne peut rien modifier sur votre ordinateur.

4. **Votre accord** : Claude vous montre à quelles adresses le module parle, quelles clés de votre coffre il lit et ce qui reste à la main. Rien ne tourne avant votre oui.

5. **L'essai réel** : vous tapez la clé du service dans une fenêtre masquée, puis Claude essaie le module, d'abord en lecture, puis sur un petit exemple.

6. **Le choix** : vous l'utilisez pour un seul projet, ou pour tous vos nouveaux projets.

## Ce que ça crée pour vous

- Un module à vous, rangé sur votre ordinateur **en dehors du plugin** : une mise à jour ne l'efface jamais
- Sa fiche : le compte à ouvrir, la clé à créer, le coût avec sa date
- La clé du service dans votre coffre

## Prérequis

- Un compte chez le service
- Votre coffre en place (`/start-hypervibe-code` s'en occupe)

## Astuces

{{callout:warning|Un module est un programme}}
Une fois approuvé, un module tourne avec vos droits, comme tout logiciel que vous installez. N'approuvez pas un module trouvé sur internet ou reçu de quelqu'un sans le relire avec Claude. Un projet que vous téléchargez ne peut jamais en activer un.
{{/callout}}

{{callout:info|Votre accord vaut pour une version précise}}
Si un fichier du module change, il cesse de servir jusqu'à votre nouvel accord. Et si une mise à jour du plugin demande davantage à vos modules, vous en êtes prévenu : aucun autre service ne prend sa place en silence.
{{/callout}}

{{callout:tip|Revenir en arrière}}
Demandez à Claude de revenir au service d'avant, ou de retirer votre module. Il est mis de côté, jamais détruit, et rien n'est supprimé chez le service lui-même.
{{/callout}}

{{callout:info|Ce qui reste fermé}}
Le coffre et le registraire de votre nom de domaine n'acceptent pas de module personnel. Le coffre ouvre toutes vos clés : aucun code extérieur n'y entre.
{{/callout}}
