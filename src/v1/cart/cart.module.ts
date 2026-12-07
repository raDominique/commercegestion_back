import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Cart, CartSchema, Order, OrderSchema } from './cart.schema';
import { CartService } from './cart.service';
import { CartController } from './cart.controller';
import { ShopAvailableModule } from '../shop-available/shop-available.module';
import { TransactionsModule } from '../transactions/transactions.module';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/transactions.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Cart.name, schema: CartSchema },
      { name: Order.name, schema: OrderSchema },
      { name: Transaction.name, schema: TransactionSchema },
    ]),
    ShopAvailableModule,
    TransactionsModule,
  ],
  controllers: [CartController],
  providers: [CartService],
  exports: [CartService],
})
export class CartModule {}
