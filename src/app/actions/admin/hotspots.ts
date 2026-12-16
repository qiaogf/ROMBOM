"use server";

import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth-admin";
import { buildSectionAnchors } from "@/lib/section-anchor";
import { revalidateTag, unstable_cache } from "next/cache";
import { writeFile, mkdir, unlink } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import sharp from "sharp";

// =================================================================
// Types
// =================================================================

export type HotspotPriorityValue = "BRAND_FIRST" | "PRODUCT_FIRST";

export interface HotspotImageRow {
  imageId: string;
  name: string;
  imagePath: string;
  width: number;
  height: number;
  /** 首页板块顺序（两位数字，从小到大） */
  sortOrder: number;
  isActive: boolean;
}

export interface HotspotRow {
  hotspotId: string;
  imageId: string;
  hid: number;
  x: number;
  y: number;
  w: number;
  h: number;
  priority: HotspotPriorityValue;
  isActive: boolean;
  /** L2 已选主维度集合：BRAND_FIRST → brandIds；PRODUCT_FIRST → productNames */
  productNames: string[];
  brandIds: string[];
  /** 分支绑定：primaryId → secondaryIds（primaryKind 由 priority 决定） */
  bindings: Record<string, string[]>;
}

export interface BrandOption { brandId: string; brandName: string; }
export interface CascadeOptions {
  products: string[];
  brands: BrandOption[];
}

export interface AdminActionResult<T = unknown> {
  ok: boolean;
  data?: T;
  message?: string;
}

// =================================================================
// Guard / helpers
// =================================================================

async function guardAdmin(): Promise<void> {
  const session = await getAdminSession();
  if (!session) throw new Error("Unauthorized");
}

/** 前台首页热点数据缓存 tag（见 hotspots/public.ts）—— 任一变更后立即失效 */
const HERO_HOTSPOTS_TAG = "hero-hotspots";
function invalidateHeroHotspots(): void {
  revalidateTag(HERO_HOTSPOTS_TAG, { expire: 0 });
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

interface Rect { x: number; y: number; w: number; h: number; }

/** 两个矩形的重叠面积（百分比²） */
function overlapArea(a: Rect, b: Rect): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

/** 校验矩形合法并检测与同图其他热点的重叠（忽略 excludeId 自身） */
async function assertRectValid(
  imageId: string,
  rect: Rect,
  excludeId?: string,
): Promise<string | null> {
  if (!(rect.x >= 0 && rect.x <= 100)) return "x must be 0-100";
  if (!(rect.y >= 0 && rect.y <= 100)) return "y must be 0-100";
  if (!(rect.w > 0 && rect.w <= 100)) return "w must be greater than 0";
  if (!(rect.h > 0 && rect.h <= 100)) return "h must be greater than 0";
  if (rect.x + rect.w > 100.5 || rect.y + rect.h > 100.5) return "Hotspot exceeds image bounds";

  const others = await prisma.hotspot.findMany({
    where: { imageId, isActive: true, ...(excludeId ? { hotspotId: { not: excludeId } } : {}) },
    select: { hotspotId: true, x: true, y: true, w: true, h: true },
  });
  for (const o of others) {
    if (overlapArea(rect, o) > 0.3) {
      return "Hotspots must not overlap";
    }
  }
  return null;
}

/** 热点分支绑定的 primaryKind，由 priority 决定 */
function bindingKind(priority: HotspotPriorityValue): "BRAND" | "PRODUCT" {
  return priority === "BRAND_FIRST" ? "BRAND" : "PRODUCT";
}

function normalizeRect(rect: Rect): Rect {
  return {
    x: clamp(rect.x, 0, 100),
    y: clamp(rect.y, 0, 100),
    w: clamp(rect.w, 0.1, 100),
    h: clamp(rect.h, 0.1, 100),
  };
}

// =================================================================
// Reads — images
// =================================================================

/** 首页板块顺序：sortOrder 优先，相同则按上传先后（后台与前台共用同一规则） */
const IMAGE_ORDER_BY = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }];

