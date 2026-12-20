import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  RelationshipStatus,
  ScopeMode,
  SharingLevel,
} from '../custody-relationship.schema';

/** Formulaire F026 : demander à devenir déposant. */
export class CreateCustodyRequestDto {
  @ApiPropertyOptional({
    description: 'ID du dépositaire (ou utiliser custodianEmail)',
    example: '69989c5cdff25ef7fe0a460f',
  })
  @IsOptional()
  @IsMongoId()
  custodianId?: string;

  @ApiPropertyOptional({
    description: 'Adresse e-mail du dépositaire (membre confirmé)',
    example: 'depositaire@example.com',
  })
  @IsOptional()
  @IsEmail()
  custodianEmail?: string;

  @ApiProperty({
    enum: ScopeMode,
    description:
      '`ALL` : tous les produits. `INCLUDE` : uniquement `productIds`. `EXCLUDE` : tous sauf `productIds`.',
  })
  @IsEnum(ScopeMode)
  scopeMode!: ScopeMode;

  @ApiPropertyOptional({
    description:
      'Produits validés : obligatoire en INCLUDE/EXCLUDE, vide en ALL',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsMongoId({ each: true })
  productIds?: string[];

  @ApiProperty({ enum: SharingLevel, example: SharingLevel.MINIMAL })
  @IsEnum(SharingLevel)
  sharingLevel!: SharingLevel;

  @ApiPropertyOptional({
    description:
      'Partager l’identité des parrains qui ont eux-mêmes autorisé cette divulgation',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  shareSponsors?: boolean;

  @ApiProperty({
    description:
      'Consentement obligatoire : « Je consens à partager les informations sélectionnées avec ce dépositaire afin de convenir de la relation »',
    example: true,
  })
  @Equals(true, { message: 'Le consentement est obligatoire' })
  consent!: boolean;

  @ApiPropertyOptional({ description: 'Message au dépositaire' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string;
}

export class CustodyListQueryDto {
  @ApiPropertyOptional({
    enum: ['depositor', 'custodian'],
    description:
      '`depositor` (défaut) : mes dépositaires (F027). `custodian` : mes déposants (F030) ; avec `status=PENDING`, les demandes entrantes (F028).',
  })
  @IsOptional()
  @IsIn(['depositor', 'custodian'])
  role?: 'depositor' | 'custodian';

  @ApiPropertyOptional({ enum: RelationshipStatus })
  @IsOptional()
  @IsEnum(RelationshipStatus)
  status?: RelationshipStatus;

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

export class CustodyMotifDto {
  @ApiPropertyOptional({ description: 'Raison transmise à l’autre membre' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  motif?: string;
}
