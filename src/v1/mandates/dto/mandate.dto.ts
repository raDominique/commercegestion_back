import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MandateStatus } from '../mandate.schema';

export class CreateMandateDto {
  @ApiPropertyOptional({
    description: "ID de l'agent (ou utiliser agentEmail)",
    example: '69989c5cdff25ef7fe0a460f',
  })
  @IsOptional()
  @IsMongoId()
  agentId?: string;

  @ApiPropertyOptional({
    description: "Adresse e-mail de l'agent (membre confirmé)",
    example: 'agent@example.com',
  })
  @IsOptional()
  @IsEmail()
  agentEmail?: string;

  @ApiProperty({ description: 'Nom du mandat', example: 'Gestion des dépôts' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiPropertyOptional({ description: "Note pour l'agent" })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @ApiPropertyOptional({
    description: 'Fin du mandat (ISO 8601, UTC). Absente : sans échéance.',
    example: '2027-06-30T00:00:00.000Z',
  })
  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @ApiProperty({
    description:
      'Codes de parcours délégués. Seuls les parcours raccordés et délégables (GET /forms) sont acceptés.',
    example: ['F038', 'F039'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @Matches(/^F\d{3}$/, { each: true, message: 'Code de parcours invalide' })
  permissions!: string[];

  @ApiPropertyOptional({
    description:
      '« Agent initiateur » : membres (IDs) vers lesquels l’agent peut initier des opérations. Chacun doit être un membre confirmé.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsMongoId({ each: true })
  allowedCounterpartyIds?: string[];
}

export class MandateListQueryDto {
  @ApiPropertyOptional({
    enum: ['principal', 'agent'],
    description:
      '`principal` : mandats que j’ai créés (F076). `agent` : mandats reçus (F077). Défaut : principal.',
  })
  @IsOptional()
  @IsIn(['principal', 'agent'])
  role?: 'principal' | 'agent';

  @ApiPropertyOptional({ enum: MandateStatus })
  @IsOptional()
  @IsEnum(MandateStatus)
  status?: MandateStatus;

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
