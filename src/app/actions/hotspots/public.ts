"use server";

/**
 * 前台热点查询 —— 无鉴权，public 可读。
 *
 * DB 结构（多选 + 分支绑定）：
 *   Hotspot → HotspotProduct(productName) / HotspotBrand / HotspotBinding(primaryKind, primaryId, secondaryId)
 * 菜单层级（按 Priority）：
 *   priority=BRAND_FIRST  : Brand → Series → Model
 *   priority=PRODUCT_FIRST: Product → Brand → Series → Model
 * Product 每个已选产品一条分支；品牌绑定限制该分支的品牌，未绑定分支展示全部品牌。
 * 产品 / 品牌归属以已上线产品表 base 行为准，型号价格为该产品的优胜展示行。
 * Model 为叶子，点击加购（modelPriceId 交给前端 CartProvider）。
 *
 * 查询策略：首页所有上线图片共用 6 条查询（图片 / 热点 / 产品 base 行 / 型号价格 / 品牌 / 系列），
 * 分组与树构建全部在内存完成；避免按图循环查库打爆 Neon 连接池。
 */

import { readFile } from "fs/promises";
import path from "path";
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
  /** kind=group 的系列节点：本系列下是否存在可加购型号（售价>0），前台用淡绿底提示 */
  hasPurchasable?: boolean;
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
  /** 8px 宽模糊预览（base64 data URL），next/image blur 占位用；生成失败为 null */
  blurDataURL: string | null;
  groups: PublicMenuGroup[];
}

// =================================================================
// Helpers
// =================================================================

/** sharp 懒加载的等待上限：超时即视为不可用，直接放弃模糊占位 */
const SHARP_LOAD_TIMEOUT_MS = 1000;
/** 仅声明本文件用到的 sharp 能力，避免依赖其 export= 类型的互操作细节 */
type SharpFactory = (input: Buffer) => {
  resize: (opts: { width: number; withoutEnlargement: boolean }) => {
    webp: (opts: { quality: number }) => { toBuffer: () => Promise<Buffer> };
  };
};
/** 进程级缓存：只在首次需要时尝试加载一次（失败也不重复尝试） */
let sharpLoader: Promise<SharpFactory | null> | null = null;

function loadSharp(): Promise<SharpFactory | null> {
  if (!sharpLoader) {
    sharpLoader = import("sharp")
      .then((m) => (m as unknown as { default: SharpFactory }).default ?? (m as unknown as SharpFactory))
      .catch(() => null);
  }
  return sharpLoader;
}

/** Promise 超时兜底：超时返回 null，避免原生模块解析阻塞整页渲染 */
function withTimeout<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

/**
 * 生成 8px 宽的模糊预览 data URL：图片在懒加载完成前先显示模糊轮廓，
 * 消除首访滚动到首屏外图片时的"延迟感"。仅 ~200 字节内联，不影响 HTML 体积。
 * 运行于 unstable_cache 内（5 分钟一次），fs/sharp 开销可忽略。
 */
async function buildBlurDataURL(imagePath: string): Promise<string | null> {
  try {
    // 动态引入 sharp：原生模块在 Turbopack dev 下可能解析失败或长时间阻塞，
    // 这里加超时兜底，失败即降级为无模糊占位（placeholder="empty"），不拖慢首页渲染
    const sharp = await withTimeout(loadSharp(), SHARP_LOAD_TIMEOUT_MS);
    if (!sharp) return null;
    const rel = imagePath.split("?")[0];
    // /uploads/... 映射到运行时上传目录；/images/... 映射到 standalone 的 public
    const abs = rel.startsWith("/uploads/")
      ? path.join(process.cwd(), rel)
      : path.join(process.cwd(), "public", rel);
    const buf = await readFile(abs);
    const tiny = await sharp(buf)
      .resize({ width: 8, withoutEnlargement: true })
      .webp({ quality: 40 })
      .toBuffer();
    return `data:image/webp;base64,${tiny.toString("base64")}`;
  } catch {
    return null;
  }
}

/** 单个系列下最多展示的型号数（防止菜单过长） */
const MAX_MODELS_PER_SERIES = 300;
/** 单张图片的型号上限（性能护栏；全局查询按图片数放大，等价于逐图各 5000） */
const MAX_MODELS_PER_IMAGE = 5000;

const modelPriceSelect = {
  modelPriceId: true,
  model: true,
  productName: true,
  categoryId: true,
  brandId: true,
  seriesId: true,
  sellPrice: true,
  quoteKey: true,
  isWinnerPrice: true,
  isWinnerLeadTime: true,
} as const;

interface ModelRow {
  modelPriceId: string;
  model: string;
  productName: string;
  categoryId: string;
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
    bindings: { select: { primaryKind: true; primaryId: true; secondaryId: true } };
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
    const key = `${row.categoryId}|${row.brandId}|${row.seriesId ?? ""}|${row.model}`;
    const prev = picked.get(key);
    if (!prev || score(row) > score(prev)) picked.set(key, row);
  }
  return [...picked.values()];
}

