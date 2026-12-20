import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MandatesModule } from '../mandates/mandates.module';
import { ProductsModule } from '../products/products.module';
import { SiteModule } from '../sites/sites.module';
import { DefaultPrice, DefaultPriceSchema } from './default-price.schema';
import { DefaultPricesController } from './default-prices.controller';
import { DefaultPricesService } from './default-prices.service';

/** Mes prix (F038, F039). */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: DefaultPrice.name, schema: DefaultPriceSchema },
    ]),
    ProductsModule,
    SiteModule,
    MandatesModule,
  ],
  controllers: [DefaultPricesController],
  providers: [DefaultPricesService],
  exports: [DefaultPricesService],
})
export class DefaultPricesModule {}
