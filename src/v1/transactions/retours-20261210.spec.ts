jest.mock('@faker-js/faker', () => ({ faker: {} }));

import { Types } from 'mongoose';
import { ActifsService } from '../actifs/actifs.service';
import { PassifsService } from '../passifs/passifs.service';
import { LedgerDisplayService } from '../ledger-display/ledger-display.service';
import { ExchangeService } from '../exchange/exchange.service';
import {
  RightTransferParams,
  TransactionsService,
} from './transactions.service';
import { TransactionStatus, TransactionType } from './transactions.schema';

/**
 * Retours client du 10/12/2026 : virement de droit par le détenteur,
 * échange privé (8 mouvements élémentaires) et lignes « En vente publique /
 * particulier ». Les services réels tournent sur un modèle Mongoose en
 * mémoire, pour vérifier les soldes finaux des fichiers « Mouvement *.xlsx ».
 */

type Doc = Record<string, any>;

const same = (a: unknown, b: unknown) => String(a) === String(b);

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$expr') {
      return doc.quantite - (doc.quantiteEnAttente ?? 0) > 0;
    }
    if (key === '$or') {
      return (expected as Doc[]).some((f) => matches(doc, f));
    }
    const value = doc[key] as number;
    if (
      expected &&
      typeof expected === 'object' &&
      !(expected instanceof Types.ObjectId) &&
      !(expected instanceof Date)
    ) {
      const op = expected as {
        $ne?: unknown;
        $gt?: number;
        $gte?: number;
        $in?: unknown[];
      };
      if ('$ne' in op) return !same(value, op.$ne);
      if (op.$gt !== undefined) return value > op.$gt;
      if (op.$gte !== undefined) return value >= op.$gte;
      if (op.$in) return op.$in.some((x) => same(x, value));
    }
    return same(value, expected);
  });
}

function fakeModel() {
  const docs: Doc[] = [];
  const query = (result: unknown) => {
    const q: Doc = {
      populate: () => q,
      select: () => q,
      lean: () => q,
      sort: () => q,
      exec: () => Promise.resolve(result),
      then: (resolve: any, reject: any) =>
        Promise.resolve(result).then(resolve, reject),
    };
    return q;
  };

  class Model {
    [key: string]: any;
    constructor(data: Doc) {
      Object.assign(this, {
        _id: new Types.ObjectId(),
        quantiteEnAttente: 0,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      });
    }
    save() {
      if (!docs.includes(this)) docs.push(this);
      return Promise.resolve(this);
    }
    static docs = docs;
    static findOne = (f: Doc) => query(docs.find((d) => matches(d, f)) ?? null);
    static find = (f: Doc = {}) => query(docs.filter((d) => matches(d, f)));
    static findById = (id: unknown) =>
      query(docs.find((d) => same(d._id, id)) ?? null);
  }
  return Model;
}

const id = () => new Types.ObjectId().toString();

function setup() {
  const actifModel = fakeModel();
  const passifModel = fakeModel();
  const transactionModel = fakeModel();
  const actifs = new ActifsService(
    actifModel as any,
    transactionModel as any,
    {} as any,
    {} as any,
  );
  const passifs = new PassifsService(
    passifModel as any,
    transactionModel as any,
    {} as any,
  );
  const productService = {
    assertQuantityPrecision: jest.fn().mockResolvedValue(undefined),
    getDecimales: jest.fn().mockResolvedValue(2),
  };
  const siteService = {
    assertSiteBelongsTo: jest.fn().mockResolvedValue(undefined),
  };
  const transactions = new TransactionsService(
    transactionModel as any,
    actifs,
    passifs,
    productService as any,
    {} as any,
    {} as any,
    {} as any,
    siteService as any,
    {} as any,
    {} as any,
    {} as any,
  );
  for (const method of [
    'sendCreationNotification',
    'sendApprovalNotification',
    'sendRejectionNotification',
    'sendVirementDroitNotifications',
  ]) {
    jest
      .spyOn(transactions as any, method)
      .mockImplementation(() => Promise.resolve());
  }

  /** Dépôt confirmé : ligne du propriétaire, ligne miroir et passif. */
  const deposit = async (
    owner: string,
    holder: string,
    site: string,
    product: string,
    quantite: number,
  ) => {
    await actifs.addOrIncreaseActif(
      owner,
      site,
      product,
      quantite,
      0,
      holder,
      owner,
    );
    if (holder !== owner) {
      await actifs.addOrIncreaseActif(
        holder,
        site,
        product,
        quantite,
        0,
        holder,
        owner,
      );
      await passifs.addOrIncreasePassif(holder, site, product, quantite, owner);
    }
  };

  /** Ligne active (userId, détenteur, ayant-droit) ; null si absente. */
  const line = (user: string, holder: string, owner: string, product: string) =>
    actifModel.docs.find(
      (d) =>
        d.isActive &&
        same(d.userId, user) &&
        same(d.detentaire, holder) &&
        same(d.ayant_droit, owner) &&
        same(d.productId, product),
    ) ?? null;

  const debt = (holder: string, creditor: string, product: string) =>
    (passifModel.docs.find(
      (d) =>
        d.isActive &&
        same(d.userId, holder) &&
        same(d.creancierId, creditor) &&
        same(d.productId, product),
    )?.quantite as number | undefined) ?? 0;

  return {
    actifs,
    transactions,
    transactionModel,
    actifModel,
    deposit,
    line,
    debt,
  };
}

