// Shared helpers for catalog mutation sub-modules (NOT a server-action module:
// exports sync helpers, so must not carry "use server").

import { revalidatePath, revalidateTag, updateTag } from "next/cache";

// ── 工具：slugify（与 lib/db/types 共用同一份实现） ──
export { slugify } from "@/lib/db/types";

// 类目/品牌/系列变更（含删除）后，让前台导航、类目页与首页热点菜单立即读取新数据。
// 首页热点菜单由 Product/Brand/Series 归属构建，故同时失效 hero-hotspots 缓存，
// 否则删品牌/系列后首页菜单最长 1 小时仍展示已删内容。
export function refreshCatalogCache(): void {
  updateTag("catalog");
  revalidateTag("hero-hotspots", { expire: 0 });
  revalidatePath("/", "layout");
}

// 确保 slug 唯一（针对任意表的 slug 字段）
export async function ensureUniqueSlug(
  baseSlug: string,
  findUnique: (where: { slug: string }) => Promise<unknown>,
): Promise<string> {
  let candidate = baseSlug;
  let i = 2;
  while (await findUnique({ slug: candidate })) {
    candidate = `${baseSlug}-${i}`;
    i++;
  }
  return candidate;
}
