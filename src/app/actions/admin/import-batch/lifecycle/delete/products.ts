"use server";

import { prisma } from "@/lib/prisma";
import { removeEmptyCategoryBrands } from "../cleanup";

// ── 上传即替换：按「品牌 + 产品名 + 型号」同步，删除新文件里不存在的旧数据 ──
// 关键一：产品名（PLC/Module/HMI 等）在多个品牌间重名，绝不能按产品名全局删除，
//         只处理新文件真正覆盖的品牌。
// 关键二：已被销售订单引用的型号不能物理删除（否则订单关联被置空），
//         这类行保留记录、仅下架隐藏；其余旧行按保留清单精确删除。
export async function replaceBrandProducts(
  newImportBatchId: string,
): Promise<{
  success: boolean;
  removed: number;
  hidden: number;
  deletedBatches: number;
  message?: string;
}> {
  try {
    const result = await prisma.$transaction(
      async (tx) => {
        // On Sale 分类是独立专区数据（多品牌、无系列），与非 On Sale 数据互不干扰：
        //   · 常规产品表 → 只覆盖同品牌「非 On Sale」分类的旧产品，绝不动 On Sale 行
        //   · On Sale 专用文件 → 只覆盖同品牌的 On Sale 分类，绝不动常规产品
        const onSaleCategory = await tx.category.findFirst({
          where: { slug: "on-sale" },
          select: { categoryId: true },
        });
        const onSaleCategoryId = onSaleCategory?.categoryId ?? null;

        // 1. 新文件按品牌 → 产品名 → 型号 建立保留清单
        const newRows = await tx.modelPrice.findMany({
          where: { importBatchId: newImportBatchId },
          select: { brandId: true, productName: true, model: true, seriesId: true, categoryId: true },
        });
        const keepByBrand = new Map<string, Map<string, Set<string>>>();
        const currentSeriesIds = new Set<string>();
        // 新文件里含 On Sale 行的品牌（视为 On Sale 专用文件）
        const onSaleBrandIds = new Set<string>();
        for (const row of newRows) {
          if (row.seriesId) currentSeriesIds.add(row.seriesId);
          if (!row.brandId) continue;
          if (onSaleCategoryId && row.categoryId === onSaleCategoryId) {
            onSaleBrandIds.add(row.brandId);
          }
          let names = keepByBrand.get(row.brandId);
          if (!names) {
            names = new Map();
            keepByBrand.set(row.brandId, names);
          }
          let models = names.get(row.productName);
          if (!models) {
            models = new Set();
            names.set(row.productName, models);
          }
          models.add(row.model);
        }
        const brandIds = [...keepByBrand.keys()];
        if (brandIds.length === 0) return { removed: 0, hidden: 0, deletedBatches: 0 };

        // 2. 覆盖同品牌的其它 admin 产品文件批次
        const oldBatches = await tx.importBatch.findMany({
          where: {
            batchType: "product_info",
            sourceType: "admin",
            importBatchId: { not: newImportBatchId },
            modelPrices: { some: { brandId: { in: brandIds } } },
          },
          select: { importBatchId: true },
        });
        const oldIds = oldBatches.map((b) => b.importBatchId);
        // 即使没有旧批次，也要继续做系列快照对账：型号换系列后旧系列可能已空，
        // 或历史故障已留下空系列，不能在这里提前 return。

        const categoryBrandPairs = new Map<string, { brandId: string; categoryId: string }>();
        let removedCount = 0;
        let hiddenCount = 0;

        // 3. 逐品牌对齐保留清单：
        //    未被订单引用 → 物理删除；已被订单引用 → 保留行并下架
        for (const brandId of brandIds) {
          const namesMap = keepByBrand.get(brandId);
          if (!namesMap) continue;
          const names = [...namesMap.keys()];
          // 分类覆盖范围：On Sale 专用文件 → 只动 On Sale 分类；常规产品表 → 只动非 On Sale 分类
          const categoryScope = onSaleCategoryId
            ? onSaleBrandIds.has(brandId)
              ? { categoryId: onSaleCategoryId }
              : { categoryId: { not: onSaleCategoryId } }
            : {};
          const baseWhere = {
            importBatchId: { in: oldIds },
            brandId,
            ...categoryScope,
            OR: [
              { productName: { notIn: names } },
              ...[...namesMap.entries()].map(([name, models]) => ({
                productName: name,
                model: { notIn: [...models] },
              })),
            ],
          };
          // 已被销售订单引用的旧行：不能删，保留记录并下架隐藏
          const orderedWhere = { ...baseWhere, orderItems: { some: {} } };
          // 未被订单引用的旧行：可安全物理删除
          const deletableWhere = { ...baseWhere, orderItems: { none: {} } };

          // 记录将被删除的系列 / 品类，用于删除后的孤儿清理
          const touched = await tx.modelPrice.findMany({
            where: deletableWhere,
            select: { seriesId: true, brandId: true, categoryId: true },
            distinct: ["seriesId", "brandId", "categoryId"],
          });
          for (const row of touched) {
            categoryBrandPairs.set(`${brandId}|${row.categoryId}`, {
              brandId,
              categoryId: row.categoryId,
            });
          }

          // 已下单型号：保留 ModelPrice 行，仅下架（订单快照与关联均不受影响）
          const hidden = await tx.modelPrice.updateMany({
            where: orderedWhere,
            data: { status: "off_sale" },
          });
          hiddenCount += hidden.count;

          // SupplierQuote.productId 为 RESTRICT，需先删报价再删产品
          await tx.supplierQuote.deleteMany({ where: { product: deletableWhere } });
          await tx.product.deleteMany({ where: deletableWhere });
          const del = await tx.modelPrice.deleteMany({ where: deletableWhere });
          removedCount += del.count;
        }

        // 4. 旧批次已无任何型号/产品时删除批次记录（ImportBatchItem 级联清理）
        let deletedBatches = 0;
        for (const id of oldIds) {
          const [mp, pr] = await Promise.all([
            tx.modelPrice.count({ where: { importBatchId: id } }),
            tx.product.count({ where: { importBatchId: id } }),
          ]);
          if (mp === 0 && pr === 0) {
            await tx.importBatch.delete({ where: { importBatchId: id } });
            deletedBatches++;
          }
        }

        // 5. 系列快照对账：新型号已全部挂接后再处理旧系列。
        //    - 新表仍使用的系列：保留；
        //    - 已无任何型号的旧系列：删除；
        //    - 仅剩下架型号（通常因历史订单而保留）的旧系列：停用，不丢历史关联；
        //    - 被待确认批次引用的空系列：保护，避免破坏后续上线。
        //    On Sale 文件不建系列，对账时跳过这些品牌，避免误删其常规系列。
        const seriesBrandIds = brandIds.filter((id) => !onSaleBrandIds.has(id));
        const brandSeries = seriesBrandIds.length > 0
          ? await tx.series.findMany({
              where: { brandId: { in: seriesBrandIds } },
              select: { seriesId: true, brandId: true, categoryId: true, isActive: true },
            })
          : [];
        for (const series of brandSeries) {
          categoryBrandPairs.set(`${series.brandId}|${series.categoryId}`, {
            brandId: series.brandId,
            categoryId: series.categoryId,
          });
        }
        const obsoleteIds = brandSeries
          .map((s) => s.seriesId)
          .filter((id) => !currentSeriesIds.has(id));
        const protectedSeriesIds = new Set<string>();
        if (obsoleteIds.length > 0) {
          const pendingRefs = await tx.importBatch.findMany({
            where: {
              approvalStatus: "pending",
              OR: [
                { seriesId: { in: obsoleteIds } },
                { items: { some: { seriesId: { in: obsoleteIds } } } },
              ],
            },
            select: { seriesId: true, items: { select: { seriesId: true } } },
          });
          for (const pending of pendingRefs) {
            if (pending.seriesId) protectedSeriesIds.add(pending.seriesId);
            for (const item of pending.items) {
              if (item.seriesId) protectedSeriesIds.add(item.seriesId);
            }
          }
        }
        const reconcilableIds = obsoleteIds.filter((id) => !protectedSeriesIds.has(id));
        if (reconcilableIds.length > 0) {
          const [totalCounts, liveCounts] = await Promise.all([
            tx.modelPrice.groupBy({
              by: ["seriesId"],
              where: { seriesId: { in: reconcilableIds } },
              _count: { _all: true },
            }),
            tx.modelPrice.groupBy({
              by: ["seriesId"],
              where: { seriesId: { in: reconcilableIds }, status: "on_sale", isActive: true },
              _count: { _all: true },
            }),
          ]);
          const liveBySeries = new Map(liveCounts.map((r) => [r.seriesId, r._count._all]));
          const emptyIds = reconcilableIds.filter(
            (id) => !totalCounts.some((r) => r.seriesId === id),
          );
          const hiddenOnlyIds = totalCounts
            .map((r) => r.seriesId)
            .filter((id): id is string => !!id && (liveBySeries.get(id) ?? 0) === 0);
          if (emptyIds.length > 0) {
            await tx.series.deleteMany({ where: { seriesId: { in: emptyIds } } });
          }
          if (hiddenOnlyIds.length > 0) {
            await tx.series.updateMany({
              where: { seriesId: { in: hiddenOnlyIds } },
              data: { isActive: false },
            });
          }
        }

        // 6. 同品牌同品类既无系列也无型号时，移除失效的 CategoryBrand
        await removeEmptyCategoryBrands(tx, categoryBrandPairs.values());

        return { removed: removedCount, hidden: hiddenCount, deletedBatches };
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
    return { success: true, ...result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, removed: 0, hidden: 0, deletedBatches: 0, message: msg };
  }
}
