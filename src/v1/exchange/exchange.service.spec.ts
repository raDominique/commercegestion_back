jest.mock('@faker-js/faker', () => ({ faker: {} }));

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { ActifsService } from '../actifs/actifs.service';
import { ProductService } from '../products/products.service';
import { SiteDocument } from '../sites/sites.schema';
import {
  RightTransferParams,
  TransactionsService,
} from '../transactions/transactions.service';
import { TransactionType } from '../transactions/transactions.schema';
import { ExchangeOfferDocument } from './exchange.schema';
import { ExchangeService } from './exchange.service';

const id = () => new Types.ObjectId().toString();
const oid = (value: string) => new Types.ObjectId(value);

interface OfferFields {
  _id: Types.ObjectId;
  vendeurId: Types.ObjectId;
  productAId: Types.ObjectId;
  productBId: Types.ObjectId;
  detentaireAId: Types.ObjectId;
  depotAId: Types.ObjectId;
  quantiteA: number;
  tauxEchange: number;
  acceptedDetenteurBIds: Types.ObjectId[];
  acceptedPaymentLocations: {
    detenteurId: Types.ObjectId;
    siteId: Types.ObjectId;
  }[];
  isReserved: boolean;
  isActive: boolean;
}

const V = id(); // vendeur
const W = id(); // détenteur de A
const X = id(); // acheteur
const Y = id(); // détenteur de B
const depotA = id();
const siteY = id();
const prodA = id();
const prodB = id();

function makeOffer(fields: Partial<OfferFields> = {}): OfferFields {
  return {
    _id: new Types.ObjectId(),
    vendeurId: oid(V),
    productAId: oid(prodA),
    productBId: oid(prodB),
    detentaireAId: oid(W),
    depotAId: oid(depotA),
    quantiteA: 10,
    tauxEchange: 2,
    acceptedDetenteurBIds: [oid(Y)],
    acceptedPaymentLocations: [{ detenteurId: oid(Y), siteId: oid(siteY) }],
    isReserved: true,
    isActive: true,
    ...fields,
  };
}

function setup(
  options: {
    offer?: OfferFields | null;
    taken?: OfferFields | null;
    siteOwned?: boolean;
  } = {},
) {
  const offer = options.offer === undefined ? makeOffer() : options.offer;
  const saved: Record<string, unknown>[] = [];

  const offerModel = Object.assign(
    jest.fn().mockImplementation((doc: Record<string, unknown>) => ({
      ...doc,
      save: jest.fn().mockImplementation(() => {
        saved.push(doc);
        return Promise.resolve(doc);
      }),
    })),
    {
      findById: jest.fn().mockResolvedValue(offer),
      findOneAndUpdate: jest
        .fn()
        .mockResolvedValueOnce(
          options.taken === undefined
            ? offer && { ...offer, quantiteA: offer.quantiteA - 3 }
            : options.taken,
        )
        .mockResolvedValue(offer),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    },
  );
  const siteModel = {
    exists: jest
      .fn()
      .mockResolvedValue(options.siteOwned === false ? null : { _id: siteY }),
  };
  const actifs = {
    reserveActif: jest.fn().mockResolvedValue(undefined),
    releasePendingActif: jest.fn().mockResolvedValue(undefined),
    findOwnActifHeldByDetentaire: jest
      .fn()
      .mockResolvedValue({ depotId: oid(siteY) }),
  };
  const transactions = {
    applyRightTransfer: jest
      .fn<Promise<void>, [RightTransferParams]>()
      .mockResolvedValue(undefined),
    generateTransactionNumber: jest.fn().mockReturnValue('TX-1'),
    recordAppliedTransaction: jest
      .fn()
      .mockResolvedValue({ _id: new Types.ObjectId() }),
    notifyMember: jest.fn().mockResolvedValue(undefined),
  };
  const products = {
    findById: jest.fn().mockResolvedValue({ data: [{ productName: 'Riz' }] }),
  };

  const service = new ExchangeService(
    offerModel as unknown as Model<ExchangeOfferDocument>,
    siteModel as unknown as Model<SiteDocument>,
    actifs as unknown as ActifsService,
    transactions as unknown as TransactionsService,
    products as unknown as ProductService,
  );
  return { service, offerModel, siteModel, actifs, transactions, saved };
}

