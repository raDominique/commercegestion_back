import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Cart,
  CartDocument,
  CartItem,
  Order,
  OrderDocument,
  OrderItem,
  OrderStatus,
} from './cart.schema';
import { computeOrderStatus } from './order-status';
import { AddCartItemDto } from './dto/add-cart-item.dto';
import { BulkAddCartItemDto } from './dto/bulk-add-cart-item.dto';
import { BulkResult, runBulk } from '../../shared/bulk';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';
import { CheckoutDto } from './dto/checkout.dto';
import { ShopAvailableService } from '../shop-available/shop-available.service';
import { TransactionsService } from '../transactions/transactions.service';
import {
  Transaction,
  TransactionDocument,
  TransactionStatus,
} from '../transactions/transactions.schema';

@Injectable()
export class CartService {
  constructor(
    @InjectModel(Cart.name)
    private readonly cartModel: Model<CartDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly shopAvailableService: ShopAvailableService,
    private readonly transactionsService: TransactionsService,
  ) {}

  private async findOrCreateCart(userId: string): Promise<CartDocument> {
    let cart = await this.cartModel
      .findOne({ userId: new Types.ObjectId(userId) })
      .exec();
    if (!cart) {
      cart = await this.cartModel.create({
        userId: new Types.ObjectId(userId),
        items: [],
      });
    }
    return cart;
  }

  async getCart(userId: string) {
    const cart = await this.findOrCreateCart(userId);
    return {
      status: 'success',
      data: cart,
      totalItems: cart.items.length,
      totalPrice: cart.items.reduce(
        (sum, item) => sum + item.prixUnitaire * item.quantite,
        0,
      ),
    };
  }

  async addItem(userId: string, dto: AddCartItemDto) {
    const shopItem = await this.shopAvailableService.findById(dto.shopItemId);
    if (!shopItem) {
      throw new NotFoundException('Annonce introuvable.');
    }
    if (shopItem.statut !== 'ACTIVE') {
      throw new BadRequestException("Cette annonce n'est plus active.");
    }
    if (dto.quantite > shopItem.quantite) {
      throw new BadRequestException(
        `Quantité insuffisante. Disponible: ${shopItem.quantite}`,
      );
    }

    const cart = await this.findOrCreateCart(userId);
    const existing = cart.items.find(
      (i) => i.shopItemId.toString() === dto.shopItemId,
    );

    if (existing) {
      const newQty = existing.quantite + dto.quantite;
      if (newQty > shopItem.quantite) {
        throw new BadRequestException(
          `Quantité totale (${newQty}) dépasse le disponible (${shopItem.quantite}).`,
        );
      }
      existing.quantite = newQty;
    } else {
      cart.items.push({
        shopItemId: new Types.ObjectId(dto.shopItemId),
        productId: shopItem.productId,
        vendeurId: shopItem.vendeurId,
        siteId: shopItem.siteId,
        productName: (shopItem.productId as any)?.productName || '',
        productImage: (shopItem.productId as any)?.productImage || '',
        quantite: dto.quantite,
        prixUnitaire: shopItem.prixUnitaire,
        addedAt: new Date(),
      } as any);
    }

    await cart.save();
    return this.getCart(userId);
  }

  /**
   * Ajoute plusieurs articles au panier (mêmes contrôles que addItem).
   * `data` liste les articles ajoutés, `cart` est le panier final.
   */
  async addItemsBulk(
    userId: string,
    dto: BulkAddCartItemDto,
  ): Promise<
    BulkResult<{ shopItemId: string; quantite: number }> & {
      cart: Awaited<ReturnType<CartService['getCart']>>;
    }
  > {
    const result = await runBulk(
      dto.items,
      async (item) => {
        await this.addItem(userId, item);
        return { shopItemId: item.shopItemId, quantite: item.quantite };
      },
      { idOf: (item) => item.shopItemId },
    );
    return { ...result, cart: await this.getCart(userId) };
  }

