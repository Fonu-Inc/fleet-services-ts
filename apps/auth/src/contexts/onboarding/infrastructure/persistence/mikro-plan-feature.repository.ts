import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type {
  PlanFeatureRepository,
  PlanFeatureStatus,
  StoredPlanFeature,
} from '@auth/onboarding/domain/plan-feature.repository';

type Row = {
  id: string;
  name: string;
  description: string;
  category: string;
  status: string;
  is_active: boolean;
  sort_order: number | string;
  created_at: Date | string;
  updated_at: Date | string;
};

function toFeature(row: Row): StoredPlanFeature {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    category: row.category ?? '',
    status: row.status as PlanFeatureStatus,
    isActive: row.is_active !== false,
    sortOrder: Number(row.sort_order),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

const COLUMNS = `"id", "name", "description", "category", "status", "is_active", "sort_order", "created_at", "updated_at"`;

@Injectable()
export class MikroPlanFeatureRepository implements PlanFeatureRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async em() {
    return (await getAuthOrm(this.config.db)).em.fork();
  }

  async list(): Promise<StoredPlanFeature[]> {
    const rows = await (await this.em()).getConnection().execute<Row[]>(
      `select ${COLUMNS} from "billing_plan_features" order by "sort_order" asc, "name" asc`,
    );
    return rows.map(toFeature);
  }

  async findById(id: string): Promise<StoredPlanFeature | null> {
    const rows = await (await this.em()).getConnection().execute<Row[]>(
      `select ${COLUMNS} from "billing_plan_features" where "id" = ?`,
      [id],
    );
    return rows[0] ? toFeature(rows[0]) : null;
  }

  async insertIfMissing(feature: StoredPlanFeature): Promise<boolean> {
    const rows = await (await this.em()).getConnection().execute<Array<{ id: string }>>(
      `insert into "billing_plan_features" (${COLUMNS}) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict do nothing returning "id"`,
      [
        feature.id, feature.name, feature.description, feature.category, feature.status,
        feature.isActive, feature.sortOrder, feature.createdAt, feature.updatedAt,
      ],
    );
    return rows.length > 0;
  }

  async update(feature: StoredPlanFeature, previousName: string): Promise<void> {
    const em = await this.em();
    await em.transactional(async (tx) => {
      const connection = tx.getConnection();
      await connection.execute(
        `update "billing_plan_features"
         set "name" = ?, "description" = ?, "category" = ?, "status" = ?, "is_active" = ?, "updated_at" = ?
         where "id" = ?`,
        [feature.name, feature.description, feature.category, feature.status, feature.isActive, feature.updatedAt, feature.id],
        'run',
        tx.getTransactionContext(),
      );
      if (feature.name === previousName) return;
      await connection.execute(
        `update "m2m_license_plans" set "components" = (
           select jsonb_agg(case when lower(t.x #>> '{}') = lower(?) then to_jsonb(?::text) else t.x end order by t.ord)
           from jsonb_array_elements("components") with ordinality as t(x, ord)
         )
         where jsonb_typeof("components") = 'array'
           and exists (select 1 from jsonb_array_elements_text("components") c where lower(c) = lower(?))`,
        [previousName, feature.name, previousName],
        'run',
        tx.getTransactionContext(),
      );
    });
  }

  async nextSortOrder(): Promise<number> {
    const rows = await (await this.em()).getConnection().execute<Array<{ next: number | string }>>(
      `select coalesce(max("sort_order"), 0) + 1 as "next" from "billing_plan_features"`,
    );
    return Number(rows[0]?.next ?? 1);
  }
}
