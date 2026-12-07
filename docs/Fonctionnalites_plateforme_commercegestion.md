# Plateforme de commerce et de gestion en ligne — Fonctionnalités et flux

> **Application :** https://laboratoire.commercegestion.online/ (environnement « Laboratoire de simulation »)
> **Technologie observée :** application web Streamlit (navigation latérale par boutons radio, formulaires dynamiques)
> **Date d'analyse :** 07/12/2026
> **Méthode :** exploration de l'interface sans soumettre de transaction. Les points marqués *(déduit)* viennent des textes d'aide et de la logique des écrans, pas d'une exécution réelle.

---

## Sommaire

1. [Concepts fondamentaux](#1-concepts-fondamentaux)
2. [Navigation générale](#2-navigation-générale)
3. [Catalogue des opérations](#3-catalogue-des-opérations)
4. [**Échange particulier** (détaillé)](#4-échange-particulier--détail)
5. [**Échange public et Marketplace** (détaillé)](#5-échange-public-et-marketplace--détail)
6. [**Convention d'échanges à terme** (détaillé)](#6-convention-déchanges-à-terme--détail)
7. [Pages de consultation et de suivi](#7-pages-de-consultation-et-de-suivi)
8. [Cycle de vie commun d'une transaction](#8-cycle-de-vie-commun-dune-transaction)
9. [Comparatif des trois mécanismes d'échange](#9-comparatif-des-trois-mécanismes-déchange)

---

## 1. Concepts fondamentaux

| Concept | Définition |
|---|---|
| **Membre** | Utilisateur identifié par son adresse mail. La plateforme parle de « membre confirmé ». |
| **Produit** | Bien ou monnaie échangeable (ex. `Riz`, `MGA`, `USD`). Il a un nom, une description et un **nombre de décimales**. Tout nouveau produit doit être **validé par un administrateur**. |
| **Site de stockage** | Lieu physique où un détenteur conserve des produits (ex. `HANGAR AMBOHIDROA`), avec un nom, une adresse et une description. |
| **Détenteur / Dépositaire** | Membre qui garde physiquement les produits. |
| **Actif à vue** | Ce que le membre possède ou peut réclamer, par produit, détenteur, site et statut. |
| **Passif à vue** | Ce que le membre doit restituer à d'autres, par exemple après un dépôt reçu. |
| **Contrepartie** | L'autre partie d'un échange (appelée « Agent2 » dans les formulaires). |
| **Taux** | Nombre d'unités du produit demandé pour **une** unité du produit proposé. |
| **Écritures** | Chaque mouvement produit des écritures de nature **`physique`** (où se trouve le bien) et **`droits et obligations`** (qui doit quoi à qui), avec un solde avant et après. |

> Le modèle sépare **la possession physique** (chez quel détenteur, sur quel site) et **le droit économique** (à qui appartient le bien). Un échange déplace des **droits** sans forcément déplacer physiquement la marchandise.

---

## 2. Navigation générale

```
Barre latérale
├── [Compte connecté] + « Se déconnecter »
└── Navigation
    ├── Opérations                 → 8 types d'opérations (formulaires)
    ├── Mes actifs à vue           → soldes positifs (créances, possessions)
    ├── Mes passifs à vue          → dettes / obligations de restitution
    ├── Mes conventions            → conventions signées et valides
    ├── Mes sites de stockage      → création / modification de sites
    ├── Produits                   → proposition et catalogue
    ├── Transactions à valider     → actions attendues de MOI
    ├── Transactions en cours      → actions que J'AI lancées, en attente des autres
    ├── Marketplace                → offres publiques en temps réel
    ├── Journal et Excel           → écritures brutes, soldes et phases, tests, notifications
    └── Historique des transactions
```

---

## 3. Catalogue des opérations

| N° | Opération | Validation par un tiers | Étapes |
|---|---|---|---|
| 1 | Opération hors plateforme | Non | 1 |
| 2 | Dépôt | Oui (dépositaire) | 2 |
| 3 | Retrait | Oui (dépositaire, puis déposant) | 3 |
| 4 | Retrait intégral | Oui (dépositaire, puis déposant) | 3 |
| 5 | Virement | Non visible dans le formulaire | 1 |
| 6 | **Échange particulier** | Oui (contrepartie) | 2 |
| 7 | **Échange public** | Non à la publication ; l'exécution vient d'un acheteur | 2+ |
| 8 | **Convention d'échanges à terme** | Oui (toutes les parties prenantes) | 3 |

### 3.1 Opération hors plateforme
Enregistre une **variation de stock** venue de l'extérieur (inventaire initial, achat ou vente hors système).

- **Champs (par ligne) :** Produit · Site · Variation de quantité (positive = hausse, négative = baisse). Lignes multiples possibles avec « Ajouter une ligne ».
- **Champ global :** Objet de la transaction.
- **Action :** `Enregistrer l'opération hors plateforme`, prise en compte immédiatement (état « Enregistrée »).

```
Membre → saisie (produit, site, ±quantité) → Enregistrer → solde mis à jour
```

### 3.2 Dépôt
Confie des produits à un **dépositaire**. Le déposant obtient en échange un **droit à restitution**.

- **Champs :** Dépositaire (e-mail) · Produit · Site de départ · Quantité · Site de destination (lignes multiples) · Objet (facultatif).
- **Avertissements affichés :** vérifier la fiabilité et la réputation du dépositaire, et garder des justificatifs de la remise.

```
Étape 1  Déposant      : « Initier la demande de dépôt » + confirmation de la remise
Étape 2  Dépositaire   : confirmation de la réception (via « Transactions à valider »)
Résultat               : Déposant → actif (créance) ; Dépositaire → passif (obligation)
```

### 3.3 Retrait
Récupère tout ou partie des biens déposés.

- **Champs :** Dépositaire (Détenteur1) · Produit · Site de départ · Quantité à retirer · Site de destination (lignes multiples) · Objet.

```
Étape 1  Déposant    : « Initier la demande de retrait »
Étape 2  Dépositaire : validation
Étape 3  Déposant    : confirmation de réception
Résultat             : créance et dette diminuées de la quantité retirée
```

### 3.4 Retrait intégral
Même flux que le retrait, mais il **solde l'intégralité** des avoirs chez un dépositaire sur un site.

- **Champs :** Dépositaire · Site du dépositaire · Site de destination commun · Objet.
- **Action :** `Valider la demande de retrait intégral`.

### 3.5 Virement
Transfère une **créance** d'un membre à un autre, sans déplacement physique.

- **Champs :** Détenteur de l'actif · Produit · Site · Quantité (lignes multiples) · Membre bénéficiaire · Objet.
- **Action :** `Valider le virement`.

```
Émetteur (créance sur Détenteur X) → Bénéficiaire (créance sur le même Détenteur X)
```

---

## 4. Échange particulier — détail

### 4.1 Objectif
**Enregistrer sur la plateforme un échange déjà négocié en dehors** entre deux membres (vendeur et acheteur). Il s'agit d'un échange **de gré à gré**, privé et bilatéral : chaque partie cède un produit contre un autre.

> Message affiché : l'échange a été convenu entre vendeur et acheteur, et le formulaire sert à l'enregistrer. Il est conseillé de **documenter la remise de chaque produit** pour garder des preuves en cas de litige.

### 4.2 Acteurs

| Rôle | Description |
|---|---|
| **Initiateur (Agent1)** | Membre connecté qui saisit l'échange. Il cède le Produit1. |
| **Contrepartie (Agent2)** | Membre qui reçoit la proposition. Il cède le Produit2. |
| **Détenteur de l'initiateur** | Membre qui garde physiquement le Produit1 de l'initiateur (cela peut être l'initiateur lui-même). |
| **Détenteur de la contrepartie** | Membre qui garde physiquement le Produit2 de la contrepartie. |

### 4.3 Formulaire (champ par champ)

| # | Champ | Type | Règle / comportement observé |
|---|---|---|---|
| 1 | Contrepartie de l'échange (Agent2) | E-mail | Membre confirmé |
| 2 | Détenteur de l'initiateur | E-mail | Membre chez qui l'initiateur a un solde |
| 3 | Site du détenteur de l'initiateur | Liste | **Liste dynamique**, vide (« No options to select ») tant que le détenteur n'est pas saisi. Elle propose les sites de ce détenteur. |
| 4 | Détenteur de la contrepartie | E-mail | Détenteur du produit de la contrepartie |
| 5 | Site de la contrepartie | Liste | Dynamique, dépend du champ 4 |
| 6 | Produit à échanger (Produit1) | Liste | Catalogue des produits validés |
| 7 | Montant à échanger (X) | Nombre | Quantité de Produit1 cédée |
| 8 | Produit de la contrepartie (Produit2) | Liste | Catalogue des produits validés |
| 9 | Quantité à échanger (Y) | Nombre | Quantité de Produit2 reçue |
| — | **Ajouter une ligne** | Bouton | Plusieurs couples Produit1/Produit2 dans un même échange |
| 10 | Objet de la transaction | Texte long | Libellé ou justification |
| — | **Valider la proposition d'échange** | Bouton | **Désactivé** tant que le formulaire est incomplet |

Le prix implicite d'une ligne vaut **Y / X** unités de Produit2 par unité de Produit1.

### 4.4 Flux

```mermaid
sequenceDiagram
    autonumber
    actor A as Initiateur (Agent1)
    participant P as Plateforme
    actor B as Contrepartie (Agent2)

    Note over A,B: Négociation hors plateforme
    A->>P: Saisit contrepartie, détenteurs/sites, Produit1×X ⇄ Produit2×Y, objet
    A->>P: « Valider la proposition d'échange »
    P-->>A: Transaction visible dans « Transactions en cours »
    P-->>B: Demande visible dans « Transactions à valider » (+ mail selon notifications)
    alt Contrepartie accepte
        B->>P: Accepte
        P->>P: Contrôle des soldes (déduit)
        P->>P: Écritures : créance Produit1 (chez détenteur A) → B
        P->>P: Écritures : créance Produit2 (chez détenteur B) → A
        P-->>A: État « Acceptée / Exécutée », soldes mis à jour
        P-->>B: Soldes mis à jour
    else Contrepartie refuse
        B->>P: Refuse
        P-->>A: État « Refusée » (aucun mouvement)
    end
```

### 4.5 Effet comptable *(déduit)*

| Partie | Avant | Après |
|---|---|---|
| Initiateur (A) | +X Produit1 chez Détenteur_A / Site_A | +Y Produit2 chez Détenteur_B / Site_B |
| Contrepartie (B) | +Y Produit2 chez Détenteur_B / Site_B | +X Produit1 chez Détenteur_A / Site_A |

Le transfert porte sur les **droits**. La marchandise reste chez le même détenteur et sur le même site. Il faudra ensuite un **retrait** pour la récupérer physiquement.

### 4.6 États possibles
`Proposée / En attente` → `Acceptée (exécutée)` | `Refusée` | `Annulée` *(par l'initiateur avant acceptation, déduit)*.

> **Exemple réel (historique) :** 30/11/2026 15:38:47 UTC — « Échange privé », objet « ok », 80,00 MGA, état **Refusée**, réf. `3d0fcd77…`.

### 4.7 Règles de gestion

- **RG-EP-01** : la contrepartie et les détenteurs doivent être des membres confirmés.
- **RG-EP-02** : les sites proposés dépendent du détenteur choisi.
- **RG-EP-03** : seuls les produits du catalogue validé sont sélectionnables.
- **RG-EP-04** : X > 0 et Y > 0. La précision suit le nombre de décimales du produit *(déduit)*.
- **RG-EP-05** : le bouton reste désactivé tant que les champs obligatoires sont vides.
- **RG-EP-06** : l'échange ne s'exécute qu'après l'acceptation explicite de la contrepartie.
- **RG-EP-07** : chaque partie doit avoir le solde suffisant au moment de l'exécution *(déduit)*.

---

## 5. Échange public et Marketplace — détail

### 5.1 Objectif
Publier une **offre ouverte à tous les membres**, sous forme d'ordre à cours limité : « je cède Q unités de *Produit proposé* au taux T de *Produit demandé* ». L'offre apparaît dans la **Marketplace**, où n'importe quel membre peut l'exécuter.

### 5.2 Acteurs

| Rôle | Description |
|---|---|
| **Vendeur / Offreur** | Membre qui publie l'offre |
| **Détenteur1** | Garde le produit proposé |
| **Acheteur / Preneur** | Membre qui clique sur « Échanger » dans la Marketplace |
| **Détenteurs et sites acceptés** | Liste blanche des endroits où le vendeur accepte de recevoir le produit demandé |

### 5.3 Formulaire de publication (Opération 7)

| # | Champ | Type | Règle / comportement |
|---|---|---|---|
| 1 | Détenteur1 | E-mail | Détenteur du produit proposé |
| 2 | Site du produit proposé | Liste | Dynamique, dépend du Détenteur1 |
| 3 | Produit proposé | Liste | Catalogue validé |
| 4 | Quantité | Nombre | Quantité mise en vente |
| 5 | Produit demandé | Liste | Catalogue validé |
| 6 | **Taux** | Nombre | Info-bulle : *unités de produit demandé pour une unité de produit proposé* |
| — | Ajouter une ligne | Bouton | Plusieurs offres dans une même publication |
| 7 | **Détenteurs et sites de contrepartie acceptés** (bloc repliable) | | |
| 7a | Détenteur accepté n (e-mail) | E-mail | Où l'acheteur peut payer |
| 7b | Site accepté n | Liste | Dynamique, dépend de 7a |
| — | Ajouter un détenteur et un site | Bouton | Plusieurs lieux de règlement acceptés |
| — | **Valider l'offre publique** | Bouton | Désactivé tant que le formulaire est incomplet |

**Exemple de calcul :** offre de 1 000 kg de Riz au taux de 3 500 (MGA par kg). Un acheteur qui prend 200 kg paie 200 × 3 500 = **700 000 MGA**.

### 5.4 Marketplace (écran d'exécution)

**Filtres :** Produit proposé · Produit de contrepartie · Vendeur · **Tri du taux** (croissant ou décroissant).
**Rafraîchissement :** automatique **toutes les 5 secondes**.

| Colonne | Signification |
|---|---|
| Produit proposé | Ce que vend l'offreur |
| Quantité restante | Solde encore disponible, ce qui permet une **exécution partielle** |
| Détenteur | Qui garde le produit |
| Site de stockage | Où il se trouve |
| Contrepartie | Produit demandé |
| Taux | Prix unitaire en produit demandé |
| Vendeur | Offreur |
| **Échanger** | Bouton d'exécution |

> **Offre observée :** 88 000,00 **MGA** proposés par randrianaivo.dominique@gmail.com, stockés au **HANGAR AMBOHIDROA**, contre du **Riz** au taux de **0,000285** Riz par MGA (soit environ 3 509 MGA pour une unité de riz).

### 5.5 Flux

```mermaid
sequenceDiagram
    autonumber
    actor V as Vendeur
    participant P as Plateforme
    participant M as Marketplace
    actor A as Acheteur

    V->>P: Opération 7 : produit, quantité, produit demandé, taux, lieux acceptés
    V->>P: « Valider l'offre publique »
    P->>P: Contrôle du solde du vendeur chez Détenteur1/Site (déduit)
    P->>M: Publication de l'offre (Quantité restante = Q)
    loop Toutes les 5 s
        M-->>A: Liste filtrée et triée par taux
    end
    A->>M: « Échanger » sur une offre
    A->>P: Choisit la quantité, ainsi que le détenteur et le site de paiement parmi ceux acceptés (déduit)
    P->>P: Contrôle du solde de l'acheteur (quantité × taux)
    P->>P: Écritures : Produit proposé (chez Détenteur1) → Acheteur
    P->>P: Écritures : Produit demandé (chez détenteur accepté) → Vendeur
    P->>M: Quantité restante diminuée (offre retirée à 0)
    P-->>V: Notification et historique
    P-->>A: Notification et historique
```

### 5.6 Règles de gestion

- **RG-PUB-01** : Taux = unités de produit demandé ÷ unités de produit proposé.
- **RG-PUB-02** : la quantité publiée ne peut pas dépasser le solde disponible du vendeur chez le Détenteur1 sur le site choisi *(déduit)*.
- **RG-PUB-03** : l'acheteur ne peut régler que chez un **détenteur et un site acceptés** par le vendeur. Cela garantit au vendeur que le paiement arrive chez un détenteur de confiance.
- **RG-PUB-04** : l'exécution peut être **partielle**, et la quantité restante est mise à jour en temps réel.
- **RG-PUB-05** : contrairement à l'échange particulier, l'acheteur exécute sans accord supplémentaire du vendeur. **L'offre publiée vaut engagement** *(déduit de l'absence d'étape de validation dans la Marketplace)*.
- **RG-PUB-06** : seuls les produits validés sont proposables.

---

## 6. Convention d'échanges à terme — détail

### 6.1 Objectif
Formaliser un **contrat multipartite à échéances futures** (livraison différée, paiement échelonné, échange croisé à terme). La convention fixe à l'avance, pour chaque échéance, **qui doit quoi à qui, quand, et depuis quel détenteur et quel site**.

### 6.2 Les trois étapes (texte officiel de l'écran, résumé)

| Étape | Description | Effet sur les soldes |
|---|---|---|
| **1. Initiation** | L'initiateur choisit les parties prenantes, définit chaque échéance (date, débiteur, créancier, détenteur et site, produits et quantités), vérifie le récapitulatif puis **soumet aux signatures**. | **Aucun** : ni virement, ni réservation de solde |
| **2. Signatures** | Chaque partie reçoit la demande dans « Transactions à valider » et doit signer. La convention reste **en attente jusqu'à la dernière signature**. L'initiateur signe aussi s'il est partie prenante. **Un refus, ou une annulation par l'initiateur avant activation, annule la convention.** | Aucun |
| **3. Exécution** | Après la dernière signature, la convention est **activée**. À chaque date prévue, le **débiteur désigné exécute** les virements. Tous les produits d'une même échéance partent **ensemble**, et chaque échéance est exécutée **séparément**. | Le **solde confirmé** du débiteur doit couvrir les quantités |

### 6.3 Formulaire

**A. Parties prenantes**

| Champ | Règle |
|---|---|
| Membre partie prenante n° 1, n° 2… (e-mail) | Deux au minimum par défaut. Il faut des **membres confirmés**. |
| Ajouter une partie prenante | Permet des conventions à N parties |

**B. Échéances** (blocs répétables avec « Ajouter une échéance »)

| Champ | Type | Règle |
|---|---|---|
| Date (UTC) | Date | Par défaut, la date du jour |
| Heure (UTC) | Heure | Toutes les heures sont en **UTC** (UTC+3 à Madagascar, donc à convertir) |
| Débiteur de l'échéance | Liste | **Dynamique**, choisi parmi les parties prenantes saisies |
| Créancier de l'échéance | Liste | Dynamique, parmi les parties prenantes |
| Détenteur (e-mail) | E-mail | Chez qui se trouvent les produits du débiteur |
| Site du détenteur | Liste | Dynamique, dépend du détenteur |
| Produit n° k | Liste | Catalogue validé |
| Quantité | Nombre | **Strictement positive** |
| Ajouter un produit à cette échéance | Bouton | Plusieurs produits livrés ensemble |

**C. Récapitulatif avant soumission** (tableau mis à jour en direct)

| Échéance | Échéance prévue (UTC) | Débiteur | Créancier | Détenteur | Site | Produit | Quantité |
|---|---|---|---|---|---|---|---|

**D. Action :** `Soumettre la convention aux signatures`. Le bouton reste désactivé tant que la saisie est incomplète.

### 6.4 Flux complet

```mermaid
sequenceDiagram
    autonumber
    actor I as Initiateur
    participant P as Plateforme
    actor A as Partie prenante A
    actor B as Partie prenante B

    rect rgb(235,245,255)
    Note over I,P: Étape 1 — Initiation
    I->>P: Parties prenantes (A, B…)
    I->>P: Échéances : date/heure UTC, débiteur, créancier, détenteur/site, produits/quantités
    P-->>I: Récapitulatif
    I->>P: « Soumettre la convention aux signatures » (aucun mouvement de solde)
    end

    rect rgb(255,248,230)
    Note over P,B: Étape 2 — Signatures
    P-->>A: Demande dans « Transactions à valider »
    P-->>B: Demande dans « Transactions à valider »
    A->>P: Signe
    B->>P: Signe (dernière signature)
    Note over P: Un refus ou une annulation par l'initiateur ⇒ convention annulée
    end

    rect rgb(235,255,240)
    Note over P,B: Étape 3 — Exécution
    P->>P: Convention ACTIVÉE → visible dans « Mes conventions »
    Note over A: Échéance 1 (date T1), débiteur = A
    A->>P: Exécute les virements de l'échéance 1 (tous les produits ensemble)
    P->>P: Contrôle du solde confirmé de A ≥ quantités
    P-->>B: Créances transférées au créancier B
    Note over B: Échéance 2 (date T2), débiteur = B
    B->>P: Exécute l'échéance 2
    P-->>A: Créances transférées au créancier A
    end
```

### 6.5 Machine à états *(déduite des textes de l'écran)*

```mermaid
stateDiagram-v2
    [*] --> Brouillon : saisie du formulaire
    Brouillon --> EnAttenteSignatures : Soumettre aux signatures
    EnAttenteSignatures --> EnAttenteSignatures : signature partielle
    EnAttenteSignatures --> Annulée : refus d'une partie
    EnAttenteSignatures --> Annulée : annulation par l'initiateur
    EnAttenteSignatures --> Active : dernière signature
    Active --> Active : échéance n exécutée
    Active --> Terminée : dernière échéance exécutée
    Annulée --> [*]
    Terminée --> [*]
```

Par échéance : `À venir` → `Exigible (date atteinte)` → `Exécutée` (ou bloquée si le solde est insuffisant, *déduit*).

### 6.6 Exemple de convention (vente de riz payée en deux fois)

| Éch. | Date (UTC) | Débiteur | Créancier | Détenteur / Site | Produit | Qté |
|---|---|---|---|---|---|---|
| 1 | 15/12/2026 06:00 | Vendeur | Acheteur | Vendeur / Hangar A | Riz | 1 000 |
| 2 | 15/12/2026 06:00 | Acheteur | Vendeur | Banque X / Agence | MGA | 1 750 000 |
| 3 | 15/01/2027 06:00 | Acheteur | Vendeur | Banque X / Agence | MGA | 1 750 000 |

### 6.7 Règles de gestion

- **RG-CONV-01** : toutes les parties prenantes doivent être des membres confirmés.
- **RG-CONV-02** : le débiteur et le créancier d'une échéance sont choisis **parmi les parties prenantes**.
- **RG-CONV-03** : les quantités doivent être strictement positives.
- **RG-CONV-04** : toutes les dates et heures sont en **UTC**.
- **RG-CONV-05** : la soumission ne crée **ni mouvement ni réservation** de solde.
- **RG-CONV-06** : l'activation exige **l'unanimité** des signatures, y compris celle de l'initiateur s'il est partie prenante.
- **RG-CONV-07** : un seul refus, ou une annulation par l'initiateur avant activation, **annule** la convention.
- **RG-CONV-08** : l'exécution est **déclenchée par le débiteur** à la date prévue, et n'est pas automatique.
- **RG-CONV-09** : une échéance est **atomique** (tous ses produits partent ensemble), et les échéances sont indépendantes entre elles.
- **RG-CONV-10** : le **solde confirmé** du débiteur doit couvrir l'échéance au moment de l'exécution.

> **Point d'attention :** comme aucun solde n'est réservé à la signature, un débiteur peut se retrouver sans provision le jour de l'échéance. Le risque de contrepartie reste donc à la charge du créancier.

---

## 7. Pages de consultation et de suivi

| Page | Contenu | Fonctions |
|---|---|---|
| **Mes actifs à vue** | Soldes cumulés non nuls par produit, contrepartie ou détenteur, site et statut | Filtres Produit, Détenteur, Site, Statut, et « Réinitialiser les filtres » |
| **Mes passifs à vue** | Obligations envers d'autres membres (dépôts reçus) | Alimentée après exécution des phases de dépôt |
| **Mes conventions** | Conventions **signées et valides** | Suivi des échéances |
| **Mes sites de stockage** | Liste des sites du membre | Créer un site, modifier un site (nom, adresse, description) |
| **Produits** | Mes propositions et le catalogue validé | Créer un produit (nom, description, décimales) puis **soumettre à validation** ; proposer une modification d'un produit existant |
| **Transactions à valider** | Demandes qui attendent **mon** action | Accepter, refuser, confirmer ou signer |
| **Transactions en cours** | Transactions que **j'ai** lancées et qui ne sont pas terminées | Suivi, annulation possible *(déduit)* |
| **Marketplace** | Offres publiques | Filtres, tri par taux, bouton « Échanger », rafraîchissement toutes les 5 s |
| **Journal et Excel** | Onglet **Journal et Excel** : écritures brutes (`date_utc`, `type`, `reference`, `objet`, `amount`, `avant`, `apres`, `mode`, `nature`) ; onglet **Soldes et phases** ; onglet **Tests automatiques** ; réglage **Mes notifications par mail** | Les écritures opposées, les doublons de clé et les écritures non appliquées sont conservés à part ; export Excel |
| **Historique des transactions** | Toutes les transactions (horodatage UTC, type, objet, produits, quantités, état, référence) | Bouton « Détails » par transaction. Un administrateur voit tous les comptes. |

---

## 8. Cycle de vie commun d'une transaction

```mermaid
flowchart LR
    A[Opérations : saisie du formulaire] --> B{Validation par un tiers ?}
    B -- Non --> E[Exécution immédiate]
    B -- Oui --> C[Initiateur : Transactions en cours]
    C --> D[Tiers : Transactions à valider]
    D -- Accepte / signe --> E
    D -- Refuse --> R[État Refusée]
    C -- Annule --> X[État Annulée]
    E --> J[Journal : écritures physique + droits et obligations]
    J --> S[Mes actifs / Mes passifs mis à jour]
    J --> H[Historique des transactions]
    J --> N[Notification par mail]
```

---

## 9. Comparatif des trois mécanismes d'échange

| Critère | Échange particulier | Échange public | Convention à terme |
|---|---|---|---|
| Nature | Bilatéral, de gré à gré | Ordre ouvert au marché | Contrat multipartite |
| Contrepartie | Désignée nommément | Tout membre (premier arrivé) | Parties prenantes nommées |
| Négociation | Hors plateforme, avant la saisie | Prix fixé par le vendeur (taux) | Hors plateforme, puis formalisée |
| Validation | Acceptation de la contrepartie | Aucune : l'offre vaut engagement *(déduit)* | Signature unanime |
| Moment de l'exécution | Dès l'acceptation | Dès le clic sur « Échanger » | À chaque date d'échéance, par le débiteur |
| Exécution partielle | Non | **Oui** (quantité restante) | Par échéance |
| Plusieurs produits | Oui (lignes) | Oui (lignes) | Oui (par échéance) |
| Réservation de solde | — | Probable pour la quantité publiée *(à confirmer)* | **Non** |
| Usage typique | Troc ou vente déjà conclue | Place de marché, bourse de produits | Livraison différée, paiement échelonné |
