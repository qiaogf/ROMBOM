"use server";

/**
 * 前台热点查询 —— 无鉴权，public 可读。
 *
 * DB 结构（多选）：
 *   Hotspot → HotspotProduct(productName) / HotspotBrand / HotspotSeries
 * 菜单层级（按 Priority）：
 *   priority=BRAND_FIRST  : Brand → Series → Model（无系列则 Brand → Model）
 *   priority=PRODUCT_FIRST: Product → Brand → Series → Model（无品牌则 Product → Model）
 * 未选择的维度视为「不限」，最终只渲染 ModelPrice 上真实存在的组合。
 * Model 为叶子，点击加购（modelPriceId 交给前端 CartProvider）。
 *
 * 查询策略：首页所有上线图片共用 5 条查询（图片 / 热点 / 型号 / 品牌 / 系列），
 * 分组与树构建全部在内存完成；避免按图循环查库打爆 Neon 连接池。
 */

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/../prisma/generated/client";
import { buildSectionAnchors } from "@/lib/section-anchor";
import { unstable_cache } from "next/cache";

export interface PublicRect {
  x: number; y: number; w: number; h: number;
}

export type PublicNodeKind = "group" | "model" | "link";

export interface PublicMenuNode {
  id: string;
  label: string;
  kind: PublicNodeKind;
  /** kind=model 时用于加购 */
  modelPriceId?: string;
  /** kind=model：是否有可售价格。false（售价为 0）时前台置灰并禁用点击 */
  purchasable?: boolean;
  /** kind=link 时的跳转地址 */
  href?: string;
  children?: PublicMenuNode[];
}

export interface PublicMenuGroup {
  id: string;
  /** 面板标题：Hotspot {hid} */
  label: string;
  hotspot: PublicRect;
  priority: "BRAND_FIRST" | "PRODUCT_FIRST";
  children: PublicMenuNode[];
}

export interface PublicHeroSection {
  imageId: string;
  /** 板块标题（图片名称），同时用于 H2 与 img alt */
  name: string;
  /** 稳定锚点 ID：section-<slug(name)>，供页内导航使用 */
  anchor: string;
  imagePath: string;
  width: number;
  height: number;
  groups: PublicMenuGroup[];
}

// =================================================================
// Helpers
// =================================================================

/** 单个系列下最多展示的型号数（防止菜单过长） */
const MAX_MODELS_PER_SERIES = 300;
/** 单张图片的型号上限（性能护栏；全局查询按图片数放大，等价于逐图各 5000） */
const MAX_MODELS_PER_IMAGE = 5000;

interface ModelRow {
  modelPriceId: string;
  model: string;
  productName: string;
  brandId: string;
  seriesId: string;
  /** 已转为 number：售价 0 表示询价（前台不可加购） */
  sellPrice: number;
  quoteKey: string | null;
  isWinnerPrice: boolean;
  isWinnerLeadTime: boolean;
}

type HotspotWithSelection = Prisma.HotspotGetPayload<{
  include: {
    products: { select: { productName: true } };
    brands: { select: { brandId: true } };
  };
}>;

function byLabel(a: string, b: string): number {
  return a.localeCompare(b);
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort(byLabel);
}

function modelNodes(rows: ModelRow[]): PublicMenuNode[] {
  return rows.slice(0, MAX_MODELS_PER_SERIES).map((m) => ({
    id: `m-${m.modelPriceId}`,
    label: m.model,
    kind: "model" as const,
    modelPriceId: m.modelPriceId,
    // 售价 0 → 前台置灰禁点（询价型号）
    purchasable: m.sellPrice > 0,
  }));
}

/**
 * 同一型号可能同时存在产品表 base 行与价格表优胜行，菜单只保留一条展示行：
 * 优胜行（价格表）优先，其次产品表 base 行。
 */
function pickDisplayRows(rows: ModelRow[]): ModelRow[] {
  const score = (r: ModelRow): number =>
    r.isWinnerPrice || r.isWinnerLeadTime ? 2 : (r.quoteKey || "").startsWith("base|") ? 1 : 0;
  const picked = new Map<string, ModelRow>();
  for (const row of rows) {
    const key = `${row.brandId}|${row.seriesId ?? ""}|${row.model}`;
    const prev = picked.get(key);
    if (!prev || score(row) > score(prev)) picked.set(key, row);
  }
  return [...picked.values()];
}

/**
 * 纯内存构建一张图片的菜单分组。
 * allModels 为全站热点筛选条件的并集型号行（已按 model 排序），
 * 此处先按本图热点的条件收敛、套用单图上限，再去重建树。
 */
