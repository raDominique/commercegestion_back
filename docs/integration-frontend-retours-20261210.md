# Intégration frontend : retours client du 10/12/2026

Ce document liste les changements à faire côté front après les retours du client (`docs/retour/20261210 - Remarques sur le logiciel.docx`). Il couvre trois écrans : **Virement de droit**, **Achat/Vente** et **Échange public d'actifs**, plus le tableau **Actifs** et la **Marketplace**.

```bash
API=http://localhost:5000/api/v1
TOKEN=eyJ...   # accessToken obtenu par POST $API/auth/login
```

---

## 1. Virement de droit

### Ce que le client demande

- Supprimer la colonne « Quantité virable » : toute quantité détenue est virable.
- Afficher à la place le **solde Actif − Passif** (même produit, même site). Ce solde peut être négatif.
- Corriger le cas MVOLA : le membre ne pouvait pas virer le MGA qu'il détient sur son propre site.

### Nouvelle source de données

`GET /transactions/virement-droit/sources?page=1&limit=10&search=riz`

Cette route remplace `deposit-at-others/me` **pour cet écran uniquement**. `deposit-at-others/me` reste inchangé, car l'échange public s'en sert.

```json
{
  "status": "success",
  "data": [
    {
      "id": "6750...|6751...",
      "chezAutreMembre": false,
      "productId": { "_id": "...", "productName": "MGA", "codeCPC": "99999", "productImage": "..." },
      "siteId": { "_id": "...", "siteName": "MVOLA 0340180775", "siteAddress": "Mvola Bank" },
      "detentaire": { "_id": "...", "userEmail": "membre@exemple.mg" },
      "detentaireId": "...",
      "quantiteDetenue": 750000,
      "soldeActifPassif": -25000,
      "quantiteMaxVirable": 750000
    }
  ],
  "page": 1,
  "limit": 10,
  "total": 4
}
```

| Champ | Sur mon site (`chezAutreMembre: false`) | Chez un autre détenteur (`true`) |
|---|---|---|
| `quantiteDetenue` | Tout ce que je garde physiquement, y compris pour d'autres déposants | Mes droits disponibles chez lui |
| `soldeActifPassif` | Ma part propre = détenu − ce que je dois aux déposants. **Peut être négatif** | Ma quantité chez lui |
| `quantiteMaxVirable` | = `quantiteDetenue` | = `quantiteDetenue` |

### À faire dans l'écran

1. Colonnes : Produit, Code, Image, Dépôt (`siteId.siteName`), Adresse dépôt (`siteId.siteAddress`), **Quantité détenue**, **Solde Actif − Passif**, Détenteur, Actions.
2. Supprimer la colonne « Quantité virable ».
3. Afficher un solde négatif tel quel, par exemple en rouge. Ce n'est pas une erreur.
4. Supprimer la garde front « Seul l'ayant droit actuel peut initier ce virement ». C'est le backend qui décide.
5. Limiter la saisie à `quantiteMaxVirable`.
6. Le virement lui-même ne change pas :

```bash
curl -s -X POST "$API/transactions/virement-droit" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"beneficiaryId":"<Z>","detentaireId":"<ligne.detentaireId>","siteId":"<ligne.siteId._id>","productId":"<ligne.productId._id>","quantite":100000}'
```

7. Après un virement réussi, recharger la liste.

Erreur possible (400/404) : `Quantité détenue insuffisante pour le virement` sur son propre site, `Stock insuffisant…` chez un autre détenteur.

---

## 2. Achat/Vente → échange privé

### Ce que le client demande

Le formulaire doit indiquer le **détenteur et le site du vendeur**, le **détenteur et le site de l'acheteur**, et le **produit de contrepartie**.

### Nouvel endpoint

`POST /transactions/echange-prive` (et `POST /transactions/echange-prive/bulk` avec `{ "items": [...] }` pour « Ajouter une ligne »)

L'initiateur est le membre connecté. Il cède le produit A et reçoit le produit B. La contrepartie valide.

```json
{
  "contrepartieUserId": "<membre contrepartie, validé par ID ou e-mail>",
  "detentaireAId": "<détenteur du produit A>",
  "depotAId": "<site de ce détenteur>",
  "productAId": "<produit A cédé>",
  "quantiteA": 25,
  "detentaireBId": "<détenteur du produit B>",
  "depotBId": "<site de ce détenteur>",
  "productBId": "<produit B de contrepartie>",
  "rapportEchange": 2500,
  "observations": "facultatif"
}
```

