"use server";

import { prisma } from "@/lib/prisma";
import { deleteOrphanSeries, removeEmptyCategoryBrands } from "../cleanup";
import { revalidatePublicQuotePages } from "../revalidate-helpers";

// ── 同名文件覆盖（仅 admin）：确认新批次后，清理同名旧 admin 批次里「新文件已不含」的型号 ──
// 规则：
//   1. 只作用于 sourceType=admin（供应商文件互不干扰）
//   2. 不限定类目：同名文件视为整表替换
//   3. 旧批次清空后删除批次记录（暂存行级联清理）
//   4. 已被销售订单引用的型号保留记录、仅下架（status=off_sale），不影响订单关联与快照
export async function replaceSameNameAdminBatches(newImportBatchId: string): Promise<{
  success: boolean;
  removed: number;
  hidden: number;
  deletedBatches: number;
  message?: string;
}> {
  try {
    const batch = await prisma.importBatch.findUnique({
      where: { importBatchId: newImportBatchId },
      select: { fileName: true, sourceType: true, batchType: true },
    });
    if (!batch || batch.sourceType !== "admin") {
      return { success: true, removed: 0, hidden: 0, deletedBatches: 0 };
    }

    // 同类型 + 同文件名（大小写不敏感）的其它 admin 批次
    const oldBatches = await prisma.importBatch.findMany({
      where: {
        sourceType: "admin",
        batchType: batch.batchType,
        fileName: { equals: batch.fileName, mode: "insensitive" },
        importBatchId: { not: newImportBatchId },
      },
      select: { importBatchId: true },
    });
    const oldIds = oldBatches.map((b) => b.importBatchId);
    if (oldIds.length === 0) {
      return { success: true, removed: 0, hidden: 0, deletedBatches: 0 };
    }

    const result = await prisma.$transaction(async (tx) => {
      // 新文件保留的型号集合
      const newRows = await tx.importBatchItem.findMany({
        where: { importBatchId: newImportBatchId },
        select: { model: true },
      });
      const keepModels = [...new Set(newRows.map((r) => r.model).filter((m) => m.length > 0))];
      // 旧批次里、型号不在新文件中的行
      const staleWhere =
        keepModels.length > 0
          ? { importBatchId: { in: oldIds }, model: { notIn: keepModels } }
          : { importBatchId: { in: oldIds } };

      // 已被销售订单引用：保留行并下架，订单关联/快照不受影响
      const hidden = await tx.modelPrice.updateMany({
        where: { ...staleWhere, orderItems: { some: {} } },
        data: { status: "off_sale" },
      });

      // 未被订单引用：物理删除
      const deletableWhere = { ...staleWhere, orderItems: { none: {} } };
      const touched = await tx.modelPrice.findMany({
        where: deletableWhere,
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

      const removed = await tx.modelPrice.deleteMany({ where: deletableWhere });

      // 旧批次已无剩余型号行时删除批次记录（暂存行级联清理）
      let deletedBatches = 0;
      for (const id of oldIds) {
        const left = await tx.modelPrice.count({ where: { importBatchId: id } });
        if (left === 0) {
          await tx.importBatch.delete({ where: { importBatchId: id } });
          deletedBatches += 1;
        }
      }

      // 清理失去型号的孤儿系列与失效品类关联
      const orphanPairs = await deleteOrphanSeries(tx, seriesIds);
      for (const pair of orphanPairs) {
        categoryBrandPairs.set(`${pair.brandId}|${pair.categoryId}`, pair);
      }
      await removeEmptyCategoryBrands(tx, categoryBrandPairs.values());

      return { removed: removed.count, hidden: hidden.count, deletedBatches };
    });

    return { success: true, ...result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, removed: 0, hidden: 0, deletedBatches: 0, message: msg };
  } finally {
    await revalidatePublicQuotePages();
  }
}
