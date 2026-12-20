import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from '@nestjs/config';
import { UsersModule } from './users/users.module';
import { DatabaseModule } from '../database/database.module';
import { UploadModule } from '../shared/upload/upload.module';
import { UploadService } from '../shared/upload/upload.service';
import { AuthModule } from './auth/auth.module';
import { AuditModule } from './audit/audit.module';
import { SiteModule } from './sites/sites.module';
import { ProductsModule } from './products/products.module';
import { CpcModule } from './cpc/cpc.module';
import { StockModule } from './stock/stock.module';
import { ActifsModule } from './actifs/actifs.module';
import { PassifsModule } from './passifs/passifs.module';
import { TransactionsModule } from './transactions/transactions.module';
import { ExchangeModule } from './exchange/exchange.module';
import { LedgerDisplayModule } from './ledger-display/ledger-display.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { ShopAvailableModule } from './shop-available';
import { TenderModule } from './tenders';
import { MailModule } from 'src/shared/mail/mail.module';
import { CartModule } from './cart/cart.module';
import { ConventionModule } from './conventions';
import { MandatesModule } from './mandates/mandates.module';
import { CustodyModule } from './custody/custody.module';
import { DefaultPricesModule } from './default-prices/default-prices.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    UsersModule,
    UploadModule,
    AuthModule,
    AuditModule,
    SiteModule,
    ProductsModule,
    CpcModule,
    StockModule,
    ActifsModule,
    PassifsModule,
    TransactionsModule,
    ExchangeModule,
    LedgerDisplayModule,
    DashboardModule,
    ShopAvailableModule,
    TenderModule,
    MailModule,
    CartModule,
    ConventionModule,
    MandatesModule,
    CustodyModule,
    DefaultPricesModule,
  ],
  controllers: [AppController],
  providers: [AppService, UploadService],
})
export class AppModuleV1 {}