- Quantité de B = `quantiteA × rapportEchange`, arrondie aux décimales du produit B. Elle est renvoyée dans `data[0].metadata.quantiteB`.
- La transaction est créée `ECHANGE_PRIVE` / `PENDING`. A et B sont réservés tout de suite.
- La contrepartie la retrouve dans « Opérations à valider » (`GET /transactions/pending/list`) et l'approuve ou la rejette avec les routes habituelles `PATCH /transactions/:id/approve|reject`. L'initiateur peut l'annuler avec `PATCH /transactions/:id/cancel`.
- À la validation, la marchandise ne bouge pas : chaque détenteur doit désormais le produit au nouveau propriétaire.

### Formulaire proposé

1. Contrepartie : e-mail ou ID, puis « Rechercher » et « Membre valide ».
2. **Je cède** : détenteur (par défaut moi), site du détenteur, produit A, quantité.
3. **Je reçois** : détenteur (par défaut la contrepartie), site du détenteur, produit B, rapport d'échange (afficher la quantité B calculée).
4. Observations, « Ajouter une ligne », puis « Effectuer l'échange ».

Pour charger les sites d'un détenteur : `GET /sites/by-user/:userId`.

Erreurs 400 : contrepartie = soi-même, produit B = produit A, site qui n'appartient pas au détenteur, quantité trop précise, `Quantité de produit cédé insuffisante`, `Quantité de contrepartie insuffisante chez la contrepartie`.

`POST /transactions/vente` reste en place pour le passage en caisse du panier. Ne plus l'utiliser pour cet écran.

---

## 3. Échange public d'actifs

### Corrections de formulaire (front uniquement)

1. **E-mail en majuscules** : retirer le `uppercase` (classe CSS, `text-transform` ou `.toUpperCase()`) du champ e-mail du « Détenteur W ».
2. **Ligne en double** : la section a deux lignes qui servent à la même chose (« saisie + Rechercher + Ajouter » et « liste des membres + site + Ajouter le lieu »). Garder une seule ligne :
   - champ e-mail ou ID, puis « Valider comme membre » (`GET /users?search=<email>` ou `GET /users/get-by-id/:id`) ;
   - liste des sites de ce membre, facultative (`GET /sites/by-user/:userId`) ;
   - bouton « Ajouter ».
   - Sans site choisi, ajouter l'ID dans `acceptedDetenteurBIds`. Avec un site, ajouter `{ detenteurId, siteId }` dans `acceptedPaymentLocations`.
3. **Ne plus lister les membres** : supprimer l'appel à `GET /users/select/all` dans ce formulaire.
4. **Libellé** : remplacer « Lieux de paiements » par « Détenteurs de contrepartie acceptés ». Les noms de champs de l'API ne changent pas.

### L'offre publiée n'apparaît pas

- **Marketplace** : le backend renvoie bien toute offre active, y compris celles du membre connecté, via `GET /exchange/offers`. Vérifier que la page Marketplace appelle cette route, et non `/shop-items` ni `/actifs/shop-available`, et qu'elle ne masque pas les offres du membre connecté.
- **Actifs** : voir la section 4.

---

## 4. Tableau « Actifs » : nouveaux statuts

`GET /ledger/actifs/:userId` renvoie maintenant deux nouveaux types de lignes en plus des lignes habituelles :

| `type` | `statut` | Signification |
|---|---|---|
| `ECHANGE_PUBLIC` | `EN_VENTE_PUBLIQUE` | Quantité d'une offre publique active (`offerId`, `tauxEchange`, `contrepartieName`) |
| `ECHANGE_PRIVE` | `EN_VENTE_PARTICULIER` | Quantité réservée par un échange privé en attente (le produit que je cède) |

- Libellés à afficher : « En vente publique » et « En vente particulier ».
- Sur ces lignes, `quantiteDisponible` vaut 0. La ligne confirmée correspondante affiche déjà le disponible réduit d'autant, via `quantiteEnAttente`.
- Une ligne `ACTIF` peut maintenant avoir une `quantite` **négative** : c'est la part propre d'un détenteur qui a viré plus que sa part (section 1). Afficher la valeur telle quelle.
- En mode `group=true`, les lignes ne sont plus fusionnées entre statuts différents (correction d'un bug de regroupement).

---

## 5. Récapitulatif des routes

| Méthode | Route | Statut |
|---|---|---|
| GET | `/transactions/virement-droit/sources` | nouveau |
| POST | `/transactions/virement-droit` | modifié (le détenteur peut virer tout ce qu'il détient) |
| POST | `/transactions/echange-prive` | nouveau |
| POST | `/transactions/echange-prive/bulk` | nouveau |
| GET | `/ledger/actifs/:userId` | modifié (lignes `EN_VENTE_PUBLIQUE` / `EN_VENTE_PARTICULIER`, actif négatif) |
| GET | `/exchange/offers` | inchangé (à utiliser pour la Marketplace) |
