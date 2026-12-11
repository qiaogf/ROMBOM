// Private navigation cleanup helpers shared by the import-batch lifecycle modules.
// Not a server-action module: callers run inside their own Prisma transactions.

import type { Prisma } from "@/../prisma/generated/client";

export type CategoryBrandPair = { brandId: string; categoryId: string };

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
