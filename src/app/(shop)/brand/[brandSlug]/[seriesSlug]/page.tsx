import { notFound } from "next/navigation";
import { unstable_cache } from "next/cache";
import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { getBrandBySlug } from "@/lib/db-service";
import { prisma } from "@/lib/prisma";
import { isPriceCompareEnabled } from "@/lib/price-compare";
import { isPurchasableLeadtime } from "@/lib/cart-display";
import {
  pickComparisonRows,
  resolvePopupFields,
  isBaseQuoteRow,
  filterPricedRows,
  applyPopupMediaAccess,
  sortPricedFirst,
} from "@/lib/db/products/shared";
import { isMember } from "@/lib/auth";
import { ProductPriceTable } from "@/components/ProductPriceTable";
import type { SeriesGroup, Product } from "@/lib/db-service";

const siteUrl = "https://mrobom.com";

// 注意：本页不能启用 ISR（revalidate/generateStaticParams）。
// shop layout 的 Header 通过 getCurrentUser() 读取 cookies()，
// 运行时按需静态生成会抛 DYNAMIC_SERVER_USAGE（500）。
// 其他 ISR 页面因 generateStaticParams 返回真实路径在构建期降级为动态；
// 本页路径无法枚举（series slug 动态），必须保持纯动态渲染。

interface PageProps {
  params: Promise<{ brandSlug: string; seriesSlug: string }>;
  /** focus=型号（MPN）：从旧详情页 301 / 搜索结果落地时定位到该行，找不到则正常展示 */
  searchParams: Promise<{ focus?: string | string[] }>;
}

/** focus 参数归一化（数组取首个） */
function toFocus(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw ?? "").trim();
}

/** 货况文本 → schema.org itemCondition（识别不了就不输出该字段） */
function toItemCondition(condition: string | null): string | undefined {
  const c = (condition ?? "").trim().toLowerCase();
  if (!c) return undefined;
  if (c.includes("refurb")) return "https://schema.org/RefurbishedCondition";
  if (c.includes("used") || c.includes("open box")) return "https://schema.org/UsedCondition";
  if (c.includes("new")) return "https://schema.org/NewCondition";
  return undefined;
}

/**
 * 系列页结构化数据：ProductGroup + 本系列全部型号 Offer。
 * 型号不再是独立页面，型号搜索流量统一由本页承接。
 *   - 一个型号（MPN）= 一个 Product；不同货况/交期 → 多条 Offer（各自带价格、货况、交期）
 *   - 货况与交期完全相同的供货条目只保留最低价一条 Offer
 *   - URL 不带 focus 参数（focus 仅为前端定位提示，canonical 也不含它）
 */
function buildSeriesJsonLd(params: {
  brandName: string;
  brandSlug: string;
  seriesName: string;
  seriesSlug: string;
  description: string | null;
  products: Product[];
}) {
  const pageUrl = `${siteUrl}/brand/${encodeURIComponent(params.brandSlug)}/${encodeURIComponent(params.seriesSlug)}`;

  // 型号 → 供货条目；0 价型号是 RFQ 询价，不输出 price=0 的 Offer
  const byModel = new Map<string, Product[]>();
  for (const p of params.products) {
    if (p.price <= 0) continue;
    const list = byModel.get(p.model);
    if (list) list.push(p);
    else byModel.set(p.model, [p]);
  }

  const variants = [...byModel.entries()].map(([model, rows]) => {
    // 同一「货况 + 交期」只保留最低价一条，避免重复 Offer
    const bestByCombo = new Map<string, Product>();
    for (const row of rows) {
      const key = `${(row.condition ?? "").trim().toLowerCase()}|${(row.leadTime ?? "").trim().toLowerCase()}`;
      const prev = bestByCombo.get(key);
      if (!prev || row.price < prev.price) bestByCombo.set(key, row);
    }
    const offers = [...bestByCombo.values()].map((row) => {
      const itemCondition = toItemCondition(row.condition ?? null);
      return {
        "@type": "Offer" as const,
        priceCurrency: "USD",
        price: row.price.toFixed(2),
        availability: isPurchasableLeadtime(row.leadTime)
          ? "https://schema.org/InStock"
          : "https://schema.org/OutOfStock",
        ...(itemCondition ? { itemCondition } : {}),
        url: `${pageUrl}?focus=${encodeURIComponent(model)}`,
        // 货况 / 交期为自由文本：用 additionalProperty 原样带出，供搜索摘要展示
        additionalProperty: [
          ...(row.condition
            ? [{ "@type": "PropertyValue" as const, name: "Condition", value: row.condition }]
            : []),
          ...(row.leadTime
            ? [{ "@type": "PropertyValue" as const, name: "LeadTime", value: row.leadTime }]
            : []),
        ],
      };
    });

    const head = rows[0];
    return {
      "@type": "Product" as const,
      sku: model,
      mpn: model,
      name: head.name,
      description: head.description || undefined,
      brand: { "@type": "Brand", name: params.brandName },
      offers: offers.length === 1 ? offers[0] : offers,
    };
  });

  return {
    "@context": "https://schema.org",
    "@type": "ProductGroup",
    name: `${params.brandName} ${params.seriesName}`,
    description: params.description || undefined,
    productGroupID: params.seriesSlug,
    brand: { "@type": "Brand", name: params.brandName },
    url: pageUrl,
    ...(variants.length > 0 ? { hasVariant: variants } : {}),
  };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { brandSlug, seriesSlug } = await params;
  const brand = await getBrandBySlug(brandSlug);
  if (!brand) return {};
  const seriesName = decodeURIComponent(seriesSlug);
  return {
    title: `${brand.name} ${seriesName} Price List`,
    description: `Browse ${brand.name} ${seriesName} series models with pricing and specifications.`,
    alternates: { canonical: `/brand/${brandSlug}/${seriesSlug}` },
  };
}

