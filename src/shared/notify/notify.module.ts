import { forwardRef, Module } from '@nestjs/common';
import { NotifyHelper } from '../helpers/notify.helper';
import { UsersModule } from 'src/v1/users/users.module';
import { AuditModule } from 'src/v1/audit/audit.module';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MemberNotifierService } from './member-notifier.service';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    forwardRef(() => AuditModule),
    forwardRef(() => NotificationsModule),
    MailModule,
  ],
  providers: [NotifyHelper, MemberNotifierService],
  exports: [NotifyHelper, MemberNotifierService],
})
export class NotifyModule {}
