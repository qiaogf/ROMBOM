// Shared types and utility functions for db query modules.

// ============ 类型定义 ============

export interface Category {
  id: string;
  name: string;
  description: string | null;
  slug: string;
}

export interface Brand {
  id: string;
  name: string;
  description: string | null;
  slug: string;
}

export interface Product {
  id: string;
  /** 默认有效报价 ID，加购时传给 cartActions.addToCart */
  quoteId: string;
  name: string;
  model: string;
  description: string | null;
  unit: string;
  price: number;
  /** 最小起订量（来自有效报价），价格表数量输入以此为下限 */
  moq: number;
  /** Product Condition（来自 ModelPrice.condition，CSV 导入的自由文本） */
  condition?: string | null;
  /** Leadtime 统一文本：In Stock（现货）/ Out of Stock（缺货）/ 交期文本；null/空 视同 In Stock */
  leadTime: string | null;
  categoryId: string;
  brandId: string;
  seriesName: string | null;
  seriesDesc: string | null;
  /** 比价优胜标记：lowest=最低价 / fastest=最快交期 / both=同一行双优胜 */
  priceTag?: "lowest" | "fastest" | "both" | null;
  /** 弹窗文字（价格表非空时覆盖产品表同型号）；三项全空则前台不展示弹窗 */
  popupText?: string | null;
  /** 弹窗图片链接 */
  popupImage?: string | null;
  /** 弹窗视频链接 */
  popupVideo?: string | null;
  /** 非会员：原本有图片/视频但已被隐藏，前台展示"仅会员可见"提示 */
  popupMediaLocked?: boolean;
}

export interface SeriesGroup {
  seriesName: string;
  seriesSlug: string;
  seriesDesc: string | null;
  products: Product[];
}

/** 类目页分组：一个关联品牌 + 该品牌在此类目下按系列分组的型号产品 */
export interface BrandProductsGroup {
  brand: Brand;
  seriesGroups: SeriesGroup[];
}

/** 品牌页分组：一个关联类目 + 该品牌在此类目下按系列分组的型号产品 */
export interface CategoryProductsGroup {
  category: Category;
  seriesGroups: SeriesGroup[];
}

// ============ 工具函数 ============

/** 系列名 → URL slug（与导入路由保持一致） */
export function slugify(input: string): string {
  return input.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** 将 Prisma Decimal 转换为 number */
export function toNumber(value: { toNumber: () => number } | string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number") return value;
  if (typeof value === "string") return parseFloat(value) || 0;
  if (typeof value.toNumber === "function") return value.toNumber();
  return 0;
}

/** 递归将 Prisma Decimal 转为 number，避免服务端→客户端序列化报错 */
export function serializeDecimals<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (obj instanceof Date) return obj;
  const objAny = obj as unknown as { toNumber?: () => number };
  if (typeof objAny.toNumber === "function") {
    return objAny.toNumber() as unknown as T;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => serializeDecimals(item)) as unknown as T;
  }
  if (typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as unknown as Record<string, unknown>)) {
      result[key] = serializeDecimals(value);
    }
    return result as T;
  }
  return obj;
}
