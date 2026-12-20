import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ActifsModule } from '../actifs/actifs.module';
import { ProductsModule } from '../products/products.module';
import { Site, SiteSchema } from '../sites/sites.schema';
import { TransactionsModule } from '../transactions/transactions.module';
import { UsersModule } from '../users/users.module';
import { MandatesModule } from '../mandates/mandates.module';
import { ConventionController } from './convention.controller';
import { Convention, ConventionSchema } from './convention.schema';
import { ConventionService } from './convention.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Convention.name, schema: ConventionSchema },
      { name: Site.name, schema: SiteSchema },
    ]),
    UsersModule,
    ProductsModule,
    ActifsModule,
    TransactionsModule,
    MandatesModule,
  ],
  controllers: [ConventionController],
  providers: [ConventionService],
  exports: [ConventionService],
})
export class ConventionModule {}
