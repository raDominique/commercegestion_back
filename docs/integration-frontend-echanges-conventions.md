# Intégration frontend — Annulation, retrait en 3 étapes, échange public, conventions à terme

Ce document liste ce que le front doit adapter ou ajouter après ces changements du backend :

1. contrôle d'accès à l'approbation et au rejet (`approuveurId` ignoré) ;
2. annulation d'une transaction par son initiateur (statut `CANCELLED`) ;
3. retrait en 3 étapes : confirmation de réception (statut `AWAITING_CONFIRMATION`) ;
4. échange public : réservation, lieux de paiement, mes offres, retrait d'offre, tri ;
5. nouveau module **conventions à terme**.

Pour le retrait intégral et l'auto-retrait, voir [integration-frontend-retrait.md](integration-frontend-retrait.md). Pour les opérations en masse, voir [integration-frontend-bulk.md](integration-frontend-bulk.md).

---

## Table des matières

1. [Préparer les exemples curl](#1-préparer-les-exemples-curl)
2. [Ce qui change pour l'existant](#2-ce-qui-change-pour-lexistant)
3. [Annuler une transaction](#3-annuler-une-transaction)
4. [Retrait en 3 étapes](#4-retrait-en-3-étapes)
5. [Échange public](#5-échange-public)
6. [Conventions à terme](#6-conventions-à-terme)
7. [Erreurs possibles](#7-erreurs-possibles)
8. [Récapitulatif des routes](#8-récapitulatif-des-routes)

---

## 1. Préparer les exemples curl

Comme dans les autres guides (bash) :

```bash
API=http://localhost:5000/api/v1
TOKEN=eyJ...   # accessToken obtenu par POST $API/auth/login
```

Tous les appels envoient `Authorization: Bearer $TOKEN`. Toutes les réponses gardent l'enveloppe habituelle `{ status, message, data: [...], total }`.

---

## 2. Ce qui change pour l'existant

### 2.1 Nouveaux statuts de transaction

| Statut | Sens | Affichage conseillé |
|---|---|---|
| `PENDING` | En attente de décision du destinataire | inchangé |
| `APPROVED` | Terminée, mouvements appliqués | inchangé |
| `REJECTED` | Refusée par le destinataire | inchangé |
| `CANCELLED` | **Nouveau.** Annulée par l'initiateur avant décision | comme un rejet (gris), libellé « Annulée » ; `motifAnnulation` facultatif |
| `AWAITING_CONFIRMATION` | **Nouveau.** Retrait validé par le détenteur, réception à confirmer par le retrayant | badge « À confirmer » ; bouton *Confirmer la réception* pour l'initiateur |

Tout filtre ou `switch` sur `status` doit prévoir ces deux valeurs. Dans le grand livre, les lignes `CANCELLED` ont le titre `ANNULÉ` et `isRejected: true` ; les lignes de retrait en attente de confirmation ont `isAwaitingConfirmation: true`.

### 2.2 Approuver / rejeter : seul le destinataire (ou un Admin)

`PATCH /transactions/:id/approve`, `PATCH /transactions/:id/reject` et leurs versions `bulk` :

- renvoient **403** si l'utilisateur connecté n'est pas le destinataire (`recipientId`) de la transaction, sauf pour un Admin ;
- l'approbateur enregistré est **toujours l'utilisateur connecté**. `approuveurId` dans le corps est accepté mais **ignoré** : il peut être retiré du front.

N'affichez les boutons *Approuver* / *Rejeter* que si `transaction.recipientId === moi` (ou si je suis Admin).

### 2.3 `GET /transactions/pending/list`

La liste « à traiter » contient maintenant deux sortes de transactions :

- celles dont je suis destinataire, en `PENDING` (à approuver ou rejeter) ;
- mes retraits en `AWAITING_CONFIRMATION` (réception à confirmer).

Distinguez-les par `status`.

---

## 3. Annuler une transaction

L'initiateur peut annuler sa propre transaction tant qu'elle est `PENDING`. Les quantités réservées (dépôt, retrait, vente) redeviennent disponibles, et le destinataire est prévenu (mail + notification).

`PATCH /api/v1/transactions/:id/cancel`

| Corps (facultatif) | Description |
|---|---|
| `motif` | Raison (max 500 caractères), transmise au destinataire |

```bash
curl -s -X PATCH "$API/transactions/$TX_ID/cancel" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{ "motif": "Erreur de quantité" }'
# → { "status": "success", "message": "Transaction annulée", "data": [ { ..., "status": "CANCELLED", "cancelledAt": "...", "motifAnnulation": "Erreur de quantité" } ], "total": 1 }
```

Afficher le bouton *Annuler* si `status === 'PENDING'` et `initiatorId === moi`.

---

## 4. Retrait en 3 étapes

Pour un retrait chez **un autre** détenteur :

| Étape | Qui | Route | Statut après |
|---|---|---|---|
| 1. Demande | retrayant | `POST /transactions/return` | `PENDING` |
| 2. Validation de la sortie | détenteur | `PATCH /transactions/:id/approve` | `AWAITING_CONFIRMATION` |
| 3. Confirmation de réception | retrayant | `PATCH /transactions/:id/confirm-reception` | `APPROVED` |

Entre les étapes 2 et 3, la marchandise est comptée au site de destination du retrayant mais **en attente** (`quantiteEnAttente`), donc pas encore disponible.

Un retrait de **son propre stock** (auto-retrait) reste en 2 étapes : l'approbation donne directement `APPROVED`.

```bash
curl -s -X PATCH "$API/transactions/$TX_ID/confirm-reception" \
  -H "Authorization: Bearer $TOKEN"
# → { "status": "success", "message": "Réception confirmée, retrait terminé", "data": [ { ..., "status": "APPROVED", "confirmedAt": "...", "confirmedBy": "..." } ] }
```

Réponse de l'approbation quand une confirmation est attendue : `message` = « Retrait validé par le détenteur ; en attente de la confirmation de réception ».

---

## 5. Échange public

Vocabulaire : V vend du produit **A** détenu par **W** ; il demande du produit **B** en contrepartie, à payer chez un détenteur **Y** accepté. X est l'acheteur.

### 5.1 Publier une offre — `POST /exchange/offers`

| Champ | Requis | Description |
|---|---|---|
| `productAId`, `quantiteA` | oui | Produit et quantité mis en vente |
| `detentaireAId`, `depotAId` | oui | Détenteur W et site où se trouve A |
| `productBId` | oui | Produit demandé (différent de A) |
| `tauxEchange` | oui | Quantité de B pour 1 unité de A |
| `acceptedPaymentLocations` | non | **Nouveau.** `[{ detenteurId, siteId }]` : lieux de paiement précis ; le site doit appartenir au détenteur |
| `acceptedDetenteurBIds` | non | Détenteurs acceptés sur **tous** leurs sites |

Sans lieu ni détenteur, W est accepté. **Changement :** la quantité de A est **réservée** dès la publication : elle disparaît du disponible du vendeur (comme pour un retrait en attente) jusqu'à l'achat ou au retrait de l'offre. Le vendeur doit donc avoir assez de **disponible**, sinon 400.

### 5.2 Rechercher — `GET /exchange/offers`

Nouveaux paramètres : `vendeurId`, `sort` (`recent` par défaut, `taux_asc`, `taux_desc`). `limit` est plafonné à 100. Les identifiants invalides renvoient maintenant 400. Chaque offre renvoie `acceptedPaymentLocations` peuplé (`detenteurId` avec le nom, `siteId` avec `siteName`).

### 5.3 Mes offres — `GET /exchange/offers/mine`

`statut=active|inactive|all` (défaut `all`), `page`, `limit`. Une offre inactive est soit retirée (`cancelledAt` renseigné), soit épuisée (`quantiteA` = 0).

### 5.4 Retirer une offre — `DELETE /exchange/offers/:offerId`

Vendeur uniquement (403 sinon). La quantité restante redevient disponible. 400 si l'offre est déjà retirée ou épuisée.

### 5.5 Acheter — `POST /exchange/offers/:offerId/buy`

| Champ | Requis | Description |
|---|---|---|
| `quantiteA` | oui | Quantité de A achetée |
| `detentaireBId` | non | **Nouveau.** Détenteur Y chez qui payer |
| `depotBId` | non | **Nouveau.** Site de Y où payer |

Le prix est `quantiteA × tauxEchange` de B, arrondi à 6 décimales. Sans lieu choisi, le backend prend le premier lieu accepté où X a assez de B **disponible**. Pour proposer un choix, croisez `acceptedPaymentLocations` / `acceptedDetenteurBIds` avec les actifs de l'acheteur (`GET /transactions/deposit-at-others/me`).

Réponse :

```json
{
  "status": "success",
  "message": "Échange réalisé",
  "data": [{
    "offerId": "...", "transactionId": "...", "transactionNumber": "01JZ...",
    "quantiteA": 3, "quantiteB": 6, "quantiteRestante": 7,
    "detentaireBId": "...", "depotBId": "..."
  }],
  "total": 1
}
```

L'échange apparaît désormais dans l'historique des transactions (`type: "ECHANGE"`, `status: "APPROVED"`, `contrepartieId` = B, `metadata.quantiteB`). Achat de sa propre offre : 400.

---

## 6. Conventions à terme

Une convention lie plusieurs **parties prenantes** et prévoit des **échéances** : à une date donnée, un débiteur cède à un créancier son droit sur des produits détenus par un détenteur (virement de droit, sans déplacement physique).

### 6.1 Cycle de vie

| Statut | Passage |
|---|---|
| `EN_ATTENTE_SIGNATURES` | à la création |
| `ACTIVE` | quand toutes les parties ont signé |
| `TERMINEE` | quand toutes les échéances sont exécutées |
| `ANNULEE` | refus d'une partie, ou annulation par l'initiateur, avant activation |

Échéance : `A_VENIR` → (`EN_COURS`, transitoire) → `EXECUTEE`.

### 6.2 Créer — `POST /conventions`

```json
{
  "objet": "Livraison de riz en deux tranches",
  "description": "Facultatif",
  "partiesIds": ["<A>", "<B>"],
  "echeances": [
    {
      "dateEcheance": "2027-03-31T00:00:00.000Z",
      "debiteurId": "<A>",
      "creancierId": "<B>",
      "detentaireId": "<W>",
      "siteId": "<site de W>",
      "lignes": [{ "productId": "<riz>", "quantite": 50 }]
    }
  ]
}
```

Règles (400 sinon) : au moins 2 parties, toutes différentes et confirmées ; débiteur et créancier parmi les parties et différents ; site appartenant au détenteur ; produits validés ; quantités > 0 ; date non passée. Si l'initiateur est partie prenante, sa signature est enregistrée d'office. Les échéances sont renumérotées par date.

### 6.3 Consulter

- `GET /conventions/mine?statut=&page=&limit=` : mes conventions (initiateur ou partie).
- `GET /conventions/to-sign` : celles que je dois signer (pour un badge ou une liste « à signer »).
- `GET /conventions/:id` : détail peuplé (noms des membres, produits, sites). 403 si la convention ne me concerne pas.

### 6.4 Signer, refuser, annuler

- `PATCH /conventions/:id/sign` : à la dernière signature, `message` = « Signature enregistrée : la convention est active ».
- `PATCH /conventions/:id/refuse` (partie prenante), corps `{ "motif": "..." }` facultatif.
- `PATCH /conventions/:id/cancel` (initiateur), corps `{ "motif": "..." }` facultatif.

### 6.5 Exécuter une échéance — `POST /conventions/:id/echeances/:echeanceId/execute`

Réservé au **débiteur** de l'échéance, sur une convention `ACTIVE`, à partir de `dateEcheance`. Il n'y a pas d'exécution automatique : affichez un bouton *Exécuter* au débiteur quand `statut === 'A_VENIR'` et que la date est passée.

Le backend vérifie que le débiteur a, pour chaque produit, assez de **disponible** chez le détenteur sur le site prévu ; sinon 400 et rien ne bouge. En cas de succès, une transaction `VIREMENT_DROIT` par ligne est enregistrée (`metadata.conventionId`, `metadata.echeanceId`) et ses identifiants sont dans `echeances[].transactionIds`.

---

## 7. Erreurs possibles

| Code | Cas |
|---|---|
| 400 | Statut incompatible (déjà traitée, déjà signée, convention non active, échéance pas encore échue), stock ou solde disponible insuffisant, lieu de paiement non accepté, quantité de l'offre déjà prise, identifiant invalide |
| 403 | Approbation/rejet par un non-destinataire ; annulation ou confirmation par un non-initiateur ; retrait d'une offre par un non-vendeur ; signature/refus par une non-partie ; exécution par un non-débiteur |
| 404 | Transaction, offre, convention, échéance, membre ou produit introuvable |

Le message d'erreur (`message`) est en français et peut être affiché tel quel.

---

## 8. Récapitulatif des routes

| Méthode | Route | Nouveau / modifié |
|---|---|---|
| PATCH | `/transactions/:id/approve` | modifié (403, `AWAITING_CONFIRMATION`) |
| PATCH | `/transactions/:id/reject` | modifié (403) |
| PATCH | `/transactions/approve/bulk`, `/transactions/reject/bulk` | modifié (403 par ligne) |
| PATCH | `/transactions/:id/cancel` | nouveau |
| PATCH | `/transactions/:id/confirm-reception` | nouveau |
| GET | `/transactions/pending/list` | modifié (réceptions à confirmer) |
| POST | `/exchange/offers` | modifié (réservation, lieux de paiement) |
| GET | `/exchange/offers` | modifié (`vendeurId`, `sort`) |
| GET | `/exchange/offers/mine` | nouveau |
| DELETE | `/exchange/offers/:offerId` | nouveau |
| POST | `/exchange/offers/:offerId/buy` | modifié (lieu de paiement, transaction ECHANGE) |
| POST | `/conventions` | nouveau |
| GET | `/conventions/mine`, `/conventions/to-sign`, `/conventions/:id` | nouveau |
| PATCH | `/conventions/:id/sign`, `/refuse`, `/cancel` | nouveau |
| POST | `/conventions/:id/echeances/:echeanceId/execute` | nouveau |