describe('Virement de droit par le détenteur (retour 10/12/2026)', () => {
  const H = id(); // détenteur, propriétaire du site MVOLA
  const D = id(); // déposant chez H
  const Z = id(); // bénéficiaire
  const site = id();
  const mga = id();

  async function withStock() {
    const ctx = setup();
    await ctx.deposit(H, H, site, mga, 100); // part propre de H
    await ctx.deposit(D, H, site, mga, 400); // dépôt de D chez H
    return ctx;
  }

  it('vire au-delà de sa part propre : solde propre négatif, passif envers le bénéficiaire', async () => {
    const ctx = await withStock();

    await ctx.transactions.createVirementDroit(
      {
        beneficiaryId: Z,
        detentaireId: H,
        siteId: site,
        productId: mga,
        quantite: 300,
      },
      H,
    );

    expect(ctx.line(H, H, H, mga)?.quantite).toBe(-200);
    expect(ctx.line(H, H, Z, mga)?.quantite).toBe(300);
    expect(ctx.line(Z, H, Z, mga)?.quantite).toBe(300);
    expect(ctx.line(H, H, D, mga)?.quantite).toBe(400);
    expect(ctx.debt(H, Z, mga)).toBe(300);
    expect(ctx.debt(H, D, mga)).toBe(400);
    // La marchandise n'a pas bougé : H détient toujours 500.
    await expect(ctx.actifs.heldAvailableQuantity(H, site, mga)).resolves.toBe(
      500,
    );
  });

  it('crée la ligne propre en négatif quand le détenteur ne garde que des dépôts', async () => {
    const ctx = setup();
    await ctx.deposit(D, H, site, mga, 400);

    await ctx.transactions.createVirementDroit(
      {
        beneficiaryId: Z,
        detentaireId: H,
        siteId: site,
        productId: mga,
        quantite: 150,
      },
      H,
    );

    expect(ctx.line(H, H, H, mga)?.quantite).toBe(-150);
    expect(ctx.debt(H, Z, mga)).toBe(150);
  });

  it('refuse un virement supérieur à la quantité détenue', async () => {
    const ctx = await withStock();

    await expect(
      ctx.transactions.createVirementDroit(
        {
          beneficiaryId: Z,
          detentaireId: H,
          siteId: site,
          productId: mga,
          quantite: 600,
        },
        H,
      ),
    ).rejects.toThrow('Quantité détenue insuffisante');
    expect(ctx.line(H, H, H, mga)?.quantite).toBe(100);
  });

  it('garde la règle stricte hors virement (échanges, conventions)', async () => {
    const ctx = await withStock();

    await expect(
      ctx.transactions.applyRightTransfer({
        detentaireId: H,
        depotId: site,
        productId: mga,
        fromId: H,
        toId: Z,
        quantite: 150,
      }),
    ).rejects.toThrow('Stock insuffisant');
  });

  it('chez un autre détenteur, seuls ses propres droits sont virables', async () => {
    const ctx = await withStock();

    await expect(
      ctx.transactions.createVirementDroit(
        {
          beneficiaryId: Z,
          detentaireId: H,
          siteId: site,
          productId: mga,
          quantite: 401,
        },
        D,
      ),
    ).rejects.toThrow('Stock insuffisant');
  });

  it('liste la quantité détenue et le solde Actif − Passif pour l’écran de virement', async () => {
    const ctx = await withStock();
    const K = id();
    const siteK = id();
    await ctx.deposit(H, K, siteK, mga, 30); // H a déposé chez K
    await ctx.transactions.createVirementDroit(
      {
        beneficiaryId: Z,
        detentaireId: H,
        siteId: site,
        productId: mga,
        quantite: 300,
      },
      H,
    );

    const result = await ctx.actifs.getVirementSources(H, {});

    const own = result.data.find((row) => !row.chezAutreMembre);
    const atK = result.data.find((row) => row.chezAutreMembre);
    expect(own).toMatchObject({
      detentaireId: H,
      quantiteDetenue: 500,
      quantiteMaxVirable: 500,
      soldeActifPassif: -200,
    });
    expect(atK).toMatchObject({
      detentaireId: K,
      quantiteDetenue: 30,
      quantiteMaxVirable: 30,
    });
    expect(result.total).toBe(2);
  });
});