const createDto = (fields: Record<string, unknown> = {}) => ({
  productAId: prodA,
  quantiteA: 10,
  detentaireAId: W,
  depotAId: depotA,
  productBId: prodB,
  tauxEchange: 2,
  acceptedPaymentLocations: [{ detenteurId: Y, siteId: siteY }],
  ...fields,
});

describe('ExchangeService — publication', () => {
  it('réserve la quantité sur la ligne du vendeur et sur la ligne miroir du détenteur', async () => {
    const { service, actifs, saved } = setup();

    await service.createOffer(createDto(), V);

    const actors = { detentaireId: W, ayantDroitId: V };
    expect(actifs.reserveActif).toHaveBeenCalledWith(
      V,
      depotA,
      prodA,
      10,
      actors,
    );
    expect(actifs.reserveActif).toHaveBeenCalledWith(
      W,
      depotA,
      prodA,
      10,
      actors,
    );
    expect(saved[0]).toMatchObject({ isReserved: true, isActive: true });
    expect(
      (saved[0].acceptedDetenteurBIds as Types.ObjectId[]).map(String),
    ).toEqual([Y]);
  });

  it('ne réserve qu’une ligne quand le vendeur détient lui-même A', async () => {
    const { service, actifs } = setup();

    await service.createOffer(createDto({ detentaireAId: V }), V);

    expect(actifs.reserveActif).toHaveBeenCalledTimes(1);
  });

  it('refuse un site qui n’appartient pas au détenteur, sans rien réserver', async () => {
    const { service, actifs } = setup({ siteOwned: false });

    await expect(service.createOffer(createDto(), V)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(actifs.reserveActif).not.toHaveBeenCalled();
  });

  it('libère la ligne du vendeur si la ligne miroir ne peut pas être réservée', async () => {
    const { service, actifs } = setup();
    actifs.reserveActif
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new NotFoundException('insuffisant'));

    await expect(service.createOffer(createDto(), V)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(actifs.releasePendingActif).toHaveBeenCalledWith(
      V,
      depotA,
      prodA,
      10,
      { detentaireId: W, ayantDroitId: V },
    );
  });

  it('accepte W comme lieu de paiement par défaut', async () => {
    const { service, saved } = setup();

    await service.createOffer(
      createDto({ acceptedPaymentLocations: undefined }),
      V,
    );

    expect(
      (saved[0].acceptedDetenteurBIds as Types.ObjectId[]).map(String),
    ).toEqual([W]);
  });
});

describe('ExchangeService — retrait de l’offre', () => {
  it('libère la quantité restante réservée', async () => {
    const offer = makeOffer({ quantiteA: 4, isActive: false });
    const { service, offerModel, actifs } = setup({ taken: offer });

    await service.cancelOffer(offer._id.toString(), V);

    expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ isActive: true }),
      expect.anything(),
      expect.anything(),
    );
    expect(actifs.releasePendingActif).toHaveBeenCalledTimes(2);
    expect(actifs.releasePendingActif).toHaveBeenCalledWith(
      V,
      depotA,
      prodA,
      4,
      { detentaireId: W, ayantDroitId: V },
    );
  });

  it('refuse le retrait à un autre membre (403)', async () => {
    const offer = makeOffer();
    const { service, actifs } = setup({ offer, taken: null });

    await expect(
      service.cancelOffer(offer._id.toString(), X),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(actifs.releasePendingActif).not.toHaveBeenCalled();
  });
});

