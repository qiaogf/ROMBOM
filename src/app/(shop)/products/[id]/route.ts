import { prisma } from "@/lib/prisma";
import legacyMap from "@/lib/legacy-product-map.json";

export const dynamic = "force-dynamic";

/**
 * 旧商品详情页（/products/{id}）兜底出口。
 * 型号已不再是独立页面：统一 301 跳到所属系列页，并用 ?focus={型号} 让前端滚动 + 高亮该行。
 * 优先用静态映射表（legacy-product-map.json，由存量 Product 一次性导出），
 * 避免依赖已下线的 Product 表；映射未命中时才回查数据库；
 * 都找不到（历史脏数据、已删除记录）302 回首页，避免留下死链。
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const mapped = (legacyMap as Record<string, string>)[id];
  if (mapped) {
    return new Response(null, { status: 301, headers: { Location: mapped } });
  }
  const { location, permanent } = await resolveLegacyProductLocation(id);
  return new Response(null, {
    status: permanent ? 301 : 302,
    headers: { Location: location },
  });
}

/** productId → 系列页地址（?focus=型号） */
async function resolveLegacyProductLocation(
  productId: string,
): Promise<{ location: string; permanent: boolean }> {
  try {
    const product = await prisma.product.findUnique({
      where: { productId },
      select: { model: true, categoryId: true, brandId: true },
    });
    if (!product) return { location: "/", permanent: false };

    // 型号 → 所属系列：优先取型号业务行上的系列归属（同一型号可能跨类目，限定同类目）
    const modelPrice = await prisma.modelPrice.findFirst({
      where: {
        model: product.model,
        categoryId: product.categoryId,
        seriesId: { not: null },
        isActive: true,
      },
      select: {
        model: true,
        series: { select: { slug: true, brand: { select: { slug: true } } } },
      },
      orderBy: [{ isWinnerPrice: "desc" }, { sortOrder: "asc" }],
    });

    // 兜底：该品牌在该类目下的第一个系列
    const series =
      modelPrice?.series ??
      (await prisma.series.findFirst({
        where: { brandId: product.brandId, categoryId: product.categoryId, isActive: true },
        select: { slug: true, brand: { select: { slug: true } } },
        orderBy: { sortOrder: "asc" },
      }));
    if (!series) return { location: "/", permanent: false };

    const model = modelPrice?.model ?? product.model;
    return {
      location: `/brand/${series.brand.slug}/${encodeURIComponent(series.slug)}?focus=${encodeURIComponent(model)}`,
      permanent: true,
    };
  } catch {
    // 数据库异常时不缓存这次跳转，下次请求重新解析
    return { location: "/", permanent: false };
  }
}
