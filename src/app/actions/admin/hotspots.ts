"use server";

import { prisma } from "@/lib/prisma";
import { getAdminSession } from "@/lib/auth-admin";
import { buildSectionAnchors } from "@/lib/section-anchor";
import { revalidateTag } from "next/cache";
import { writeFile, mkdir, unlink } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";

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
  productNames: string[];
  brandIds: string[];
  seriesIds: string[];
}

export interface BrandOption { brandId: string; brandName: string; }
export interface CascadeOptions {
  products: string[];
  brands: BrandOption[];
}

export interface HotspotSelection {
  productNames: string[];
  brandIds: string[];
  seriesIds: string[];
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

/**
 * 按 Priority 归一化选择：两级菜单只能由其中一个维度驱动
 *   BRAND_FIRST   → 只用品牌
 *   PRODUCT_FIRST → 只用产品
 * Series 不在后台配置（前台按 产品 + 品牌 自动推导）
 */
function normalizeSelection(
  priority: HotspotPriorityValue,
  sel: HotspotSelection,
): HotspotSelection {
  return priority === "BRAND_FIRST"
    ? { productNames: [], brandIds: sel.brandIds, seriesIds: [] }
    : { productNames: sel.productNames, brandIds: [], seriesIds: [] };
}

/** 同步多选关联（先删后建） */
async function replaceSelections(hotspotId: string, sel: HotspotSelection): Promise<void> {
  const productNames = [...new Set(sel.productNames.map((s) => s.trim()).filter(Boolean))];
  const brandIds = [...new Set(sel.brandIds.filter(Boolean))];
  const seriesIds = [...new Set(sel.seriesIds.filter(Boolean))];

  await prisma.$transaction([
    prisma.hotspotProduct.deleteMany({ where: { hotspotId } }),
    prisma.hotspotBrand.deleteMany({ where: { hotspotId } }),
    prisma.hotspotSeries.deleteMany({ where: { hotspotId } }),
    ...(productNames.length
      ? [prisma.hotspotProduct.createMany({ data: productNames.map((p) => ({ hotspotId, productName: p })) })]
      : []),
    ...(brandIds.length
      ? [prisma.hotspotBrand.createMany({ data: brandIds.map((b) => ({ hotspotId, brandId: b })) })]
      : []),
    ...(seriesIds.length
      ? [prisma.hotspotSeries.createMany({ data: seriesIds.map((s) => ({ hotspotId, seriesId: s })) })]
      : []),
  ]);
}

// =================================================================
// Reads — images
// =================================================================

export async function listImages(): Promise<HotspotImageRow[]> {
  await guardAdmin();
  return prisma.hotspotImage.findMany({ orderBy: { createdAt: "desc" } });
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
    orderBy: { createdAt: "asc" },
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
      series: { select: { seriesId: true } },
    },
    orderBy: { hid: "asc" },
  });
  return rows.map((r) => ({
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
    seriesIds: r.series.map((s) => s.seriesId),
  }));
}

// =================================================================
// Reads — cascade options
// 全部基于真实数据：Product = ModelPrice.productName
// 传入已选条件时做交集收敛；未传则该层不限
// =================================================================