/**
 * 纯内存构建一张图片的菜单分组。
 * models 为全站热点条件并集的型号行（已去重、按 model 排序），
 * 此处按本图热点的分支配置逐分支收敛、重建树。
 *
 * 后台配置结构（分支绑定）：
 *   L2 主维度集合：BRAND_FIRST → hotspot.brands；PRODUCT_FIRST → hotspot.products
 *   Product 分支绑定：productName → brandIds，限制该产品下展示的品牌
 *   Brand 不使用分支绑定，直接展示所选品牌下的系列与型号。
 */
function buildGroups(
  hotspots: HotspotWithSelection[],
  models: ModelRow[],
  brandName: Map<string, string>,
  seriesName: Map<string, string>,
): PublicMenuGroup[] {
  if (hotspots.length === 0) return [];

  return hotspots.map((h) => {
    // 分支绑定映射：primaryId → secondaryIds（只取本热点 priority 对应的 kind）
    const kind = h.priority === "BRAND_FIRST" ? "BRAND" : "PRODUCT";
    const bound = new Map<string, string[]>();
    for (const b of h.bindings) {
      if (b.primaryKind !== kind) continue;
      const list = bound.get(b.primaryId);
      if (list) list.push(b.secondaryId);
      else bound.set(b.primaryId, [b.secondaryId]);
    }

    const seriesNodes = (rows: ModelRow[]): PublicMenuNode[] =>
      uniqueSorted(rows.map((m) => m.seriesId).filter(Boolean) as string[]).map((sid) => {
        const seriesRows = rows.filter((m) => m.seriesId === sid);
        return {
          id: `s-${sid}`,
          label: seriesName.get(sid) ?? sid,
          kind: "group" as const,
          // 系列下只要有一个可加购型号（售价>0），前台该系列条目用淡绿底提示
          hasPurchasable: seriesRows.some((m) => m.sellPrice > 0),
          children: modelNodes(seriesRows),
        };
      });

    const seriesOrModelNodes = (rows: ModelRow[]): PublicMenuNode[] =>
      rows.some((m) => Boolean(m.seriesId)) ? seriesNodes(rows) : modelNodes(rows);

    let children: PublicMenuNode[] = [];

    if (h.priority === "BRAND_FIRST") {
      // Brand → Series → Model；每个已选品牌直接展开其全部系列与型号
      children = h.brands
        .map((b) => {
          const brandPool = models.filter((m) => m.brandId === b.brandId);
          return {
            id: `b-${b.brandId}`,
            label: brandName.get(b.brandId) ?? b.brandId,
            kind: "group" as const,
            children: seriesOrModelNodes(brandPool),
          };
        })
        .filter((node) => (node.children?.length ?? 0) > 0);
    } else {
      // Product → Brand → Series → Model；产品无品牌时直接展开系列 / 型号
      // 每个已选产品一条分支：绑定品牌只展示绑定项，未绑定展示该产品全部品牌
      children = h.products
        .map((p) => {
          const boundSet = bound.has(p.productName) ? new Set(bound.get(p.productName)) : null;
          const productPool = models.filter(
            (m) =>
              m.productName === p.productName &&
              (!boundSet || (Boolean(m.brandId) && boundSet.has(m.brandId))),
          );
          const brandIds = uniqueSorted(productPool.map((m) => m.brandId).filter(Boolean) as string[]);
          if (brandIds.length === 0) {
            return {
              id: `p-${p.productName}`,
              label: p.productName,
              kind: "group" as const,
              children: seriesOrModelNodes(productPool),
            };
          }
          const brandNodes = brandIds
            .map((bid) => ({
              id: `b-${p.productName}-${bid}`,
              label: brandName.get(bid) ?? bid,
              kind: "group" as const,
              children: seriesOrModelNodes(productPool.filter((m) => m.brandId === bid)),
            }))
            .filter((node) => node.children.length > 0);
          return {
            id: `p-${p.productName}`,
            label: p.productName,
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
 * 前台主页：所有已上线图片，按后台设置的 sortOrder（两位数字）从小到大从上往下排列，
 * 数字相同时按上传先后。每块生成稳定锚点 section-<slug(名称)>，与页内导航一一对应。
 * 全程 6 条查询：图片 → 全部热点 → 产品 base 行 → 对应型号价格 → 品牌/系列名称，之后纯内存建树。
 *
 * 结果进 Data Cache（tag=hero-hotspots，5 分钟兜底）；后台任一热点/图片变更时
 * revalidateTag("hero-hotspots") 立即失效，保证运营改动即时生效。
 * 缓存的意义：跨境库单次查询 0.5~1.5s，不缓存时首页 TTFB 约 3.4s，
 * 而图片路径又依赖这批数据，导致「文字先出现、图片明显滞后」。
 */
export async function getHeroHotspotSections(): Promise<PublicHeroSection[]> {
  return unstable_cache(buildHeroHotspotSections, ["hero-hotspot-sections"], {
    tags: ["hero-hotspots"],
    revalidate: 300,
  })();
}

async function buildHeroHotspotSections(): Promise<PublicHeroSection[]> {
  const images = await prisma.hotspotImage.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  if (images.length === 0) return [];

  // 全部上线图片的热点一次取回（hid 排序在按图分组后仍保持图内升序）
  const hotspots = await prisma.hotspot.findMany({
    where: { imageId: { in: images.map((img) => img.imageId) }, isActive: true },
    include: {
      products: { select: { productName: true } },
      brands: { select: { brandId: true } },
      bindings: { select: { primaryKind: true, primaryId: true, secondaryId: true } },
    },
    orderBy: { hid: "asc" },
  });

  const hotspotsByImage = new Map<string, HotspotWithSelection[]>();
  for (const h of hotspots) {
    const list = hotspotsByImage.get(h.imageId);
    if (list) list.push(h);
    else hotspotsByImage.set(h.imageId, [h]);
  }

  // 全站热点条件并集：主维度集合 + Product 分支绑定的品牌，一次查询型号
  const allBrandIds = new Set<string>();
  const allProductNames = new Set<string>();
  for (const h of hotspots) {
    if (h.priority === "BRAND_FIRST") {
      h.brands.forEach((b) => allBrandIds.add(b.brandId));
    } else {
      h.products.forEach((p) => allProductNames.add(p.productName));
      h.bindings.forEach((b) => {
        if (b.primaryKind === "PRODUCT" && b.secondaryId) allBrandIds.add(b.secondaryId);
      });
    }
  }

  const or: Array<
    | { brandId: { in: string[] } }
    | { productName: { in: string[] } }
  > = [];
  if (allBrandIds.size) or.push({ brandId: { in: [...allBrandIds] } });
  if (allProductNames.size) or.push({ productName: { in: [...allProductNames] } });

  // 先取热点条件命中的产品表 base 行，确定真实的 Product / Brand / Series 归属；
  // 再按 categoryId + model 拉回价格表优胜行，避免价格表用型号占位 productName 时污染菜单。
  const baseRows = or.length
    ? await prisma.modelPrice.findMany({
        where: {
          isActive: true,
          status: "on_sale",
          quoteKey: { startsWith: "base|" },
          importBatch: { batchType: "product_info", approvalStatus: "approved" },
          OR: or,
        },
        select: modelPriceSelect,
        orderBy: { model: "asc" },
        take: MAX_MODELS_PER_IMAGE * images.length,
      })
    : [];

  const pairKey = (r: { categoryId: string; model: string }) => `${r.categoryId}|${r.model}`;
  const baseByPair = new Map(baseRows.map((r) => [pairKey(r), r]));
  const pairKeys = new Set(baseByPair.keys());

  const candidateRows = baseRows.length
    ? await prisma.modelPrice.findMany({
        where: {
          isActive: true,
          status: "on_sale",
          categoryId: { in: [...new Set(baseRows.map((r) => r.categoryId))] },
          model: { in: [...new Set(baseRows.map((r) => r.model))] },
        },
        select: modelPriceSelect,
        orderBy: { model: "asc" },
        take: MAX_MODELS_PER_IMAGE * images.length,
      })
    : [];

  // base 行强制保留；价格行只保留与产品表精确匹配的组合
  const rowsById = new Map([...baseRows, ...candidateRows].map((r) => [r.modelPriceId, r]));
  const allModels: ModelRow[] = [...rowsById.values()]
    .filter((r) => pairKeys.has(pairKey(r)))
    .map((r) => {
      const base = baseByPair.get(pairKey(r));
      return {
        ...r,
        productName: base?.productName ?? r.productName,
        sellPrice: Number(r.sellPrice),
        brandId: base?.brandId ?? r.brandId ?? "",
        seriesId: base?.seriesId ?? r.seriesId ?? "",
      };
    });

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

  // 同型号的 base 行 / 优胜行去重只做一次，所有图片共用
  const models = pickDisplayRows(allModels);

  // 锚点去重：同名的图片追加 -2/-3 后缀，保证页内导航唯一
  const anchors = buildSectionAnchors(images.map((img) => img.name));

  // 每张图的模糊占位并行生成（失败降级为 null，前端回落 empty 占位）
  const blurs = await Promise.all(images.map((img) => buildBlurDataURL(img.imagePath)));

  return images.map((img, i) => ({
    imageId: img.imageId,
    name: img.name,
    anchor: anchors[i],
    imagePath: img.imagePath,
    width: img.width,
    height: img.height,
    blurDataURL: blurs[i],
    groups: buildGroups(hotspotsByImage.get(img.imageId) ?? [], models, brandName, seriesName),
  }));
}
