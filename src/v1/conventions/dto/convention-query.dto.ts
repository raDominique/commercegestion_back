import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ConventionStatut } from '../convention.schema';

export class ConventionListQueryDto {
  @ApiPropertyOptional({ enum: ConventionStatut })
  @IsOptional()
  @IsEnum(ConventionStatut)
  statut?: ConventionStatut;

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

/** Corps facultatif d'un refus ou d'une annulation. */
export class ConventionMotifDto {
  @ApiPropertyOptional({
    description: 'Raison, transmise aux autres parties',
    example: 'Quantités à revoir',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  motif?: string;
}