export async function listImages(): Promise<HotspotImageRow[]> {
  await guardAdmin();
  return prisma.hotspotImage.findMany({ orderBy: IMAGE_ORDER_BY });
}

export interface HomepageAnchor {
  /** 板块标题（图片名称） */
  name: string;
  /** 页面内锚点 ID，不含 # */
  anchor: string;
}

/**
 * 首页板块锚点 —— 与前台 getHeroHotspotSections 使用同一套算法，
 * 供 Admin → Content → Homepage 编辑器列出可插入的锚链接。
 */
export async function listHomepageAnchors(): Promise<HomepageAnchor[]> {
  await guardAdmin();
  const images = await prisma.hotspotImage.findMany({
    where: { isActive: true },
    orderBy: IMAGE_ORDER_BY,
    select: { name: true },
  });
  const anchors = buildSectionAnchors(images.map((img) => img.name));
  return images.map((img, i) => ({ name: img.name, anchor: anchors[i] }));
}

// =================================================================
// Reads — hotspots
// =================================================================

export async function listHotspots(imageId: string): Promise<HotspotRow[]> {
  await guardAdmin();
  const rows = await prisma.hotspot.findMany({
    where: { imageId, isActive: true },
    include: {
      products: { select: { productName: true } },
      brands: { select: { brandId: true } },
      bindings: { select: { primaryId: true, secondaryId: true } },
    },
    orderBy: { hid: "asc" },
  });
  return rows.map((r) => {
    const bindings: Record<string, string[]> = {};
    for (const b of r.bindings) {
      (bindings[b.primaryId] ??= []).push(b.secondaryId);
    }
    return {
      hotspotId: r.hotspotId,
      imageId: r.imageId,
      hid: r.hid,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
      priority: r.priority,
      isActive: r.isActive,
      productNames: r.products.map((p) => p.productName),
      brandIds: r.brands.map((b) => b.brandId),
      bindings,
    };
  });
}

// =================================================================
// Reads — cascade options
// 只读取已上线产品表（product_info 的 base 行），避免价格表行的型号占位名混入。
// 主维度始终给出全量；Product 传入 focused 时，品牌收敛到该产品的关联值（L3 菜单数据）。
// =================================================================

// 级联选项是全局数据（与具体热点无关）：按 (priority, focused) 缓存，
// 避免每次打开菜单或切换上级项都发起跨境查询。
// 产品文件确认/删除时经 catalog 标签立即失效；60s 兜底其它数据变更。
const getCascadeOptionsCached = unstable_cache(
  async (priority: HotspotPriorityValue, focused: string | null): Promise<CascadeOptions> => {
    const productInfoWhere = {
      isActive: true,
      status: "on_sale" as const,
      quoteKey: { startsWith: "base|" },
      importBatch: { batchType: "product_info" as const, approvalStatus: "approved" },
    };

    // Brand 优先：Brand 全量（主维度），Product 仅在聚焦品牌时需要。
    // Product 优先：Product 全量（主维度），Brand 仅在聚焦产品时需要。
    // 无焦点时跳过次维度查询——全量 distinct 查询在跨境库上单条就要数秒。
    const needProducts = priority === "BRAND_FIRST" ? Boolean(focused) : true;
    const needBrands = priority === "PRODUCT_FIRST" ? Boolean(focused) : true;

    const [productRows, brandRows] = await Promise.all([
      needProducts
        ? prisma.modelPrice.findMany({
            where: {
              ...productInfoWhere,
              ...(priority === "BRAND_FIRST" && focused ? { brandId: focused } : {}),
            },
            select: { productName: true },
            distinct: ["productName"],
          })
        : Promise.resolve([] as Array<{ productName: string }>),
      needBrands
        ? prisma.modelPrice.findMany({
            where: {
              ...productInfoWhere,
              ...(priority === "PRODUCT_FIRST" && focused ? { productName: focused } : {}),
            },
            select: { brandId: true },
            distinct: ["brandId"],
          })
        : Promise.resolve([] as Array<{ brandId: string | null }>),
    ]);

    const products = [...new Set(productRows.map((r) => r.productName).filter(Boolean))].sort(
      (a, b) => a.localeCompare(b),
    );
    const brandIdsFound = brandRows.map((b) => b.brandId).filter(Boolean) as string[];
    const brands = brandIdsFound.length
      ? await prisma.brand.findMany({
          where: { brandId: { in: brandIdsFound }, isActive: true },
          select: { brandId: true, brandName: true },
          orderBy: { brandName: "asc" },
        })
      : [];

    return { products, brands };
  },
  ["admin-cascade-options"],
  { tags: ["catalog"], revalidate: 60 },
);

