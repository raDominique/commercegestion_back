jest.mock('@faker-js/faker', () => ({ faker: {} }));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { ActifsService } from '../actifs/actifs.service';
import { ProductService } from '../products/products.service';
import { SiteDocument } from '../sites/sites.schema';
import { TransactionType } from '../transactions/transactions.schema';
import {
  AppliedTransactionInput,
  RightTransferParams,
  TransactionsService,
} from '../transactions/transactions.service';
import { UsersService } from '../users/users.service';
import {
  ConventionDocument,
  ConventionStatut,
  EcheanceStatut,
} from './convention.schema';
import { ConventionService } from './convention.service';
import { CreateConventionDto } from './dto/create-convention.dto';

const id = () => new Types.ObjectId().toString();
const oid = (value: string) => new Types.ObjectId(value);

const A = id(); // initiateur et débiteur
const B = id(); // créancier
const W = id(); // détenteur
const site = id();
const riz = id();
const mais = id();

const DAY = 24 * 3600 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

interface EcheanceFields {
  _id: Types.ObjectId;
  numero: number;
  dateEcheance: Date;
  debiteurId: Types.ObjectId;
  creancierId: Types.ObjectId;
  detentaireId: Types.ObjectId;
  siteId: Types.ObjectId;
  lignes: { productId: Types.ObjectId; quantite: number }[];
  statut: EcheanceStatut;
}

function echeance(fields: Partial<EcheanceFields> = {}): EcheanceFields {
  return {
    _id: new Types.ObjectId(),
    numero: 1,
    dateEcheance: inDays(-1),
    debiteurId: oid(A),
    creancierId: oid(B),
    detentaireId: oid(W),
    siteId: oid(site),
    lignes: [
      { productId: oid(riz), quantite: 10 },
      { productId: oid(mais), quantite: 5 },
    ],
    statut: EcheanceStatut.A_VENIR,
    ...fields,
  };
}

function convention(
  fields: Partial<{
    statut: ConventionStatut;
    echeances: EcheanceFields[];
    parties: { userId: Types.ObjectId; signedAt: Date | null }[];
  }> = {},
) {
  return {
    _id: new Types.ObjectId(),
    objet: 'Livraison de riz',
    initiatorId: oid(A),
    parties: [
      { userId: oid(A), signedAt: new Date() },
      { userId: oid(B), signedAt: null },
    ],
    statut: ConventionStatut.ACTIVE,
    echeances: [echeance()],
    ...fields,
  };
}

type ConventionFixture = ReturnType<typeof convention>;

function setup(
  options: {
    existing?: ConventionFixture | null;
    validated?: boolean;
    siteOwned?: boolean;
    productValidated?: boolean;
  } = {},
) {
  const saved: Record<string, unknown>[] = [];
  const conventionModel = Object.assign(
    jest.fn().mockImplementation((doc: Record<string, unknown>) => ({
      ...doc,
      save: jest.fn().mockImplementation(() => {
        saved.push(doc);
        return Promise.resolve(doc);
      }),
    })),
    {
      findById: jest.fn().mockResolvedValue(options.existing ?? null),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn().mockReturnValue({
        catch: () => Promise.resolve(),
      }),
    },
  );
  const siteModel = {
    exists: jest
      .fn()
      .mockResolvedValue(options.siteOwned === false ? null : { _id: site }),
  };
  const users = {
    getById: jest.fn().mockResolvedValue({
      userValidated: options.validated !== false,
      userName: 'Rabe',
    }),
  };
  const products = {
    findById: jest.fn().mockResolvedValue({
      data: [
        {
          productName: 'Riz',
          productValidation: options.productValidated !== false,
        },
      ],
    }),
    assertQuantityPrecision: jest.fn().mockResolvedValue(undefined),
  };
  const actifs = {
    findOwnActifHeldByDetentaire: jest.fn().mockResolvedValue({ quantite: 99 }),
  };
  const transactions = {
    applyRightTransfer: jest
      .fn<Promise<void>, [RightTransferParams]>()
      .mockResolvedValue(undefined),
    recordAppliedTransaction: jest
      .fn<Promise<{ _id: Types.ObjectId }>, [AppliedTransactionInput]>()
      .mockImplementation(() => Promise.resolve({ _id: new Types.ObjectId() })),
    notifyMember: jest.fn().mockResolvedValue(undefined),
  };

  const service = new ConventionService(
    conventionModel as unknown as Model<ConventionDocument>,
    siteModel as unknown as Model<SiteDocument>,
    users as unknown as UsersService,
    products as unknown as ProductService,
    actifs as unknown as ActifsService,
    transactions as unknown as TransactionsService,
  );
  return {
    service,
    conventionModel,
    siteModel,
    users,
    products,
    actifs,
    transactions,
    saved,
  };
}

