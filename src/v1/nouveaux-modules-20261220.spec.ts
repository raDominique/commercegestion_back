jest.mock('@faker-js/faker', () => ({ faker: {} }));

import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { ConventionService } from './conventions/convention.service';
import { ConventionStatut } from './conventions/convention.schema';
import { CustodyPolicyService } from './custody/custody-policy.service';
import {
  RelationshipStatus,
  ScopeMode,
  SharingLevel,
} from './custody/custody-relationship.schema';
import { CustodyService } from './custody/custody.service';
import { DefaultPricesService } from './default-prices/default-prices.service';
import { FormCatalogService } from './mandates/form-catalog.service';
import { FORM_SEEDS } from './mandates/form-catalog.seed';
import { DelegatedRequest, MandateGuard } from './mandates/mandate.guard';
import { MandateStatus } from './mandates/mandate.schema';
import { MandateService } from './mandates/mandate.service';
import { TransactionsService } from './transactions/transactions.service';

/**
 * Nouveaux modules de la spécification du 20/12/2026 : relations de garde,
 * mandats et référentiel Fxxx, prix par défaut, historique des conventions.
 * Les services réels tournent sur un modèle Mongoose en mémoire.
 */

type Doc = Record<string, any>;

const same = (a: unknown, b: unknown): boolean => {
  if (a == null || b == null) return a == null && b == null;
  if (a instanceof Date || b instanceof Date) {
    return new Date(a as Date).getTime() === new Date(b as Date).getTime();
  }
  return String(a as string) === String(b as string);
};

const isOperator = (v: unknown): v is Doc =>
  !!v &&
  typeof v === 'object' &&
  !(v instanceof Types.ObjectId) &&
  !(v instanceof Date) &&
  !Array.isArray(v) &&
  Object.keys(v).every((k) => k.startsWith('$'));

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') return (expected as Doc[]).some((f) => matches(doc, f));
    const value: unknown = doc[key];
    if (isOperator(expected)) {
      return Object.entries(expected).every(([op, arg]) => {
        switch (op) {
          case '$in':
            return (arg as unknown[]).some((x) => same(x, value));
          case '$ne':
            return !same(value, arg);
          case '$gt':
            return value != null && (value as number) > (arg as number);
          case '$gte':
            return value != null && (value as number) >= (arg as number);
          case '$lte':
            return value != null && (value as number) <= (arg as number);
          default:
            throw new Error(`Opérateur non simulé : ${op}`);
        }
      });
    }
    if (Array.isArray(value)) return value.some((x) => same(x, expected));
    return same(value, expected);
  });
}