export async function getCascadeOptions(input: {
  productNames?: string[];
  brandIds?: string[];
} = {}): Promise<CascadeOptions> {
  await guardAdmin();

  const productFilter = (input.productNames ?? []).filter(Boolean);
  const brandFilter = (input.brandIds ?? []).filter(Boolean);

  // Product 与 Brand 两组选项互不依赖，可并行查询；Series 已由前台自动推导，不再查询
  const [productGroups, brandRows] = await Promise.all([
    prisma.modelPrice.groupBy({
      by: ["productName"],
      where: {
        isActive: true,
        status: "on_sale",
        ...(brandFilter.length ? { brandId: { in: brandFilter } } : {}),
      },
    }),
    prisma.modelPrice.findMany({
      where: {
        isActive: true,
        status: "on_sale",
        ...(productFilter.length ? { productName: { in: productFilter } } : {}),
      },
      select: { brandId: true },
      distinct: ["brandId"],
    }),
  ]);

  const products = productGroups
    .map((g) => g.productName)
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  const brandIdsFound = brandRows.map((b) => b.brandId).filter(Boolean) as string[];
  const brands = brandIdsFound.length
    ? await prisma.brand.findMany({
        where: { brandId: { in: brandIdsFound }, isActive: true },
        select: { brandId: true, brandName: true },
        orderBy: { brandName: "asc" },
      })
    : [];

  return { products, brands };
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

    const dir = path.join(process.cwd(), "public", "images", "hotspot");
    await mkdir(dir, { recursive: true });
    const filename = `${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
    const abs = path.join(dir, filename);
    await writeFile(abs, bytes);

    const imagePath = `/images/hotspot/${filename}`;
    const row = await prisma.hotspotImage.create({
      data: {
        name: name.trim() || filename,
        imagePath,
        width: 0,
        height: 0,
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

export async function deleteImage(imageId: string): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    const img = await prisma.hotspotImage.findUnique({ where: { imageId } });
    if (!img) return { ok: false, message: "Image not found" };

    if (img.imagePath.startsWith("/images/hotspot/")) {
      const abs = path.join(process.cwd(), "public", img.imagePath);
      try { await unlink(abs); } catch {}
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

export interface CreateHotspotInput extends HotspotSelection {
  imageId: string;
  x: number; y: number; w: number; h: number;
  priority?: HotspotPriorityValue;
}

export async function createHotspot(
  input: CreateHotspotInput,
): Promise<AdminActionResult<HotspotRow>> {
  try {
    await guardAdmin();

    const rect: Rect = {
      x: clamp(input.x, 0, 100),
      y: clamp(input.y, 0, 100),
      w: clamp(input.w, 0.1, 100),
      h: clamp(input.h, 0.1, 100),
    };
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

    const priority = input.priority ?? "BRAND_FIRST";
    const selection = normalizeSelection(priority, input);

    const created = await prisma.hotspot.create({
      data: {
        imageId: input.imageId,
        hid,
        x: rect.x, y: rect.y, w: rect.w, h: rect.h,
        priority,
      },
    });
    await replaceSelections(created.hotspotId, selection);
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
        productNames: selection.productNames,
        brandIds: selection.brandIds,
        seriesIds: selection.seriesIds,
      },
    };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export interface UpdateHotspotInput extends HotspotSelection {
  hotspotId: string;
  x: number; y: number; w: number; h: number;
  priority: HotspotPriorityValue;
}

export async function updateHotspot(
  input: UpdateHotspotInput,
): Promise<AdminActionResult<HotspotRow>> {
  try {
    await guardAdmin();

    const current = await prisma.hotspot.findUnique({ where: { hotspotId: input.hotspotId } });
    if (!current) return { ok: false, message: "Hotspot not found" };

    const rect: Rect = {
      x: clamp(input.x, 0, 100),
      y: clamp(input.y, 0, 100),
      w: clamp(input.w, 0.1, 100),
      h: clamp(input.h, 0.1, 100),
    };
    const bad = await assertRectValid(current.imageId, rect, input.hotspotId);
    if (bad) return { ok: false, message: bad };

    const selection = normalizeSelection(input.priority, input);

    const updated = await prisma.hotspot.update({
      where: { hotspotId: input.hotspotId },
      data: {
        x: rect.x, y: rect.y, w: rect.w, h: rect.h,
        priority: input.priority,
      },
    });
    await replaceSelections(input.hotspotId, selection);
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
        productNames: selection.productNames,
        brandIds: selection.brandIds,
        seriesIds: selection.seriesIds,
      },
    };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** 软删除 — 只把 isActive 置 false，图片与关联数据保留 */
export async function deleteHotspot(hotspotId: string): Promise<AdminActionResult> {
  try {
    await guardAdmin();
    await prisma.hotspot.update({
      where: { hotspotId },
      data: { isActive: false },
    });
    invalidateHeroHotspots();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}
