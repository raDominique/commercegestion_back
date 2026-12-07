# Plan : combler les écarts avec la plateforme de référence (5 chantiers)

## Contexte
La comparaison entre `docs/Fonctionnalites_plateforme_commercegestion.md` et le backend a relevé
cinq écarts : un échange public peu sûr, des fonctions d'échange public manquantes, l'absence
d'annulation, un retrait en 2 étapes au lieu de 3 et l'absence de conventions à terme. L'exploration
a aussi trouvé deux défauts à corriger au passage :
- **Contrôle d'accès absent** : `approveTransaction` / `rejectTransaction` ne vérifient pas qui appelle,
  et l'approbateur est lu dans le corps de la requête (`transactions.controller.ts:641`, `:707`).
- **Passifs inversés dans l'échange** : `exchange.service.ts:210-237` appelle `transferDebtorByCreditor`
  (qui change le *débiteur*), alors que la règle est « le détenteur doit au propriétaire ». Il crée donc
  une fausse dette de l'acheteur envers le détenteur, et la vraie dette du détenteur ne change pas de
  créancier. `createVirementDroit` (`transactions.service.ts:699-712`) fait correctement
  `decreasePassifByCreditor` puis `addOrIncreasePassif`. Le même défaut existe dans
  `src/v2/movements/movements.service.ts:199-228`.

Décisions prises avec l'utilisateur :
- approbation et rejet réservés au destinataire ou à un Admin ;
- stock du vendeur réservé dès la publication d'une offre ;
- échéances des conventions exécutées par le débiteur (pas de tâche planifiée).

**Pas de transactions MongoDB.** Aucune méthode actifs/passifs n'accepte de session, et le `.env`
actuel n'indique pas de replica set. La cohérence repose donc sur des mises à jour atomiques
conditionnelles (`findOneAndUpdate` avec condition) et sur une compensation en cas d'échec partiel.

## Étape 0 : socle commun dans `TransactionsService` (`src/v1/transactions/transactions.service.ts`)
Refactor sans changement de comportement :
- Extraire de `createVirementDroit` (l.681-756) une méthode publique
  `applyRightTransfer({ detentaireId, depotId, productId, fromId, toId, quantite })`.
  Elle fait `actifsService.transferAyantDroitWithinDetentaire`, puis `passifsService.decreasePassifByCreditor`
  et `addOrIncreasePassif`. `createVirementDroit` l'appelle.
- Rendre `generateTransactionNumber()` (l.96, ULID) public.
- Extraire la libération des réservations, par type, de `rejectTransaction` (l.943-1040) vers une
  méthode privée `releaseReservations(tx)`. Elle servira au rejet et à l'annulation.

## Étape 1 : contrôle d'accès à l'approbation et au rejet
- Les routes `PATCH :id/approve`, `:id/reject`, `approve/bulk` et `reject/bulk` passent au service
  `{ userId: req.user.userId, isAdmin: req.user.userAccess === UserAccess.ADMIN }`.
- Dans le service : `ForbiddenException` si l'appelant n'est ni `recipientId` ni Admin.
  `approuveurId` est toujours l'appelant.
- `approuveurId` devient `@IsOptional()` dans les DTO (`create-transaction.dto.ts:210-223`, `:291-304`).
  Le front qui l'envoie encore ne casse pas, mais la valeur est ignorée.
- Utiliser `import type { AuthenticatedRequest }` sur les routes modifiées.

## Étape 2 : statut `CANCELLED` et annulation par l'initiateur
- `transactions.schema.ts` : ajouter `CANCELLED` à `TransactionStatus`, et les champs `cancelledAt: Date`
  et `motifAnnulation: string`.
- Nouvelle route `PATCH transactions/:id/cancel`, avec un corps optionnel `{ motif }`.
  1. Passage atomique de statut : `findOneAndUpdate({ _id, status: PENDING, initiatorId: userId }, { status: CANCELLED, cancelledAt, motifAnnulation })`.
     En cas d'échec : 404, 403 ou 400 selon la cause.
  2. Appeler `releaseReservations(tx)` (DÉPÔT, RETRAIT et VENTE).
  3. Prévenir le destinataire : `NotificationsService.notifyUser` et un mail `sendCustomEmail` avec un
     nouveau gabarit `src/shared/mail/templates/transaction-cancelled.hbs`, copié de `transaction-rejected.hbs`.
