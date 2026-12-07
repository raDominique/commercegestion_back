import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class CreateEcheanceLigneDto {
  @ApiProperty({
    description: 'Produit dû',
    example: '69989c5cdff25ef7fe0a460f',
  })
  @IsMongoId()
  productId!: string;

  @ApiProperty({ description: 'Quantité due', example: 50 })
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  quantite!: number;
}

export class CreateEcheanceDto {
  @ApiProperty({
    description:
      "Date d'échéance (ISO 8601, UTC). L'exécution est possible à partir de cette date.",
    example: '2027-03-31T00:00:00.000Z',
  })
  @IsDateString()
  dateEcheance!: string;

  @ApiProperty({
    description: 'Partie prenante qui doit les produits (débiteur)',
    example: '69989c5cdff25ef7fe0a4701',
  })
  @IsMongoId()
  debiteurId!: string;

  @ApiProperty({
    description: 'Partie prenante à qui les produits sont dus (créancier)',
    example: '69989c5cdff25ef7fe0a4702',
  })
  @IsMongoId()
  creancierId!: string;

  @ApiProperty({
    description:
      'Détenteur chez qui le débiteur possède les produits (lui-même s’il les détient)',
    example: '69989c5cdff25ef7fe0a4703',
  })
  @IsMongoId()
  detentaireId!: string;

  @ApiProperty({
    description: 'Site du détenteur où se trouvent les produits',
    example: '69989c5cdff25ef7fe0a4801',
  })
  @IsMongoId()
  siteId!: string;

  @ApiProperty({ type: [CreateEcheanceLigneDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateEcheanceLigneDto)
  lignes!: CreateEcheanceLigneDto[];
}

export class CreateConventionDto {
  @ApiProperty({
    description: 'Objet de la convention',
    example: 'Livraison de riz en trois tranches',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  objet!: string;

  @ApiPropertyOptional({ description: 'Description libre' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({
    description:
      "Parties prenantes (au moins 2, membres confirmés, toutes différentes). Si l'initiateur en fait partie, sa signature est enregistrée à la création.",
    example: ['69989c5cdff25ef7fe0a4701', '69989c5cdff25ef7fe0a4702'],
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(20)
  @IsMongoId({ each: true })
  partiesIds!: string[];

  @ApiProperty({ type: [CreateEcheanceDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateEcheanceDto)
  echeances!: CreateEcheanceDto[];
}
