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
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Auth } from '../auth';
import type { AuthenticatedRequest } from '../auth/interfaces/authenticated-user.interface';
import { CustodyService } from './custody.service';
import {
  CreateCustodyRequestDto,
  CustodyListQueryDto,
  CustodyMotifDto,
} from './dto/custody.dto';

/** Routes servies sous /v1/custody-relationships. */
@ApiTags('Relations de garde')
@Controller('custody-relationships')
export class CustodyController {
  constructor(private readonly custodyService: CustodyService) {}

  @Post()
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Demander à devenir déposant (F026)',
    description: `Le membre connecté (déposant) demande au dépositaire de conserver ses droits, sur un périmètre de produits, en partageant son profil au niveau choisi.

La demande ne déplace ni ne supprime aucun solde. Elle peut aussi formaliser des droits déjà détenus chez ce membre. Elle doit être acceptée avant tout nouveau dépôt (si \`CUSTODY_RELATIONSHIP_REQUIRED=true\`).

Le consentement (\`consent: true\`) est obligatoire et enregistré de façon immuable.`,
  })
  @ApiBody({ type: CreateCustodyRequestDto })
  @ApiResponse({ status: 201, description: 'Demande créée (PENDING)' })
  @ApiResponse({
    status: 400,
    description:
      'Consentement absent, dépositaire non confirmé ou identique, périmètre incohérent, produit non validé',
  })
  @ApiResponse({ status: 404, description: 'Dépositaire introuvable' })
  @ApiResponse({
    status: 409,
    description: 'Relation déjà en attente ou active avec ce dépositaire',
  })
  request(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateCustodyRequestDto,
  ) {
    return this.custodyService.request(dto, req.user.userId);
  }

  @Get()
  @Auth()
  @ApiOperation({
    summary:
      'Mes dépositaires (F027), mes déposants (F030), demandes entrantes (F028)',
    description:
      '`role=depositor` (défaut) ou `role=custodian`, filtre `status` facultatif. Demandes entrantes : `role=custodian&status=PENDING`.',
  })
  @ApiResponse({ status: 200, description: 'Liste paginée' })
  list(@Req() req: AuthenticatedRequest, @Query() query: CustodyListQueryDto) {
    return this.custodyService.list(req.user.userId, query);
  }

  @Get(':id')
  @Auth()
  @ApiOperation({ summary: "Détail d'une relation (déposant ou dépositaire)" })
  @ApiParam({ name: 'id', description: 'ID de la relation' })
  @ApiResponse({ status: 404, description: 'Relation introuvable' })
  findOne(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.custodyService.findOne(id, req.user.userId);
  }

  @Get(':id/depositor-profile')
  @Auth()
  @ApiOperation({
    summary: 'Profil du déposant (dépositaire seulement)',
    description:
      'Profil filtré côté serveur selon le niveau de partage consenti (MINIMAL, EXTENDED, FULL). Relation en attente ou active. Chaque consultation est journalisée.',
  })
  @ApiParam({ name: 'id', description: 'ID de la relation' })
  @ApiResponse({ status: 404, description: 'Relation introuvable' })
  depositorProfile(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.custodyService.depositorProfile(id, req.user.userId, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @Patch(':id/accept')
  @Auth()
  @ApiOperation({
    summary: 'Accepter une demande (F029, dépositaire)',
    description: 'PENDING → ACTIVE. Le déposant est prévenu.',
  })
  @ApiParam({ name: 'id', description: 'ID de la relation' })
  @ApiResponse({ status: 409, description: 'Relation plus en attente' })
  accept(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.custodyService.accept(id, req.user.userId);
  }

  @Patch(':id/reject')
  @Auth()
  @ApiOperation({
    summary: 'Refuser une demande (F029, dépositaire)',
    description: 'PENDING → REJECTED, motif facultatif transmis au déposant.',
  })
  @ApiParam({ name: 'id', description: 'ID de la relation' })
  @ApiResponse({ status: 409, description: 'Relation plus en attente' })
  reject(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CustodyMotifDto,
  ) {
    return this.custodyService.reject(id, req.user.userId, dto.motif);
  }

  @Patch(':id/cancel')
  @Auth()
  @ApiOperation({
    summary: 'Retirer sa demande (déposant)',
    description: 'PENDING → CANCELLED.',
  })
  @ApiParam({ name: 'id', description: 'ID de la relation' })
  @ApiResponse({ status: 409, description: 'Relation plus en attente' })
  cancel(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.custodyService.cancel(id, req.user.userId);
  }

  @Patch(':id/terminate')
  @Auth()
  @ApiOperation({
    summary: 'Mettre fin à une relation active',
    description:
      'ACTIVE → TERMINATED, à l’initiative du déposant ou du dépositaire. Refusé (409) tant que le déposant détient des droits chez le dépositaire.',
  })
  @ApiParam({ name: 'id', description: 'ID de la relation' })
  @ApiResponse({
    status: 409,
    description: 'Relation non active, ou soldes restants',
  })
  terminate(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CustodyMotifDto,
  ) {
    return this.custodyService.terminate(id, req.user.userId, dto.motif);
  }
}