function fakeModel() {
  const docs: Doc[] = [];
  const query = (result: unknown) => {
    const q: Doc = {};
    for (const m of ['populate', 'select', 'lean', 'sort', 'skip', 'limit']) {
      q[m] = () => q;
    }
    q.exec = () => Promise.resolve(result);
    q.then = (resolve: any, reject: any) =>
      Promise.resolve(result).then(resolve, reject);
    return q;
  };
  const apply = (doc: Doc, update: Doc, inserting: boolean) => {
    Object.assign(doc, update.$set ?? {});
    if (inserting) Object.assign(doc, update.$setOnInsert ?? {});
    for (const [k, v] of Object.entries(update.$push ?? {})) {
      doc[k] = [...((doc[k] as unknown[] | undefined) ?? []), v];
    }
    doc.updatedAt = new Date();
  };

  class Model {
    [key: string]: any;
    constructor(data: Doc) {
      Object.assign(this, {
        _id: new Types.ObjectId(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      });
    }
    save() {
      if (!docs.includes(this)) docs.push(this);
      return Promise.resolve(this);
    }
    populate() {
      return Promise.resolve(this);
    }
    toObject() {
      return { ...this };
    }
    static docs = docs;
    static create = jest.fn((data: Doc) => new Model(data).save());
    static findOne = (f: Doc) => query(docs.find((d) => matches(d, f)) ?? null);
    static find = (f: Doc = {}) => query(docs.filter((d) => matches(d, f)));
    static findById = (id: unknown) =>
      query(docs.find((d) => same(d._id, id)) ?? null);
    static exists = (f: Doc) =>
      Promise.resolve(docs.some((d) => matches(d, f)) ? { _id: 1 } : null);
    static countDocuments = (f: Doc = {}) =>
      Promise.resolve(docs.filter((d) => matches(d, f)).length);
    static updateMany = (f: Doc, update: Doc) => {
      const hit = docs.filter((d) => matches(d, f));
      hit.forEach((d) => apply(d, update, false));
      return Promise.resolve({ modifiedCount: hit.length });
    };
    static findOneAndUpdate = (f: Doc, update: Doc, opts: Doc = {}) => {
      let doc = docs.find((d) => matches(d, f)) ?? null;
      if (!doc && opts.upsert) {
        doc = new Model({});
        docs.push(doc);
        apply(doc, update, true);
      } else if (doc) {
        apply(doc, update, false);
      }
      return query(doc);
    };
    static findOneAndDelete = (f: Doc) => {
      const index = docs.findIndex((d) => matches(d, f));
      const [doc] = index >= 0 ? docs.splice(index, 1) : [null];
      return query(doc);
    };
  }
  return Model;
}

const id = () => new Types.ObjectId().toString();

/** Annuaire des membres : getById / findByEmail comme UsersService. */
function fakeUsers() {
  const users = new Map<string, Doc>();
  const add = (fields: Doc = {}) => {
    const user: Doc = {
      _id: new Types.ObjectId(),
      userValidated: true,
      userEmail: `${id()}@example.com`,
      userName: 'Nom',
      userFirstname: 'Prénom',
      userNickName: 'Pseudo',
      userType: 'Particulier',
      ...fields,
    };
    user.toObject = () => ({ ...user });
    users.set(String(user._id), user);
    return String(user._id);
  };
  const service = {
    getById: jest.fn((userId: string) => {
      const user = users.get(userId);
      if (!user) return Promise.reject(new NotFoundException('Utilisateur'));
      return Promise.resolve(user);
    }),
    findByEmail: jest.fn((email: string) =>
      Promise.resolve({
        data: [...users.values()].filter((u) => u.userEmail === email),
      }),
    ),
  };
  return { add, service, users };
}

const productService = (validated = true) => ({
  findById: jest.fn().mockResolvedValue({
    data: [{ productValidation: validated }],
  }),
  assertQuantityPrecision: jest.fn().mockResolvedValue(undefined),
});

const notifier = () => ({ send: jest.fn(), notify: jest.fn() });

// ====================================================================
// Relations de garde (F026 → F030)
// ====================================================================

function custodySetup() {
  const relationModel = fakeModel();
  const actifModel = fakeModel();
  const members = fakeUsers();
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const notify = notifier();
  const service = new CustodyService(
    relationModel as any,
    actifModel as any,
    members.service as any,
    productService() as any,
    audit as any,
    notify as any,
  );
  const depositor = members.add({
    userEmail: 'deposant@example.com',
    userPhone: '0340000000',
    nif: 'NIF-123',
  });
  const custodian = members.add({ userEmail: 'gardien@example.com' });
  return {
    service,
    relationModel,
    actifModel,
    members,
    audit,
    notify,
    depositor,
    custodian,
  };
}

const baseRequest = {
  custodianEmail: 'gardien@example.com',
  scopeMode: ScopeMode.ALL,
  sharingLevel: SharingLevel.MINIMAL,
  consent: true,
};

describe('Relations de garde', () => {
  it('crée une demande PENDING avec un consentement horodaté et prévient le dépositaire', async () => {
    const { service, depositor, custodian, notify } = custodySetup();
    const res = await service.request(baseRequest, depositor);
    const relation = res.data[0];
    expect(relation.status).toBe(RelationshipStatus.PENDING);
    expect(String(relation.custodianId)).toBe(custodian);
    expect(relation.consents).toHaveLength(1);
    expect(relation.consents[0]).toMatchObject({
      sharingLevel: SharingLevel.MINIMAL,
      shareSponsors: false,
    });
    expect(notify.send).toHaveBeenCalledWith(
      custodian,
      expect.objectContaining({
        title: expect.stringContaining('demande') as unknown,
      }),
    );
  });

  it('refuse un périmètre incohérent, soi-même ou un dépositaire non confirmé', async () => {
    const { service, depositor, members } = custodySetup();
    await expect(
      service.request(
        { ...baseRequest, scopeMode: ScopeMode.INCLUDE },
        depositor,
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.request({ ...baseRequest, productIds: [id()] }, depositor),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.request(
        { ...baseRequest, custodianEmail: 'deposant@example.com' },
        depositor,
      ),
    ).rejects.toThrow('autre membre');
    members.add({ userEmail: 'novice@example.com', userValidated: false });
    await expect(
      service.request(
        { ...baseRequest, custodianEmail: 'novice@example.com' },
        depositor,
      ),
    ).rejects.toThrow('confirmé');
  });

  it('traduit le doublon (index unique partiel) en 409', async () => {
    const { service, depositor, relationModel } = custodySetup();
    relationModel.create.mockRejectedValueOnce({ code: 11000 });
    await expect(service.request(baseRequest, depositor)).rejects.toThrow(
      ConflictException,
    );
  });

  it('seul le dépositaire accepte ; une seconde acceptation est un conflit', async () => {
    const { service, depositor, custodian, notify } = custodySetup();
    const relationId = String(
      (await service.request(baseRequest, depositor)).data[0]._id,
    );
    await expect(service.accept(relationId, depositor)).rejects.toThrow(
      NotFoundException,
    );
    const res = await service.accept(relationId, custodian);
    expect(res.data[0].status).toBe(RelationshipStatus.ACTIVE);
    expect(notify.send).toHaveBeenLastCalledWith(
      depositor,
      expect.objectContaining({ tone: 'success' }),
    );
    await expect(service.accept(relationId, custodian)).rejects.toThrow(
      ConflictException,
    );
  });

  it('le déposant retire sa demande, le dépositaire refuse avec un motif', async () => {
    const { service, depositor, custodian } = custodySetup();
    const first = String(
      (await service.request(baseRequest, depositor)).data[0]._id,
    );
    expect((await service.cancel(first, depositor)).data[0].status).toBe(
      RelationshipStatus.CANCELLED,
    );
    const second = String(
      (await service.request(baseRequest, depositor)).data[0]._id,
    );
    const rejected = await service.reject(second, custodian, ' Trop loin ');
    expect(rejected.data[0]).toMatchObject({
      status: RelationshipStatus.REJECTED,
      motif: 'Trop loin',
    });
  });

  it('refuse de terminer une relation tant que des soldes subsistent', async () => {
    const { service, depositor, custodian, actifModel } = custodySetup();
    const relationId = String(
      (await service.request(baseRequest, depositor)).data[0]._id,
    );
    await service.accept(relationId, custodian);
    const actif = await new actifModel({
      userId: new Types.ObjectId(depositor),
      detentaire: new Types.ObjectId(custodian),
      isActive: true,
      quantite: 10,
      quantiteEnAttente: 0,
    }).save();
    await expect(service.terminate(relationId, depositor)).rejects.toThrow(
      ConflictException,
    );
    actif.quantite = 0;
    const res = await service.terminate(relationId, custodian, 'Fin');
    expect(res.data[0].status).toBe(RelationshipStatus.TERMINATED);
  });

  it('filtre le profil du déposant selon le niveau de partage et journalise la lecture', async () => {
    const { service, depositor, custodian, audit } = custodySetup();
    const minimal = String(
      (await service.request(baseRequest, depositor)).data[0]._id,
    );
    const profile = (await service.depositorProfile(minimal, custodian))
      .data[0];
    expect(profile).toMatchObject({
      profileType: 'INDIVIDUAL',
      userFirstname: 'Prénom',
    });
    expect(profile).not.toHaveProperty('userEmail');
    expect(profile).not.toHaveProperty('nif');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'VIEW_DEPOSITOR_PROFILE',
        userId: custodian,
      }),
    );
    await expect(service.depositorProfile(minimal, depositor)).rejects.toThrow(
      NotFoundException,
    );

    await service.cancel(minimal, depositor);
    const full = String(
      (
        await service.request(
          { ...baseRequest, sharingLevel: SharingLevel.FULL },
          depositor,
        )
      ).data[0]._id,
    );
    const fullProfile = (await service.depositorProfile(full, custodian))
      .data[0];
    expect(fullProfile).toMatchObject({
      userEmail: 'deposant@example.com',
      nif: 'NIF-123',
    });
  });
});