- Code qui lit les statuts :
  - `ledger-display.service.ts` (l.83, 109-129, 269) : traiter `CANCELLED` comme `REJECTED`
    (ligne informative, exclue des stocks cumulés) ;
  - `actifs.service.ts:723-741` : ajouter le filtre `status: PENDING` au repli sur les transactions.

## Étape 3 : retrait en 3 étapes (confirmation de réception)
- Ajouter `AWAITING_CONFIRMATION` à `TransactionStatus`, et les champs `confirmedAt: Date` et
  `confirmedBy: ObjectId`.
- `applyReturnMovements` (l.1190-1262), quand `detentaire !== initiatorId` :
  - les étapes 1 à 3 restent identiques (libération chez le détenteur, extinction du passif) ;
  - à la destination, remplacer `addOrIncreaseActif` (l.1232-1242) par `addOrIncreaseActifEnAttente`
    (`actifs.service.ts:240`). Pour les anciennes lignes (`destinationProvisioned === true`), ne rien
    ajouter : elles sont déjà provisionnées ;
  - le statut passe à `AWAITING_CONFIRMATION`, plus `APPROVED`.
  - Quand le retrait porte sur son propre stock (`detentaire === initiatorId`), rien ne change : il reste en 2 étapes.
- Nouvelle route `PATCH transactions/:id/confirm-reception`, réservée à l'initiateur :
  - passage atomique `AWAITING_CONFIRMATION → APPROVED` ;
  - `actifsService.confirmPendingActifAtDestination` (`actifs.service.ts:320`) ;
  - `confirmedAt` et `confirmedBy` renseignés ;
  - notification au détenteur.
- `GET pending/list` (`transactions.service.ts:1412`) ajoute `{ initiatorId: me, status: AWAITING_CONFIRMATION }`
  aux transactions où je dois agir.
- `getSoldeDepose` (l.366, 379) compte aussi `AWAITING_CONFIRMATION` (la marchandise a quitté le détenteur).
- Ledger (`ledger-display.service.ts:83`) : inclure `AWAITING_CONFIRMATION` et le traiter comme un
  mouvement appliqué, avec le libellé « en attente de confirmation ».

## Étape 4 : échange public sûr et complet (`src/v1/exchange/*`)
**Schéma `ExchangeOffer`** :
- ajouter `acceptedPaymentLocations: [{ detenteurId, siteId }]`, `isReserved: boolean` (défaut false)
  et `cancelledAt` ;
- garder `acceptedDetenteurBIds`, dérivé des lieux de paiement, pour la compatibilité ;
- ajouter un index `{ isActive, tauxEchange }`.

**`createOffer`** :
- valider chaque lieu avec `Site.exists({ _id: siteId, siteUserID: detenteurId })` (`SiteModule`) ;
- réserver la quantité A comme le fait RETRAIT (`transactions.service.ts:212-238`) :
  - `reserveActif(vendeur, depotA, A, q, { detentaireId: W, ayantDroitId: vendeur })` ;
  - si `W !== vendeur`, aussi `reserveActif(W, depotA, A, q, { detentaireId: W, ayantDroitId: vendeur })` ;
  - `isReserved: true`.

**Nouvelles routes** :
- `GET exchange/offers/mine` : mes offres ;
- `DELETE exchange/offers/:offerId` : vendeur seulement. Passage atomique `isActive: true → false`, puis
  libération du reste de la réservation avec `releasePendingActif` (si `isReserved`).

**`searchOffers`** :
- un `SearchExchangeOffersDto` remplace `query: any` (identifiants validés, `limit` au plus 100) ;
- ajout du filtre `vendeurId` ;
- ajout de `sort=taux_asc|taux_desc|recent`.

**`buyOffer`**, réécrit dans cet ordre :
1. `BuyExchangeOfferDto` accepte un `detentaireBId` et un `depotBId` optionnels. S'ils sont fournis,
   ils doivent figurer dans les lieux acceptés. Les anciennes offres n'ont que des détenteurs : dans
   ce cas, n'importe quel site de ces détenteurs convient.
2. `qtyB = Math.round(qtyA * taux * 1e6) / 1e6`, comme pour VENTE.
3. Trouver le paiement de l'acheteur avec `actifsService.findOwnActifHeldByDetentaire({ userId: acheteur, detentaireId, productId: B, depotId, minDisponible: qtyB })`
   (`actifs.service.ts:541`). Cette méthode tient compte de `quantiteEnAttente`, contrairement à
   `findDepositedActif`. Si aucun lieu n'est imposé, prendre le premier lieu accepté qui convient.
