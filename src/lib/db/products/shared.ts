// Shared helper for product group queries — builds grouped results from
// Series/ModelPrice (the only live data source) plus Product display info.

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/../prisma/generated/client";
import type { SeriesGroup } from "../types";
import { slugify, toNumber } from "../types";
import { isPriceCompareEnabled } from "@/lib/price-compare";

// ---------- 查询形状常量（单组合版与多品牌批量版共用，保证行为一致） ----------

const seriesSelect = {
  seriesName: true,
  slug: true,
  description: true,
  categoryId: true,
  brandId: true,
  modelPrices: {
    where: {
      isActive: true,
      status: "on_sale",
    },
    orderBy: [
      { isWinnerPrice: "desc" as const },
      { isWinnerLeadTime: "desc" as const },
      { sortOrder: "asc" as const },
    ],
  },
} satisfies Prisma.SeriesSelect;

// 特殊类目（seriesId=null）的 ModelPrice 查询条件内联到调用处，避免 Prisma 类型推断对抽取常量的不兼容

const productInfoSelect = {
  model: true,
  productName: true,
  description: true,
  brandId: true,
  listPrice: true,
} satisfies Prisma.ProductSelect;

type SeriesRow = Prisma.SeriesGetPayload<{ select: typeof seriesSelect }>;
type ProductInfoRow = Prisma.ProductGetPayload<{ select: typeof productInfoSelect }>;

// ---------- 展示行收敛 / 弹窗字段（系列页与扁平类目页共用） ----------

/** 报价行最小形状：只看比价与弹窗需要的字段 */
interface ComparisonRowShape {
  quoteKey: string | null;
  condition: string | null;
  leadTime: string | null;
  sellPrice: { toNumber: () => number } | string | number;
  isWinnerPrice: boolean;
  isWinnerLeadTime: boolean;
  popupText: string | null;
  popupImage: string | null;
  popupVideo: string | null;
  /** 弹窗图片 URL 的缓存版本来源（型号行更新时间） */
  updatedAt?: Date | string | null;
}

/** 产品表属性行（quoteKey 前缀 base|）与价格表报价行的区分 */
export function isBaseQuoteRow(row: { quoteKey: string | null }): boolean {
  return (row.quoteKey || "").startsWith("base|");
}

/**
 * 同一型号按「货况 + 货期」分行比价：每个组合只保留最低价的那一行
 * （多个价格表 / 多个供应商的同组合报价合并为一行）。
 */
export function pickComparisonRows<T extends ComparisonRowShape>(rows: T[]): T[] {
  const byCombo = new Map<string, T>();
  for (const row of rows) {
    const key = `${(row.condition ?? "").trim().toLowerCase()}|${(row.leadTime ?? "").trim().toLowerCase()}`;
    const prev = byCombo.get(key);
    if (!prev || toNumber(row.sellPrice) < toNumber(prev.sellPrice)) byCombo.set(key, row);
  }
  return [...byCombo.values()];
}

/**
 * 剔除价格为 0 的价格表行：0 价视作「未报价」，不能参与比价，
 * 否则会被误判为同货况 / 同交期下的最低价，把真实报价挤掉。
 * 全为 0 价时返回空数组，调用方回退到产品表 base 行价格（询价）。
 */
export function filterPricedRows<T extends ComparisonRowShape>(rows: T[]): T[] {
  return rows.filter((row) => toNumber(row.sellPrice) > 0);
}

/**
 * 弹窗图片 URL 追加版本参数（换图自动失效缓存）。
 * 弹窗图片以「同路径覆盖」方式更新时 URL 不变，浏览器/图片优化器会一直命中旧结果；
 * 用该型号行的 updatedAt 作版本号：重新导入产品表后时间戳变化 → URL 变化 → 缓存自然失效。
 */
