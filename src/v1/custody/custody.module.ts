import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { NotifyModule } from 'src/shared/notify/notify.module';
import { Actif, ActifSchema } from '../actifs/actifs.schema';
import { AuditModule } from '../audit/audit.module';
import { ProductsModule } from '../products/products.module';
import { UsersModule } from '../users/users.module';
import {
  CustodyRelationship,
  CustodyRelationshipSchema,
} from './custody-relationship.schema';
import { CustodyPolicyService } from './custody-policy.service';
import { CustodyController } from './custody.controller';
import { CustodyService } from './custody.service';

/**
 * Relations déposant ↔ dépositaire (F026 → F030). Exporte
 * `CustodyPolicyService`, appelé par le Dépôt (RG-REL-06).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: CustodyRelationship.name, schema: CustodyRelationshipSchema },
      { name: Actif.name, schema: ActifSchema },
    ]),
    forwardRef(() => UsersModule),
    ProductsModule,
    AuditModule,
    NotifyModule,
  ],
  controllers: [CustodyController],
  providers: [CustodyService, CustodyPolicyService],
  exports: [CustodyService, CustodyPolicyService],
})
export class CustodyModule {}