function buildGroups(
  hotspots: HotspotWithSelection[],
  allModels: ModelRow[],
  brandName: Map<string, string>,
  seriesName: Map<string, string>,
): PublicMenuGroup[] {
  if (hotspots.length === 0) return [];

  // 本图所有热点的筛选条件（并集）
  const allBrandIds = new Set<string>();
  const allProductNames = new Set<string>();
  for (const h of hotspots) {
    h.brands.forEach((b) => allBrandIds.add(b.brandId));
    h.products.forEach((p) => allProductNames.add(p.productName));
  }

  // 热点未配置任何条件时不给型号（与原先「不查询型号」等价，避免整表进入菜单）
  // status=on_sale：产品表上线即上架；售价 0 的型号仍展示，但标记为不可加购
  const imageRows =
    allBrandIds.size || allProductNames.size
      ? allModels
          .filter(
            (m) =>
              (allBrandIds.size > 0 && allBrandIds.has(m.brandId)) ||
              (allProductNames.size > 0 && allProductNames.has(m.productName)),
          )
          .slice(0, MAX_MODELS_PER_IMAGE)
      : [];

  // 同型号的 base 行 / 优胜行去重，只保留一条展示行
  const models = pickDisplayRows(imageRows);

  return hotspots.map((h) => {
    const hBrandIds = new Set(h.brands.map((b) => b.brandId));
    const hProductNames = new Set(h.products.map((p) => p.productName));

    // 该热点可选型号：未选择的维度视为「不限」；系列不单独配置，由产品+品牌推导
    const pool = models.filter(
      (m) =>
        (hBrandIds.size === 0 || hBrandIds.has(m.brandId)) &&
        (hProductNames.size === 0 || hProductNames.has(m.productName)),
    );

    const seriesNodes = (rows: ModelRow[]): PublicMenuNode[] =>
      uniqueSorted(rows.map((m) => m.seriesId).filter(Boolean) as string[]).map((sid) => ({
        id: `s-${sid}`,
        label: seriesName.get(sid) ?? sid,
        kind: "group" as const,
        children: modelNodes(rows.filter((m) => m.seriesId === sid)),
      }));

    let children: PublicMenuNode[] = [];

    if (h.priority === "BRAND_FIRST") {
      // Brand → Series → Model；该品牌若无系列，则 Brand → Model
      children = uniqueSorted(pool.map((m) => m.brandId).filter(Boolean) as string[])
        .map((bid) => {
          const brandPool = pool.filter((m) => m.brandId === bid);
          const hasSeries = brandPool.some((m) => Boolean(m.seriesId));
          return {
            id: `b-${bid}`,
            label: brandName.get(bid) ?? bid,
            kind: "group" as const,
            children: hasSeries ? seriesNodes(brandPool) : modelNodes(brandPool),
          };
        })
        .filter((node) => (node.children?.length ?? 0) > 0);
    } else {
      // Product → Brand → Series → Model；该产品若无品牌，则 Product → Model
      children = uniqueSorted(pool.map((m) => m.productName).filter(Boolean) as string[])
        .map((p) => {
          const productPool = pool.filter((m) => m.productName === p);
          const brandIds = uniqueSorted(productPool.map((m) => m.brandId).filter(Boolean) as string[]);
          if (brandIds.length === 0) {
            return {
              id: `p-${p}`,
              label: p,
              kind: "group" as const,
              children: modelNodes(productPool),
            };
          }
          const brandNodes = brandIds.map((bid) => ({
            id: `b-${p}-${bid}`,
            label: brandName.get(bid) ?? bid,
            kind: "group" as const,
            children: seriesNodes(productPool.filter((m) => m.brandId === bid)),
          }));
          return {
            id: `p-${p}`,
            label: p,
            kind: "group" as const,
            children: brandNodes,
          };
        })
        .filter((node) => (node.children?.length ?? 0) > 0);
    }

    // 未配置任何可展示内容 → 给一个兜底入口（不阻塞交互）
    if (children.length === 0) {
      children = [
        {
          id: `browse-${h.hotspotId}`,
          label: "Browse all products",
          kind: "link",
          href: "/products",
        },
      ];
    }

    return {
      id: h.hotspotId,
      label: `Hotspot ${h.hid}`,
      hotspot: { x: h.x, y: h.y, w: h.w, h: h.h },
      priority: h.priority,
      children,
    };
  });
}

// =================================================================
// Query
// =================================================================

