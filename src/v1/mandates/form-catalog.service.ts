import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { FormCatalog, FormCatalogDocument } from './form-catalog.schema';
import { FORM_SEEDS } from './form-catalog.seed';

export type FormEntry = Pick<
  FormCatalog,
  'code' | 'label' | 'module' | 'connected' | 'delegable'
>;

/** Durée de vie du cache mémoire du référentiel (lu à chaque requête gardée). */
const CACHE_TTL_MS = 60_000;

@Injectable()
export class FormCatalogService implements OnModuleInit {
  private readonly logger = new Logger(FormCatalogService.name);
  private cache: { at: number; byCode: Map<string, FormEntry> } | null = null;

  constructor(
    @InjectModel(FormCatalog.name)
    private readonly formModel: Model<FormCatalogDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.formModel.bulkWrite(
        FORM_SEEDS.map((seed) => ({
          updateOne: {
            filter: { code: seed.code },
            update: { $setOnInsert: seed },
            upsert: true,
          },
        })),
      );
    } catch (error) {
      this.logger.error(
        `Initialisation du référentiel Fxxx impossible: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async list(connectedOnly = false): Promise<FormEntry[]> {
    const entries = [...(await this.load()).values()];
    return entries
      .filter((f) => !connectedOnly || f.connected)
      .sort((a, b) => a.code.localeCompare(b.code));
  }

  async get(code: string): Promise<FormEntry | null> {
    return (await this.load()).get(code) ?? null;
  }

  /** Vide le cache (après une modification du référentiel). */
  invalidate(): void {
    this.cache = null;
  }

  private async load(): Promise<Map<string, FormEntry>> {
    if (this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) {
      return this.cache.byCode;
    }
    const forms = await this.formModel
      .find(
        {},
        { _id: 0, code: 1, label: 1, module: 1, connected: 1, delegable: 1 },
      )
      .lean<FormEntry[]>()
      .exec();
    const byCode = new Map(forms.map((f) => [f.code, f]));
    this.cache = { at: Date.now(), byCode };
    return byCode;
  }
}
