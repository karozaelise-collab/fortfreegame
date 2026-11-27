# Portail de formation UQTR × SIGMA

Portail web de formation avec accès par code d’équipe, ressources pédagogiques et organisation interne. Les ressources et fichiers joints sont enregistrés dans PostgreSQL (`portal_items`), et non dans le système de fichiers éphémère du serveur web.

## Développement

- Node.js 18 ou plus récent
- PostgreSQL
- Variables d’environnement : `DATABASE_URL`, `SITE_ACCESS_CODE`, `SESSION_SECRET` (au moins 32 caractères aléatoires)

```sh
npm install
DATABASE_URL='postgresql://localhost/formation' SITE_ACCESS_CODE='code-a-configurer' SESSION_SECRET='remplacer-par-une-cle-aleatoire-de-32-caracteres-minimum' npm start
```

Le serveur crée automatiquement la table et l’index nécessaires au démarrage. Les fichiers joints (limite actuelle : 1 Mo par fichier) sont également conservés dans PostgreSQL. Le démarrage échoue explicitement si la base ou les secrets obligatoires ne sont pas configurés.

## Déploiement sur Render

1. Créez une base **Render PostgreSQL** et choisissez une région adaptée. Consultez la durée de conservation, la politique de sauvegarde et le coût associés au plan choisi : ces caractéristiques varient selon le plan Render.
2. Créez ou configurez le service **Web Service** Node. Branche : `feature/uqtr-sigma-formation-portal`; commande de build : `npm install`; commande de démarrage : `npm start`.
3. Dans les variables d’environnement du Web Service, ajoutez :
   - `DATABASE_URL` : URL **Internal Database URL** de la base PostgreSQL Render (ne la publiez pas et ne la commitez jamais).
   - `SITE_ACCESS_CODE` : code fort communiqué uniquement aux membres autorisés.
   - `SESSION_SECRET` : secret aléatoire d’au moins 32 caractères, par exemple généré avec `openssl rand -hex 32`.
   - `NODE_ENV` : `production`.
4. Déployez. Le serveur vérifie la connexion et crée automatiquement le schéma au premier démarrage.
5. Vérifiez la persistance : ajoutez une ressource, redémarrez ou redéployez le Web Service, puis reconnectez-vous pour confirmer qu’elle est toujours présente.

Ne mettez jamais les valeurs réelles des secrets ou de `DATABASE_URL` dans ce dépôt, dans le navigateur ou dans un ticket. Une base persistante ne remplace pas une sauvegarde : activez et vérifiez des sauvegardes adaptées au plan choisi, et exportez périodiquement les données si une copie indépendante est nécessaire.

## Migration depuis l’ancien fichier JSON

Au démarrage, si `data/portal.json` est présent et lisible dans l’environnement, ses ressources sont importées avec leurs identifiants dans PostgreSQL. La migration est idempotente et ne supprime pas le fichier source. Après déploiement, vérifiez les données avant de retirer l’ancien fichier ou son disque persistant.

## Limites de sécurité à connaître

Le nom/prénom et le code d’accès partagé n’établissent pas l’identité de chaque personne ; la liste des sessions est en mémoire et les utilisateurs sont déconnectés lors d’un redémarrage. Pour des dossiers sensibles, utilisez une authentification individuelle approuvée par votre établissement et vérifiez les exigences de protection des données applicables. PostgreSQL rend les enregistrements persistants, mais la disponibilité et la récupération après incident dépendent du plan et des sauvegardes réellement configurés chez l’hébergeur.
