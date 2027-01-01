// Product search — keyword search by model / product name / series, returns grouped SeriesGroup[].
// 数据源为型号业务表（ModelPrice）：型号不再生成 Product（详情页）记录，
// 因此搜索也以 ModelPrice 为准，保证新导入型号可被检索到。

import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/prisma";
import type { Product, SeriesGroup } from "../types";
import { toNumber } from "../types";
import { pickComparisonRows, resolvePopupFields, isBaseQuoteRow, filterPricedRows, sortPricedFirst } from "./shared";
import { isPriceCompareEnabled } from "@/lib/price-compare";

/** 单次搜索最多取回的型号行数（防止关键字过宽打爆内存） */
const MAX_ROWS = 600;

/**
 * 按型号(model) / 产品名 / 系列名搜索产品，返回按系列分组的 SeriesGroup[]
 * 用于全局搜索条 → /search?q=xxx 页面渲染价格表
 * Data Cache：tags catalog + 1h 兜底（与目录/品牌/类目页同一失效链路）
 */
export async function searchProductsByModelOrSeries(
  query: string
): Promise<SeriesGroup[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const cached = unstable_cache(
    async (q: string): Promise<SeriesGroup[]> => searchUncached(q),
    ["product-search", trimmed],
    { tags: ["catalog"], revalidate: 3600 }
  );
  return cached(trimmed);
}

async function searchUncached(trimmed: string): Promise<SeriesGroup[]> {
  const [rows, compareEnabled] = await Promise.all([
    prisma.modelPrice.findMany({
      where: {
        isActive: true,
        status: "on_sale",
        OR: [
          { model: { contains: trimmed, mode: "insensitive" } },
          { productName: { contains: trimmed, mode: "insensitive" } },
          { series: { seriesName: { contains: trimmed, mode: "insensitive" } } },
        ],
      },
      select: {
        modelPriceId: true,
        model: true,
        productName: true,
        description: true,
        unit: true,
        sellPrice: true,
        moq: true,
        condition: true,
        leadTime: true,
        quoteKey: true,
        isWinnerPrice: true,
        isWinnerLeadTime: true,
        popupText: true,
        popupImage: true,
        popupVideo: true,
        updatedAt: true,
        categoryId: true,
        brandId: true,
        supplierId: true,
        series: { select: { seriesName: true, slug: true } },
      },
      orderBy: [{ isWinnerPrice: "desc" }, { sortOrder: "asc" }],
      take: MAX_ROWS,
    }),
    isPriceCompareEnabled(),
  ]);

  if (rows.length === 0) return [];

  // 按系列分桶 → 同型号按「货况 + 货期」分行（与报价表展示规则一致）
  const groupMap = new Map<string, { seriesName: string; seriesSlug: string; byModel: Map<string, typeof rows> }>();
  for (const row of rows) {
    const slug = row.series?.slug ?? "";
    const key = slug || "(Others)";
    let group = groupMap.get(key);
    if (!group) {
      group = { seriesName: row.series?.seriesName ?? "Other Models", seriesSlug: slug, byModel: new Map() };
      groupMap.set(key, group);
    }
    const list = group.byModel.get(row.model);
    if (list) list.push(row);
    else group.byModel.set(row.model, [row]);
  }

  const seriesGroups: SeriesGroup[] = [];
  for (const group of groupMap.values()) {
    const products: Product[] = [];
    for (const modelRows of group.byModel.values()) {
      const popup = resolvePopupFields(modelRows);
      // 价格表 0 价行不参与比价，全部为 0 时回退产品表 base 行
      const priceRows = filterPricedRows(modelRows.filter((row) => !isBaseQuoteRow(row)));
      const displayRowsInit =
        compareEnabled && priceRows.length > 0
          ? pickComparisonRows(priceRows)
          : modelRows.filter(isBaseQuoteRow);
      // 无价格型号同样展示（ListPrice 显示 RFQ），不整条丢弃
      const displayRows = displayRowsInit.length > 0 ? displayRowsInit : modelRows.slice(0, 1);
      for (const row of displayRows) {
        products.push({
          id: row.modelPriceId,
          quoteId: "",
          name: row.productName,
          model: row.model,
          description: row.description ?? null,
          unit: row.unit,
          price: toNumber(row.sellPrice),
          moq: row.moq,
          condition: row.condition ?? null,
          leadTime: row.leadTime,
          categoryId: row.categoryId,
          brandId: row.brandId ?? row.supplierId ?? "",
          seriesName: group.seriesName,
          seriesDesc: null,
          priceTag:
            row.isWinnerPrice && row.isWinnerLeadTime
              ? "both"
              : row.isWinnerPrice
                ? "lowest"
                : row.isWinnerLeadTime
                  ? "fastest"
                  : undefined,
          popupText: popup.popupText,
          popupImage: popup.popupImage,
          popupVideo: popup.popupVideo,
        });
      }
    }
    if (products.length === 0) continue;
    seriesGroups.push({
      seriesName: group.seriesName,
      seriesSlug: group.seriesSlug,
      seriesDesc: null,
      // 有价格在前、RFQ 在后（段内保持原有顺序）
      products: sortPricedFirst(products),
    });
  }

  return seriesGroups;
}
