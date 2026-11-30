import { BadRequestException } from "@nestjs/common";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export class PaginationQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

export class PaginationMetaSchema {
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() totalPages!: number;
}

export type PaginationMeta = {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

export type Paginated<T> = { items: T[]; meta: PaginationMeta };

export function paginate<T>(items: readonly T[], query: PaginationQueryDto): Paginated<T> {
  const page = query.page ?? 1;
  const limit = query.limit ?? DEFAULT_PAGE_SIZE;
  const start = (page - 1) * limit;
  return {
    items: items.slice(start, start + limit),
    meta: {
      total: items.length,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(items.length / limit)),
    },
  };
}

/**
 * `ids=a,b,c` on a list endpoint: only those rows, still paged like the rest of
 * the list. Null when the caller sent none. At most MAX_PAGE_SIZE ids, so one
 * page with `limit=100` always holds every match.
 */
export function parseIdsQuery(raw: string | undefined): Set<string> | null {
  if (raw === undefined) return null;
  const ids = new Set(raw.split(",").map((id) => id.trim()).filter(Boolean));
  if (ids.size > MAX_PAGE_SIZE) throw new BadRequestException(`ids accepts at most ${MAX_PAGE_SIZE} ids`);
  return ids;
}
