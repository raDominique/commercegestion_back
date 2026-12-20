# Intégration front : nouveaux modules (spécification du 20/12/2026)

Cette note s'adresse au développeur front. Elle associe chaque nouvel écran du prototype à ses routes backend. Toutes les routes sont sous `/api/v1` et exigent le JWT. Les réponses suivent le format habituel `{ status, message, data, total, page?, limit? }`.

Le détail des champs est dans Swagger (`/swagger`, tags « Relations de garde », « Mes prix », « Mandats »).

## Codes d'erreur communs

| Code | Sens |
|---|---|
| 400 | Saisie invalide (message en français, à afficher tel quel) |
| 403 | Action interdite : mandat absent ou insuffisant, ou dépôt sans relation de garde |
| 404 | Ressource introuvable, ou appartenant à un autre membre |
| 409 | Transition d'état invalide. Le corps contient `code` (`RELATIONSHIP_NOT_PENDING`, `RELATIONSHIP_NOT_ACTIVE`, `RELATIONSHIP_HAS_BALANCES`, `RELATIONSHIP_ALREADY_EXISTS`, `MANDATE_INVALID_TRANSITION`) |

Les commandes utilisent `PATCH`, comme les conventions, et non `POST` comme le suggère la spécification.

---

## 1. Mes dépositaires / Mes déposants (F026 → F030)

### F026 « Demander à devenir déposant »

`POST /custody-relationships`

```json
{
  "custodianEmail": "depositaire@example.com",
  "scopeMode": "INCLUDE",
  "productIds": ["<id produit>", "<id produit>"],
  "sharingLevel": "MINIMAL",
  "shareSponsors": false,
  "consent": true,
  "message": "Bonjour…"
}
```

- `custodianId` peut remplacer `custodianEmail`. L'e-mail est comparé en minuscules : ne pas le forcer en majuscules.
- `scopeMode` vaut `ALL`, `INCLUDE` ou `EXCLUDE`. `productIds` est obligatoire en `INCLUDE`/`EXCLUDE` et doit être absent ou vide en `ALL`. Le multi-sélecteur s'alimente avec les produits **validés**.
- `sharingLevel` vaut `MINIMAL`, `EXTENDED` ou `FULL`.
- Le bouton « Envoyer » reste désactivé tant que la case de consentement n'est pas cochée. Le backend refuse aussi la demande si `consent !== true`.
- La ligne « Justificatifs » de l'aperçu n'a pas encore de champ côté backend : afficher « Aucun ».

### Listes

| Écran | Appel |
|---|---|
| F027 Mes dépositaires | `GET /custody-relationships?role=depositor` |
| F028 Demandes entrantes | `GET /custody-relationships?role=custodian&status=PENDING` |
| F030 Mes déposants | `GET /custody-relationships?role=custodian&status=ACTIVE` |

Chaque ligne contient `depositorId`, `custodianId` et `scopeProductIds`, déjà peuplés, ainsi que `scopeMode`, `status`, `consents` (le dernier élément fait foi), `message`, `motif` et `createdAt`.

### Actions

| Bouton | Qui | Appel |
|---|---|---|
| Voir le profil du déposant | dépositaire | `GET /custody-relationships/:id/depositor-profile` |
| Accepter | dépositaire | `PATCH /custody-relationships/:id/accept` |
| Refuser | dépositaire | `PATCH /custody-relationships/:id/reject` `{ motif? }` |
| Retirer ma demande | déposant | `PATCH /custody-relationships/:id/cancel` |
| Mettre fin | l'un ou l'autre | `PATCH /custody-relationships/:id/terminate` `{ motif? }` |

- Le profil renvoyé est **déjà filtré** selon le niveau de partage. Afficher les champs présents, sans en masquer d'autres côté front.
- « Mettre fin » renvoie 409 `RELATIONSHIP_HAS_BALANCES` tant qu'il reste des soldes. Proposer alors le retrait intégral.

### Impact sur le Dépôt

Quand le backend active `CUSTODY_RELATIONSHIP_REQUIRED`, un dépôt chez un autre membre sans relation active couvrant le produit reçoit un **403**, avec un message qui renvoie vers « Mes dépositaires ». Afficher ce message et proposer un lien vers F026.

---

## 2. Mes prix (F038, F039)