describe('Échange privé de droits (Mouvement Echange privé actifs.xlsx)', () => {
  const A1 = id(); // initiateur
  const A2 = id(); // contrepartie
  const Det1 = id();
  const Det2 = id();
  const depot1 = id();
  const depot2 = id();
  const P1 = id();
  const P2 = id();

  const dto = {
    contrepartieUserId: A2,
    detentaireAId: Det1,
    depotAId: depot1,
    productAId: P1,
    quantiteA: 20,
    detentaireBId: Det2,
    depotBId: depot2,
    productBId: P2,
    rapportEchange: 100, // Y = 2000
  };

  async function withPositions() {
    const ctx = setup();
    await ctx.deposit(A1, Det1, depot1, P1, 100); // X1
    await ctx.deposit(A2, Det1, depot1, P1, 50); // X2
    await ctx.deposit(A1, Det2, depot2, P2, 1000); // Y1
    await ctx.deposit(A2, Det2, depot2, P2, 5000); // Y2
    const created = await ctx.transactions.createEchangePrive(dto, A1);
    const tx = created.data![0];
    return { ...ctx, tx };
  }

  it('réserve A et B à la création (En vente particulier)', async () => {
    const ctx = await withPositions();

    expect(ctx.tx).toMatchObject({
      type: TransactionType.ECHANGE_PRIVE,
      status: TransactionStatus.PENDING,
    });
    expect(ctx.tx.metadata).toMatchObject({ quantiteB: 2000 });
    expect(ctx.line(A1, Det1, A1, P1)?.quantiteEnAttente).toBe(20);
    expect(ctx.line(Det1, Det1, A1, P1)?.quantiteEnAttente).toBe(20);
    expect(ctx.line(A2, Det2, A2, P2)?.quantiteEnAttente).toBe(2000);
    expect(ctx.line(Det2, Det2, A2, P2)?.quantiteEnAttente).toBe(2000);
  });

  it('applique les 8 mouvements élémentaires à la validation (cas général à 4 acteurs)', async () => {
    const ctx = await withPositions();

    await ctx.transactions.approveTransaction(
      String(ctx.tx._id),
      {},
      { userId: A2, isAdmin: false },
    );

    expect(ctx.line(A1, Det1, A1, P1)?.quantite).toBe(80); // X1 − X
    expect(ctx.line(A2, Det1, A2, P1)?.quantite).toBe(70); // X2 + X
    expect(ctx.line(A1, Det2, A1, P2)?.quantite).toBe(3000); // Y1 + Y
    expect(ctx.line(A2, Det2, A2, P2)?.quantite).toBe(3000); // Y2 − Y
    expect(ctx.debt(Det1, A1, P1)).toBe(80);
    expect(ctx.debt(Det1, A2, P1)).toBe(70);
    expect(ctx.debt(Det2, A1, P2)).toBe(3000);
    expect(ctx.debt(Det2, A2, P2)).toBe(3000);
    expect(ctx.line(A1, Det1, A1, P1)?.quantiteEnAttente).toBe(0);
    expect(ctx.line(A2, Det2, A2, P2)?.quantiteEnAttente).toBe(0);
    const saved = ctx.transactionModel.docs.find((d) =>
      same(d._id, ctx.tx._id),
    );
    expect(saved?.status).toBe(TransactionStatus.APPROVED);
  });

  it('libère les deux réservations au rejet', async () => {
    const ctx = await withPositions();

    await ctx.transactions.rejectTransaction(
      String(ctx.tx._id),
      { motifRejet: 'Non' } as any,
      { userId: A2, isAdmin: false },
    );

    expect(ctx.line(A1, Det1, A1, P1)).toMatchObject({
      quantite: 100,
      quantiteEnAttente: 0,
    });
    expect(ctx.line(Det1, Det1, A1, P1)?.quantiteEnAttente).toBe(0);
    expect(ctx.line(A2, Det2, A2, P2)).toMatchObject({
      quantite: 5000,
      quantiteEnAttente: 0,
    });
  });

  it('défait le transfert de A et repose les réservations si B échoue', async () => {
    const ctx = await withPositions();
    const original = (params: RightTransferParams) =>
      TransactionsService.prototype.applyRightTransfer.call(
        ctx.transactions,
        params,
      ) as Promise<void>;
    jest
      .spyOn(ctx.transactions, 'applyRightTransfer')
      .mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error('B indisponible'))
      .mockImplementation(original);
    const stored = ctx.transactionModel.docs.find((d) =>
      same(d._id, ctx.tx._id),
    )!;
    const save = jest.spyOn(stored, 'save');

    await expect(
      ctx.transactions.approveTransaction(
        String(ctx.tx._id),
        {},
        { userId: A2, isAdmin: false },
      ),
    ).rejects.toThrow('B indisponible');

    expect(ctx.line(A1, Det1, A1, P1)).toMatchObject({
      quantite: 100,
      quantiteEnAttente: 20,
    });
    expect(ctx.line(A2, Det1, A2, P1)?.quantite).toBe(50);
    expect(ctx.debt(Det1, A1, P1)).toBe(100);
    expect(ctx.debt(Det1, A2, P1)).toBe(50);
    expect(ctx.line(A2, Det2, A2, P2)?.quantiteEnAttente).toBe(2000);
    // Le statut APPROVED n'est jamais enregistré : la transaction reste PENDING.
    expect(save).not.toHaveBeenCalled();
  });

  it('refuse sans rien réserver quand la contrepartie manque de B', async () => {
    const ctx = setup();
    await ctx.deposit(A1, Det1, depot1, P1, 100);
    await ctx.deposit(A2, Det2, depot2, P2, 100); // < 2000

    await expect(ctx.transactions.createEchangePrive(dto, A1)).rejects.toThrow(
      'Quantité de contrepartie insuffisante',
    );
    expect(ctx.line(A1, Det1, A1, P1)?.quantiteEnAttente).toBe(0);
    expect(ctx.line(Det1, Det1, A1, P1)?.quantiteEnAttente).toBe(0);
  });

  it('refuse un échange avec soi-même ou sur un même produit', async () => {
    const ctx = setup();
    await expect(
      ctx.transactions.createEchangePrive(
        { ...dto, contrepartieUserId: A1 },
        A1,
      ),
    ).rejects.toThrow('autre membre');
    await expect(
      ctx.transactions.createEchangePrive({ ...dto, productBId: P1 }, A1),
    ).rejects.toThrow('différent');
  });
});