describe('Politique de garde sur le Dépôt (RG-REL-06)', () => {
  function policySetup(enforced: boolean) {
    const relationModel = fakeModel();
    const config = {
      get: () => (enforced ? 'true' : undefined),
    };
    const policy = new CustodyPolicyService(
      relationModel as any,
      config as any,
    );
    return { policy, relationModel };
  }

  it('ne bloque rien tant que CUSTODY_RELATIONSHIP_REQUIRED est désactivé', async () => {
    const { policy } = policySetup(false);
    await expect(policy.assertCanDeposit(id(), id(), id())).resolves.toBe(
      undefined,
    );
  });

  it('exige une relation active couvrant le produit', async () => {
    const { policy, relationModel } = policySetup(true);
    const [dep, cus, riz, mga] = [id(), id(), id(), id()];
    await expect(policy.assertCanDeposit(dep, cus, riz)).rejects.toThrow(
      ForbiddenException,
    );
    // Un auto-dépôt (sur ses propres sites) n'exige pas de relation.
    await expect(policy.assertCanDeposit(dep, dep, riz)).resolves.toBe(
      undefined,
    );

    const relation = await new relationModel({
      depositorId: new Types.ObjectId(dep),
      custodianId: new Types.ObjectId(cus),
      status: RelationshipStatus.ACTIVE,
      scopeMode: ScopeMode.EXCLUDE,
      scopeProductIds: [new Types.ObjectId(mga)],
    }).save();
    await expect(policy.assertCanDeposit(dep, cus, riz)).resolves.toBe(
      undefined,
    );
    await expect(policy.assertCanDeposit(dep, cus, mga)).rejects.toThrow(
      'hors du périmètre',
    );

    relation.scopeMode = ScopeMode.INCLUDE;
    await expect(policy.assertCanDeposit(dep, cus, mga)).resolves.toBe(
      undefined,
    );
    await expect(policy.assertCanDeposit(dep, cus, riz)).rejects.toThrow(
      'hors du périmètre',
    );
  });

  it('createDeposit applique la politique avant toute écriture', async () => {
    const transactionModel = fakeModel();
    const policy = {
      assertCanDeposit: jest
        .fn()
        .mockRejectedValue(new ForbiddenException('pas de relation')),
    };
    const transactions = new TransactionsService(
      transactionModel as any,
      {} as any,
      {} as any,
      productService() as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      policy as any,
    );
    const [dep, cus, product] = [id(), id(), id()];
    await expect(
      transactions.createDeposit(
        {
          ayant_droit: dep,
          detentaire: cus,
          productId: product,
          siteOrigineId: id(),
          siteDestinationId: id(),
          quantite: 5,
        } as any,
        dep,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(policy.assertCanDeposit).toHaveBeenCalledWith(dep, cus, product);
    expect(transactionModel.docs).toHaveLength(0);
  });
});

// ====================================================================
// Mandats (F075 → F078) et garde
// ====================================================================

function mandateSetup() {
  const mandateModel = fakeModel();
  const formModel = fakeModel();
  for (const seed of FORM_SEEDS) void new formModel(seed).save();
  const forms = new FormCatalogService(formModel as any);
  const members = fakeUsers();
  const notify = notifier();
  const service = new MandateService(
    mandateModel as any,
    members.service as any,
    forms,
    notify as any,
  );
  const principal = members.add();
  const agent = members.add({ userEmail: 'agent@example.com' });
  return { service, forms, mandateModel, members, notify, principal, agent };
}

const baseMandate = {
  agentEmail: 'agent@example.com',
  name: 'Gestion des prix',
  permissions: ['F039', 'F038'],
};

describe('Mandats', () => {
  it('naît SUSPENDU, avec ses parcours triés et un événement de création', async () => {
    const { service, principal, agent } = mandateSetup();
    const mandate = (await service.create(baseMandate, principal)).data[0];
    expect(mandate.status).toBe(MandateStatus.SUSPENDED);
    expect(String(mandate.agentId)).toBe(agent);
    expect(mandate.permissions).toEqual(['F038', 'F039']);
    expect(mandate.events.map((e) => e.type)).toEqual(['CREATED']);
  });

  it('refuse un parcours non délégable ou inconnu, soi-même comme agent, une fin passée', async () => {
    const { service, principal, members } = mandateSetup();
    await expect(
      service.create({ ...baseMandate, permissions: ['F075'] }, principal),
    ).rejects.toThrow('F075');
    await expect(
      service.create({ ...baseMandate, permissions: ['F999'] }, principal),
    ).rejects.toThrow('F999');
    const ownEmail = members.users.get(principal)!.userEmail as string;
    await expect(
      service.create({ ...baseMandate, agentEmail: ownEmail }, principal),
    ).rejects.toThrow('autre membre');
    await expect(
      service.create(
        { ...baseMandate, endsAt: '2020-01-01T00:00:00.000Z' },
        principal,
      ),
    ).rejects.toThrow('futur');
  });

  it('suit le cycle SUSPENDED → ACTIVE → SUSPENDED → REVOKED et prévient l’agent', async () => {
    const { service, principal, agent, notify } = mandateSetup();
    const mandateId = String(
      (await service.create(baseMandate, principal)).data[0]._id,
    );
    await expect(service.activate(mandateId, agent)).rejects.toThrow(
      NotFoundException,
    );
    expect((await service.activate(mandateId, principal)).data[0].status).toBe(
      MandateStatus.ACTIVE,
    );
    expect(notify.send).toHaveBeenLastCalledWith(
      agent,
      expect.objectContaining({ title: 'Mandat activé' }),
    );
    expect((await service.suspend(mandateId, principal)).data[0].status).toBe(
      MandateStatus.SUSPENDED,
    );
    expect((await service.revoke(mandateId, principal)).data[0].status).toBe(
      MandateStatus.REVOKED,
    );
    await expect(service.activate(mandateId, principal)).rejects.toThrow(
      ConflictException,
    );

    const feed = await service.notifications(agent);
    expect(feed.data.map((e) => e.type)).toEqual([
      'REVOKED',
      'SUSPENDED',
      'ACTIVATED',
      'CREATED',
    ]);
  });

  it('un mandat arrivé à échéance expire à la lecture et ne sert plus', async () => {
    const { service, principal, agent, mandateModel } = mandateSetup();
    const mandateId = String(
      (await service.create(baseMandate, principal)).data[0]._id,
    );
    await service.activate(mandateId, principal);
    expect(await service.findUsable(principal, agent, 'F038')).not.toBeNull();
    expect(await service.findUsable(principal, agent, 'F047')).toBeNull();

    mandateModel.docs[0].endsAt = new Date(Date.now() - 1000);
    expect(await service.findUsable(principal, agent, 'F038')).toBeNull();
    const listed = await service.list(agent, { role: 'agent' });
    expect(listed.data[0].status).toBe(MandateStatus.EXPIRED);
    await expect(service.activate(mandateId, principal)).rejects.toThrow(
      ConflictException,
    );
  });
});

describe('MandateGuard', () => {
  function guardSetup() {
    const ctx = mandateSetup();
    const reflector = { get: jest.fn().mockReturnValue('F038') };
    const guard = new MandateGuard(
      reflector as unknown as Reflector,
      ctx.service,
      ctx.forms,
    );
    const run = (req: Partial<DelegatedRequest>) =>
      guard.canActivate({
        getHandler: () => undefined,
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext);
    return { ...ctx, reflector, run };
  }

  it("sans en-tête, l'appelant agit pour son compte", async () => {
    const { run, agent } = guardSetup();
    const req = { user: { userId: agent }, headers: {} } as DelegatedRequest;
    await expect(run(req)).resolves.toBe(true);
    expect(req.principalId).toBe(agent);
  });

  it("refuse l'agent sans mandat actif, sur un parcours non délégable ou absent du mandat", async () => {
    const { run, service, reflector, principal, agent } = guardSetup();
    const req = () =>
      ({
        user: { userId: agent },
        headers: { 'x-on-behalf-of': principal },
      }) as unknown as DelegatedRequest;

    await expect(run(req())).rejects.toThrow(ForbiddenException);

    const mandateId = String(
      (await service.create(baseMandate, principal)).data[0]._id,
    );
    await service.activate(mandateId, principal);
    const ok = req();
    await expect(run(ok)).resolves.toBe(true);
    expect(ok.principalId).toBe(principal);
    expect(ok.mandateId).toBe(mandateId);

    reflector.get.mockReturnValue('F026');
    await expect(run(req())).rejects.toThrow('non délégable');
    reflector.get.mockReturnValue('F047');
    await expect(run(req())).rejects.toThrow(ForbiddenException);

    reflector.get.mockReturnValue('F038');
    await service.suspend(mandateId, principal);
    await expect(run(req())).rejects.toThrow(ForbiddenException);
  });
});

// ====================================================================
// Mes prix (F038, F039)
// ====================================================================

describe('Prix par défaut', () => {
  function pricesSetup(validated = true) {
    const priceModel = fakeModel();
    const sites = {
      assertSiteBelongsTo: jest.fn().mockResolvedValue(undefined),
    };
    const service = new DefaultPricesService(
      priceModel as any,
      productService(validated) as any,
      sites as any,
    );
    return { service, priceModel, sites };
  }

  it('un second enregistrement sur la même clé remplace le premier (upsert)', async () => {
    const { service, priceModel, sites } = pricesSetup();
    const owner = id();
    const dto = {
      productId: id(),
      detentaireId: id(),
      siteId: id(),
      counterProductId: id(),
      rate: 2500,
    };
    await service.upsert(dto, owner);
    await service.upsert({ ...dto, rate: 2600 }, owner);
    expect(priceModel.docs).toHaveLength(1);
    expect(priceModel.docs[0]).toMatchObject({ rate: 2600 });
    expect(sites.assertSiteBelongsTo).toHaveBeenCalledWith(
      dto.siteId,
      dto.detentaireId,
    );

    const mine = await service.list(owner, { productId: dto.productId });
    expect(mine.total).toBe(1);
    expect((await service.list(id(), {})).total).toBe(0);

    await expect(
      service.remove(String(priceModel.docs[0]._id), id()),
    ).rejects.toThrow(NotFoundException);
    await service.remove(String(priceModel.docs[0]._id), owner);
    expect(priceModel.docs).toHaveLength(0);
  });

  it('refuse une contrepartie identique ou un produit non validé', async () => {
    const product = id();
    const dto = {
      productId: product,
      detentaireId: id(),
      siteId: id(),
      counterProductId: product,
      rate: 1,
    };
    await expect(pricesSetup().service.upsert(dto, id())).rejects.toThrow(
      'différent',
    );
    await expect(
      pricesSetup(false).service.upsert(
        { ...dto, counterProductId: id() },
        id(),
      ),
    ).rejects.toThrow("n'est pas validé");
  });
});

// ====================================================================
// Historique des conventions (F047)
// ====================================================================

describe('Historique des conventions', () => {
  it('ne lit que les statuts terminaux', async () => {
    const paginate = jest.fn().mockResolvedValue({ data: [] });
    const service = Object.assign(
      Object.create(ConventionService.prototype) as object,
      { paginate },
    );
    const userId = id();

    await (service as unknown as ConventionService).findHistory(userId, {});
    const [filter, , message] = paginate.mock.calls[0] as [
      Doc,
      unknown,
      string,
    ];
    expect(filter.statut).toEqual({
      $in: [ConventionStatut.TERMINEE, ConventionStatut.ANNULEE],
    });
    expect(message).toBe('Historique des conventions');

    await expect(
      (service as unknown as ConventionService).findHistory(userId, {
        statut: ConventionStatut.ACTIVE,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
