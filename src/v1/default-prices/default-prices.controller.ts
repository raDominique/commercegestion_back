import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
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
import {
  type DelegatedRequest,
  principalOf,
  RequiresForm,
} from '../mandates/mandate.guard';
import { DefaultPricesService } from './default-prices.service';
import {
  DefaultPriceQueryDto,
  UpsertDefaultPriceDto,
} from './dto/default-price.dto';

/**
 * Routes servies sous /v1/default-prices. Délégables par mandat (en-tête
 * `X-On-Behalf-Of`) : F038 en écriture, F039 en lecture.
 */
@ApiTags('Mes prix')
@Controller('default-prices')
export class DefaultPricesController {
  constructor(private readonly pricesService: DefaultPricesService) {}

  @Put()
  @RequiresForm('F038')
  @ApiOperation({
    summary: 'Ajouter ou modifier un prix (F038)',
    description:
      'Crée ou remplace le prix de la clé (membre, produit, détenteur, site). Il pré-remplit les échanges privés et publics, sans engager le membre.',
  })
  @ApiBody({ type: UpsertDefaultPriceDto })
  @ApiResponse({ status: 200, description: 'Prix enregistré' })
  @ApiResponse({
    status: 400,
    description:
      'Produit non validé, contrepartie identique au produit, site hors détenteur',
  })
  @ApiResponse({ status: 403, description: 'Mandat absent ou insuffisant' })
  upsert(@Req() req: DelegatedRequest, @Body() dto: UpsertDefaultPriceDto) {
    return this.pricesService.upsert(dto, principalOf(req));
  }

  @Get()
  @RequiresForm('F039')
  @ApiOperation({
    summary: 'Mes prix enregistrés (F039)',
    description:
      'Filtres `productId`, `detentaireId`, `siteId` facultatifs : avec les trois, la réponse donne le prix à pré-remplir dans un échange.',
  })
  @ApiResponse({ status: 200, description: 'Liste paginée' })
  list(@Req() req: DelegatedRequest, @Query() query: DefaultPriceQueryDto) {
    return this.pricesService.list(principalOf(req), query);
  }

  @Delete(':id')
  @RequiresForm('F038')
  @ApiOperation({ summary: 'Supprimer un prix' })
  @ApiParam({ name: 'id', description: 'ID du prix' })
  @ApiResponse({ status: 404, description: 'Prix introuvable' })
  remove(@Req() req: DelegatedRequest, @Param('id') id: string) {
    return this.pricesService.remove(id, principalOf(req));
  }
}