export async function getCascadeOptions(input: {
  priority?: HotspotPriorityValue;
  focused?: string | null;
} = {}): Promise<CascadeOptions> {
  await guardAdmin();
  const priority = input.priority ?? "BRAND_FIRST";
  const focused = input.focused?.trim() || null;
  return getCascadeOptionsCached(priority, focused);
}

// =================================================================
// Mutations — HotspotImage
// =================================================================

export async function uploadImage(
  name: string,
  file: File,
): Promise<AdminActionResult<HotspotImageRow>> {
  try {
    await guardAdmin();

    if (!file || typeof file.arrayBuffer !== "function") {
      return { ok: false, message: "Invalid file" };
    }
    if (file.size > 8 * 1024 * 1024) {
      return { ok: false, message: "Image too large (max 8MB)" };
    }

    const bytes = Buffer.from(await file.arrayBuffer());

    const mimeMap: Record<string, string> = {
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/jpg": ".jpg",
      "image/webp": ".webp",
      "image/gif": ".gif",
      "image/svg+xml": ".svg",
    };
    let ext = mimeMap[file.type] ?? "";
    if (!ext) {
      const m = file.name.toLowerCase().match(/\.(png|jpe?g|webp|gif|svg)$/);
      ext = m ? m[0] : ".webp";
    }

    // 位图统一压缩为 webp：原图 PNG 动辄 3MB，直接存会让后台预览、首页首访优化都要
    // 现场加载/压缩数 MB，单图加载可达 15~30s。这里限制最长边 2048（热点坐标为百分比，
    // 缩放不影响标注精度），quality 82 后体积降到 ~200KB，加载降到 1~2s。
    // SVG/GIF 保留原样：SVG 是矢量、GIF 可能含动画，栅格化会丢失特性。
    const isBitmap = [".png", ".jpg", ".jpeg", ".webp"].includes(ext);
    let outBytes: Buffer = bytes;
    if (isBitmap) {
      try {
        outBytes = await sharp(bytes)
          .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
          .webp({ quality: 82 })
          .toBuffer();
        ext = ".webp";
      } catch {
        // sharp 异常时退回原图，保证上传不失败
        outBytes = bytes;
      }
    }

    // 运行时上传不能写 public：standalone 只保证服务构建期打包进 public 的静态文件，
    // 运行时新增的文件会 404；且部署会重建容器并清空源码目录，写进去的文件随后丢失。
    // 改为写入独立的 uploads/ 目录（docker-compose 挂载卷持久化，部署白名单保留），
    // 对外由 src/app/uploads/hotspot/[filename]/route.ts 动态提供。
    const dir = path.join(process.cwd(), "uploads", "hotspot");
    await mkdir(dir, { recursive: true });
    const filename = `${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
    const abs = path.join(dir, filename);
    await writeFile(abs, outBytes);

    const imagePath = `/uploads/hotspot/${filename}`;
    // 新图默认排在最后：现有最大 sortOrder + 1（两位数字上限 99）
    const agg = await prisma.hotspotImage.aggregate({ _max: { sortOrder: true } });
    const sortOrder = Math.min((agg._max.sortOrder ?? 0) + 1, 99);
    const row = await prisma.hotspotImage.create({
      data: {
        name: name.trim() || filename,
        imagePath,
        width: 0,
        height: 0,
        sortOrder,
      },
    });
    invalidateHeroHotspots();
    return { ok: true, data: row };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function updateImageDimensions(
  imageId: string, width: number, height: number,
): Promise<AdminActionResult<HotspotImageRow>> {
  try {
    await guardAdmin();
    const row = await prisma.hotspotImage.update({
      where: { imageId },
      data: { width, height },
    });
    invalidateHeroHotspots();
    return { ok: true, data: row };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** 图片上线/下线：下线后前台不再展示该图 */
export async function setImageActive(
  imageId: string,
  isActive: boolean,
): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    await prisma.hotspotImage.update({ where: { imageId }, data: { isActive } });
    invalidateHeroHotspots();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Failed to update status" };
  }
}

/** 首页板块顺序（两位数字 0-99）：数字越小越靠前，与前台板块顺序一致 */
export async function setImageSortOrder(
  imageId: string,
  sortOrder: number,
): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    const order = clamp(Math.round(sortOrder), 0, 99);
    await prisma.hotspotImage.update({ where: { imageId }, data: { sortOrder: order } });
    invalidateHeroHotspots();
    return { ok: true, data: order };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function deleteImage(imageId: string): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    const img = await prisma.hotspotImage.findUnique({ where: { imageId } });
    if (!img) return { ok: false, message: "Image not found" };

    // 新图在 uploads/hotspot/，历史提交到 git 的图在 public/images/hotspot/
    const rel = img.imagePath.startsWith("/uploads/hotspot/")
      ? img.imagePath.slice(1)
      : img.imagePath.startsWith("/images/hotspot/")
        ? path.join("public", img.imagePath)
        : null;
    if (rel) {
      try { await unlink(path.join(process.cwd(), rel)); } catch {}
    }

    await prisma.hotspotImage.delete({ where: { imageId } });
    invalidateHeroHotspots();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

// =================================================================
// Mutations — Hotspot
// =================================================================

export interface CreateHotspotInput {
  imageId: string;
  x: number; y: number; w: number; h: number;
  priority?: HotspotPriorityValue;
}

/** 新增热点：只建框，配置全部由级联菜单逐步保存 */
export async function createHotspot(
  input: CreateHotspotInput,
): Promise<AdminActionResult<HotspotRow>> {
  try {
    await guardAdmin();

    const rect = normalizeRect({ x: input.x, y: input.y, w: input.w, h: input.h });
    const bad = await assertRectValid(input.imageId, rect);
    if (bad) return { ok: false, message: bad };

    // 编号规则：取当前图上「未使用的最小正整数」，
    // 例如删掉 1 号后，下一个新增的热点重新使用 1 号，其余编号不变
    const existing = await prisma.hotspot.findMany({
      where: { imageId: input.imageId, isActive: true },
      select: { hid: true },
    });
    const used = new Set(existing.map((r) => r.hid));
    let hid = 1;
    while (used.has(hid)) hid++;

    const created = await prisma.hotspot.create({
      data: {
        imageId: input.imageId,
        hid,
        x: rect.x, y: rect.y, w: rect.w, h: rect.h,
        priority: input.priority ?? "BRAND_FIRST",
      },
    });
    invalidateHeroHotspots();

    return {
      ok: true,
      data: {
        hotspotId: created.hotspotId,
        imageId: created.imageId,
        hid: created.hid,
        x: created.x, y: created.y, w: created.w, h: created.h,
        priority: created.priority,
        isActive: created.isActive,
        productNames: [],
        brandIds: [],
        bindings: {},
      },
    };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export interface UpdateHotspotRectInput {
  hotspotId: string;
  x: number; y: number; w: number; h: number;
}

/** 移动 / 改大小：只更新框体几何 */
export async function updateHotspotRect(
  input: UpdateHotspotRectInput,
): Promise<AdminActionResult<HotspotRow>> {
  try {
    await guardAdmin();

    const current = await prisma.hotspot.findUnique({ where: { hotspotId: input.hotspotId } });
    if (!current) return { ok: false, message: "Hotspot not found" };

    const rect = normalizeRect({ x: input.x, y: input.y, w: input.w, h: input.h });
    const bad = await assertRectValid(current.imageId, rect, input.hotspotId);
    if (bad) return { ok: false, message: bad };

    const updated = await prisma.hotspot.update({
      where: { hotspotId: input.hotspotId },
      data: { x: rect.x, y: rect.y, w: rect.w, h: rect.h },
    });
    invalidateHeroHotspots();

    return {
      ok: true,
      data: {
        hotspotId: updated.hotspotId,
        imageId: updated.imageId,
        hid: updated.hid,
        x: updated.x, y: updated.y, w: updated.w, h: updated.h,
        priority: updated.priority,
        isActive: updated.isActive,
        productNames: [],
        brandIds: [],
        bindings: {},
      },
    };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/**
 * L1 维度切换（替代原 Priority 字段语义）：二选一，切换时清空该热点全部选择。
 */
export async function setHotspotPriority(
  hotspotId: string,
  priority: HotspotPriorityValue,
): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    await prisma.$transaction([
      prisma.hotspot.update({ where: { hotspotId }, data: { priority } }),
      prisma.hotspotProduct.deleteMany({ where: { hotspotId } }),
      prisma.hotspotBrand.deleteMany({ where: { hotspotId } }),
      prisma.hotspotBinding.deleteMany({ where: { hotspotId } }),
    ]);
    invalidateHeroHotspots();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/**
 * L2 主维度多选：整体替换已选集合（BRAND_FIRST → 品牌；PRODUCT_FIRST → 产品），
 * 同时删除已不再选中项的分支绑定。
 */
export async function setHotspotSelection(
  hotspotId: string,
  ids: string[],
): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    const hotspot = await prisma.hotspot.findUnique({
      where: { hotspotId },
      select: { priority: true },
    });
    if (!hotspot) return { ok: false, message: "Hotspot not found" };

    const kind = bindingKind(hotspot.priority);
    const clean = [...new Set(ids.map((s) => s.trim()).filter(Boolean))];

    if (hotspot.priority === "BRAND_FIRST") {
      await prisma.$transaction([
        prisma.hotspotBrand.deleteMany({ where: { hotspotId } }),
        ...(clean.length
          ? [prisma.hotspotBrand.createMany({ data: clean.map((brandId) => ({ hotspotId, brandId })) })]
          : []),
        prisma.hotspotBinding.deleteMany({
          where: { hotspotId, primaryKind: kind, primaryId: { notIn: clean } },
        }),
      ]);
    } else {
      await prisma.$transaction([
        prisma.hotspotProduct.deleteMany({ where: { hotspotId } }),
        ...(clean.length
          ? [prisma.hotspotProduct.createMany({ data: clean.map((productName) => ({ hotspotId, productName })) })]
          : []),
        prisma.hotspotBinding.deleteMany({
          where: { hotspotId, primaryKind: kind, primaryId: { notIn: clean } },
        }),
      ]);
    }
    invalidateHeroHotspots();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/**
 * Product L3 分支绑定：整体替换焦点产品的品牌集合。
 * primaryId 为 productName；Brand 模式不配置分支绑定。
 */
export async function setHotspotBindings(
  hotspotId: string,
  primaryId: string,
  secondaryIds: string[],
): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    const hotspot = await prisma.hotspot.findUnique({
      where: { hotspotId },
      select: { priority: true },
    });
    if (!hotspot) return { ok: false, message: "Hotspot not found" };

    const kind = bindingKind(hotspot.priority);
    const primary = primaryId.trim();
    const secondary = [...new Set(secondaryIds.map((s) => s.trim()).filter(Boolean))];
    if (!primary) return { ok: false, message: "Primary id is required" };

    await prisma.$transaction([
      prisma.hotspotBinding.deleteMany({
        where: { hotspotId, primaryKind: kind, primaryId: primary },
      }),
      ...(secondary.length
        ? [prisma.hotspotBinding.createMany({
            data: secondary.map((secondaryId) => ({
              hotspotId,
              primaryKind: kind,
              primaryId: primary,
              secondaryId,
            })),
          })]
        : []),
    ]);
    invalidateHeroHotspots();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** 删除热点：硬删除，所有选择随级联一并清空 */
export async function deleteHotspot(hotspotId: string): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    await prisma.hotspot.delete({ where: { hotspotId } });
    invalidateHeroHotspots();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}