function withImageVersion(url: string, updatedAt?: Date | string | null): string {
  if (!updatedAt) return url;
  const ts = new Date(updatedAt).getTime();
  if (!Number.isFinite(ts)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}v=${ts}`;
}

/** 弹窗三列：价格表行非空字段优先（覆盖产品表同型号），逐字段独立回退产品表 base 行 */
export function resolvePopupFields(rows: ComparisonRowShape[]): {
  popupText: string | null;
  popupImage: string | null;
  popupVideo: string | null;
} {
  const baseRow = rows.find(isBaseQuoteRow) ?? null;
  const priceRows = rows.filter((row) => !isBaseQuoteRow(row));
  // 逐字段取「第一个有值的行」，并保留该行自身用于携带图片版本号
  const pickRow = (field: "popupText" | "popupImage" | "popupVideo") =>
    priceRows.find((row) => Boolean(row[field])) ?? (baseRow?.[field] ? baseRow : null);
  const textRow = pickRow("popupText");
  const imageRow = pickRow("popupImage");
  const videoRow = pickRow("popupVideo");
  return {
    popupText: textRow?.popupText ?? null,
    popupImage: imageRow?.popupImage
      ? withImageVersion(imageRow.popupImage, imageRow.updatedAt)
      : null,
    popupVideo: videoRow?.popupVideo ?? null,
  };
}

/**
 * 弹窗图片/视频访问控制：非会员（含未登录、待审核）只保留弹窗文字。
 * 在页面层对查询结果做浅拷贝后置空，避免污染 unstable_cache 缓存对象。
 */
export function applyPopupMediaAccess(
  groups: SeriesGroup[],
  allowMedia: boolean
): SeriesGroup[] {
  if (allowMedia) return groups;
  return groups.map((group) => ({
    ...group,
    products: group.products.map((product) => ({
      ...product,
      // 标记原本有媒体内容，前台展示"仅会员可见"提示（否则弹窗直接消失）
      popupMediaLocked: Boolean(product.popupImage || product.popupVideo),
      popupImage: null,
      popupVideo: null,
    })),
  }));
}

/**
 * 分组内排序：有价格的行排前，无价格（前台显示 RFQ）的行排后；
 * 两段内部保持传入顺序（原展示逻辑不变，稳定分区，不打乱 sortOrder / 型号序）。
 */
export function sortPricedFirst<T extends { price: number }>(products: T[]): T[] {
  const priced: T[] = [];
  const rfq: T[] = [];
  for (const p of products) {
    if (p.price > 0) priced.push(p);
    else rfq.push(p);
  }
  return rfq.length > 0 ? [...priced, ...rfq] : products;
}

/**
 * 纯内存分组：将一个 (categoryId, brandId) 组合的查询结果合并为系列分组。
 * 无 DB 访问，供单组合版与多品牌批量版共用。
 *
 * 说明：旧 Product/SupplierQuote 数据源已退出展示链路（产品表上线后每个型号都由
 * ModelPrice 承载，Product 独有型号不得上线），此处只消费 Series + ModelPrice。
 */
function buildSeriesGroups(
  seriesRows: SeriesRow[],
  productInfoRows: ProductInfoRow[],
  compareEnabled: boolean
): SeriesGroup[] {
  // 系列名（小写）→ 分组下标；Series 表顺序决定分组顺序
  const indexByKey = new Map<string, number>();
  const groups: SeriesGroup[] = [];

  const ensureGroup = (key: string, displayName: string, slug?: string): number => {
    const existing = indexByKey.get(key);
    if (existing !== undefined) {
      // Series 表提供了权威 slug 时，覆盖由系列名派生的 slug
      // 避免 slugify("LOGO!")="logo" 与 Series.slug="logo!" 不一致
      if (slug && groups[existing].seriesSlug !== slug) {
        groups[existing].seriesSlug = slug;
      }
      return existing;
    }
    const index = groups.length;
    indexByKey.set(key, index);
    groups.push({
      seriesName: displayName,
      // (Others) 是特殊分组，不走 slugify（slugify 会剥掉括号导致系列详情页识别失败）
      seriesSlug: slug || (displayName === "(Others)" ? "(Others)" : slugify(displayName)),
      seriesDesc: null,
      products: [],
    });
    return index;
  };

  // Product 展示信息映射（不限上架状态）：供 ModelPrice 行通过 model 关联
  // 回填真实 Name/Description（价格模板无 Name 列时 productName 回退为型号）
  const productInfoMap = new Map(
    productInfoRows
      .filter((p) => p.productName && p.productName !== p.model)
      .map((p) => [p.model, p])
  );

  for (const row of seriesRows) {
    const name = row.seriesName.trim();
    // 空名称：注入的虚拟 seriesRow（特殊类目 seriesId=null 的 ModelPrice）
    // 没有系列归属，统一合并到 "(Others)" 分组展示
    const groupName = name || "(Others)";
    const slug = row.slug || "";

    // 空系列也建立分组（型号表中以"暂无型号"提示行展示）
    const index = ensureGroup(groupName.toLowerCase(), groupName, slug);
    if (!groups[index].seriesDesc) {
      groups[index].seriesDesc = row.description || null;
    }

    // 同一分组可能由多条 seriesRow 汇总（如多个系列同名 / 特殊类目 "(Others)"），
    // 收集已展示的 model，避免同一型号在本组内重复输出
    const existingModels = new Set(groups[index].products.map((p) => p.model));

    // 同一 model 可能有多条 mp（产品表 base 行 + 价格表报价行）：
    //   比价开启且有价格表行 → 按「货况 + 货期」分行展示（同组合取最低价，多价格表比价）
    //   否则 → 显示产品表 base 行（Unit Price，0 价保留为询价）
    //   都没有 → 跳过该 model
    const mpByModel = new Map<string, typeof row.modelPrices>();
    for (const mp of row.modelPrices) {
      if (!mpByModel.has(mp.model)) mpByModel.set(mp.model, []);
      mpByModel.get(mp.model)!.push(mp);
    }

    for (const [model, mps] of mpByModel) {
      // 同一分组内该 model 已输出过（来自前一条 seriesRow），跳过避免重复
      if (existingModels.has(model)) continue;

      // 弹窗三列：价格表非空覆盖产品表同型号（逐字段回退）
      const popup = resolvePopupFields(mps);

      let displayMps: typeof mps;
      if (!compareEnabled) {
        // Run Compare 停止状态：只取产品表 base 行（quoteKey 前缀 base|）的 Unit Price；
        // 价格表行一律不参与展示。价格为 0 也保留，前台展示为询价。
        displayMps = mps.filter(isBaseQuoteRow);
      } else {
        // 价格表上线后覆盖产品表的价格 / 货况 / 货期：剔除 0 价行后按货况+交期分行比价；
        // 价格表全为 0 价时视为无有效报价，回退产品表 base 行 Unit Price
        const priceRows = filterPricedRows(mps.filter((mp) => !isBaseQuoteRow(mp)));
        displayMps = priceRows.length > 0 ? pickComparisonRows(priceRows) : mps.filter(isBaseQuoteRow);
      }
      // 兜底：既无价格表行也无 base 行时，取该型号任意一条行——
      // 无价格型号同样必须展示（ListPrice 显示 RFQ），不能整条丢弃
      if (displayMps.length === 0) {
        displayMps = mps.slice(0, 1);
      }
      if (displayMps.length === 0) continue;

      for (const mp of displayMps) {
        const info = productInfoMap.get(mp.model);
        groups[index].products.push({
          id: mp.modelPriceId,
          name: info?.productName || mp.productName,
          model: mp.model,
          description: info?.description || mp.description,
          unit: mp.unit,
          // 每行展示该行自身成交价（同型号不同货况/货期各自比价）
          price: toNumber(mp.sellPrice),
          // 新模型暂无 SupplierQuote，quoteId 留空 → 前端加购按钮自动禁用
          quoteId: "",
          moq: mp.moq,
          condition: mp.condition ?? null,
          leadTime: mp.leadTime,
          categoryId: row.categoryId,
          brandId: row.brandId,
          seriesName: groupName,
          seriesDesc: row.description || null,
          priceTag:
            mp.isWinnerPrice && mp.isWinnerLeadTime
              ? "both"
              : mp.isWinnerPrice
                ? "lowest"
                : mp.isWinnerLeadTime
                  ? "fastest"
                  : undefined,
          popupText: popup.popupText,
          popupImage: popup.popupImage,
          popupVideo: popup.popupVideo,
        });
      }
    }
  }

  // 组内排序：有价格在前、RFQ 在后（段内保持原有系列 / 型号顺序）
  for (const g of groups) {
    g.products = sortPricedFirst(g.products);
  }

  return groups;
}

/**
 * 获取指定类目+品牌下的所有商品并按系列分组（内部共享实现）
 * 数据源：Series + ModelPrice（isActive 且 on_sale），Product 仅用于回填展示信息。
 * 系列结构完整展示：Series 表中的系列（含暂无型号的空系列）依次输出。
 */
export async function getSeriesGroupsForCategoryBrand(
  categoryId: string,
  brandId: string
): Promise<SeriesGroup[]> {
  // 三条查询互相独立，并行发出
  const [seriesRows, productInfoRows, specialMpRows] = await Promise.all([
    prisma.series.findMany({
      where: { categoryId, brandId, isActive: true },
      select: seriesSelect,
      orderBy: { sortOrder: "asc" },
    }),
    prisma.product.findMany({
      where: { categoryId, brandId },
      select: productInfoSelect,
    }),
    // 特殊类目：seriesId=null 的 ModelPrice（不建 Series，价格行直接挂 categoryId+brandId）
    // 不在此处过滤优胜行：产品表 base 行（无 winner）需回退展示 Unit Price，统一由 buildSeriesGroups 收敛
    prisma.modelPrice.findMany({
      where: {
        isActive: true,
        status: "on_sale" as const,
        seriesId: null,
        categoryId,
        brandId,
      },
      orderBy: [
        { isWinnerPrice: "desc" as const },
        { sortOrder: "asc" as const },
      ],
    }),
  ]);

  // 注入虚拟 seriesRow：把特殊类目 ModelPrice 塞进 seriesRows，让 buildSeriesGroups 复用统一逻辑
  let effectiveSeriesRows = seriesRows;
  if (specialMpRows.length > 0) {
    effectiveSeriesRows = [
      ...seriesRows,
      {
        seriesName: "", // 空名称 → 归入 "(Others)" 分组
        slug: "",
        description: null,
        categoryId,
        brandId,
        modelPrices: specialMpRows,
      } as unknown as SeriesRow,
    ];
  }

  const compareEnabled = await isPriceCompareEnabled();
  return buildSeriesGroups(effectiveSeriesRows, productInfoRows, compareEnabled);
}

/**
 * 多品牌批量版：一个 categoryId 下多个品牌一次性取数（3 条带 IN 的查询），
 * 内存分桶后逐品牌分组。跨境外套 Neon 下把 N×3 条查询压缩为 3 条。
 * 返回 brandId → 该品牌的系列分组（分组为空即该品牌无可展示内容）。
 */
export async function getSeriesGroupsForCategoryBrands(
  categoryId: string,
  brandIds: string[]
): Promise<Map<string, SeriesGroup[]>> {
  const result = new Map<string, SeriesGroup[]>();
  if (brandIds.length === 0) return result;

  const compareEnabled = await isPriceCompareEnabled();

  const [seriesRows, productInfoRows, specialMpRows] = await Promise.all([
    prisma.series.findMany({
      where: { categoryId, brandId: { in: brandIds }, isActive: true },
      select: seriesSelect,
      orderBy: { sortOrder: "asc" },
    }),
    prisma.product.findMany({
      where: { categoryId, brandId: { in: brandIds } },
      select: productInfoSelect,
    }),
    prisma.modelPrice.findMany({
      where: {
        isActive: true,
        status: "on_sale" as const,
        seriesId: null,
        categoryId,
        brandId: { in: brandIds },
      },
      orderBy: [
        { brandId: "asc" as const },
        { isWinnerPrice: "desc" as const },
        { sortOrder: "asc" as const },
      ],
    }),
  ]);

  // 特殊类目 ModelPrice 按 brandId 分桶，注入虚拟 seriesRow
  const buckets = new Map<
    string,
    {
      seriesRows: SeriesRow[];
      infoRows: ProductInfoRow[];
      specialMps: typeof specialMpRows;
    }
  >();
  for (const brandId of brandIds) {
    buckets.set(brandId, { seriesRows: [], infoRows: [], specialMps: [] });
  }
  for (const s of seriesRows) buckets.get(s.brandId)?.seriesRows.push(s);
  for (const info of productInfoRows) buckets.get(info.brandId)?.infoRows.push(info);
  for (const mp of specialMpRows) if (mp.brandId) buckets.get(mp.brandId)?.specialMps.push(mp);

  for (const [brandId, bucket] of buckets) {
    // 注入虚拟 seriesRow：空名称，modelPrices 填特殊类目行
    let effectiveSeriesRows = bucket.seriesRows;
    if (bucket.specialMps.length > 0) {
      effectiveSeriesRows = [
        ...bucket.seriesRows,
        {
          seriesName: "",
          slug: "",
          description: null,
          categoryId,
          brandId,
          modelPrices: bucket.specialMps,
        } as unknown as SeriesRow,
      ];
    }
    result.set(brandId, buildSeriesGroups(effectiveSeriesRows, bucket.infoRows, compareEnabled));
  }
  return result;
}