const createDto = (
  overrides: Partial<CreateConventionDto> = {},
): CreateConventionDto => ({
  objet: 'Livraison de riz',
  partiesIds: [A, B],
  echeances: [
    {
      dateEcheance: inDays(60).toISOString(),
      debiteurId: A,
      creancierId: B,
      detentaireId: W,
      siteId: site,
      lignes: [{ productId: riz, quantite: 10 }],
    },
    {
      dateEcheance: inDays(30).toISOString(),
      debiteurId: A,
      creancierId: B,
      detentaireId: W,
      siteId: site,
      lignes: [{ productId: riz, quantite: 5 }],
    },
  ],
  ...overrides,
});

describe('ConventionService — création', () => {
  it('signe pour l’initiateur, numérote les échéances par date et sollicite les autres parties', async () => {
    const { service, saved, transactions } = setup();

    await service.create(createDto(), A);

    const doc = saved[0] as {
      parties: { userId: Types.ObjectId; signedAt: Date | null }[];
      echeances: { numero: number; lignes: { quantite: number }[] }[];
      statut: ConventionStatut;
    };
    expect(doc.statut).toBe(ConventionStatut.EN_ATTENTE_SIGNATURES);
    expect(doc.parties.find((p) => String(p.userId) === A)?.signedAt).toEqual(
      expect.any(Date),
    );
    expect(
      doc.parties.find((p) => String(p.userId) === B)?.signedAt,
    ).toBeNull();
    // L'échéance à 30 jours passe en premier
    expect(doc.echeances.map((e) => [e.numero, e.lignes[0].quantite])).toEqual([
      [1, 5],
      [2, 10],
    ]);
    expect(transactions.notifyMember).toHaveBeenCalledTimes(1);
    expect(transactions.notifyMember).toHaveBeenCalledWith(
      B,
      expect.objectContaining({ title: 'Convention à signer' }),
    );
  });

  it('refuse une partie en double', async () => {
    const { service } = setup();
    await expect(
      service.create(createDto({ partiesIds: [A, A] }), A),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuse un membre non confirmé', async () => {
    const { service } = setup({ validated: false });
    await expect(service.create(createDto(), A)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('refuse un débiteur qui n’est pas partie prenante', async () => {
    const { service, saved } = setup();
    const dto = createDto();
    dto.echeances[0].debiteurId = W;

    await expect(service.create(dto, A)).rejects.toThrow(/débiteur/);
    expect(saved).toHaveLength(0);
  });

  it('refuse un site qui n’appartient pas au détenteur', async () => {
    const { service } = setup({ siteOwned: false });
    await expect(service.create(createDto(), A)).rejects.toThrow(/site/);
  });

  it('refuse un produit non validé et une date passée', async () => {
    await expect(
      setup({ productValidated: false }).service.create(createDto(), A),
    ).rejects.toThrow(/validé/);

    const dto = createDto();
    dto.echeances[0].dateEcheance = inDays(-5).toISOString();
    await expect(setup().service.create(dto, A)).rejects.toThrow(/passée/);
  });

  it('vérifie la précision de chaque ligne et refuse une quantité trop précise', async () => {
    const { service, products, saved } = setup();
    products.assertQuantityPrecision.mockRejectedValueOnce(
      new BadRequestException('0 décimale(s) au plus'),
    );

    await expect(service.create(createDto(), A)).rejects.toThrow(/décimale/);
    expect(products.assertQuantityPrecision).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Number),
      expect.stringContaining('la quantité'),
    );
    expect(saved).toHaveLength(0);
  });
});

describe('ConventionService — signatures', () => {
  it('active la convention à la dernière signature et prévient toutes les parties', async () => {
    const pending = convention({
      statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
    });
    const active = { ...pending, statut: ConventionStatut.ACTIVE };
    const { service, conventionModel, transactions } = setup();
    conventionModel.findOneAndUpdate
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(active);

    const result = await service.sign(pending._id.toString(), B);

    expect(result.message).toMatch(/active/);
    expect(conventionModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
        parties: { $elemMatch: { userId: oid(B), signedAt: null } },
      }),
      expect.anything(),
      expect.anything(),
    );
    expect(transactions.notifyMember).toHaveBeenCalledTimes(2);
  });

  it('reste en attente tant qu’une partie n’a pas signé', async () => {
    const pending = convention({
      statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
    });
    const { service, conventionModel, transactions } = setup();
    conventionModel.findOneAndUpdate
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(null);

    const result = await service.sign(pending._id.toString(), B);

    expect(result.message).toBe('Signature enregistrée');
    expect(transactions.notifyMember).not.toHaveBeenCalled();
  });

  it('refuse la signature à qui n’est pas partie prenante (403) et une double signature (400)', async () => {
    const pending = convention({
      statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
    });
    const { service, conventionModel } = setup({ existing: pending });
    conventionModel.findOneAndUpdate.mockResolvedValue(null);

    await expect(
      service.sign(pending._id.toString(), W),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.sign(pending._id.toString(), A),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('un refus annule la convention et prévient les autres', async () => {
    const pending = convention({
      statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
    });
    const refused = {
      ...pending,
      statut: ConventionStatut.ANNULEE,
      motifAnnulation: 'Prix',
    };
    const { service, conventionModel, transactions } = setup();
    conventionModel.findOneAndUpdate.mockResolvedValueOnce(refused);

    await service.refuse(pending._id.toString(), B, 'Prix');

    const [, update] = conventionModel.findOneAndUpdate.mock.calls[0] as [
      unknown,
      { $set: { statut: ConventionStatut; motifAnnulation: string } },
    ];
    expect(update.$set).toMatchObject({
      statut: ConventionStatut.ANNULEE,
      motifAnnulation: 'Prix',
    });
    expect(transactions.notifyMember).toHaveBeenCalledWith(
      A,
      expect.objectContaining({ reason: 'Prix' }),
    );
  });
});

describe('ConventionService — exécution d’une échéance', () => {
  const run = (
    fixture: ConventionFixture,
    userId: string,
    ctx: ReturnType<typeof setup>,
  ) =>
    ctx.service.executeEcheance(
      fixture._id.toString(),
      fixture.echeances[0]._id.toString(),
      userId,
    );

  it('n’est permise qu’au débiteur', async () => {
    const fixture = convention();
    const ctx = setup({ existing: fixture });

    await expect(run(fixture, B, ctx)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(ctx.conventionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('refuse une échéance pas encore échue', async () => {
    const fixture = convention({
      echeances: [echeance({ dateEcheance: inDays(3) })],
    });
    const ctx = setup({ existing: fixture });

    await expect(run(fixture, A, ctx)).rejects.toThrow(/non encore échue/);
  });

  it('refuse une convention qui n’est pas active', async () => {
    const fixture = convention({
      statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
    });
    const ctx = setup({ existing: fixture });

    await expect(run(fixture, A, ctx)).rejects.toThrow(/pas active/);
  });

  it('solde insuffisant : rien ne bouge et l’échéance est déverrouillée', async () => {
    const fixture = convention();
    const ctx = setup({ existing: fixture });
    ctx.conventionModel.findOneAndUpdate.mockResolvedValueOnce(fixture);
    ctx.actifs.findOwnActifHeldByDetentaire
      .mockResolvedValueOnce({ quantite: 99 })
      .mockResolvedValueOnce(null);

    await expect(run(fixture, A, ctx)).rejects.toThrow(/insuffisant/);
    expect(ctx.transactions.applyRightTransfer).not.toHaveBeenCalled();
    expect(ctx.conventionModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $set: { 'echeances.$.statut': EcheanceStatut.A_VENIR } },
    );
  });

  it('cède chaque ligne au créancier, enregistre un VIREMENT_DROIT par ligne et termine la convention', async () => {
    const fixture = convention();
    const ctx = setup({ existing: fixture });
    const done = { ...fixture, statut: ConventionStatut.TERMINEE };
    ctx.conventionModel.findOneAndUpdate
      .mockResolvedValueOnce(fixture) // verrou
      .mockResolvedValueOnce(fixture) // échéance EXECUTEE
      .mockResolvedValueOnce(done); // convention TERMINEE

    const result = await run(fixture, A, ctx);

    expect(
      ctx.transactions.applyRightTransfer.mock.calls.map((c) => c[0]),
    ).toEqual([
      {
        detentaireId: W,
        depotId: site,
        productId: riz,
        fromId: A,
        toId: B,
        quantite: 10,
      },
      {
        detentaireId: W,
        depotId: site,
        productId: mais,
        fromId: A,
        toId: B,
        quantite: 5,
      },
    ]);
    const recorded = ctx.transactions.recordAppliedTransaction.mock.calls.map(
      (c) => c[0],
    );
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({
      type: TransactionType.VIREMENT_DROIT,
      initiatorId: A,
      recipientId: B,
      ayantDroitId: B,
      metadata: {
        conventionId: fixture._id.toString(),
        echeanceId: fixture.echeances[0]._id.toString(),
      },
    });
    expect(result.message).toMatch(/terminée/);
    expect(result.data[0]).toBe(done);
  });

  it('défait les lignes déjà passées si une ligne échoue', async () => {
    const fixture = convention();
    const ctx = setup({ existing: fixture });
    ctx.conventionModel.findOneAndUpdate.mockResolvedValueOnce(fixture);
    ctx.transactions.applyRightTransfer
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('transfert impossible'))
      .mockResolvedValue(undefined);

    await expect(run(fixture, A, ctx)).rejects.toThrow('transfert impossible');

    expect(ctx.transactions.applyRightTransfer.mock.calls[2][0]).toEqual({
      detentaireId: W,
      depotId: site,
      productId: riz,
      fromId: B,
      toId: A,
      quantite: 10,
    });
    expect(ctx.transactions.recordAppliedTransaction).not.toHaveBeenCalled();
    expect(ctx.conventionModel.updateOne).toHaveBeenCalled();
  });

  it('refuse une seconde exécution simultanée (verrou)', async () => {
    const fixture = convention();
    const ctx = setup({ existing: fixture });
    ctx.conventionModel.findOneAndUpdate.mockResolvedValueOnce(null);

    await expect(run(fixture, A, ctx)).rejects.toThrow(/en cours/);
    expect(ctx.transactions.applyRightTransfer).not.toHaveBeenCalled();
  });
});
