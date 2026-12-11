"use server";

import { prisma } from "@/lib/prisma";
import { deleteOrphanSeries, removeEmptyCategoryBrands } from "../cleanup";
import { revalidatePublicQuotePages } from "../revalidate-helpers";

// ── 同名价格文件替换：清理旧批次中「新文件已不再包含」的线上价格行 ──
// ModelPrice.importBatchId / Product.importBatchId 无 onDelete（SET NULL），
// 直接删旧批次会让旧价格行变成 importBatchId=null 的孤儿并长期在售。
// 这里只删除新文件已不含的型号价格行（新文件仍含的型号保留到 Confirm 时按 quoteKey 覆盖，
// 避免上传→确认之间出现「无价」窗口），并顺带清理失去型号的孤儿系列与失效品类关联。
export async function replaceSameNamePriceBatches(
  newImportBatchId: string,
  oldBatchIds: string[],
): Promise<{ success: boolean; removed: number; deletedBatches: number; message?: string }> {
  if (oldBatchIds.length === 0) return { success: true, removed: 0, deletedBatches: 0 };
  try {
    const result = await prisma.$transaction(async (tx) => {
      // 1. 新文件保留的型号集合（来自暂存行）
      const newRows = await tx.importBatchItem.findMany({
        where: { importBatchId: newImportBatchId },
        select: { model: true },
      });
      const keepModels = [...new Set(newRows.map((r) => r.model).filter((m) => m && m.length > 0))];

      // 2. 待删除条件：旧批次中、型号不在新文件里的价格行
      const deleteWhere =
        keepModels.length > 0
          ? { importBatchId: { in: oldBatchIds }, model: { notIn: keepModels } }
          : { importBatchId: { in: oldBatchIds } };

      // 3. 记录将被删除行涉及的系列/品牌/品类，用于删除后的孤儿清理
      const touched = await tx.modelPrice.findMany({
        where: deleteWhere,
        select: { seriesId: true, brandId: true, categoryId: true },
        distinct: ["seriesId", "brandId", "categoryId"],
      });
      const seriesIds = new Set<string>();
      const categoryBrandPairs = new Map<string, { brandId: string; categoryId: string }>();
      for (const row of touched) {
        if (row.seriesId) seriesIds.add(row.seriesId);
        if (row.brandId) {
          categoryBrandPairs.set(`${row.brandId}|${row.categoryId}`, {
            brandId: row.brandId,
            categoryId: row.categoryId,
          });
        }
      }

      // 4. 删除过期型号价格行 + 旧批次记录（暂存行级联清理）
      const removed = await tx.modelPrice.deleteMany({ where: deleteWhere });
      const deleted = await tx.importBatch.deleteMany({ where: { importBatchId: { in: oldBatchIds } } });

      // 5. 删除已无任何型号价格的孤儿系列
      const orphanPairs = await deleteOrphanSeries(tx, seriesIds);
      for (const { brandId, categoryId } of orphanPairs) {
        categoryBrandPairs.set(`${brandId}|${categoryId}`, { brandId, categoryId });
      }

      // 6. 同品牌同品类既无系列也无型号时，移除失效的 CategoryBrand
      await removeEmptyCategoryBrands(tx, categoryBrandPairs.values());

      return { removed: removed.count, deletedBatches: deleted.count };
    });
    return { success: true, ...result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, removed: 0, deletedBatches: 0, message: msg };
  } finally {
    await revalidatePublicQuotePages();
  }
}