describe('ExchangeService — achat', () => {
  it('transfère A de V à X chez W, B de X à V chez Y, et enregistre un ECHANGE', async () => {
    const offer = makeOffer();
    const { service, actifs, transactions } = setup({ offer });

    const result = await service.buyOffer(
      offer._id.toString(),
      { quantiteA: 3 },
      X,
    );

    // La part achetée sort de la réservation du vendeur
    expect(actifs.releasePendingActif).toHaveBeenCalledWith(
      V,
      depotA,
      prodA,
      3,
      { detentaireId: W, ayantDroitId: V },
    );
    expect(transactions.applyRightTransfer.mock.calls.map((c) => c[0])).toEqual(
      [
        {
          detentaireId: W,
          depotId: depotA,
          productId: prodA,
          fromId: V,
          toId: X,
          quantite: 3,
        },
        {
          detentaireId: Y,
          depotId: siteY,
          productId: prodB,
          fromId: X,
          toId: V,
          quantite: 6,
        },
      ],
    );
    expect(transactions.recordAppliedTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        type: TransactionType.ECHANGE,
        transactionNumber: 'TX-1',
        initiatorId: X,
        recipientId: V,
        quantite: 3,
        contrepartieId: prodB,
        metadata: expect.objectContaining({
          quantiteB: 6,
          detentaireBId: Y,
          depotBId: siteY,
        }) as unknown,
      }),
    );
    expect(result.data[0]).toMatchObject({
      transactionNumber: 'TX-1',
      quantiteB: 6,
      quantiteRestante: 7,
    });
  });

  it('cherche le paiement de X sur le disponible (minDisponible) au lieu accepté', async () => {
    const offer = makeOffer();
    const { service, actifs } = setup({ offer });

    await service.buyOffer(offer._id.toString(), { quantiteA: 3 }, X);

    expect(actifs.findOwnActifHeldByDetentaire).toHaveBeenCalledWith({
      userId: X,
      detentaireId: Y,
      productId: prodB,
      depotId: siteY,
      minDisponible: 6,
    });
  });

  it('refuse un lieu de paiement non accepté', async () => {
    const offer = makeOffer();
    const { service, transactions } = setup({ offer });

    await expect(
      service.buyOffer(
        offer._id.toString(),
        { quantiteA: 3, detentaireBId: Y, depotBId: id() },
        X,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(transactions.applyRightTransfer).not.toHaveBeenCalled();
  });

  it('refuse quand la quantité a déjà été prise (prise atomique)', async () => {
    const offer = makeOffer();
    const { service, transactions, actifs } = setup({ offer, taken: null });

    await expect(
      service.buyOffer(offer._id.toString(), { quantiteA: 3 }, X),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(actifs.releasePendingActif).not.toHaveBeenCalled();
    expect(transactions.applyRightTransfer).not.toHaveBeenCalled();
  });

  it('refuse l’achat de sa propre offre', async () => {
    const offer = makeOffer();
    const { service } = setup({ offer });

    await expect(
      service.buyOffer(offer._id.toString(), { quantiteA: 3 }, V),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('défait tout si le transfert de B échoue', async () => {
    const offer = makeOffer();
    const { service, offerModel, actifs, transactions } = setup({ offer });
    transactions.applyRightTransfer
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('B insuffisant'))
      .mockResolvedValue(undefined);

    await expect(
      service.buyOffer(offer._id.toString(), { quantiteA: 3 }, X),
    ).rejects.toThrow('B insuffisant');

    // Droit sur A rendu au vendeur
    expect(transactions.applyRightTransfer.mock.calls[2][0]).toMatchObject({
      detentaireId: W,
      fromId: X,
      toId: V,
      quantite: 3,
    });
    // Quantité rendue à l'offre (si encore active), puis de nouveau réservée
    expect(offerModel.findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: offer._id, isActive: true },
      { $inc: { quantiteA: 3 } },
    );
    expect(actifs.reserveActif).toHaveBeenCalledTimes(2);
    expect(transactions.recordAppliedTransaction).not.toHaveBeenCalled();
  });

  it('désactive l’offre épuisée', async () => {
    const offer = makeOffer({ quantiteA: 3 });
    const { service, offerModel } = setup({
      offer,
      taken: { ...offer, quantiteA: 0 },
    });

    await service.buyOffer(offer._id.toString(), { quantiteA: 3 }, X);

    expect(offerModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: offer._id, isActive: true }),
      { $set: { isActive: false } },
    );
  });
});
