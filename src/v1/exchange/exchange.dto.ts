import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class PaymentLocationDto {
  @ApiProperty({
    description: 'Détenteur Y chez qui le produit B peut être payé',
    example: '69989c5cdff25ef7fe0a4701',
  })
  @IsMongoId()
  detenteurId!: string;

  @ApiProperty({
    description: 'Site du détenteur Y (doit lui appartenir)',
    example: '69989c5cdff25ef7fe0a4801',
  })
  @IsMongoId()
  siteId!: string;
}

export class CreateExchangeOfferDto {
  @ApiProperty({
    description: 'Produit A mis en vente (vendu)',
    example: '69989c5cdff25ef7fe0a460f',
  })
  @IsMongoId()
  @IsNotEmpty()
  productAId!: string;

  @ApiProperty({
    description:
      'Quantité de produit A mise en vente. Elle est réservée sur votre actif dès la publication.',
    example: 10,
  })
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  @IsNotEmpty()
  quantiteA!: number;

  @ApiProperty({
    description: 'Détenteur W du produit A (chez qui le produit est déposé)',
    example: '69989c5cdff25ef7fe0a4611',
  })
  @IsMongoId()
  @IsNotEmpty()
  detentaireAId!: string;

  @ApiProperty({
    description: 'Site/dépôt de W où le produit A est stocké',
    example: '69989c5cdff25ef7fe0a4610',
  })
  @IsMongoId()
  @IsNotEmpty()
  depotAId!: string;

  @ApiProperty({
    description: 'Produit B de contrepartie demandé',
    example: '69989c5cdff25ef7fe0a4620',
  })
  @IsMongoId()
  @IsNotEmpty()
  productBId!: string;

  @ApiProperty({
    description: 'Taux d’échange: quantité de B pour 1 unité de A',
    example: 2,
  })
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  @Min(0.000001)
  tauxEchange!: number;

  @ApiPropertyOptional({
    description:
      "Détenteurs Y acceptés pour le produit B, sur n'importe lequel de leurs sites. Sans détenteur de contrepartie accepté, le détenteur W du produit A est accepté.",
    example: ['69989c5cdff25ef7fe0a4701', '69989c5cdff25ef7fe0a4702'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsMongoId({ each: true })
  acceptedDetenteurBIds?: string[];

  @ApiPropertyOptional({
    description:
      'Détenteurs de contrepartie acceptés sur un site précis (détenteur + site). Un détenteur listé ici n’est accepté que sur ces sites.',
    type: [PaymentLocationDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PaymentLocationDto)
  acceptedPaymentLocations?: PaymentLocationDto[];
}

/** Une ligne d'une publication : ce qui est vendu, où, et à quel taux. */
export class ExchangePublicationLineDto extends PickType(
  CreateExchangeOfferDto,
  [
    'productAId',
    'quantiteA',
    'detentaireAId',
    'depotAId',
    'productBId',
    'tauxEchange',
  ] as const,
) {}

/**
 * Publication de plusieurs offres en une fois (« Ajouter une ligne »).
 * Les lieux de paiement acceptés sont communs à toutes les lignes.
 */
export class CreateExchangePublicationDto extends PickType(
  CreateExchangeOfferDto,
  ['acceptedDetenteurBIds', 'acceptedPaymentLocations'] as const,
) {
  @ApiProperty({
    description:
      'Lignes de la publication (1 à 20). Chacune devient une offre distincte, achetable séparément. Si une ligne est refusée, aucune n’est publiée.',
    type: [ExchangePublicationLineDto],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExchangePublicationLineDto)
  lignes!: ExchangePublicationLineDto[];
}

export class BuyExchangeOfferDto {
  @ApiProperty({ description: 'Quantité de produit A à acheter', example: 3 })
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  @IsNotEmpty()
  quantiteA!: number;

  @ApiPropertyOptional({
    description:
      "Détenteur Y chez qui payer le produit B. Doit être accepté par l'offre. Absent : le premier lieu accepté où vous avez assez de B est choisi.",
    example: '69989c5cdff25ef7fe0a4701',
  })
  @IsOptional()
  @IsMongoId()
  detentaireBId?: string;

  @ApiPropertyOptional({
    description:
      "Site du détenteur Y où payer. Doit être un lieu accepté par l'offre.",
    example: '69989c5cdff25ef7fe0a4801',
  })
  @IsOptional()
  @IsMongoId()
  depotBId?: string;
}

export const EXCHANGE_OFFER_SORTS = [
  'recent',
  'taux_asc',
  'taux_desc',
] as const;
export type ExchangeOfferSort = (typeof EXCHANGE_OFFER_SORTS)[number];

export class PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Page (défaut: 1)', example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    description: 'Taille de page (défaut: 20, max: 100)',
    example: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class SearchExchangeOffersDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Filtrer par produit A (vendu)' })
  @IsOptional()
  @IsMongoId()
  productAId?: string;

  @ApiPropertyOptional({ description: 'Filtrer par produit B (contrepartie)' })
  @IsOptional()
  @IsMongoId()
  productBId?: string;

  @ApiPropertyOptional({ description: 'Filtrer par détenteur W du produit A' })
  @IsOptional()
  @IsMongoId()
  detentaireAId?: string;

  @ApiPropertyOptional({
    description: 'Filtrer par détenteur Y accepté pour le produit B',
  })
  @IsOptional()
  @IsMongoId()
  acceptedDetenteurBId?: string;

  @ApiPropertyOptional({ description: 'Filtrer par vendeur' })
  @IsOptional()
  @IsMongoId()
  vendeurId?: string;

  @ApiPropertyOptional({
    description: 'tauxEchange >= minTaux',
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minTaux?: number;

  @ApiPropertyOptional({
    description: 'tauxEchange <= maxTaux',
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxTaux?: number;

  @ApiPropertyOptional({
    description:
      'Tri : `recent` (défaut, plus récentes d’abord), `taux_asc` (moins de B demandé par A d’abord), `taux_desc`',
    enum: EXCHANGE_OFFER_SORTS,
  })
  @IsOptional()
  @IsIn(EXCHANGE_OFFER_SORTS)
  sort?: ExchangeOfferSort;
}

export const MY_OFFER_STATUSES = ['active', 'inactive', 'all'] as const;
export type MyOfferStatus = (typeof MY_OFFER_STATUSES)[number];

export class MyExchangeOffersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Offres actives, retirées/épuisées, ou toutes (défaut)',
    enum: MY_OFFER_STATUSES,
  })
  @IsOptional()
  @IsIn(MY_OFFER_STATUSES)
  statut?: MyOfferStatus;

  @ApiPropertyOptional({
    description: "Seulement les lignes d'une publication",
    example: '69989c5cdff25ef7fe0a4901',
  })
  @IsOptional()
  @IsMongoId()
  publicationId?: string;
}
