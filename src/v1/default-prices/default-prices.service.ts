import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter, Types } from 'mongoose';
import { toObjectId } from 'src/shared/helpers/member.helper';
import { ProductService } from '../products/products.service';
import { SiteService } from '../sites/sites.service';
import { DefaultPrice, DefaultPriceDocument } from './default-price.schema';
import {
  DefaultPriceQueryDto,
  UpsertDefaultPriceDto,
} from './dto/default-price.dto';

const POPULATE = [
  { path: 'productId', select: 'productName codeCPC' },
  { path: 'counterProductId', select: 'productName codeCPC' },
  {
    path: 'detentaireId',
    select: 'userFirstname userName userNickName userEmail',
  },
  { path: 'siteId', select: 'siteName siteAddress' },
];

@Injectable()
export class DefaultPricesService {
  constructor(
    @InjectModel(DefaultPrice.name)
    private readonly priceModel: Model<DefaultPriceDocument>,
    private readonly productService: ProductService,
    private readonly siteService: SiteService,
  ) {}

  /** Crée ou remplace le prix de la clé (membre, produit, détenteur, site). */
  async upsert(dto: UpsertDefaultPriceDto, ownerId: string) {
    if (dto.productId === dto.counterProductId) {
      throw new BadRequestException(
        'Le produit de contrepartie doit être différent du produit',
      );
    }
    await this.assertValidated(dto.productId, 'Le produit');
    await this.assertValidated(
      dto.counterProductId,
      'Le produit de contrepartie',
    );
    await this.siteService.assertSiteBelongsTo(dto.siteId, dto.detentaireId);

    const key = {
      ownerId: new Types.ObjectId(ownerId),
      productId: new Types.ObjectId(dto.productId),
      detentaireId: new Types.ObjectId(dto.detentaireId),
      siteId: new Types.ObjectId(dto.siteId),
    };
    const price = await this.priceModel
      .findOneAndUpdate(
        key,
        {
          $set: {
            counterProductId: new Types.ObjectId(dto.counterProductId),
            rate: dto.rate,
          },
          $setOnInsert: key,
        },
        { upsert: true, new: true, runValidators: true },
      )
      .populate(POPULATE)
      .exec();

    return {
      status: 'success',
      message: 'Prix enregistré',
      data: [price],
      total: 1,
    };
  }

  async list(ownerId: string, query: DefaultPriceQueryDto) {
    const filter: QueryFilter<DefaultPriceDocument> = {
      ownerId: new Types.ObjectId(ownerId),
    };
    if (query.productId) filter.productId = new Types.ObjectId(query.productId);
    if (query.detentaireId) {
      filter.detentaireId = new Types.ObjectId(query.detentaireId);
    }
    if (query.siteId) filter.siteId = new Types.ObjectId(query.siteId);

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [data, total] = await Promise.all([
      this.priceModel
        .find(filter)
        .sort({ updatedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate(POPULATE)
        .exec(),
      this.priceModel.countDocuments(filter),
    ]);
    return {
      status: 'success',
      message: 'Mes prix',
      data,
      total,
      page,
      limit,
    };
  }

  async remove(priceId: string, ownerId: string) {
    const deleted = await this.priceModel
      .findOneAndDelete({
        _id: toObjectId(priceId, 'Identifiant de prix'),
        ownerId: new Types.ObjectId(ownerId),
      })
      .exec();
    if (!deleted) throw new NotFoundException('Prix introuvable');
    return { status: 'success', message: 'Prix supprimé', data: [], total: 0 };
  }

  private async assertValidated(productId: string, label: string) {
    const product = await this.productService.findById(productId);
    if (!product.data?.[0]?.productValidation) {
      throw new BadRequestException(`${label} n'est pas validé`);
    }
  }
}
