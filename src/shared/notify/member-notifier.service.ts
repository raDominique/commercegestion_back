import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { MailService, OperationMailParams } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from 'src/v1/users/users.service';

export type MemberNotification = Omit<OperationMailParams, 'recipientName'>;

/**
 * Prévient un membre par e-mail et par notification temps réel.
 * Les échecs sont journalisés sans interrompre l'opération métier.
 */
@Injectable()
export class MemberNotifierService {
  private readonly logger = new Logger(MemberNotifierService.name);

  constructor(
    @Inject(forwardRef(() => UsersService))
    private readonly usersService: UsersService,
    private readonly mailService: MailService,
    @Inject(forwardRef(() => NotificationsService))
    private readonly notificationsService: NotificationsService,
  ) {}

  async notify(
    userId: string | undefined,
    notification: MemberNotification,
  ): Promise<void> {
    if (!userId) return;
    try {
      const user = await this.usersService.getById(userId);
      if (user.userEmail) {
        await this.mailService.notificationOperation(user.userEmail, {
          ...notification,
          recipientName: user.userName,
        });
      }
    } catch (error) {
      this.logger.warn(
        `Mail de notification non envoyé à ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await this.notificationsService
      .notifyUser(userId, notification.title, notification.message)
      .catch((error: unknown) =>
        this.logger.warn(
          `Notification temps réel non envoyée à ${userId}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  /** Version « fire-and-forget » pour ne pas ralentir la réponse HTTP. */
  send(userId: string | undefined, notification: MemberNotification): void {
    void this.notify(userId, notification);
  }
}
