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
import { UserAccess } from '../users/users.schema';
import {
  type DelegatedRequest,
  principalOf,
  RequiresForm,
} from '../mandates/mandate.guard';
import { ConventionService } from './convention.service';
import {
  ConventionListQueryDto,
  ConventionMotifDto,
} from './dto/convention-query.dto';
import { CreateConventionDto } from './dto/create-convention.dto';

/** Routes servies sous /v1/conventions (voir RouterModule). */
@ApiTags('Conventions')
@Controller()
export class ConventionController {
  constructor(private readonly conventionService: ConventionService) {}

  @Post()
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Créer une convention à terme',
    description: `Crée une convention entre au moins deux parties prenantes (membres confirmés) et la soumet à leurs signatures. Aucun solde n'est touché à la création.

Chaque échéance indique une date, un débiteur et un créancier (deux parties prenantes différentes), le détenteur et son site où se trouvent les produits, et les lignes (produit validé + quantité).

Les échéances sont numérotées par date. Si l'initiateur est partie prenante, sa signature est enregistrée d'office. La convention devient \`ACTIVE\` quand toutes les parties ont signé.`,
  })
  @ApiBody({ type: CreateConventionDto })
  @ApiResponse({ status: 201, description: 'Convention créée' })
  @ApiResponse({
    status: 400,
    description:
      'Parties en double ou non confirmées, débiteur/créancier hors parties, site hors détenteur, produit non validé, date passée',
  })
  @ApiResponse({ status: 401, description: 'Non authentifié' })
  @ApiResponse({ status: 404, description: 'Membre ou produit introuvable' })
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateConventionDto,
  ) {
    return this.conventionService.create(dto, req.user.userId);
  }

  @Get('mine')
  @Auth()
  @ApiOperation({
    summary: 'Mes conventions',
    description:
      'Conventions dont je suis initiateur ou partie prenante, les plus récentes d’abord. Filtre `statut` facultatif.',
  })
  @ApiResponse({ status: 200, description: 'Liste paginée' })
  async findMine(
    @Req() req: AuthenticatedRequest,
    @Query() query: ConventionListQueryDto,
  ) {
    return this.conventionService.findMine(req.user.userId, query);
  }

  @Get('history')
  @RequiresForm('F047')
  @ApiOperation({
    summary: 'Historique des conventions (F047)',
    description:
      'Conventions `TERMINEE` ou `ANNULEE` (refusées comprises) dont je suis initiateur ou partie prenante. Filtre `statut` facultatif, limité à ces deux valeurs. Délégable par mandat (en-tête `X-On-Behalf-Of`).',
  })
  @ApiResponse({ status: 200, description: 'Liste paginée' })
  @ApiResponse({ status: 400, description: 'Statut non terminal' })
  async findHistory(
    @Req() req: DelegatedRequest,
    @Query() query: ConventionListQueryDto,
  ) {
    return this.conventionService.findHistory(principalOf(req), query);
  }

  @Get('to-sign')
  @Auth()
  @ApiOperation({
    summary: 'Conventions à signer',
    description:
      'Conventions en attente de signatures que je n’ai pas encore signées.',
  })
  @ApiResponse({ status: 200, description: 'Liste paginée' })
  async findToSign(
    @Req() req: AuthenticatedRequest,
    @Query() query: ConventionListQueryDto,
  ) {
    return this.conventionService.findToSign(req.user.userId, query);
  }

  @Get(':id')
  @Auth()
  @ApiOperation({
    summary: "Détail d'une convention",
    description:
      'Réservé à l’initiateur, aux parties prenantes, aux détenteurs des échéances et aux Admins.',
  })
  @ApiParam({ name: 'id', description: 'ID de la convention' })
  @ApiResponse({ status: 200, description: 'Convention' })
  @ApiResponse({
    status: 403,
    description: 'Convention qui ne vous concerne pas',
  })
  @ApiResponse({ status: 404, description: 'Convention introuvable' })
  async findOne(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.conventionService.findOne(id, {
      userId: req.user.userId,
      isAdmin: req.user.userAccess === UserAccess.ADMIN,
    });
  }

  @Patch(':id/sign')
  @Auth()
  @ApiOperation({
    summary: 'Signer une convention',
    description:
      'Enregistre la signature de l’appelant (partie prenante). À la dernière signature, la convention passe `ACTIVE` et toutes les parties sont prévenues.',
  })
  @ApiParam({ name: 'id', description: 'ID de la convention' })
  @ApiResponse({ status: 200, description: 'Signature enregistrée' })
  @ApiResponse({
    status: 400,
    description: 'Déjà signée, ou convention plus en attente de signatures',
  })
  @ApiResponse({ status: 403, description: 'Pas partie prenante' })
  @ApiResponse({ status: 404, description: 'Convention introuvable' })
  async sign(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.conventionService.sign(id, req.user.userId);
  }

  @Patch(':id/refuse')
  @Auth()
  @ApiOperation({
    summary: 'Refuser une convention',
    description:
      'Une partie prenante refuse la convention avant son activation : elle passe `ANNULEE` et les autres sont prévenus.',
  })
  @ApiParam({ name: 'id', description: 'ID de la convention' })
  @ApiBody({ type: ConventionMotifDto, required: false })
  @ApiResponse({ status: 200, description: 'Convention refusée et annulée' })
  @ApiResponse({ status: 400, description: 'Convention déjà active ou close' })
  @ApiResponse({ status: 403, description: 'Pas partie prenante' })
  @ApiResponse({ status: 404, description: 'Convention introuvable' })
  async refuse(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: ConventionMotifDto,
  ) {
    return this.conventionService.refuse(id, req.user.userId, dto?.motif);
  }

  @Patch(':id/cancel')
  @Auth()
  @ApiOperation({
    summary: 'Annuler une convention',
    description:
      'L’initiateur annule la convention tant qu’elle n’est pas active (`ANNULEE`).',
  })
  @ApiParam({ name: 'id', description: 'ID de la convention' })
  @ApiBody({ type: ConventionMotifDto, required: false })
  @ApiResponse({ status: 200, description: 'Convention annulée' })
  @ApiResponse({ status: 400, description: 'Convention déjà active ou close' })
  @ApiResponse({ status: 403, description: "Pas l'initiateur" })
  @ApiResponse({ status: 404, description: 'Convention introuvable' })
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: ConventionMotifDto,
  ) {
    return this.conventionService.cancel(id, req.user.userId, dto?.motif);
  }

  @Post(':id/echeances/:echeanceId/execute')
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Exécuter une échéance',
    description: `Le débiteur exécute une échéance échue d'une convention active. Pour chaque ligne, il cède au créancier son droit sur les produits détenus par le détenteur, sur le site prévu (virement de droit : le détenteur doit désormais les produits au créancier).

- Toutes les lignes sont vérifiées (solde **disponible** du débiteur) avant tout mouvement.
- Une transaction \`VIREMENT_DROIT\` par ligne est enregistrée (\`metadata.conventionId\`, \`metadata.echeanceId\`).
- Après la dernière échéance, la convention passe \`TERMINEE\`.`,
  })
  @ApiParam({ name: 'id', description: 'ID de la convention' })
  @ApiParam({ name: 'echeanceId', description: "ID de l'échéance" })
  @ApiResponse({ status: 200, description: 'Échéance exécutée' })
  @ApiResponse({
    status: 400,
    description:
      'Convention non active, échéance déjà exécutée ou pas encore échue, solde insuffisant',
  })
  @ApiResponse({ status: 403, description: "Pas le débiteur de l'échéance" })
  @ApiResponse({
    status: 404,
    description: 'Convention ou échéance introuvable',
  })
  async executeEcheance(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('echeanceId') echeanceId: string,
  ) {
    return this.conventionService.executeEcheance(
      id,
      echeanceId,
      req.user.userId,
    );
  }
}
