import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsPositive,
  Max,
  Min,
} from 'class-validator';

/** Formulaire F038. */
export class UpsertDefaultPriceDto {
  @ApiProperty({ description: 'Produit (validé)' })
  @IsMongoId()
  productId!: string;

  @ApiProperty({ description: 'Détenteur chez qui le produit est détenu' })
  @IsMongoId()
  detentaireId!: string;

  @ApiProperty({ description: 'Site du détenteur' })
  @IsMongoId()
  siteId!: string;

  @ApiProperty({ description: 'Produit de contrepartie par défaut (validé)' })
  @IsMongoId()
  counterProductId!: string;

  @ApiProperty({
    description: 'Unités de contrepartie pour 1 unité de produit (> 0)',
    example: 2500,
  })
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  rate!: number;
}

/** Filtres de F039, aussi utilisés pour pré-remplir un échange. */
export class DefaultPriceQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  productId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  detentaireId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  siteId?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
