import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
import {
  BuyExchangeOfferDto,
  CreateExchangeOfferDto,
  CreateExchangePublicationDto,
  MyExchangeOffersQueryDto,
  SearchExchangeOffersDto,
} from './exchange.dto';
import { ExchangeService } from './exchange.service';

@ApiTags('Exchange')
@Controller('exchange')
export class ExchangeController {
  constructor(private readonly exchangeService: ExchangeService) {}

  @Post('offers')
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "Créer une offre d'échange",
    description:
      "Le membre V (vendeur) met en vente un actif A qu'il possède (ayant-droit) et qui est stocké chez un détenteur W, en demandant un produit B en contrepartie.\n\nRègles:\n- Détenteurs de contrepartie acceptés : `acceptedPaymentLocations` (détenteur + site précis, le site doit appartenir au détenteur) et/ou `acceptedDetenteurBIds` (tous les sites du détenteur). Sans l'un ni l'autre, W est accepté.\n- Le vendeur doit avoir une quantité **disponible** suffisante de A chez W (au dépôt `depotAId`).\n- Cette quantité est **réservée** dès la publication (`quantiteEnAttente`) et libérée au retrait de l'offre.\n- Produit B différent du produit A.",
  })
  @ApiBody({ type: CreateExchangeOfferDto })
  @ApiResponse({
    status: 201,
    description: 'Offre créée',
    schema: {
      example: {
        status: 'success',
        message: 'Offre d’échange créée',
        data: [
          {
            _id: '507f1f77bcf86cd799439011',
            vendeurId: '507f1f77bcf86cd799439001',
            productAId: '507f1f77bcf86cd799439003',
            quantiteA: 10,
            detentaireAId: '507f1f77bcf86cd799439002',
            depotAId: '507f1f77bcf86cd799439004',
            productBId: '507f1f77bcf86cd799439005',
            tauxEchange: 2,
            acceptedDetenteurBIds: [
              '507f1f77bcf86cd799439006',
              '507f1f77bcf86cd799439007',
            ],
            isActive: true,
            createdAt: '2026-06-23T10:30:45.000Z',
          },
        ],
        total: 1,
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'Requête invalide (ex: détenteurs Y manquants, stock insuffisant, IDs invalides)',
    schema: {
      example: {
        statusCode: 400,
        message:
          'Veuillez renseigner au moins un détenteur accepté (Y) pour le produit de contrepartie (B).',
        error: 'Bad Request',
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Non authentifié' })
  async createOffer(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateExchangeOfferDto,
  ) {
    return this.exchangeService.createOffer(dto, req.user.userId);
  }

  @Post('publications')
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "Publier plusieurs offres d'échange en une fois",
    description:
      "Équivalent du bouton « Ajouter une ligne » : chaque ligne (produit vendu, quantité, détenteur W, dépôt, produit demandé, taux) devient une offre distincte, achetable séparément. Les détenteurs de contrepartie acceptés (`acceptedPaymentLocations`, `acceptedDetenteurBIds`) sont communs à toutes les lignes. Mêmes règles que `POST /exchange/offers` pour chaque ligne.\n\n**Tout ou rien** : si une ligne est refusée, les lignes déjà publiées sont retirées et leur réservation libérée ; l'erreur indique le numéro de la ligne.\n\nLa réponse contient `publicationId`, commun aux offres créées (filtre `GET /exchange/offers/mine?publicationId=`, retrait groupé `DELETE /exchange/publications/:publicationId`).",
  })
  @ApiBody({ type: CreateExchangePublicationDto })
  @ApiResponse({ status: 201, description: 'Offres publiées' })
  @ApiResponse({
    status: 400,
    description: 'Une ligne est refusée : aucune offre publiée',
  })
  @ApiResponse({ status: 401, description: 'Non authentifié' })
  async createPublication(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateExchangePublicationDto,
  ) {
    return this.exchangeService.createPublication(dto, req.user.userId);
  }

  @Delete('publications/:publicationId')
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Retirer toutes les offres d’une publication',
    description:
      'Retire les lignes encore actives de la publication et libère leurs quantités restantes. Les lignes épuisées ou déjà retirées ne changent pas.',
  })
  @ApiParam({ name: 'publicationId', description: 'ID de la publication' })
  @ApiResponse({ status: 200, description: 'Offres retirées' })
  @ApiResponse({
    status: 400,
    description: 'Toutes les lignes sont déjà retirées ou épuisées',
  })
  @ApiResponse({ status: 401, description: 'Non authentifié' })
  @ApiResponse({ status: 403, description: "L'appelant n'est pas le vendeur" })
  @ApiResponse({ status: 404, description: 'Publication introuvable' })
  async cancelPublication(
    @Req() req: AuthenticatedRequest,
    @Param('publicationId') publicationId: string,
  ) {
    return this.exchangeService.cancelPublication(
      publicationId,
      req.user.userId,
    );
  }

  @Get('offers')
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Rechercher les offres d'échange",
    description:
      "Retourne les offres actives. Filtres optionnels : produit A, produit B, détenteur W, détenteur Y accepté, vendeur, intervalle de taux d'échange. Tri : `sort=recent|taux_asc|taux_desc`. Pagination : `page` / `limit` (max 100).",
  })
  @ApiResponse({
    status: 200,
    description: 'Liste paginée des offres',
    schema: {
      example: {
        status: 'success',
        message: 'Offres d’échange',
        data: [
          {
            _id: '507f1f77bcf86cd799439011',
            vendeurId: { _id: '507f1f77bcf86cd799439001', userName: 'Vendeur' },
            detentaireAId: {
              _id: '507f1f77bcf86cd799439002',
              userName: 'DetenteurW',
            },
            depotAId: { _id: '507f1f77bcf86cd799439004', siteName: 'Depot W' },
            productAId: {
              _id: '507f1f77bcf86cd799439003',
              productName: 'Produit A',
            },
            productBId: {
              _id: '507f1f77bcf86cd799439005',
              productName: 'Produit B',
            },
            quantiteA: 10,
            tauxEchange: 2,
            acceptedDetenteurBIds: [
              { _id: '507f1f77bcf86cd799439006', userName: 'DetY1' },
            ],
            isActive: true,
            createdAt: '2026-06-23T10:30:45.000Z',
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Non authentifié' })
  async searchOffers(@Query() query: SearchExchangeOffersDto) {
    return this.exchangeService.searchOffers(query);
  }

  @Get('offers/mine')
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Mes offres d'échange",
    description:
      "Offres publiées par l'utilisateur connecté. `statut=active|inactive|all` (défaut: all). Une offre inactive est retirée (`cancelledAt` renseigné) ou épuisée (`quantiteA` = 0).",
  })
  @ApiResponse({ status: 200, description: 'Liste paginée de mes offres' })
  @ApiResponse({ status: 401, description: 'Non authentifié' })
  async getMyOffers(
    @Req() req: AuthenticatedRequest,
    @Query() query: MyExchangeOffersQueryDto,
  ) {
    return this.exchangeService.getMyOffers(req.user.userId, query);
  }

  @Delete('offers/:offerId')
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Retirer une offre d'échange",
    description:
      'Le vendeur retire son offre : elle devient inactive et la quantité restante, réservée à la publication, redevient disponible. Les achats déjà faits ne sont pas touchés.',
  })
  @ApiParam({ name: 'offerId', description: "ID de l'offre d'échange" })
  @ApiResponse({ status: 200, description: 'Offre retirée' })
  @ApiResponse({ status: 400, description: 'Offre déjà retirée ou épuisée' })
  @ApiResponse({ status: 401, description: 'Non authentifié' })
  @ApiResponse({ status: 403, description: "L'appelant n'est pas le vendeur" })
  @ApiResponse({ status: 404, description: 'Offre introuvable' })
  async cancelOffer(
    @Req() req: AuthenticatedRequest,
    @Param('offerId') offerId: string,
  ) {
    return this.exchangeService.cancelOffer(offerId, req.user.userId);
  }

  @Post('offers/:offerId/buy')
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Acheter via une offre d'échange (auto)",
    description:
      "Le membre X (acheteur) achète une quantité de produit A et paie `quantiteA × tauxEchange` de produit B (arrondi à 6 décimales).\n\nDétenteur de contrepartie : `detentaireBId` / `depotBId` facultatifs, à choisir parmi les détenteurs acceptés par l'offre. Absents, le premier détenteur accepté où X a assez de B **disponible** est utilisé.\n\nMouvements (sans déplacement physique) :\n- Droit sur A : V → X chez W. W doit désormais A à X.\n- Droit sur B : X → V chez Y. Y doit désormais B à V.\n- Une transaction `ECHANGE` (APPROVED) est enregistrée ; son numéro est renvoyé et repris dans les notifications.\n\nLa prise de quantité dans l'offre est atomique ; si un transfert échoue, l'achat est entièrement défait.",
  })
  @ApiParam({
    name: 'offerId',
    description: "ID de l'offre d'échange",
    example: '507f1f77bcf86cd799439011',
  })
  @ApiBody({ type: BuyExchangeOfferDto })
  @ApiResponse({
    status: 200,
    description: 'Échange effectué',
    schema: {
      example: {
        status: 'success',
        message: 'Échange réalisé',
        data: [
          {
            offerId: '507f1f77bcf86cd799439011',
            transactionId: '507f1f77bcf86cd799439099',
            transactionNumber: '01JZ8Q7W3K2V9X4M5N6P7R8S9T',
            quantiteA: 3,
            quantiteB: 6,
            quantiteRestante: 7,
            detentaireBId: '507f1f77bcf86cd799439006',
            depotBId: '507f1f77bcf86cd799439009',
          },
        ],
        total: 1,
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'Achat impossible (quantité plus disponible, contrepartie insuffisante, détenteur de contrepartie non accepté, achat de sa propre offre)',
  })
  @ApiResponse({ status: 404, description: 'Offre introuvable ou inactive' })
  @ApiResponse({ status: 401, description: 'Non authentifié' })
  async buyOffer(
    @Req() req: AuthenticatedRequest,
    @Param('offerId') offerId: string,
    @Body() dto: BuyExchangeOfferDto,
  ) {
    return this.exchangeService.buyOffer(offerId, dto, req.user.userId);
  }
}
