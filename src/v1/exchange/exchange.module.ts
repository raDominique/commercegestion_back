import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ActifsModule } from '../actifs/actifs.module';
import { ProductsModule } from '../products/products.module';
import { Site, SiteSchema } from '../sites/sites.schema';
import { TransactionsModule } from '../transactions/transactions.module';
import { ExchangeController } from './exchange.controller';
import { ExchangeOffer, ExchangeOfferSchema } from './exchange.schema';
import { ExchangeService } from './exchange.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ExchangeOffer.name, schema: ExchangeOfferSchema },
      { name: Site.name, schema: SiteSchema },
    ]),
    ActifsModule,
    ProductsModule,
    TransactionsModule,
  ],
  controllers: [ExchangeController],
  providers: [ExchangeService],
})
export class ExchangeModule {}