describe('Lignes « En vente publique / particulier » dans les actifs', () => {
  it('ajoute une ligne par offre publique active et par échange privé en attente', async () => {
    const user = new Types.ObjectId();
    const other = new Types.ObjectId();
    const offerModel = fakeModel();
    const transactionModel = fakeModel();
    const actifModel = fakeModel();
    await new offerModel({
      vendeurId: user,
      productAId: new Types.ObjectId(),
      productBId: new Types.ObjectId(),
      depotAId: new Types.ObjectId(),
      detentaireAId: user,
      quantiteA: 5,
      tauxEchange: 3500,
      isActive: true,
    }).save();
    await new transactionModel({
      type: TransactionType.ECHANGE_PRIVE,
      status: TransactionStatus.PENDING,
      isActive: true,
      transactionNumber: 'EP-1',
      initiatorId: other,
      recipientId: user,
      productId: new Types.ObjectId(),
      contrepartieId: new Types.ObjectId(),
      quantite: 20,
      metadata: { quantiteB: 2000 },
    }).save();

    const service = new LedgerDisplayService(
      transactionModel as any,
      actifModel as any,
      {} as any,
      {} as any,
      {} as any,
      offerModel as any,
    );
    const result = await service.getActifsWithPagination(
      user.toString(),
      1,
      20,
    );

    expect(result.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'ECHANGE_PUBLIC',
          statut: 'EN_VENTE_PUBLIQUE',
          quantite: 5,
          quantiteDisponible: 0,
          tauxEchange: 3500,
        }),
        // La contrepartie voit le produit B qu'elle cède.
        expect.objectContaining({
          type: 'ECHANGE_PRIVE',
          statut: 'EN_VENTE_PARTICULIER',
          quantite: 2000,
        }),
      ]),
    );
  });
});

describe('Marketplace', () => {
  it('liste toutes les offres actives, y compris celles du membre connecté', async () => {
    const chain: Record<string, jest.Mock> = {};
    for (const m of ['sort', 'skip', 'limit', 'populate']) {
      chain[m] = jest.fn().mockReturnValue(chain);
    }
    chain.exec = jest.fn().mockResolvedValue([]);
    const offerModel = {
      find: jest.fn().mockReturnValue(chain),
      countDocuments: jest.fn().mockResolvedValue(0),
    };
    const service = new ExchangeService(
      offerModel as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await service.searchOffers({});

    expect(offerModel.find).toHaveBeenCalledWith({ isActive: true });
  });
});
