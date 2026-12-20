import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiBearerAuth, ApiHeader } from '@nestjs/swagger';
import { Types } from 'mongoose';
import { JwtGuard } from '../auth/guards/jwt.guard';
import type { AuthenticatedRequest } from '../auth/interfaces/authenticated-user.interface';
import { FormCatalogService } from './form-catalog.service';
import { MandateService } from './mandate.service';

export const REQUIRES_FORM = 'requiresForm';
export const ON_BEHALF_OF_HEADER = 'x-on-behalf-of';

/** Requête après MandateGuard : pour le compte de qui l'appelant agit. */
export interface DelegatedRequest extends AuthenticatedRequest {
  /** Mandant (ou l'appelant lui-même s'il agit pour son compte). */
  principalId?: string;
  /** Mandat utilisé, absent si l'appelant agit pour son compte. */
  mandateId?: string;
}

/** Membre pour le compte duquel l'action est exécutée. */
export function principalOf(req: DelegatedRequest): string {
  return req.principalId ?? req.user.userId;
}

/**
 * Autorise un agent à exercer le parcours `formCode` pour le compte d'un
 * mandant, désigné par l'en-tête `X-On-Behalf-Of`. Sans en-tête (ou avec son
 * propre ID), l'appelant agit pour son compte.
 *
 * Refus (403) : parcours inconnu, non raccordé ou non délégable, mandat
 * absent, suspendu, révoqué, expiré, ou parcours absent du mandat. Le
 * contrôle a lieu à chaque requête : une suspension prend effet aussitôt.
 */
@Injectable()
export class MandateGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly mandates: MandateService,
    private readonly forms: FormCatalogService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const formCode = this.reflector.get<string | undefined>(
      REQUIRES_FORM,
      ctx.getHandler(),
    );
    const req = ctx.switchToHttp().getRequest<DelegatedRequest>();
    const actorId = req.user.userId;
    const header = req.headers[ON_BEHALF_OF_HEADER];
    const principalId = Array.isArray(header) ? header[0] : header;

    if (!principalId || principalId === actorId) {
      req.principalId = actorId;
      return true;
    }
    if (!Types.ObjectId.isValid(principalId)) {
      throw new ForbiddenException('En-tête X-On-Behalf-Of invalide');
    }
    if (!formCode) {
      throw new ForbiddenException('Action non délégable');
    }

    const form = await this.forms.get(formCode);
    if (!form?.connected) {
      throw new ForbiddenException(`Parcours ${formCode} non raccordé`);
    }
    if (!form.delegable) {
      throw new ForbiddenException(`Parcours ${formCode} non délégable`);
    }

    const mandate = await this.mandates.findUsable(
      principalId,
      actorId,
      formCode,
    );
    if (!mandate) {
      throw new ForbiddenException(
        `Aucun mandat actif ne vous autorise sur le parcours ${formCode} pour ce membre`,
      );
    }

    req.principalId = principalId;
    req.mandateId = String(mandate._id);
    return true;
  }
}

/**
 * Protège une route (JWT) et la rattache au parcours `formCode`. Remplace
 * `@Auth()` sur les routes qu'un agent peut exercer par mandat : le service
 * doit alors agir pour `principalOf(req)` et non pour `req.user.userId`.
 */
export function RequiresForm(formCode: string) {
  return applyDecorators(
    SetMetadata(REQUIRES_FORM, formCode),
    UseGuards(JwtGuard, MandateGuard),
    ApiBearerAuth(),
    ApiHeader({
      name: 'X-On-Behalf-Of',
      required: false,
      description: `ID du mandant, quand un agent agit par mandat (parcours ${formCode})`,
    }),
  );
}