async function buildSeriesPageData(
  brandId: string,
  seriesName: string,
): Promise<{
  displaySeriesName: string;
  displaySeriesDesc: string | null;
  products: Product[];
} | null> {
  // 先查 Series 表拿到权威系列名（精确匹配 slug）
  // 解决 slugify("LOGO!")="logo" 与 Series.slug="logo!" 不一致问题
  // 品牌页 ensureGroup 已改为优先用 Series.slug，所以 URL 里的 seriesSlug 应与 Series.slug 一致
  const seriesRecord = await prisma.series.findFirst({
    where: {
      brandId,
      OR: [{ slug: seriesName }, { seriesName: seriesName }],
    },
    select: { seriesId: true, seriesName: true, description: true },
  });

  // 用 Series 表的权威系列名查 Product（精确匹配）
  // SQLite 无 mode:"insensitive"，依赖 Series 表提供正确的 canonical name
  const querySeriesName = seriesRecord?.seriesName || seriesName;

  // 查询该品牌下指定系列的所有产品（旧模型 Product 表）
  // SQLite 的 = 大小写敏感，若 Series 表有记录则 querySeriesName 是 canonical name 可精确匹配
  // 若无 Series 记录，则取品牌下所有在售产品在 JS 中做大小写不敏感过滤
  let products;
  if (seriesRecord) {
    products = await prisma.product.findMany({
      where: {
        brandId,
        series: querySeriesName,
        status: "on_sale",
      },
      include: {
        supplierQuotes: {
          where: { isValid: true },
          take: 1,
          orderBy: { sellPrice: "asc" },
        },
      },
      orderBy: { sortOrder: "asc" },
    });
  } else {
    // 无 Series 记录 → 拉取品牌下全部在售产品，在 JS 中大小写不敏感过滤
    const allBrandProducts = await prisma.product.findMany({
      where: {
        brandId,
        status: "on_sale",
      },
      include: {
        supplierQuotes: {
          where: { isValid: true },
          take: 1,
          orderBy: { sellPrice: "asc" },
        },
      },
      orderBy: { sortOrder: "asc" },
    });
    products = allBrandProducts.filter(
      (p) => (p.series || "").toLowerCase() === querySeriesName.toLowerCase()
    );
  }

  const displaySeriesName = seriesRecord?.seriesName || seriesName;
  const displaySeriesDesc = seriesRecord?.description || null;

  // 特殊类目：(Others) 分组对应 seriesId=null 的 ModelPrice
  // 查 Series 表失败后，尝试按 brandId + seriesId=null + (类目匹配) 查 ModelPrice
  // seriesSlug 可能是 "(Others)"（品牌页 Link 正确）或 "others"（旧 slugify 产物），都兼容
  const normalizedSlug = seriesName.replace(/[\s]/g, "").toLowerCase();
  const isSpecialCategoryGroup =
    !seriesRecord &&
    (seriesName === "(Others)" || seriesName === "Others" || normalizedSlug === "(others)" || normalizedSlug === "others");

  if (!seriesRecord && products.length === 0 && !isSpecialCategoryGroup) {
    // 品牌下既无旧产品也无 Series 记录 → 该系列不存在（由页面层转 404）
    return null;
  }

  // 线上展示以 ModelPrice 为准：
  //   Run Compare 开启 → 有优胜行（价格表比价）优先，未命中/无报价回退产品表 base 行 Unit Price
  //   Run Compare 关闭 → 只取产品表 base 行 Unit Price，价格表行不参与展示
  // 旧 Product 行仅用于新体系未覆盖（无价格）的型号，避免同型号重复且价格显示 0.00
  const compareEnabled = await isPriceCompareEnabled();
  let modelPrices: Awaited<ReturnType<typeof prisma.modelPrice.findMany>>;
  if (seriesRecord) {
    modelPrices = await prisma.modelPrice.findMany({
      where: {
        seriesId: seriesRecord.seriesId,
        isActive: true,
        status: "on_sale",
      },
      orderBy: [{ isWinnerPrice: "desc" }, { sortOrder: "asc" }],
    });
  } else if (isSpecialCategoryGroup) {
    // 特殊类目：seriesId=null 的 ModelPrice，按 brandId 过滤
    // 同时过滤 brandId + categoryId（防止多个特殊类目混在一起）
    const catBrandLinks = await prisma.categoryBrand.findMany({
      where: { brandId, category: { slug: { not: "discontinued" } } },
      select: { categoryId: true },
    });
    const categoryIds = catBrandLinks.map((cb) => cb.categoryId);
    modelPrices = await prisma.modelPrice.findMany({
      where: {
        brandId,
        seriesId: null,
        isActive: true,
        status: "on_sale",
        categoryId: { in: categoryIds },
      },
      orderBy: [{ isWinnerPrice: "desc" }, { sortOrder: "asc" }],
    });
  } else {
    modelPrices = [];
  }

  // 同一型号多行时的展示规则（与系列/类目/品牌页共用同一套 helper）：
  //   比价开 → 有价格表行则按「货况 + 货期」分行比价（同组合取最低价）
  //   比价关 → 只显示产品表 base 行的 Unit Price（0 价不展示）
  const byModel = new Map<string, typeof modelPrices>();
  for (const mp of modelPrices) {
    if (!byModel.has(mp.model)) byModel.set(mp.model, []);
    byModel.get(mp.model)!.push(mp);
  }
  const displayModelPrices: typeof modelPrices = [];
  // 弹窗三列：价格表非空覆盖产品表同型号（逐字段回退）
  const popupByModel = new Map<string, ReturnType<typeof resolvePopupFields>>();
  for (const [model, rows] of byModel) {
    popupByModel.set(model, resolvePopupFields(rows));
    let picked: typeof rows;
    if (!compareEnabled) {
      // Run Compare 关闭：只展示产品表 base 行；0 价同样保留（前台显示 RFQ）
      picked = rows.filter(isBaseQuoteRow);
    } else {
      // 价格表 0 价行不参与比价，全部为 0 时回退产品表 base 行
      const priceRows = filterPricedRows(rows.filter((mp) => !isBaseQuoteRow(mp)));
      picked =
        priceRows.length > 0 ? pickComparisonRows(priceRows) : rows.filter(isBaseQuoteRow);
    }
    // 兜底：无价格型号也必须展示（ListPrice 显示 RFQ），不能整条丢弃导致系列页 404
    if (picked.length === 0) picked = rows.slice(0, 1);
    displayModelPrices.push(...picked);
  }

  // 兜底：如果仍无 ModelPrice 且无 Product → 404（由页面层转 404）
  if (displayModelPrices.length === 0 && products.length === 0) return null;
  const modelPriceModels = new Set(displayModelPrices.map((mp) => mp.model));
  const productInfoMap = new Map(
    products
      .filter((p) => p.productName && p.productName !== p.model)
      .map((p) => [p.model, p])
  );

  const mappedProducts: Product[] = [
    ...displayModelPrices.map((mp): Product => {
      const info = productInfoMap.get(mp.model);
      const popup = popupByModel.get(mp.model);
      return {
        id: mp.modelPriceId,
        name: info?.productName || mp.productName,
        model: mp.model,
        description: info?.description || mp.description,
        unit: mp.unit,
        price: mp.sellPrice.toNumber(),
        quoteId: "",
        moq: mp.moq,
        condition: mp.condition ?? null,
        leadTime: mp.leadTime,
        categoryId: mp.categoryId ?? "",
        brandId: mp.brandId ?? mp.supplierId ?? "",
        seriesName: displaySeriesName,
        seriesDesc: null,
        priceTag:
          mp.isWinnerPrice && mp.isWinnerLeadTime
            ? "both"
            : mp.isWinnerPrice
              ? "lowest"
              : mp.isWinnerLeadTime
                ? "fastest"
                : undefined,
        popupText: popup?.popupText ?? null,
        popupImage: popup?.popupImage ?? null,
        popupVideo: popup?.popupVideo ?? null,
      };
    }),
    ...products
      .filter((p) => !modelPriceModels.has(p.model))
      .map((p): Product => {
        const quote = p.supplierQuotes[0];
        return {
          id: p.productId,
          name: p.productName,
          model: p.model,
          description: p.description,
          unit: p.unit,
          price: quote ? Number(quote.sellPrice) : 0,
          quoteId: quote?.quoteId || "",
          moq: quote?.moq ?? 1,
          condition: null,
          leadTime: quote?.leadTime ?? null,
          categoryId: p.categoryId,
          brandId: p.brandId,
          seriesName: p.series,
          seriesDesc: null,
        };
      }),
  ];

  // 展示排序：有价格型号在前，无价格（RFQ）型号排在之后；两段内部保持原有顺序
  return {
    displaySeriesName,
    displaySeriesDesc,
    products: sortPricedFirst(mappedProducts),
  };
}