/**
 * 前台主页：所有已上线图片，按上传先后顺序从上往下排列。
 * 每块生成稳定锚点 section-<slug(名称)>，与页内导航一一对应。
 * 全程 5 条查询：图片 → 全部热点 → 并集型号 → 品牌/系列名称，之后纯内存建树。
 *
 * 结果进 Data Cache（tag=hero-hotspots，1h 兜底）；后台任一热点/图片变更时
 * revalidateTag("hero-hotspots") 立即失效，保证运营改动即时生效。
 * 缓存的意义：跨境库单次查询 0.5~1.5s，不缓存时首页 TTFB 约 3.4s，
 * 而图片路径又依赖这批数据，导致「文字先出现、图片明显滞后」。
 */
export async function getHeroHotspotSections(): Promise<PublicHeroSection[]> {
  return unstable_cache(buildHeroHotspotSections, ["hero-hotspot-sections"], {
    tags: ["hero-hotspots"],
    revalidate: 3600,
  })();
}

async function buildHeroHotspotSections(): Promise<PublicHeroSection[]> {
  const images = await prisma.hotspotImage.findMany({
    where: { isActive: true },
    orderBy: { createdAt: "asc" },
  });
  if (images.length === 0) return [];

  // 全部上线图片的热点一次取回（hid 排序在按图分组后仍保持图内升序）
  const hotspots = await prisma.hotspot.findMany({
    where: { imageId: { in: images.map((img) => img.imageId) }, isActive: true },
    include: {
      products: { select: { productName: true } },
      brands: { select: { brandId: true } },
    },
    orderBy: { hid: "asc" },
  });

  const hotspotsByImage = new Map<string, HotspotWithSelection[]>();
  for (const h of hotspots) {
    const list = hotspotsByImage.get(h.imageId);
    if (list) list.push(h);
    else hotspotsByImage.set(h.imageId, [h]);
  }

  // 全站热点筛选条件的并集，一次查询型号
  const allBrandIds = new Set<string>();
  const allProductNames = new Set<string>();
  for (const h of hotspots) {
    h.brands.forEach((b) => allBrandIds.add(b.brandId));
    h.products.forEach((p) => allProductNames.add(p.productName));
  }

  const or: Array<
    | { brandId: { in: string[] } }
    | { productName: { in: string[] } }
  > = [];
  if (allBrandIds.size) or.push({ brandId: { in: [...allBrandIds] } });
  if (allProductNames.size) or.push({ productName: { in: [...allProductNames] } });

  const allModels: ModelRow[] = or.length
    ? (
        await prisma.modelPrice.findMany({
          where: { isActive: true, status: "on_sale", OR: or },
          select: {
            modelPriceId: true,
            model: true,
            productName: true,
            brandId: true,
            seriesId: true,
            sellPrice: true,
            quoteKey: true,
            isWinnerPrice: true,
            isWinnerLeadTime: true,
          },
          orderBy: { model: "asc" },
          take: MAX_MODELS_PER_IMAGE * images.length,
        })
      ).map((r) => ({
        ...r,
        sellPrice: Number(r.sellPrice),
        // 可空外键归一为空串，沿用菜单「未选择维度视作不限」的判空口径
        brandId: r.brandId ?? "",
        seriesId: r.seriesId ?? "",
      }))
    : [];

  // 品牌 / 系列名称各一条查询（取并集即可，各图共用同一张映射表）
  const brandIds = [...new Set(allModels.map((m) => m.brandId).filter(Boolean))] as string[];
  const seriesIds = [...new Set(allModels.map((m) => m.seriesId).filter(Boolean))] as string[];

  const [brandRows, seriesRows] = await Promise.all([
    brandIds.length
      ? prisma.brand.findMany({
          where: { brandId: { in: brandIds } },
          select: { brandId: true, brandName: true },
        })
      : Promise.resolve([] as Array<{ brandId: string; brandName: string }>),
    seriesIds.length
      ? prisma.series.findMany({
          where: { seriesId: { in: seriesIds } },
          select: { seriesId: true, seriesName: true },
        })
      : Promise.resolve([] as Array<{ seriesId: string; seriesName: string }>),
  ]);

  const brandName = new Map(brandRows.map((b) => [b.brandId, b.brandName]));
  const seriesName = new Map(seriesRows.map((s) => [s.seriesId, s.seriesName]));

  // 锚点去重：同名的图片追加 -2/-3 后缀，保证页内导航唯一
  const anchors = buildSectionAnchors(images.map((img) => img.name));

  return images.map((img, i) => ({
    imageId: img.imageId,
    name: img.name,
    anchor: anchors[i],
    imagePath: img.imagePath,
    width: img.width,
    height: img.height,
    groups: buildGroups(hotspotsByImage.get(img.imageId) ?? [], allModels, brandName, seriesName),
  }));
}