| Écran | Appel |
|---|---|
| F038 Ajouter ou modifier | `PUT /default-prices` `{ productId, detentaireId, siteId, counterProductId, rate }` |
| F039 Mes prix | `GET /default-prices` |
| Supprimer | `DELETE /default-prices/:id` |

- Les sites du détenteur se chargent avec `GET /sites/by-user/:userId`.
- `rate` correspond aux unités de contrepartie pour 1 unité de produit, avec la même convention que l'échange public.
- Un enregistrement sur une clé existante (produit, détenteur, site) **remplace** l'ancien prix.
- Une liste vide affiche « Aucun prix enregistré », et non « Aucune relation active ».

**Pré-remplissage des échanges** : après le choix du produit, du détenteur et du site, appeler `GET /default-prices?productId=…&detentaireId=…&siteId=…`. Si un prix existe, pré-remplir le produit de contrepartie et le taux (échange privé : rapport Y/X ; échange public : taux). Les champs restent modifiables : le backend retient toujours la valeur envoyée dans l'échange.

---

## 3. Mes agents / Mes mandats (F075 → F078)

### Sélecteur de permissions (corrige l'anomalie `app.mandate_permissions`)

`GET /forms` renvoie les parcours raccordés, sous la forme `[{ code, label, module, connected, delegable }]`. Afficher uniquement ceux où `delegable === true`, groupés par `module`. Beaucoup de libellés valent encore leur code (Fxxx), en attendant la table complète du client.

### F075 Créer un mandat

`POST /mandates`

```json
{
  "agentEmail": "agent@example.com",
  "name": "Gestion des prix",
  "note": "…",
  "endsAt": "2027-06-30T00:00:00.000Z",
  "permissions": ["F038", "F039"],
  "allowedCounterpartyIds": []
}
```

- `endsAt` est en UTC. Les champs Date et Heure (défaut 00:00) se combinent en ISO UTC. Sans date, le mandat n'a pas d'échéance.
- « Agent initiateur » : pour chaque adresse, la vérifier avec la recherche de membre, puis ajouter son **ID** à `allowedCounterpartyIds`. Ces données sont enregistrées mais pas encore appliquées par le backend (portée à confirmer).
- Le mandat est créé `SUSPENDED`.

### Listes et cycle de vie

| Écran | Appel |
|---|---|
| F076 Mes agents | `GET /mandates?role=principal` |
| F077 Mes mandats | `GET /mandates?role=agent` |
| F078 Notifications | `GET /mandates/notifications` → `[{ mandateId, mandateName, mandant, currentStatus, type, at }]` |
| Activer / Suspendre / Révoquer | `PATCH /mandates/:id/activate` · `/suspend` · `/revoke` (mandant seulement) |

Statuts : `SUSPENDED`, `ACTIVE`, `EXPIRED` (date de fin atteinte) et `REVOKED`. Boutons à afficher selon le statut :

| Statut | Boutons |
|---|---|
| `SUSPENDED` | Activer, Révoquer |
| `ACTIVE` | Suspendre, Révoquer |
| `EXPIRED`, `REVOKED` | aucun |

### Agir pour le compte d'un mandant

Quand l'agent choisit « Agir pour le compte de X » (X = `principalId` d'un mandat actif reçu), ajouter à chaque requête l'en-tête :

```
X-On-Behalf-Of: <id du mandant>
```

Seules les routes raccordées l'acceptent à ce jour :

- `PUT`, `GET` et `DELETE /default-prices` (F038, F039) ;
- `GET /conventions/history` (F047).

Sur toutes les autres routes, l'en-tête est **ignoré** et l'action se fait au nom de l'agent lui-même. Ne proposer le mode « pour le compte de » que sur ces écrans pour l'instant. Un 403 signifie que le mandat est absent, suspendu ou expiré, ou que le parcours n'y figure pas.

---

## 4. Historique des conventions (F047)

`GET /conventions/history` renvoie les conventions `TERMINEE` et `ANNULEE` (refusées comprises). Le filtre `statut` est facultatif et limité à ces deux valeurs. « Mes conventions » continue d'utiliser `GET /conventions/mine`.

---

## 5. Mon profil (F062, F008)

Aucune nouvelle route : le profil reste géré par le module `users`. Le choix « Particulier / Personne morale » correspond à `userType` :

- `Particulier` = particulier ;
- `Professionnel` ou `Entreprise` = personne morale.

Le dépositaire voit ce type sous la forme `profileType: INDIVIDUAL | LEGAL_ENTITY` dans le profil du déposant.