4. Réserver la quantité dans l'offre, de façon atomique :
   `findOneAndUpdate({ _id, isActive: true, quantiteA: { $gte: qtyA } }, { $inc: { quantiteA: -qtyA } })`.
   Résultat nul : erreur 400 (quantité déjà prise).
5. Si `isReserved`, libérer `qtyA` de la réservation du vendeur (les deux lignes).
6. `applyRightTransfer(W, depotA, A, vendeur → acheteur, qtyA)` puis
   `applyRightTransfer(Y, depotB, B, acheteur → vendeur, qtyB)`. Cela corrige aussi le sens des passifs.
7. **Compensation** en cas d'échec : défaire dans l'ordre inverse (transfert A inverse, nouvelle
   réservation, `$inc` de `+qtyA` sur l'offre), journaliser, puis renvoyer l'erreur.
8. Si la quantité restante est 0 : `updateOne({ _id, quantiteA: { $lte: 0 } }, { isActive: false })`.
9. Enregistrer une `Transaction` : `type ECHANGE`, `status APPROVED`, initiateur = acheteur,
   destinataire = vendeur, `productId A`, `siteOrigineId depotA`, `siteDestinationId depotB`,
   `quantite qtyA`, `contrepartieId B`, `rapportEchange` = taux, `detentaire W`, `ayant_droit acheteur`,
   `metadata { offerId, detentaireBId, depotBId, quantiteB }`. Le numéro vient de
   `generateTransactionNumber()` et c'est le même qui part dans les mails.
10. Notifications : les mails existants à V, W, X et Y, plus `notifyUser` à V et X.

**`exchange.module.ts`** importe aussi `TransactionsModule`, `SiteModule` et `NotificationsModule`.

**v2** : dans `src/v2/movements/movements.service.ts:199-228`, corriger le sens des passifs de la même façon.

## Étape 5 : module `conventions` (`src/v1/conventions/`)
**Fichiers**, sur le modèle de `src/v1/tenders/` :
`convention.schema.ts`, `dto/*.ts`, `convention.service.ts`, `convention.controller.ts`,
`convention.module.ts`, `index.ts`.

**Branchement** :
- dans `src/v1/app.module.ts`, ajouter le module aux `imports` ;
- dans `src/app.module.ts`, ajouter `{ path: 'conventions', module: ConventionModule }` sous `v1`.
- Le contrôleur est déclaré `@Controller()` avec des routes relatives, pour éviter le préfixe doublé que l'on voit sur tenders.

**Schéma `Convention`** :
- `initiatorId`, `objet` ;
- `parties: [{ userId, signedAt | null }]` ;
- `statut` : `EN_ATTENTE_SIGNATURES | ACTIVE | TERMINEE | ANNULEE` ;
- `activatedAt`, `completedAt`, `cancelledAt`, `cancelledBy`, `motifAnnulation` ;
- `echeances: [{ _id, numero, dateEcheance, debiteurId, creancierId, detentaireId, siteId, lignes: [{ productId, quantite }], statut: A_VENIR | EN_COURS | EXECUTEE, executedAt, transactionIds }]`.

**Routes** (toutes `@Auth()`) :

| Route | Rôle |
|---|---|
| `POST /` | Créer et soumettre aux signatures (voir les validations plus bas). Ne touche à aucun solde. |
| `GET /mine?statut=` | Conventions où je suis partie prenante ou initiateur (paginé) |
| `GET /to-sign` | Conventions en attente que je n'ai pas encore signées |
| `GET /:id` | Détail, réservé aux parties prenantes, à l'initiateur et aux Admins |
| `PATCH /:id/sign` | Signature atomique (`$elemMatch` sur `parties.userId` et `signedAt: null`, puis `parties.$.signedAt`). Quand tout le monde a signé : passage atomique `→ ACTIVE` |
| `PATCH /:id/refuse` | Une partie refuse : la convention passe `ANNULEE` |
| `PATCH /:id/cancel` | L'initiateur annule avant l'activation : `ANNULEE` |
| `POST /:id/echeances/:echeanceId/execute` | Exécution d'une échéance par le débiteur (voir plus bas) |

**Validations à la création** :
- au moins 2 parties prenantes, toutes différentes ;
- chaque partie est un membre confirmé (`userValidated && !deletedAt`, via `UsersService.getById`) ;
- débiteur et créancier font partie des parties prenantes, et sont différents ;
- le site appartient au détenteur (`Site.exists`) ;
- produits validés (`productValidation`) ;
- quantités > 0 ;
- dates valides en UTC.

**Exécution d'une échéance** :
1. Contrôles : l'appelant est le débiteur, la convention est `ACTIVE`, l'échéance est `A_VENIR`, et
   `dateEcheance <= now`.
2. Passage atomique de l'échéance `A_VENIR → EN_COURS`, pour empêcher une double exécution.
3. Vérifier toutes les lignes avant de bouger quoi que ce soit, avec
   `findOwnActifHeldByDetentaire({ userId: débiteur, detentaireId, productId, depotId: siteId, minDisponible: q })`.
   Solde insuffisant : retour à `A_VENIR` et erreur 400.
4. Appliquer chaque ligne avec `applyRightTransfer` (débiteur → créancier). Si une ligne échoue,
   défaire les lignes déjà passées et revenir à `A_VENIR`.
5. Enregistrer une `Transaction VIREMENT_DROIT` par ligne, avec `metadata { conventionId, echeanceId }`.
   Mettre l'échéance en `EXECUTEE`, puis la convention en `TERMINEE` si c'était la dernière.

**Notifications** : `notifyUser` aux parties prenantes pour chaque événement (demande de signature,
activation, annulation, exécution), plus un mail générique avec le nouveau gabarit
`convention-notification.hbs` via `sendCustomEmail`.

**Imports du module** : `MongooseModule.forFeature([Convention])`, `UsersModule`, `ProductsModule`,
`SiteModule`, `ActifsModule`, `TransactionsModule`, `NotificationsModule` et `MailModule`.

## Étape 6 : documentation
- `docs/DOCUMENTATION-backend.md` :
  - §4.2 : ligne du module ;
  - §5.20 Conventions et compléments de §5 Transactions / Exchange ;
  - §7 : schéma ;
  - §9 : flux.
- `WEBSOCKET_NOTIFICATIONS.md` : ajouter les événements d'annulation, de confirmation, d'échange et de convention.
- Nouveau `docs/integration-frontend-echanges-conventions.md` (le front est un dépôt séparé) :
  nouveaux statuts `CANCELLED` / `AWAITING_CONFIRMATION`, nouvelles routes, nouveaux champs d'offre,
  `approuveurId` désormais ignoré.

## Règles à respecter
- ESLint du projet (`docs/tache_eslint.md`) : pas d'`eslint-disable`, des DTO au lieu de `any`,
  `import type` pour `AuthenticatedRequest`, `.toString()` sur les ObjectId dans les chaînes.
- Enveloppe de réponse `{ status, message, data: [...], total }`.
- Pas de commit sauf demande explicite.

## Hors périmètre (signalé, non traité)
- `createDeposit` ne vérifie pas que l'appelant est le déposant (`transactions.service.ts:115`).
- Les commandes du panier ne suivent pas le statut de leurs transactions.
- Pas de nombre de décimales par produit.
- Pas d'offre publique à plusieurs lignes.

## Vérification
1. `npx tsc -p tsconfig.build.json --noEmit`
2. `npx eslint` sur les fichiers modifiés et créés : 0 erreur.
3. Tests Jest (13 suites échouaient déjà avant, à cause de faker ESM ; comparer avant et après) :
   - étendre `transactions.return.spec.ts` : retrait à 3 étapes, retrait sur son propre stock à 2 étapes,
     confirmation refusée à un non-initiateur ;
   - nouveaux tests d'annulation et de contrôle d'accès (403 si l'appelant n'est pas le destinataire,
     Admin autorisé) ;
   - nouveau `exchange.service.spec.ts` : réservation à la publication, libération à l'annulation,
     échec de la réservation atomique (400), compensation si le transfert B échoue, sens des passifs,
     transaction ECHANGE enregistrée ;
   - nouveau `convention.service.spec.ts` : validations, signatures puis activation, refus puis annulation,
     exécution (mauvais débiteur, date pas encore atteinte, solde insuffisant, succès puis `TERMINEE`).
   - Lancer `npx jest src/v1/transactions src/v1/exchange src/v1/conventions`.
4. Essai manuel sur Swagger (`/swagger`, `npm run start:dev`) :
   - publier une offre, vérifier `quantiteEnAttente`, acheter partiellement, annuler, vérifier la libération ;
   - faire un retrait, l'approuver, vérifier l'état en attente, le confirmer ;
   - créer une convention, la faire signer, exécuter une échéance.
