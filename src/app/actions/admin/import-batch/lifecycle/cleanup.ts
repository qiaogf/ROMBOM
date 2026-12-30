// Private navigation cleanup helpers shared by the import-batch lifecycle modules.
// Not a server-action module: callers run inside their own Prisma transactions.

import type { Prisma } from "@/../prisma/generated/client";

export type CategoryBrandPair = { brandId: string; categoryId: string };

/**
 * 「可支付订单」过滤器：采购者已 Submit，且审核状态为 approved
 * （全自助 Self 订单 Submit 即 approved；非全自助订单需管理者 Approve），且订单未取消。
 * 只有这类订单引用的型号需要在产品表覆盖后保留。
 */
export const PAYABLE_ORDER_ITEM_FILTER = {
  salesOrder: {
    submittedAt: { not: null },
    auditStatus: "approved",
    orderStatus: { not: "cancelled" },
  },
} as const;

/** Delete only series that no longer have any ModelPrice rows. */
export async function deleteOrphanSeries(
  tx: Prisma.TransactionClient,
  seriesIds: Set<string>,
): Promise<CategoryBrandPair[]> {
  if (seriesIds.size === 0) return [];
  const orphanSeries = await tx.series.findMany({
    where: { seriesId: { in: [...seriesIds] }, modelPrices: { none: {} } },
    select: { seriesId: true, brandId: true, categoryId: true },
  });
  if (orphanSeries.length > 0) {
    await tx.series.deleteMany({
      where: { seriesId: { in: orphanSeries.map((s) => s.seriesId) } },
    });
  }
  return orphanSeries.map(({ brandId, categoryId }) => ({ brandId, categoryId }));
}

/**
 * Remove CategoryBrand rows whose brand/category pair has neither series nor model prices.
 * Batch the existence checks to avoid two cross-border round trips per pair.
 */
export async function removeEmptyCategoryBrands(
  tx: Prisma.TransactionClient,
  pairs: Iterable<CategoryBrandPair>,
): Promise<void> {
  const pairList = [...pairs];
  if (pairList.length === 0) return;

  const [seriesCounts, modelCounts] = await Promise.all([
    tx.series.groupBy({
      by: ["brandId", "categoryId"],
      where: { OR: pairList },
      _count: { _all: true },
    }),
    tx.modelPrice.groupBy({
      by: ["brandId", "categoryId"],
      where: { OR: pairList },
      _count: { _all: true },
    }),
  ]);
  const withSeries = new Set(seriesCounts.map((r) => `${r.brandId}|${r.categoryId}`));
  const withModels = new Set(modelCounts.map((r) => `${r.brandId}|${r.categoryId}`));
  const emptyPairs = pairList.filter(
    ({ brandId, categoryId }) =>
      !withSeries.has(`${brandId}|${categoryId}`) && !withModels.has(`${brandId}|${categoryId}`),
  );
  if (emptyPairs.length > 0) {
    await tx.categoryBrand.deleteMany({ where: { OR: emptyPairs } });
  }
}

/**
 * Delete brands that no longer own any series / model price / legacy product.
 * 产品表同名覆盖会删除新表已不含的品牌数据，品牌本身在无任何归属数据时一并删除；
 * 仍被其它文件（其它批次）使用的品牌因存在型号/系列而保留。
 * Product.brandId 为必填外键（默认 Restrict），必须先确认不存在旧产品行。
 */
export async function deleteOrphanBrands(
  tx: Prisma.TransactionClient,
  brandIds: Iterable<string>,
): Promise<number> {
  const list = [...new Set(brandIds)];
  if (list.length === 0) return 0;

  const [seriesRows, modelRows, productRows] = await Promise.all([
    tx.series.findMany({ where: { brandId: { in: list } }, select: { brandId: true }, distinct: ["brandId"] }),
    tx.modelPrice.findMany({ where: { brandId: { in: list } }, select: { brandId: true }, distinct: ["brandId"] }),
    tx.product.findMany({ where: { brandId: { in: list } }, select: { brandId: true }, distinct: ["brandId"] }),
  ]);
  const busy = new Set<string>(
    [...seriesRows, ...modelRows, ...productRows]
      .map((r) => r.brandId)
      .filter((id): id is string => !!id),
  );
  const deletable = list.filter((id) => !busy.has(id));
  if (deletable.length === 0) return 0;
  const deleted = await tx.brand.deleteMany({ where: { brandId: { in: deletable } } });
  return deleted.count;
}

/**
 * 清理「僵尸型号」：同名覆盖时因可支付订单被保留、如今已无任何可支付订单引用的型号行。
 * 识别标记：status=off_sale 且 isActive=false 只由同名覆盖写入（过期报价只改 status，isActive 仍为 true），
 * 因此不会误删仍在新产品表里的下架行。
 * 删除后同步清理孤儿系列、失效品类关联与失去全部归属数据的品牌。
 */
export async function cleanupStaleModelPrices(
  tx: Prisma.TransactionClient,
  modelPriceIds: Iterable<string | null | undefined>,
): Promise<number> {
  const ids = [...new Set([...modelPriceIds].filter((id): id is string => !!id))];
  if (ids.length === 0) return 0;

  const rows = await tx.modelPrice.findMany({
    where: {
      modelPriceId: { in: ids },
      status: "off_sale",
      isActive: false,
      orderItems: { none: PAYABLE_ORDER_ITEM_FILTER },
    },
    select: { modelPriceId: true, seriesId: true, brandId: true, categoryId: true },
  });
  if (rows.length === 0) return 0;

  const seriesIds = new Set<string>();
  const categoryBrandPairs = new Map<string, CategoryBrandPair>();
  const brandIds = new Set<string>();
  for (const row of rows) {
    if (row.seriesId) seriesIds.add(row.seriesId);
    if (row.brandId) {
      brandIds.add(row.brandId);
      categoryBrandPairs.set(`${row.brandId}|${row.categoryId}`, {
        brandId: row.brandId,
        categoryId: row.categoryId,
      });
    }
  }

  const deleted = await tx.modelPrice.deleteMany({
    where: { modelPriceId: { in: rows.map((r) => r.modelPriceId) } },
  });
  const orphanPairs = await deleteOrphanSeries(tx, seriesIds);
  for (const pair of orphanPairs) {
    categoryBrandPairs.set(`${pair.brandId}|${pair.categoryId}`, pair);
  }
  await removeEmptyCategoryBrands(tx, categoryBrandPairs.values());
  await deleteOrphanBrands(tx, brandIds);
  return deleted.count;
}