  async updateItemQuantity(
    userId: string,
    shopItemId: string,
    dto: UpdateCartItemDto,
  ) {
    const cart = await this.findOrCreateCart(userId);
    const item = cart.items.find((i) => i.shopItemId.toString() === shopItemId);
    if (!item) {
      throw new NotFoundException('Article introuvable dans le panier.');
    }

    const shopItem = await this.shopAvailableService.findById(shopItemId);
    if (!shopItem || shopItem.statut !== 'ACTIVE') {
      throw new BadRequestException("Cette annonce n'est plus disponible.");
    }
    if (dto.quantite > shopItem.quantite) {
      throw new BadRequestException(
        `Quantité insuffisante. Disponible: ${shopItem.quantite}`,
      );
    }

    item.quantite = dto.quantite;
    await cart.save();
    return this.getCart(userId);
  }

  async removeItem(userId: string, shopItemId: string) {
    const cart = await this.findOrCreateCart(userId);
    const index = cart.items.findIndex(
      (i) => i.shopItemId.toString() === shopItemId,
    );
    if (index === -1) {
      throw new NotFoundException('Article introuvable dans le panier.');
    }
    cart.items.splice(index, 1);
    await cart.save();
    return this.getCart(userId);
  }

  async clearCart(userId: string) {
    const cart = await this.findOrCreateCart(userId);
    cart.items = [];
    await cart.save();
    return { status: 'success', message: 'Panier vidé.' };
  }

