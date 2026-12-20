import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Auth } from '../auth';
import type { AuthenticatedRequest } from '../auth/interfaces/authenticated-user.interface';
import { CreateMandateDto, MandateListQueryDto } from './dto/mandate.dto';
import { FormCatalogService } from './form-catalog.service';
import { MandateService } from './mandate.service';

/** Routes servies sous /v1/mandates. Aucune n'est délégable (RG-MAN-06). */
@ApiTags('Mandats')
@Controller('mandates')
export class MandatesController {
  constructor(private readonly mandateService: MandateService) {}

  @Post()
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Créer un mandat (F075)',
    description: `Le mandant (membre connecté) délègue à un agent (membre confirmé, autre que lui) une liste de parcours Fxxx, jusqu'à une date de fin facultative (UTC).

Le mandat naît **SUSPENDU** : aucune délégation n'est effective avant \`PATCH /mandates/:id/activate\`.

Seuls les parcours raccordés et délégables de \`GET /forms\` sont acceptés.`,
  })
  @ApiBody({ type: CreateMandateDto })
  @ApiResponse({ status: 201, description: 'Mandat créé (SUSPENDED)' })
  @ApiResponse({
    status: 400,
    description:
      'Agent non confirmé ou identique au mandant, parcours refusé, date de fin passée',
  })
  @ApiResponse({ status: 404, description: 'Agent introuvable' })
  create(@Req() req: AuthenticatedRequest, @Body() dto: CreateMandateDto) {
    return this.mandateService.create(dto, req.user.userId);
  }

  @Get()
  @Auth()
  @ApiOperation({
    summary: 'Mes agents (F076) ou mes mandats (F077)',
    description:
      '`role=principal` (défaut) : mandats que j’ai créés. `role=agent` : mandats reçus. Les mandats arrivés à leur date de fin passent `EXPIRED` à la lecture.',
  })
  @ApiResponse({ status: 200, description: 'Liste paginée' })
  list(@Req() req: AuthenticatedRequest, @Query() query: MandateListQueryDto) {
    return this.mandateService.list(req.user.userId, query);
  }

  @Get('notifications')
  @Auth()
  @ApiOperation({
    summary: 'Notifications de mandat (F078)',
    description:
      'Événements (création, activation, suspension, révocation, expiration) des mandats reçus par l’agent connecté, les plus récents d’abord.',
  })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 20 })
  notifications(
    @Req() req: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.mandateService.notifications(
      req.user.userId,
      Math.max(1, Number(page) || 1),
      Math.min(100, Math.max(1, Number(limit) || 20)),
    );
  }

  @Get(':id')
  @Auth()
  @ApiOperation({
    summary: "Détail d'un mandat",
    description: 'Réservé au mandant et à l’agent.',
  })
  @ApiParam({ name: 'id', description: 'ID du mandat' })
  @ApiResponse({ status: 404, description: 'Mandat introuvable' })
  findOne(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.mandateService.findOne(id, req.user.userId);
  }

  @Patch(':id/activate')
  @Auth()
  @ApiOperation({
    summary: 'Activer un mandat',
    description:
      'SUSPENDED → ACTIVE, par le mandant. Refusé (409) si la date de fin est atteinte. L’agent est prévenu.',
  })
  @ApiParam({ name: 'id', description: 'ID du mandat' })
  @ApiResponse({ status: 409, description: 'Transition invalide' })
  activate(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.mandateService.activate(id, req.user.userId);
  }

  @Patch(':id/suspend')
  @Auth()
  @ApiOperation({
    summary: 'Suspendre un mandat',
    description:
      'ACTIVE → SUSPENDED, par le mandant. Effet immédiat sur les requêtes de l’agent.',
  })
  @ApiParam({ name: 'id', description: 'ID du mandat' })
  @ApiResponse({ status: 409, description: 'Transition invalide' })
  suspend(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.mandateService.suspend(id, req.user.userId);
  }

  @Patch(':id/revoke')
  @Auth()
  @ApiOperation({
    summary: 'Révoquer un mandat',
    description: 'SUSPENDED ou ACTIVE → REVOKED (définitif), par le mandant.',
  })
  @ApiParam({ name: 'id', description: 'ID du mandat' })
  @ApiResponse({ status: 409, description: 'Transition invalide' })
  revoke(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.mandateService.revoke(id, req.user.userId);
  }
}

/** Routes servies sous /v1/forms. */
@ApiTags('Mandats')
@Controller('forms')
export class FormsController {
  constructor(private readonly forms: FormCatalogService) {}

  @Get()
  @Auth()
  @ApiOperation({
    summary: 'Référentiel des parcours Fxxx',
    description:
      'Parcours raccordés, avec leur libellé et s’ils sont délégables. Sert au sélecteur de permissions du formulaire F075.',
  })
  @ApiQuery({
    name: 'all',
    required: false,
    description: '`true` pour inclure les parcours non raccordés',
  })
  async list(@Query('all') all?: string) {
    const data = await this.forms.list(all !== 'true');
    return {
      status: 'success',
      message: 'Référentiel des parcours',
      data,
      total: data.length,
    };
  }
}
