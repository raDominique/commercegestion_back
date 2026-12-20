# Plateforme commercegestion — Spécification des nouveaux modules

> **Application :** https://laboratoire.commercegestion.online/ (Laboratoire de simulation)
> **Date d'analyse :** 20/12/2026, en complément du document *Fonctionnalités et flux* du 07/12/2026
> **Méthode :** exploration de l'interface sans rien soumettre. Les points marqués *(déduit)* viennent des textes d'aide et de la logique des écrans. Les points marqués *(à clarifier)* sont à confirmer avec le client.
> **Public :** équipe backend `commercegestion_back` (NestJS)

---

## Sommaire

1. [Vue d'ensemble des évolutions](#1-vue-densemble-des-évolutions)
2. [Référentiel des formulaires (codes Fxxx)](#2-référentiel-des-formulaires-codes-fxxx)
3. [Mon profil (F062, F008)](#3-mon-profil-f062-f008)
4. [**Relation déposant ↔ dépositaire (F026 → F030)**](#4-relation-déposant--dépositaire-f026--f030)
5. [Mes prix (F038, F039)](#5-mes-prix-f038-f039)
6. [Agents et mandats (F075 → F078)](#6-agents-et-mandats-f075--f078)
7. [Historique des conventions (F047)](#7-historique-des-conventions-f047)
8. [Impacts sur les modules existants](#8-impacts-sur-les-modules-existants)
9. [Modèle de données backend proposé](#9-modèle-de-données-backend-proposé)
10. [Contrat d'API indicatif](#10-contrat-dapi-indicatif)
11. [Anomalies relevées dans le prototype](#11-anomalies-relevées-dans-le-prototype)
12. [Questions ouvertes pour le client](#12-questions-ouvertes-pour-le-client)

---

## 1. Vue d'ensemble des évolutions

### 1.1 Nouvelle navigation

```
Navigation (★ = nouveau)
├── ★ Mon profil
├── Opérations
├── Mes actifs à vue
├── Mes passifs à vue
├── ★ Mes dépositaires
├── ★ Mes déposants
├── Mes conventions
├── Mes sites de stockage
├── Produits
├── ★ Mes prix
├── Transactions à valider
├── Transactions en cours
├── Marketplace
├── ★ Mes agents
├── ★ Mes mandats
├── Journal et Excel
├── Historique des transactions
└── ★ Historique des conventions
```

### 1.2 Synthèse

| Module | Finalité métier | Formulaires |
|---|---|---|
| Mon profil | Identification du membre (KYC) en tant que particulier ou personne morale | F062, F008 |
| Mes dépositaires | Côté déposant : demander et suivre les relations de garde | F026, F027 |
| Mes déposants | Côté dépositaire : examiner, accepter et suivre les relations | F028 → F030 *(déduit)* |
| Mes prix | Prix par défaut pré-remplis dans les échanges | F038, F039 |
| Mes agents | Le mandant crée des mandats de délégation | F075, F076 |
| Mes mandats | L'agent consulte ses mandats reçus et leurs notifications | F077, F078 |
| Historique des conventions | Archive des conventions | F047 |

### 1.3 Changement de paradigme

Le prototype passe d'un modèle **« tout membre peut déposer chez tout membre »** à un modèle **contractualisé et délégable** :

1. **Identité** : chaque membre a un profil typé.
2. **Relation** : une garde de biens exige une relation acceptée et bornée par un périmètre de produits.
3. **Délégation** : un membre peut faire agir un autre membre en son nom, parcours par parcours.

---

## 2. Référentiel des formulaires (codes Fxxx)

Chaque écran porte désormais un **identifiant de formulaire**. La page *Mes agents* affiche la liste des **parcours actuellement raccordés** au système de permissions :

```
F062, F008, F009, F010, F011, F012, F013, F014, F015, F024, F025, F016, F017, F018,
F020, F031, F032, F033, F034, F035, F036, F037, F038, F039, F041, F042, F047, F063,
F064, F068, F069, F070, F046, F061, F072, F074, F054, F055, F056, F057, F065, F066,
F071, F026, F027, F028, F029, F030, F019, F021, F022, F023, F040, F043, F044, F045,
F067, F073
```

> Texte affiché : les autres permissions restent **sans accès** tant que leur parcours n'est pas raccordé.

### 2.1 Correspondances observées

| Code | Écran |
|---|---|
| F008, F062 | Mon profil |
| F016 | Opération hors plateforme |
| F026 | Demander à devenir déposant |
| F027 | Mes dépositaires (liste) |
| F030 | Mes déposants (liste) |
| F038 | Ajouter ou modifier un prix |
| F039 | Mes prix enregistrés |
| F047 | Historique des conventions |
| F075 | Créer un agent / mandat |
| F076 | Mes agents (liste des mandats créés) |
| F077 | Mes mandats (mandats reçus) |
| F078 | Notifications de mandat |

### 2.2 Recommandation backend

- **Le code Fxxx devient l'unité de permission.** Il faut un référentiel `FormCatalog` (code, libellé, module, `connected: boolean`, `sensitivity`) versionné en base et **non codé en dur** dans les gardes.
- **Refus par défaut** : un code non raccordé ou absent du mandat est refusé (principe du moindre privilège).
- Il faut obtenir du client la **table complète Fxxx ↔ écran ↔ action** : c'est la pièce maîtresse de la matrice d'autorisations.

---

## 3. Mon profil (F062, F008)

### 3.1 Écran

> Choisissez votre type de profil, puis validez ce choix pour accéder au formulaire correspondant.

| Champ | Type | Valeurs |
|---|---|---|
| Vous êtes | Radio | **Particulier** · **Personne morale** |
| — | Bouton | `Valider mon choix` |

Le choix ouvre le formulaire d'identité correspondant *(non exploré, car la validation modifie le profil)*.

### 3.2 Flux

```mermaid
flowchart LR
    A[Membre connecté] --> B{Type de profil}
    B -- Particulier --> C[Formulaire identité personne physique]
    B -- Personne morale --> D[Formulaire identité entreprise / association]
    C --> E[Profil complété]
    D --> E
    E --> F[Données partageables selon le niveau<br/>Minimal / Étendu / Complet]
```

### 3.3 Règles de gestion

- **RG-PRO-01** : le type de profil est choisi une fois puis validé. Sa modification ultérieure est *(à clarifier)*.
- **RG-PRO-02** : les champs du profil sont classés par **niveau de partage** (Minimal, Étendu, Complet), car ils alimentent la relation de garde (§4) *(déduit)*.
- **RG-PRO-03** : un profil incomplet peut bloquer certaines opérations *(à clarifier)*.

### 3.4 Bonnes pratiques backend

- Utiliser un **discriminant** `profileType: INDIVIDUAL | LEGAL_ENTITY`, avec deux sous-documents ou deux schémas Mongoose (`discriminator`).
- **Taguer chaque champ** avec son niveau de partage minimal. Le filtrage se fait côté serveur, jamais côté client.
- Les données personnelles sont **chiffrées au repos** pour les champs sensibles (identifiants officiels, adresse) et **journalisées en lecture** : qui a vu quoi, en vertu de quelle relation.

---

## 4. Relation déposant ↔ dépositaire (F026 → F030)

### 4.1 Objectif

Formaliser **avant tout apport** la relation entre :
- le **déposant**, qui confie ses biens et détient des droits sur eux ;
- le **dépositaire**, qui conserve les biens et a une obligation de restitution.

> Texte affiché sur l'écran : demandez une relation au membre qui conservera vos droits. Vous pouvez aussi **formaliser des droits déjà détenus** chez ce membre. La demande **ne déplace ni ne supprime aucun solde** et doit être **acceptée avant tout nouvel apport**.

### 4.2 Écrans

| Écran | Côté | Formulaire | Contenu |
|---|---|---|---|
| Mes dépositaires → *Demander à devenir déposant* | Déposant | F026 | Formulaire de demande |
| Mes dépositaires → *Mes dépositaires* | Déposant | F027 | Relations actives (« Aucune relation active ») |
| Mes déposants → demandes entrantes | Dépositaire | F028/F029 *(déduit)* | « Examinez les demandes entrantes et le périmètre proposé avant d'accepter la conservation des droits » |
| Mes déposants → *Mes déposants* | Dépositaire | F030 | Relations actives |

### 4.3 Formulaire F026 — champ par champ

| # | Champ | Type | Valeurs / règles |
|---|---|---|---|
| 1 | Adresse mail du dépositaire | E-mail | Membre confirmé, différent du demandeur *(déduit)* |
| 2 | **Périmètre des produits** | Liste | `Tous les produits` · `Liste inclusive — produits sélectionnés` · `Liste exclusive — tous les produits sauf la sélection` |
| 2b | Sélection de produits | Multi-sélection | Visible en mode inclusif ou exclusif *(déduit)* |
| 3 | **Niveau de partage du profil** | Liste | `Minimal` · `Étendu` · `Complet` |
| 4 | Partager l'identité des parrains qui ont eux-mêmes autorisé cette divulgation | Case | Facultatif |
| 5 | **Consentement** : « Je consens à partager les informations sélectionnées avec ce dépositaire afin de convenir de la relation » | Case | **Obligatoire** (bouton désactivé sans elle) |
| 6 | Message au dépositaire | Texte long | Facultatif |
| — | **Aperçu de la demande** | Tableau | Périmètre · Produits · Partage · **Justificatifs** · Consentement |
| — | `Envoyer la demande de relation` | Bouton | Désactivé tant que le formulaire est incomplet |

Aperçu par défaut :

| Élément | Choix |
|---|---|
| Périmètre | Tous les produits |
| Produits | Tous |
| Partage | minimal |
| Justificatifs | Aucun |
| Consentement | Non |

### 4.4 Sémantique du périmètre

| Mode | Produit P autorisé si… | Exemple |
|---|---|---|
| `ALL` | toujours | Le dépositaire garde tout |
| `INCLUDE` | P ∈ sélection | {Riz, Maïs} : uniquement des céréales |
| `EXCLUDE` | P ∉ sélection | sauf {MGA} : tous les biens sauf la monnaie |

> **Bonne pratique :** en mode `EXCLUDE`, un **nouveau produit** validé plus tard est automatiquement autorisé. C'est un comportement à faire **valider explicitement par le client**, car il élargit silencieusement le périmètre.

### 4.5 Flux

```mermaid
sequenceDiagram
    autonumber
    actor D as Déposant
    participant P as Plateforme
    actor G as Dépositaire

    D->>P: F026 : dépositaire, périmètre, niveau de partage, parrains, consentement, message
    P->>P: Contrôles : membre confirmé, pas de relation PENDING/ACTIVE existante, consentement = oui
    P-->>D: Demande « En attente » (Transactions en cours / F027)
    P-->>G: Demande entrante (Mes déposants + notification)
    G->>P: Consulte le profil du déposant, filtré selon le niveau de partage
    alt Acceptation
        G->>P: Accepte la conservation des droits
        P->>P: Relation ACTIVE (horodatage, version du consentement)
        P-->>D: Relation visible dans F027
        P-->>G: Relation visible dans F030
        Note over D,G: Les Dépôts (op. 2) deviennent possibles<br/>dans la limite du périmètre
        opt Droits déjà détenus
            P->>P: Soldes existants rattachés à la relation (aucun mouvement)
        end
    else Refus
        G->>P: Refuse
        P-->>D: Demande refusée, aucun apport possible
    end
```

### 4.6 Machine à états

```mermaid
stateDiagram-v2
    [*] --> PENDING : F026 envoyé
    PENDING --> ACTIVE : dépositaire accepte
    PENDING --> REJECTED : dépositaire refuse
    PENDING --> CANCELLED : déposant retire sa demande (à clarifier)
    ACTIVE --> SUSPENDED : suspension (à clarifier)
    SUSPENDED --> ACTIVE : reprise
    ACTIVE --> TERMINATING : demande de fin
    TERMINATING --> TERMINATED : soldes nuls (retrait intégral effectué)
    REJECTED --> [*]
    CANCELLED --> [*]
    TERMINATED --> [*]
```

*Les états SUSPENDED et TERMINATING sont proposés comme bonne pratique ; ils n'apparaissent pas dans le prototype.*

### 4.7 Règles de gestion

- **RG-REL-01** : une relation est orientée (déposant → dépositaire). La réciprocité n'est **pas** automatique *(à clarifier)*.
- **RG-REL-02** : une seule relation `PENDING` ou `ACTIVE` par couple orienté.
- **RG-REL-03** : la demande ne crée **aucune écriture** et ne modifie **aucun solde**.
- **RG-REL-04** : le consentement est obligatoire ; il porte sur **les informations sélectionnées** (niveau de partage + parrains).
- **RG-REL-05** : le dépositaire ne voit du profil du déposant que ce qu'autorise le niveau de partage.
- **RG-REL-06** : un **Dépôt** n'est possible que si une relation `ACTIVE` existe **et** que le produit entre dans le périmètre.
- **RG-REL-07** : une relation peut **régulariser des droits déjà détenus** chez le dépositaire, sans mouvement.
- **RG-REL-08** : le partage des **parrains** ne concerne que ceux qui ont eux-mêmes autorisé la divulgation (double consentement).
- **RG-REL-09** : modifier le périmètre ou le niveau de partage d'une relation active passe par une **nouvelle demande** soumise à acceptation *(bonne pratique proposée)*.
- **RG-REL-10** : la fin d'une relation est refusée tant que des soldes subsistent *(bonne pratique proposée)*.

### 4.8 Bonnes pratiques backend

- Le **consentement est un enregistrement immuable** : `{ givenAt, textVersion, sharingLevel, shareSponsors, ipHash }`. Un changement crée un nouvel enregistrement et ne modifie jamais l'ancien.
- Un **index unique partiel** Mongo sur `{ depositor, custodian }` avec `partialFilterExpression: { status: { $in: ['PENDING','ACTIVE'] } }` empêche les doublons même en cas d'accès concurrents.
- Un **service de politique unique**, `CustodyPolicyService.assertCanDeposit(depositorId, custodianId, productId)`, est appelé par le Dépôt dans la **même transaction** que les écritures.
- Le **profil exposé au dépositaire** est un DTO de projection construit selon `sharingLevel`. Aucun champ n'est filtré côté front.
- Chaque consultation du profil d'un déposant par un dépositaire est **auditée** (lecteur, relation, horodatage).

---

## 5. Mes prix (F038, F039)

### 5.1 Objectif

> Enregistrez un prix par produit, détenteur et site. Il sert de **valeur par défaut** dans les échanges privés et publics ; vous pourrez toujours modifier les champs avant de valider.

### 5.2 Formulaire F038

| Champ | Type | Règle |
|---|---|---|
| Produit | Liste | Catalogue validé |
| Détenteur | E-mail | Membre chez qui le produit est détenu |
| Site du détenteur | Liste dynamique | Dépend du détenteur |
| Produit de contrepartie par défaut | Liste | Catalogue validé |
| Prix / taux | Nombre > 0 | Unités de contrepartie pour 1 unité de produit (même convention que l'échange public) |
| `Enregistrer le prix` | Bouton | Crée ou met à jour la clé (produit, détenteur, site) |

**F039 — Mes prix enregistrés :** liste des prix (actuellement vide).

### 5.3 Flux

```mermaid
flowchart LR
    A[F038 : produit, détenteur, site,<br/>contrepartie, taux] --> B[(Prix par défaut<br/>clé : membre + produit + détenteur + site)]
    B -. pré-remplit .-> C[Échange particulier : Y / X]
    B -. pré-remplit .-> D[Échange public : produit demandé + taux]
    C --> E[L'utilisateur peut modifier avant de valider]
    D --> E
```

### 5.4 Règles de gestion

- **RG-PRIX-01** : un seul prix par (membre, produit, détenteur, site). Un nouvel enregistrement **remplace** l'ancien (upsert).
- **RG-PRIX-02** : le prix est une **suggestion** et n'engage pas le membre.
- **RG-PRIX-03** : le prix retenu est **celui de la transaction validée**, jamais relu depuis « Mes prix » au moment de l'exécution.

### 5.5 Bonnes pratiques backend

- Index unique `{ owner, product, holder, site }` et opération `findOneAndUpdate(..., { upsert: true })`.
- Taux stocké en **Decimal128**.
- Champs `updatedAt` et **historique des prix** facultatif mais recommandé (traçabilité et futures statistiques).

---

## 6. Agents et mandats (F075 → F078)

### 6.1 Objectif

Permettre à un membre (**mandant**) de déléguer à un autre membre (**agent**) le droit d'agir **en son nom** sur un ensemble de parcours (codes Fxxx), éventuellement jusqu'à une date de fin.

### 6.2 Écrans

| Écran | Côté | Formulaire | Contenu |
|---|---|---|---|
| Mes agents → onglet *Créer un agent* | Mandant | F075 | Création d'un mandat |
| Mes agents → onglet *Mes agents* | Mandant | F076 | Mandats créés (« Aucun mandat créé ») |
| Mes mandats | Agent | F077 | Mandats reçus (« Aucun mandat actif ») |
| Mes mandats → *Notifications de mandat* | Agent | F078 | Notifications |

### 6.3 Formulaire F075 « Identité et durée du mandat »

| Champ | Type | Valeur / règle |
|---|---|---|
| Mandant | Lecture seule | Membre connecté |
| **Statut initial** | Lecture seule | **Suspendu** |
| Adresse mail de l'agent | E-mail | Membre confirmé |
| Nom du mandat | Texte | Libellé |
| Note pour l'agent | Texte long | Facultatif |
| Date de fin UTC | Date | Facultative (mandat sans échéance sinon) |
| Heure de fin UTC | Heure | Par défaut 00:00 |
| **Permissions** | *(non rendu, voir anomalie §11)* | Codes Fxxx raccordés |
| Mention | — | « Pour *Agent initiateur*, saisissez chaque adresse et vérifiez le compte avant de l'ajouter » |
| `Créer le mandat suspendu` | Bouton | — |

> La mention « Agent initiateur » laisse supposer une permission qui autorise l'agent à **initier des opérations envers une liste blanche de contreparties**, saisies et vérifiées une par une *(déduit)*.

### 6.4 Flux

```mermaid
sequenceDiagram
    autonumber
    actor M as Mandant
    participant P as Plateforme
    actor A as Agent

    M->>P: F075 : agent, nom, note, date de fin, permissions (Fxxx)
    P->>P: Mandat créé avec statut SUSPENDU
    P-->>M: Visible dans F076
    M->>P: Active le mandat (déduit)
    P-->>A: Notification (F078) + mandat visible (F077)
    A->>P: Agit « pour le compte de » M sur un parcours Fxxx
    P->>P: Garde : mandat ACTIF ∧ non expiré ∧ Fxxx ∈ permissions ∧ Fxxx raccordé
    alt Autorisé
        P->>P: Exécute l'opération au nom de M
        P->>P: Audit : acteur = A, mandant = M, mandat = id
    else Refusé
        P-->>A: 403 (permission absente / mandat suspendu / expiré)
    end
    opt Fin du mandat
        M->>P: Suspend ou révoque
        P-->>A: Notification F078
    end
```

### 6.5 Machine à états

```mermaid
stateDiagram-v2
    [*] --> SUSPENDED : création (F075)
    SUSPENDED --> ACTIVE : activation par le mandant
    ACTIVE --> SUSPENDED : suspension
    ACTIVE --> EXPIRED : date de fin atteinte
    SUSPENDED --> REVOKED : révocation
    ACTIVE --> REVOKED : révocation
    EXPIRED --> [*]
    REVOKED --> [*]
```

### 6.6 Règles de gestion

- **RG-MAN-01** : un mandat naît **suspendu**. Aucune délégation n'est effective sans activation explicite.
- **RG-MAN-02** : l'agent doit être un membre confirmé, différent du mandant.
- **RG-MAN-03** : les permissions sont des **codes de parcours Fxxx**. Seuls les parcours raccordés sont délégables.
- **RG-MAN-04** : après la date de fin (UTC), le mandat est inopérant **sans traitement manuel**.
- **RG-MAN-05** : toute action d'un agent est **traçable** et rattachée au mandant et au mandat.
- **RG-MAN-06** : un agent ne peut pas **sous-déléguer** ni créer de mandat au nom du mandant *(bonne pratique proposée)*.
- **RG-MAN-07** : certaines actions sensibles (création de mandat, gestion du profil, consentements de partage) sont **non délégables** *(bonne pratique proposée, à valider)*.
- **RG-MAN-08** : la suspension ou la révocation prend effet **immédiatement**, y compris sur les sessions en cours de l'agent.

### 6.7 Bonnes pratiques backend

- **Garde NestJS `MandateGuard`** + décorateur `@RequiresForm('F0xx')` sur chaque route, avec un en-tête `X-On-Behalf-Of: <memberId>` ou un paramètre explicite.
- Le contrôle d'expiration se fait **à la lecture** (`endsAt > now`), pas seulement par un batch : un mandat expiré est refusé même si le cron n'est pas encore passé.
- **Audit** : chaque écriture du journal porte `actorId` (qui a cliqué) **et** `principalId` (pour le compte de qui).
- Les **validations critiques** (accepter un échange, signer une convention) faites par un agent doivent le mentionner dans l'historique visible par les contreparties.

---

## 7. Historique des conventions (F047)

| Élément | Description |
|---|---|
| Contenu | Liste des conventions passées (actuellement : « Aucune convention dans l'historique pour le moment ») |
| Différence avec *Mes conventions* | *Mes conventions* montre les conventions **signées et valides** ; l'historique montre les conventions **terminées, annulées ou refusées** *(déduit)* |

**Bonne pratique :** l'historique se lit depuis la même collection, filtrée par statut terminal, et non depuis une copie.

---

## 8. Impacts sur les modules existants

| Module existant | Impact | Nature |
|---|---|---|
| **Dépôt (op. 2)** | Exige une relation `ACTIVE` avec le dépositaire et un produit dans le périmètre | Contrôle bloquant |
| **Retrait / Retrait intégral** | Autorisés même si la relation est suspendue, pour ne pas bloquer la restitution *(bonne pratique, à valider)* | Contrôle |
| **Échange particulier / public** | Pré-remplissage depuis *Mes prix* | Ergonomie |
| **Toutes les opérations** | Peuvent être réalisées par un agent mandaté ; double traçabilité acteur/mandant | Sécurité + audit |
| **Transactions à valider** | Inclut les demandes de relation et, côté agent, les validations déléguées *(déduit)* | Flux |
| **Profil** | Alimente les données partagées avec les dépositaires | Données |
| **Journal** | Nouveaux champs `actorId`, `principalId`, `mandateId`, `relationshipId` | Audit |

---

## 9. Modèle de données backend proposé

### 9.1 Schémas (Mongoose, TypeScript)

```ts
// ---------- Profil ----------
export enum ProfileType { INDIVIDUAL = 'INDIVIDUAL', LEGAL_ENTITY = 'LEGAL_ENTITY' }
export enum SharingLevel { MINIMAL = 'MINIMAL', EXTENDED = 'EXTENDED', FULL = 'FULL' }

@Schema({ timestamps: true, discriminatorKey: 'profileType' })
export class MemberProfile {
  @Prop({ type: Types.ObjectId, ref: 'Member', required: true, unique: true })
  member: Types.ObjectId;

  @Prop({ enum: ProfileType, required: true })
  profileType: ProfileType;
  // Les champs spécifiques vont dans les discriminators IndividualProfile / LegalEntityProfile.
  // Chaque champ est associé à un SharingLevel minimal dans une table de métadonnées.
}

// ---------- Relation de garde ----------
export enum ScopeMode { ALL = 'ALL', INCLUDE = 'INCLUDE', EXCLUDE = 'EXCLUDE' }
export enum RelationshipStatus {
  PENDING = 'PENDING', ACTIVE = 'ACTIVE', REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED', SUSPENDED = 'SUSPENDED',
  TERMINATING = 'TERMINATING', TERMINATED = 'TERMINATED',
}

@Schema({ _id: false })
export class ConsentRecord {
  @Prop({ required: true }) givenAt: Date;
  @Prop({ required: true }) textVersion: string;      // version du texte consenti
  @Prop({ enum: SharingLevel, required: true }) sharingLevel: SharingLevel;
  @Prop({ required: true }) shareSponsors: boolean;
}

@Schema({ timestamps: true, optimisticConcurrency: true })
export class CustodyRelationship {
  @Prop({ type: Types.ObjectId, ref: 'Member', required: true, index: true }) depositor: Types.ObjectId;
  @Prop({ type: Types.ObjectId, ref: 'Member', required: true, index: true }) custodian: Types.ObjectId;

  @Prop({ enum: ScopeMode, required: true }) scopeMode: ScopeMode;
  @Prop({ type: [Types.ObjectId], ref: 'Product', default: [] }) scopeProducts: Types.ObjectId[];

  @Prop({ type: [ConsentRecord], default: [] }) consents: ConsentRecord[]; // ajout seul, jamais modifié
  @Prop() message?: string;
  @Prop({ type: [String], default: [] }) attachments: string[];             // justificatifs (clés S3)

  @Prop({ enum: RelationshipStatus, default: RelationshipStatus.PENDING }) status: RelationshipStatus;
  @Prop() decidedAt?: Date;
  @Prop({ type: Types.ObjectId, ref: 'Member' }) decidedBy?: Types.ObjectId;
}
// Un seul PENDING/ACTIVE par couple orienté
CustodyRelationshipSchema.index(
  { depositor: 1, custodian: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['PENDING', 'ACTIVE'] } } },
);

// ---------- Prix par défaut ----------
@Schema({ timestamps: true })
export class DefaultPrice {
  @Prop({ type: Types.ObjectId, ref: 'Member', required: true }) owner: Types.ObjectId;
  @Prop({ type: Types.ObjectId, ref: 'Product', required: true }) product: Types.ObjectId;
  @Prop({ type: Types.ObjectId, ref: 'Member', required: true }) holder: Types.ObjectId;
  @Prop({ type: Types.ObjectId, ref: 'Site', required: true }) site: Types.ObjectId;
  @Prop({ type: Types.ObjectId, ref: 'Product', required: true }) counterProduct: Types.ObjectId;
  @Prop({ type: Types.Decimal128, required: true }) rate: Types.Decimal128;
}
DefaultPriceSchema.index({ owner: 1, product: 1, holder: 1, site: 1 }, { unique: true });

// ---------- Mandats ----------
export enum MandateStatus { SUSPENDED = 'SUSPENDED', ACTIVE = 'ACTIVE', EXPIRED = 'EXPIRED', REVOKED = 'REVOKED' }

@Schema({ timestamps: true, optimisticConcurrency: true })
export class Mandate {
  @Prop({ type: Types.ObjectId, ref: 'Member', required: true, index: true }) principal: Types.ObjectId;
  @Prop({ type: Types.ObjectId, ref: 'Member', required: true, index: true }) agent: Types.ObjectId;
  @Prop({ required: true }) name: string;
  @Prop() note?: string;
  @Prop({ type: [String], required: true }) permissions: string[];          // codes Fxxx
  @Prop({ type: [Types.ObjectId], ref: 'Member', default: [] }) allowedCounterparties: Types.ObjectId[]; // « Agent initiateur »
  @Prop() endsAt?: Date;                                                     // UTC
  @Prop({ enum: MandateStatus, default: MandateStatus.SUSPENDED }) status: MandateStatus;
}

// ---------- Référentiel des parcours ----------
@Schema({ timestamps: true })
export class FormCatalog {
  @Prop({ required: true, unique: true }) code: string;   // 'F026'
  @Prop({ required: true }) label: string;
  @Prop({ required: true }) module: string;
  @Prop({ default: false }) connected: boolean;           // « parcours raccordé »
  @Prop({ default: true }) delegable: boolean;            // false pour F075, profil, consentement…
}
```

### 9.2 Garde de mandat (squelette)

```ts
@Injectable()
export class MandateGuard implements CanActivate {
  constructor(private reflector: Reflector, private mandates: MandateService, private forms: FormCatalogService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const formCode = this.reflector.get<string>(REQUIRES_FORM, ctx.getHandler());
    if (!formCode) return true;

    const req = ctx.switchToHttp().getRequest();
    const actorId = req.user.id;
    const principalId = req.headers['x-on-behalf-of'] ?? actorId;

    const form = await this.forms.get(formCode);
    if (!form?.connected) throw new ForbiddenException('Parcours non raccordé');

    if (principalId === actorId) { req.principalId = actorId; return true; }
    if (!form.delegable) throw new ForbiddenException('Action non délégable');

    const mandate = await this.mandates.findUsable(principalId, actorId, formCode); // ACTIVE ∧ (endsAt > now ∨ null)
    if (!mandate) throw new ForbiddenException('Mandat absent, suspendu ou expiré');

    req.principalId = principalId;
    req.mandateId = mandate._id;
    return true;
  }
}
```

---

## 10. Contrat d'API indicatif

| Méthode | Route | Form | Description |
|---|---|---|---|
| `GET` | `/me/profile` | F062 | Profil du membre |
| `PUT` | `/me/profile` | F008 | Créer ou mettre à jour le profil |
| `POST` | `/custody-relationships` | F026 | Demander à devenir déposant |
| `GET` | `/custody-relationships?role=depositor` | F027 | Mes dépositaires |
| `GET` | `/custody-relationships?role=custodian&status=PENDING` | F028 | Demandes entrantes |
| `POST` | `/custody-relationships/:id/accept` | F029 | Accepter |
| `POST` | `/custody-relationships/:id/reject` | F029 | Refuser |
| `POST` | `/custody-relationships/:id/cancel` | F026 | Retirer sa demande |
| `GET` | `/custody-relationships/:id/depositor-profile` | F030 | Profil filtré par niveau de partage (audité) |
| `GET` | `/custody-relationships?role=custodian` | F030 | Mes déposants |
| `PUT` | `/default-prices` | F038 | Upsert d'un prix |
| `GET` | `/default-prices` | F039 | Mes prix |
| `DELETE` | `/default-prices/:id` | F038 | Supprimer un prix |
| `POST` | `/mandates` | F075 | Créer un mandat (SUSPENDED) |
| `GET` | `/mandates?role=principal` | F076 | Mes agents |
| `POST` | `/mandates/:id/activate` · `/suspend` · `/revoke` | F076 | Cycle de vie |
| `GET` | `/mandates?role=agent` | F077 | Mes mandats |
| `GET` | `/mandates/notifications` | F078 | Notifications |
| `GET` | `/conventions?status=TERMINATED,CANCELLED,REJECTED` | F047 | Historique des conventions |
| `GET` | `/forms` | — | Référentiel des parcours raccordés |

**Conventions transverses (bonnes pratiques) :**
- Les commandes à effet (`accept`, `reject`, `activate`…) exigent un en-tête **`Idempotency-Key`**.
- Une transition d'état invalide renvoie **409 Conflict** avec le code métier (`RELATIONSHIP_NOT_PENDING`, `MANDATE_EXPIRED`…).
- Une permission absente renvoie **403**. Une ressource d'un autre membre renvoie **404** (pas de fuite d'existence).
- La concurrence est gérée par **ETag / version** (`optimisticConcurrency`) pour les acceptations simultanées.

---

## 11. Anomalies relevées dans le prototype

| # | Écran | Constat | Gravité |
|---|---|---|---|
| 1 | Mes agents (F075) | La clé de traduction brute **`app.mandate_permissions`** s'affiche à la place du sélecteur de permissions. On ne peut pas choisir les droits du mandat. | **Haute** (fonction inutilisable) |
| 2 | Mes prix (F039) | Une liste de prix vide affiche « Aucune relation active. » : message copié d'un autre écran. | Faible |
| 3 | Historique des conventions (F047) | Au premier chargement, la page a affiché le contenu de *Mes mandats* (F078), puis s'est corrigée au second clic. Artefact de rendu Streamlit. | Faible (prototype seulement) |
| 4 | Demande de relation (F026) | L'aperçu contient une ligne **Justificatifs** (« Aucun ») mais aucun champ de dépôt de fichier n'est visible au niveau *Minimal*. | Moyenne (à clarifier) |

---

## 12. Questions ouvertes pour le client

**Relation de garde**
1. La relation est-elle strictement orientée, ou une acceptation crée-t-elle aussi la relation inverse ?
2. Quels champs du profil exactement pour *Minimal*, *Étendu* et *Complet* ?
3. Quels **justificatifs** sont attendus, et à partir de quel niveau ?
4. En mode `EXCLUDE`, un produit ajouté plus tard au catalogue est-il automatiquement couvert ?
5. Que deviennent les dépôts existants si le périmètre est réduit ou si la relation prend fin ?
6. Le déposant peut-il retirer sa demande avant décision ? Le dépositaire peut-il suspendre une relation active ?
7. Comment fonctionne le **parrainage**, qui n'a pas d'écran visible (qui parraine qui, quand, avec quelle autorisation) ?

**Mandats**
8. Comment le mandat passe-t-il de *Suspendu* à *Actif* (action du mandant, acceptation par l'agent, les deux) ?
9. L'agent doit-il **accepter** le mandat ?
10. Quels parcours sont **non délégables** ?
11. Que recouvre exactement la permission « Agent initiateur » et sa liste de contreparties vérifiées ?
12. Un agent peut-il avoir plusieurs mandants, et comment choisit-il pour qui il agit dans l'interface ?

**Référentiel Fxxx**
13. Fournir la table complète **code → écran → action** et la liste cible des parcours à raccorder.
