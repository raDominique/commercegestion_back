import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CancelOrderDto {
  @ApiPropertyOptional({
    description: 'Raison de l’annulation, transmise aux vendeurs',
    example: 'Commande passée par erreur',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  motif?: string;
}
