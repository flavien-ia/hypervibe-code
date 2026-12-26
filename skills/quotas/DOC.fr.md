# /quotas

Affiche où en est votre consommation sur chaque service face aux plafonds des plans gratuits. Pratique pour anticiper un dépassement sans ouvrir le tableau de bord de chaque service (la base, le stockage, l'hébergement, l'horloge, l'expéditeur d'emails : Neon, Cloudflare, Vercel, Resend ou Brevo par défaut).

## Quand l’utiliser

- Vous voulez **anticiper un dépassement** de quota et basculer sur un plan payant à temps
- Vous voulez **comprendre** où en sont vos forfaits gratuits (sans devoir ouvrir 6 dashboards séparés)
- Vous voulez vérifier après une montée en charge (par ex. un lancement de produit) qu’aucun service n’est en limite

## Comment ça se passe

1. **Lancement du script** : Hypervibe Code interroge en parallèle chaque service de votre pile, par sa façade. Ça prend quelques secondes.

2. **Récupération des données** : pour chaque service, Hypervibe lit :
  - **La base de données** (Neon, par exemple) : les projets, le stockage et le calcul de chacun, face aux plafonds de son plan, relevés et datés (le stockage lu là où le fournisseur le mesure, sur les branches de chaque projet chez Neon)
  - **Le stockage de fichiers** (Cloudflare R2, par exemple) : le volume stocké et les opérations, et la taille de chaque bucket
  - **L’horloge des tâches planifiées** : ses appels et ses places
  - **Le service d’envoi** (Resend ou Brevo, par exemple) : les emails envoyés aujourd’hui et ce mois, face aux plafonds de son plan, relevés et datés
  - **L’hébergement du site** (Vercel, par exemple) : les déploiements du mois et les sites ; le trafic et le calcul se lisent sur sa page de consommation, donnée en lien

3. **Affichage en tableau** : chaque métrique a :
  - **Utilisation** vs **plafond** (par ex. *"0,247 Go / 1 Go (24,7 %)"*)
  - **Verdict emoji** : ✅ (sous 70 %), ⚠️ (70-90 %), 🔴 (90 %+), et ❓ pour un chiffre qui n’a pas pu être lu : jamais un 0 % vert
  - **Projection** quand applicable (par ex. *"Au rythme actuel, vous atteindrez le plafond dans 18 jours"*)

4. **Breakdown détaillé** : pour Neon (qui a des quotas **par projet**), Hypervibe affiche aussi le détail par projet, pour identifier exactement lequel consomme le plus. Pour le stockage de fichiers, quand il approche de son plafond, il nomme vos trois plus gros buckets, avec leur taille et leur nombre de fichiers (en lecture seule : rien n’est supprimé).

5. **Conseils** : pour chaque verdict ⚠️ ou 🔴, Hypervibe propose des actions concrètes (alléger le projet, passer au plan supérieur, etc.).

6. **Le coût du mois, si vous le demandez** : demandez combien ça vous coûte et Hypervibe ajoute une estimation limitée à ce qu’il peut lire ou calculer à coup sûr : la facturation de l’hébergeur sur un plan payant (avec le mois à ce rythme), le stockage de fichiers au-delà de son forfait gratuit, le plan gratuit de la base à 0 $. Il nomme ce qu’il ne compte pas (l’abonnement de l’horloge, les forfaits des services d’envoi). Une estimation, jamais la facture.

7. **Surveillance quotidienne (vérifiée au passage)** : pendant qu’elle y est, Hypervibe s’assure que votre surveillance quotidienne de quotas est en place : un petit job sur votre **horloge partagée** (celle qui exécute aussi vos tâches planifiées et vos sauvegardes de base) vérifie chaque jour votre stockage de fichiers et votre base de données, et vous envoie un email quand vous approchez de ce que vos offres gratuites permettent. Aucune machinerie à part.

8. **Le veilleur de l’horloge** : Hypervibe vérifie aussi que quelque chose surveille votre horloge : un automatisme dans un dépôt privé à lui sur votre compte chez la forge (GitHub, par défaut), qui lit l’horloge avec une clé qui ne peut que la lire, pour que la forge vous prévienne si elle se tait. Si le veilleur alerte, ou s’il n’y en a pas, le rapport le dit, et Hypervibe propose de le mettre en place (jamais sans votre accord).

## Ce que ça crée pour vous

- Un **rapport tableau** avec votre consommation actuelle sur les 6 services principaux
- Une vue **par projet** quand c’est pertinent (Neon notamment)
- Des **recommandations** pour anticiper un dépassement
- Aucune modification de vos comptes ou forfaits : le rapport est en lecture seule. La seule chose que `/quotas` peut mettre en place (la première fois), c’est le **job de surveillance quotidienne** sur votre horloge partagée, pour être prévenu par email entre deux rapports

## Prérequis

- Les services concernés doivent être connectés à votre ordi (via `/start-hypervibe-code` ou via les clés API user-scope)
- Vous pouvez lancer `/quotas` depuis n’importe quel dossier, c’est une vue **compte-wide**, pas projet-spécifique

## Astuces

{{callout:tip|Lancez tous les mois}}
Un coup d’œil régulier (chaque début de mois) vous évite la mauvaise surprise du dépassement. C’est particulièrement utile pour la base (ses plafonds sont souvent par projet) et pour l’envoi d’emails (le quota mensuel passe vite avec plusieurs apps). Et entre deux rapports, la surveillance quotidienne sur votre horloge partagée garde un œil sur votre stockage pour vous.
{{/callout}}

{{callout:info|Plans gratuits = vraiment confortables}}
Pour la grande majorité des projets perso ou petit business, vous resterez bien en dessous des plafonds gratuits. Hypervibe le précise dans le rapport quand un service est *très* loin de la limite (par ex. *"vous utilisez 2 % de Cloudflare R2, vous êtes tranquille pour des années"*).
{{/callout}}

{{callout:warning|Neon = plafonds par projet}}
Particularité Neon : le 1 Go de stockage et les 100h de calcul sont **par projet**, pas par compte, et le stockage a aussi un plafond sur tout le compte : 20 Go pour tous les projets ensemble. **Chaque projet** ne doit pas dépasser 1 Go. Hypervibe affiche le breakdown par projet pour identifier celui qui est en train de saturer.
{{/callout}}