  /**
   * Crée une transaction VENTE par article et les regroupe dans une commande.
   * Les articles dont la transaction n'a pas pu être créée restent dans le
   * panier (avec la raison dans `errors`) ; seuls les autres en sortent.
   */
  async checkout(userId: string, dto?: CheckoutDto) {
    const cart = await this.findOrCreateCart(userId);
    if (!cart.items.length) {
      throw new BadRequestException('Votre panier est vide.');
    }

    const placed: OrderItem[] = [];
    const remaining: CartItem[] = [];
    const errors: Array<{ productName: string; reason: string }> = [];

    for (const item of cart.items) {
      try {
        const result = await this.transactionsService.createVente(
          {
            vendeurId: item.vendeurId.toString(),
            productId: item.productId.toString(),
            siteOrigineId: item.siteId.toString(),
            siteDestinationId: dto?.siteDestinationId || undefined,
            quantite: item.quantite,
            rapportEchange: item.prixUnitaire,
            observations:
              dto?.observations || `Commande groupée depuis le panier`,
          },
          userId,
        );
        const transaction = result.data?.[0];
        if (!transaction) {
          throw new Error("La transaction n'a pas été créée");
        }
        placed.push(
          toOrderItem(
            item,
            transaction._id as Types.ObjectId,
            transaction.status,
          ),
        );
      } catch (error) {
        remaining.push(item);
        errors.push({
          productName: item.productName,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (!placed.length) {
      throw new BadRequestException(
        `Aucune transaction n'a pu être créée. ${errors.map((e) => `${e.productName}: ${e.reason}`).join('; ')}`,
      );
    }

    const total = placed.reduce(
      (sum, item) => sum + item.prixUnitaire * item.quantite,
      0,
    );
    const transactionIds = placed.map((item) => item.transactionId!);

    const order = await this.orderModel.create({
      userId: new Types.ObjectId(userId),
      items: placed,
      total,
      status: OrderStatus.PENDING,
      transactionIds,
    });

    cart.items = remaining;
    await cart.save();

    return {
      status: errors.length === 0 ? 'success' : 'partial_success',
      message: `${transactionIds.length} transaction(s) créée(s).${errors.length ? ` ${errors.length} erreur(s) : ces articles restent dans votre panier.` : ''}`,
      data: {
        orderId: order._id,
        total,
        transactionIds,
        status: order.status,
        itemsRestantsDansPanier: remaining.length,
      },
      ...(errors.length && { errors }),
    };
  }

  async getOrders(userId: string, page = 1, limit = 10) {
    const filter = { userId: new Types.ObjectId(userId) };
    const [orders, total] = await Promise.all([
      this.orderModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.orderModel.countDocuments(filter),
    ]);
    await this.syncOrderStatuses(orders);
    return { status: 'success', data: orders, page, limit, total };
  }

  async getOrderById(userId: string, orderId: string) {
    const order = await this.findOwnOrder(userId, orderId);
    await this.syncOrderStatuses([order]);
    return { status: 'success', data: order };
  }

  /**
   * L'acheteur annule les transactions de sa commande encore en attente.
   * Celles que le vendeur a déjà approuvées ou rejetées ne changent pas ;
   * une annulation refusée (le vendeur a statué entre-temps) est listée
   * dans `errors`.
   */
  async cancelOrder(userId: string, orderId: string, motif?: string) {
    const order = await this.findOwnOrder(userId, orderId);
    const statuses = await this.syncOrderStatuses([order]);

    const pendingIds = order.transactionIds.filter(
      (id) => statuses.get(id.toString()) === TransactionStatus.PENDING,
    );
    if (!pendingIds.length) {
      throw new BadRequestException(
        'Aucune transaction de cette commande ne peut encore être annulée.',
      );
    }

    const errors: Array<{ transactionId: string; reason: string }> = [];
    let cancelled = 0;
    for (const transactionId of pendingIds) {
      try {
        await this.transactionsService.cancelTransaction(
          transactionId.toString(),
          userId,
          motif,
        );
        cancelled++;
      } catch (error) {
        errors.push({
          transactionId: transactionId.toString(),
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (cancelled > 0) order.cancelledAt = new Date();
    await this.syncOrderStatuses([order], true);

    const status =
      errors.length === 0
        ? 'success'
        : cancelled > 0
          ? 'partial_success'
          : 'error';
    return {
      status,
      message: `${cancelled} transaction(s) annulée(s).${errors.length ? ` ${errors.length} n'ont pas pu l'être.` : ''}`,
      data: order,
      ...(errors.length && { errors }),
    };
  }

  private async findOwnOrder(
    userId: string,
    orderId: string,
  ): Promise<OrderDocument> {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Identifiant de commande invalide.');
    }
    const order = await this.orderModel
      .findOne({
        _id: new Types.ObjectId(orderId),
        userId: new Types.ObjectId(userId),
      })
      .exec();
    if (!order) throw new NotFoundException('Commande introuvable.');
    return order;
  }

  /**
   * Recalcule le statut des commandes (et de chaque article) à partir de
   * leurs transactions, en une seule requête, et enregistre celles qui ont
   * changé. Renvoie le statut de chaque transaction lue.
   *
   * Le statut d'une transaction évolue côté vendeur (approbation, rejet) :
   * il est relu à chaque consultation plutôt que poussé par les
   * transactions, pour rester juste quel que soit le chemin d'approbation.
   */
  private async syncOrderStatuses(
    orders: OrderDocument[],
    forceSave = false,
  ): Promise<Map<string, string>> {
    const ids = orders.flatMap((order) => order.transactionIds ?? []);
    const statuses = new Map<string, string>();
    if (ids.length) {
      const transactions = await this.transactionModel
        .find({ _id: { $in: ids } })
        .select('status')
        .lean<{ _id: Types.ObjectId; status: string }[]>()
        .exec();
      transactions.forEach((t) => statuses.set(t._id.toString(), t.status));
    }

    for (const order of orders) {
      let changed = forceSave;
      for (const item of order.items) {
        const status = item.transactionId
          ? statuses.get(item.transactionId.toString())
          : undefined;
        if (status && status !== item.transactionStatus) {
          item.transactionStatus = status;
          changed = true;
        }
      }

      const next = computeOrderStatus(
        (order.transactionIds ?? [])
          .map((id) => statuses.get(id.toString()))
          .filter((status): status is string => !!status),
      );
      if (next && next !== order.status) {
        order.status = next;
        changed = true;
      }

      if (changed) await order.save();
    }
    return statuses;
  }
}

function toOrderItem(
  item: CartItem,
  transactionId: Types.ObjectId,
  transactionStatus: string,
): OrderItem {
  return {
    shopItemId: item.shopItemId,
    productId: item.productId,
    vendeurId: item.vendeurId,
    siteId: item.siteId,
    productName: item.productName,
    productImage: item.productImage,
    quantite: item.quantite,
    prixUnitaire: item.prixUnitaire,
    addedAt: item.addedAt,
    transactionId,
    transactionStatus,
  };
}
