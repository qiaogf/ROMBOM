"use server";

import { prisma } from "@/lib/prisma";
import {
  PAYABLE_ORDER_ITEM_FILTER,
  deleteOrphanBrands,
  deleteOrphanSeries,
  removeEmptyCategoryBrands,
} from "../cleanup";
import { revalidatePublicQuotePages } from "../revalidate-helpers";

// ── 同名文件覆盖（仅 admin）：确认新批次后，整表替换同名旧 admin 批次 ──
// 规则：
//   1. 只作用于 sourceType=admin（供应商文件互不干扰），同 batchType + 同文件名（大小写不敏感）
//   2. 新产品表完全覆盖旧表：新表已不含的品牌 / 系列 / 产品名称 / 型号信息全部删除
//   3. 唯一例外是「可支付订单」引用的型号（全自助 Self 订单 Submit 后即 approved，
//      非全自助订单需管理者 Approve 后才 approved，且订单未取消）：
//      这些型号保留记录、仅下架（status=off_sale），订单关联与快照不受影响
//   4. 草稿 / 待审核 / 已驳回 / 已取消订单引用的型号不保留（仅剩订单快照字段）
//   5. 旧批次清空后删除批次记录（暂存行级联清理）；孤儿系列、失效品类关联、
//      已无任何归属数据的品牌一并清理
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
      // 新文件保留的型号集合（confirm 已写入 ModelPrice；暂存行兜底）与品牌集合
      const [newModelRows, newItemRows] = await Promise.all([
        tx.modelPrice.findMany({
          where: { importBatchId: newImportBatchId },
          select: { model: true, brandId: true },
        }),
        tx.importBatchItem.findMany({
          where: { importBatchId: newImportBatchId },
          select: { model: true },
        }),
      ]);
      const keepModels = [
        ...new Set(
          [...newModelRows.map((r) => r.model), ...newItemRows.map((r) => r.model)].filter(
            (m) => m.length > 0,
          ),
        ),
      ];
      const keepBrandIds = new Set(
        newModelRows.map((r) => r.brandId).filter((id): id is string => !!id),
      );

      // 旧批次里、型号不在新文件中的行
      const staleWhere =
        keepModels.length > 0
          ? { importBatchId: { in: oldIds }, model: { notIn: keepModels } }
          : { importBatchId: { in: oldIds } };

      // 旧行涉及的品牌：新文件已完全不含的品牌在数据清空后删除
      const staleBrandRows = await tx.modelPrice.findMany({
        where: staleWhere,
        select: { brandId: true },
        distinct: ["brandId"],
      });
      const staleBrandIds = staleBrandRows
        .map((r) => r.brandId)
        .filter((id): id is string => !!id);

      // 可支付订单仍引用：保留行并下架（isActive=false 作为「仅因订单保留」标记，
      // 供管理者删单/取消订单时回查清理，见 cleanupStaleModelPrices）
      const hidden = await tx.modelPrice.updateMany({
        where: { ...staleWhere, orderItems: { some: PAYABLE_ORDER_ITEM_FILTER } },
        data: { status: "off_sale", isActive: false },
      });

      // 其余旧行（含仅被草稿/待审核/已驳回/已取消订单引用的型号）：物理删除
      const deletableWhere = { ...staleWhere, orderItems: { none: PAYABLE_ORDER_ITEM_FILTER } };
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

      // 新文件已不包含的品牌：无系列 / 型号 / 旧产品时整体删除（品牌 + 系列 + 产品名称都已不存在）
      await deleteOrphanBrands(
        tx,
        staleBrandIds.filter((id) => !keepBrandIds.has(id)),
      );

      return { removed: removed.count, hidden: hidden.count, deletedBatches };
    }, { maxWait: 20000, timeout: 120_000 });

    return { success: true, ...result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, removed: 0, hidden: 0, deletedBatches: 0, message: msg };
  } finally {
    await revalidatePublicQuotePages();
  }
}