/** 系列页数据整体走 Data Cache：仅 catalog / price-compare 变更时失效，其余请求不再串行查库 */
async function getSeriesPageData(brandId: string, seriesName: string) {
  const cached = unstable_cache(
    () => buildSeriesPageData(brandId, seriesName),
    ["series-page-data", brandId, seriesName],
    { tags: ["catalog", "price-compare"], revalidate: 3600 },
  );
  return cached();
}

export default async function SeriesDetailPage({ params, searchParams }: PageProps) {
  const { brandSlug, seriesSlug } = await params;
  const focusModel = toFocus((await searchParams).focus);
  const seriesName = decodeURIComponent(seriesSlug);

  const brand = await getBrandBySlug(brandSlug);
  if (!brand) notFound();

  const data = await getSeriesPageData(brand.id, seriesName);
  if (!data) notFound();
  const { displaySeriesName, displaySeriesDesc, products: mappedProducts } = data;

  // 弹窗图片/视频仅会员可见：非会员只保留弹窗文字（缓存数据不被修改，这里做浅拷贝）
  const canViewPopupMedia = await isMember();

  // 转换为 SeriesGroup 格式
  const seriesGroups: SeriesGroup[] = [{
    seriesName: displaySeriesName,
    seriesSlug: seriesSlug,
    seriesDesc: displaySeriesDesc,
    products: mappedProducts,
  }];
  const visibleSeriesGroups = applyPopupMediaAccess(seriesGroups, canViewPopupMedia);

  // ProductGroup：本系列全部型号 Offer（型号搜索承接）
  const seriesJsonLd = buildSeriesJsonLd({
    brandName: brand.name,
    brandSlug,
    seriesName: displaySeriesName,
    seriesSlug,
    description: displaySeriesDesc,
    products: mappedProducts,
  });

  return (
    <div className="flex-1 min-h-0 overflow-y-scroll main-scrollbar">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(seriesJsonLd).replace(/</g, "\\u003c") }}
      />
      <div className="h-0.5 bg-amber-400 shrink-0"></div>
      <div className="px-3 sm:px-4 pt-3 pb-8">
        {/* Breadcrumb + 总 SKU */}
        <div className="flex items-center justify-between mb-3">
          <nav className="flex items-center gap-1 text-xs text-slate-500">
            <Link href="/" className="hover:text-green-700">Home</Link>
            <ChevronRight className="w-3 h-3" />
            <Link href={`/brand/${brandSlug}`} className="hover:text-green-700">{brand.name}</Link>
            <ChevronRight className="w-3 h-3" />
            <span className="text-slate-700 font-medium">{displaySeriesName}</span>
          </nav>
          {mappedProducts.length > 0 && (
            <span className="text-[11px] text-slate-500">
              {mappedProducts.length} SKU
            </span>
          )}
        </div>

        {/* 型号价格表：focus 命中时滚动并高亮该型号行（找不到则正常展示） */}
        <ProductPriceTable
          seriesGroups={visibleSeriesGroups}
          showSeriesHeader={false}
          focusModel={focusModel}
        />
      </div>
    </div>
  );
}
