"use server";

// Delete an entire import batch (file) and all its staged/live data.
// pending batches only have ImportBatchItem rows (onDelete: Cascade cleans them);
// approved batches already wrote ModelPrice/Product/SupplierQuote — those are rolled back too.

import { prisma } from "@/lib/prisma";
import { deleteOrphanSeries, removeEmptyCategoryBrands } from "../cleanup";
import { revalidatePublicQuotePages } from "../revalidate-helpers";

// ── 删除整个导入批次（文件）及其所有型号价格 / 产品 ──
// pending 批次仅含 ImportBatchItem 暂存行（onDelete: Cascade 自动清理）；
// approved 批次已写入 ModelPrice/Product/SupplierQuote，需一并清理。
export async function deleteImportBatch(formData: FormData): Promise<{ success: boolean; message: string }> {
  const importBatchId = (formData.get("importBatchId") as string)?.trim();
  if (!importBatchId) return { success: false, message: "Import batch ID is required." };
  return deleteBatchDeep(importBatchId);
}

/** 深度删除单个批次（供上传同名文件替换、列表清理等复用） */
export async function deleteBatchDeep(
  importBatchId: string,
): Promise<{ success: boolean; message: string }> {
  try {
    await prisma.$transaction(async (tx) => {
      const batch = await tx.importBatch.findUnique({
        where: { importBatchId },
        select: { importBatchId: true, fileName: true, approvalStatus: true, seriesId: true },
      });
      if (!batch) throw new Error("Import batch not found.");

      // 记录本批次涉及的系列、品牌与品牌-品类关联，删除后清理不再使用的导航数据
      const [touchedRows, touchedProducts] = await Promise.all([
        tx.modelPrice.findMany({
          where: { importBatchId },
          select: { seriesId: true, brandId: true, categoryId: true },
          distinct: ["seriesId", "brandId", "categoryId"],
        }),
        tx.product.findMany({
          where: { importBatchId },
          select: { brandId: true, categoryId: true },
          distinct: ["brandId", "categoryId"],
        }),
      ]);
      const seriesIds = new Set<string>();
      const brandIds = new Set<string>();
      const categoryBrandPairs = new Map<string, { brandId: string; categoryId: string }>();
      if (batch.seriesId) seriesIds.add(batch.seriesId);
      for (const row of touchedRows) {
        if (row.seriesId) seriesIds.add(row.seriesId);
        if (row.brandId) {
          brandIds.add(row.brandId);
          categoryBrandPairs.set(`${row.brandId}|${row.categoryId}`, {
            brandId: row.brandId,
            categoryId: row.categoryId,
          });
        }
      }
      for (const row of touchedProducts) {
        brandIds.add(row.brandId);
        categoryBrandPairs.set(`${row.brandId}|${row.categoryId}`, row);
      }

      // 已上线批次需要回滚线上数据
      if (batch.approvalStatus === "approved") {
        // 1. 删除批次内 Product 的 SupplierQuote（SupplierQuote.productId 为 RESTRICT，
        //    直接按 Product 归属定位，避免型号名不匹配时漏删）
        await tx.supplierQuote.deleteMany({
          where: { product: { importBatchId } },
        });
        // 2. 删除批次内 Product（CartItem/SalesOrderItem 引用为可选，SET NULL；订单快照保留）
        await tx.product.deleteMany({ where: { importBatchId } });
        // 3. 删除批次内 ModelPrice
        await tx.modelPrice.deleteMany({ where: { importBatchId } });
      }

      // 4. 删除批次本身（ImportBatchItem 由 onDelete: Cascade 自动清理）
      await tx.importBatch.delete({ where: { importBatchId } });

      // 5. 系列同步删除：本批次删除后已无任何型号价格的系列直接删除
      //    （仍被其他批次价格行引用的系列保留；重新上传同一系列时确认流程会自动重建）
      const orphanPairs = await deleteOrphanSeries(tx, seriesIds);
      for (const { brandId, categoryId } of orphanPairs) {
        categoryBrandPairs.set(`${brandId}|${categoryId}`, { brandId, categoryId });
      }

      // 6. 同品牌同品类既无系列也无型号时，移除失效的 CategoryBrand（含无系列特殊类目）。
      await removeEmptyCategoryBrands(tx, categoryBrandPairs.values());

      // 7. 仅删除完全不再被型号、产品、系列、品类或热点引用的空品牌。
      if (brandIds.size > 0) {
        const orphanBrands = await tx.brand.findMany({
          where: {
            brandId: { in: [...brandIds] },
            modelPrices: { none: {} },
            products: { none: {} },
            series: { none: {} },
            categories: { none: {} },
            hotspots: { none: {} },
          },
          select: { brandId: true },
        });
        if (orphanBrands.length > 0) {
          await tx.brand.deleteMany({
            where: { brandId: { in: orphanBrands.map((b) => b.brandId) } },
          });
        }
      }
    });
    return { success: true, message: "Import file and all its model prices deleted." };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, message: `Failed to delete import file: ${msg}` };
  } finally {
    // 删除已上线批次会使公开页数据消失，需刷新缓存
    await revalidatePublicQuotePages();
  }
}
