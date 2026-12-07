jest.mock('@faker-js/faker', () => ({ faker: {} }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { ShopAvailableService } from '../shop-available/shop-available.service';
import {
  TransactionDocument,
  TransactionStatus,
} from '../transactions/transactions.schema';
import { TransactionsService } from '../transactions/transactions.service';
import {
  CartDocument,
  CartItem,
  OrderDocument,
  OrderItem,
  OrderStatus,
} from './cart.schema';
import { CartService } from './cart.service';
import { computeOrderStatus } from './order-status';

const oid = () => new Types.ObjectId();
const BUYER = oid().toString();

function cartItem(productName: string): CartItem {
  return {
    shopItemId: oid(),
    productId: oid(),
    vendeurId: oid(),
    siteId: oid(),
    productName,
    productImage: '',
    quantite: 2,
    prixUnitaire: 100,
    addedAt: new Date(),
  };
}

interface FakeOrder {
  _id: Types.ObjectId;
  status: OrderStatus;
  items: OrderItem[];
  transactionIds: Types.ObjectId[];
  cancelledAt: Date | null;
  save: jest.Mock;
}

function fakeOrder(transactionIds: Types.ObjectId[]): FakeOrder {
  return {
    _id: oid(),
    status: OrderStatus.PENDING,
    items: transactionIds.map((transactionId) => ({
      ...cartItem('Riz'),
      transactionId,
      transactionStatus: TransactionStatus.PENDING,
    })),
    transactionIds,
    cancelledAt: null,
    save: jest.fn().mockResolvedValue(undefined),
  };
}

function setup(
  options: {
    cartItems?: CartItem[];
    order?: FakeOrder | null;
    txStatuses?: Record<string, string>;
  } = {},
) {
  const cart = {
    items: options.cartItems ?? [],
    save: jest.fn().mockResolvedValue(undefined),
  };
  const createdOrders: Record<string, unknown>[] = [];
  const cartModel = {
    findOne: jest.fn().mockReturnValue({ exec: () => Promise.resolve(cart) }),
  };
  const orderModel = {
    create: jest.fn().mockImplementation((doc: Record<string, unknown>) => {
      createdOrders.push(doc);
      return Promise.resolve({ ...doc, _id: oid() });
    }),
    findOne: jest.fn().mockReturnValue({
      exec: () => Promise.resolve(options.order ?? null),
    }),
  };
  const statuses = options.txStatuses ?? {};
  const transactionModel = {
    find: jest.fn().mockImplementation(() => {
      const chain = {
        select: () => chain,
        lean: () => chain,
        exec: () =>
          Promise.resolve(
            Object.entries(statuses).map(([id, status]) => ({
              _id: new Types.ObjectId(id),
              status,
            })),
          ),
      };
      return chain;
    }),
  };
  const transactions = {
    createVente: jest.fn(),
    cancelTransaction: jest.fn().mockImplementation((id: string) => {
      statuses[id] = TransactionStatus.CANCELLED;
      return Promise.resolve({});
    }),
  };

  const service = new CartService(
    cartModel as unknown as Model<CartDocument>,
    orderModel as unknown as Model<OrderDocument>,
    transactionModel as unknown as Model<TransactionDocument>,
    {} as ShopAvailableService,
    transactions as unknown as TransactionsService,
  );
  return { service, cart, createdOrders, transactions, statuses };
}

describe('computeOrderStatus', () => {
  const { PENDING, APPROVED, REJECTED, CANCELLED, AWAITING_CONFIRMATION } =
    TransactionStatus;

  it('déduit le statut de la commande de ses transactions', () => {
    expect(computeOrderStatus([])).toBeNull();
    expect(computeOrderStatus([APPROVED, PENDING])).toBe(OrderStatus.PENDING);
    expect(computeOrderStatus([AWAITING_CONFIRMATION])).toBe(
      OrderStatus.PENDING,
    );
    expect(computeOrderStatus([APPROVED, APPROVED])).toBe(OrderStatus.APPROVED);
    expect(computeOrderStatus([APPROVED, REJECTED])).toBe(
      OrderStatus.PARTIALLY_APPROVED,
    );
    expect(computeOrderStatus([APPROVED, CANCELLED])).toBe(
      OrderStatus.PARTIALLY_APPROVED,
    );
    expect(computeOrderStatus([CANCELLED, CANCELLED])).toBe(
      OrderStatus.CANCELLED,
    );
    expect(computeOrderStatus([CANCELLED, REJECTED])).toBe(
      OrderStatus.REJECTED,
    );
  });
});

describe('CartService — checkout', () => {
  it('garde dans le panier les articles dont la transaction a échoué', async () => {
    const riz = cartItem('Riz');
    const mais = cartItem('Maïs');
    const { service, cart, createdOrders, transactions } = setup({
      cartItems: [riz, mais],
    });
    const txId = oid();
    transactions.createVente
      .mockResolvedValueOnce({
        data: [{ _id: txId, status: TransactionStatus.PENDING }],
      })
      .mockRejectedValueOnce(new BadRequestException('Stock insuffisant'));

    const result = await service.checkout(BUYER);

    expect(result.status).toBe('partial_success');
    expect(result.errors).toEqual([
      { productName: 'Maïs', reason: 'Stock insuffisant' },
    ]);
    expect(cart.items).toEqual([mais]);
    expect(createdOrders[0]).toMatchObject({
      total: 200,
      transactionIds: [txId],
      status: OrderStatus.PENDING,
    });
    expect(createdOrders[0].items).toEqual([
      expect.objectContaining({
        productName: 'Riz',
        transactionId: txId,
        transactionStatus: TransactionStatus.PENDING,
      }),
    ]);
  });

  it('ne crée pas de commande et ne vide pas le panier si tout échoue', async () => {
    const riz = cartItem('Riz');
    const { service, cart, createdOrders, transactions } = setup({
      cartItems: [riz],
    });
    transactions.createVente.mockRejectedValue(new Error('Vendeur inconnu'));

    await expect(service.checkout(BUYER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(createdOrders).toHaveLength(0);
    expect(cart.save).not.toHaveBeenCalled();
  });
});

describe('CartService — suivi des commandes', () => {
  it('met à jour le statut de la commande et des articles à la lecture', async () => {
    const [t1, t2] = [oid(), oid()];
    const order = fakeOrder([t1, t2]);
    const { service } = setup({
      order,
      txStatuses: {
        [t1.toString()]: TransactionStatus.APPROVED,
        [t2.toString()]: TransactionStatus.REJECTED,
      },
    });

    await service.getOrderById(BUYER, order._id.toString());

    expect(order.status).toBe(OrderStatus.PARTIALLY_APPROVED);
    expect(order.items.map((i) => i.transactionStatus)).toEqual([
      TransactionStatus.APPROVED,
      TransactionStatus.REJECTED,
    ]);
    expect(order.save).toHaveBeenCalledTimes(1);
  });

  it("n'enregistre rien quand rien n'a changé", async () => {
    const t1 = oid();
    const order = fakeOrder([t1]);
    const { service } = setup({
      order,
      txStatuses: { [t1.toString()]: TransactionStatus.PENDING },
    });

    await service.getOrderById(BUYER, order._id.toString());

    expect(order.save).not.toHaveBeenCalled();
  });

  it('répond 400 pour un identifiant invalide et 404 pour une commande d’un autre', async () => {
    const { service } = setup({ order: null });

    await expect(
      service.getOrderById(BUYER, 'pas-un-id'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.getOrderById(BUYER, oid().toString()),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('CartService — annulation de commande', () => {
  it('annule seulement les transactions encore en attente', async () => {
    const [approved, pending] = [oid(), oid()];
    const order = fakeOrder([approved, pending]);
    const { service, transactions } = setup({
      order,
      txStatuses: {
        [approved.toString()]: TransactionStatus.APPROVED,
        [pending.toString()]: TransactionStatus.PENDING,
      },
    });

    const result = await service.cancelOrder(
      BUYER,
      order._id.toString(),
      'erreur',
    );

    expect(transactions.cancelTransaction).toHaveBeenCalledTimes(1);
    expect(transactions.cancelTransaction).toHaveBeenCalledWith(
      pending.toString(),
      BUYER,
      'erreur',
    );
    expect(result.status).toBe('success');
    expect(order.status).toBe(OrderStatus.PARTIALLY_APPROVED);
    expect(order.cancelledAt).toBeInstanceOf(Date);
  });

  it('signale une transaction approuvée entre-temps', async () => {
    const pending = oid();
    const order = fakeOrder([pending]);
    const { service, transactions } = setup({
      order,
      txStatuses: { [pending.toString()]: TransactionStatus.PENDING },
    });
    transactions.cancelTransaction.mockRejectedValueOnce(
      new BadRequestException('Impossible d’annuler (APPROVED)'),
    );

    const result = await service.cancelOrder(BUYER, order._id.toString());

    expect(result.status).toBe('error');
    expect(result.errors).toHaveLength(1);
    expect(order.cancelledAt).toBeNull();
  });

  it('refuse quand plus rien ne peut être annulé', async () => {
    const t1 = oid();
    const order = fakeOrder([t1]);
    const { service } = setup({
      order,
      txStatuses: { [t1.toString()]: TransactionStatus.APPROVED },
    });

    await expect(
      service.cancelOrder(BUYER, order._id.toString()),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
