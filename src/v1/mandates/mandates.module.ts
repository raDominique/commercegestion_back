import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { NotifyModule } from 'src/shared/notify/notify.module';
import { UsersModule } from '../users/users.module';
import { FormCatalog, FormCatalogSchema } from './form-catalog.schema';
import { FormCatalogService } from './form-catalog.service';
import { MandateGuard } from './mandate.guard';
import { Mandate, MandateSchema } from './mandate.schema';
import { MandateService } from './mandate.service';
import { FormsController, MandatesController } from './mandates.controller';

/**
 * Mandats (F075 → F078) et référentiel des parcours Fxxx. Un module dont une
 * route utilise `@RequiresForm()` doit importer celui-ci.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Mandate.name, schema: MandateSchema },
      { name: FormCatalog.name, schema: FormCatalogSchema },
    ]),
    forwardRef(() => UsersModule),
    NotifyModule,
  ],
  controllers: [MandatesController, FormsController],
  providers: [MandateService, FormCatalogService, MandateGuard],
  exports: [MandateService, FormCatalogService, MandateGuard],
})
export class MandatesModule {}
