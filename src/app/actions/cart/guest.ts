"use server";

// Guest (not-logged-in) cart support — read-only price lookup + post-login merge.
// 游客购物车本体存放在浏览器 sessionStorage（components/cart/guest-cart.ts，仅当前会话有效），
// 服务端只负责：① 返回真实价格行供本地构造伪条目；② 登录后把本地行合并入库。

import { prisma } from "@/lib/prisma";
import { getCurrentUserId } from "@/lib/auth";
import { decimalToNumber } from "@/lib/price";
import { isValidIdFormat } from "@/lib/security";
import { isInStock } from "./shared";
import { addToCart, addToCartByModelPrice } from "./add";

/** ModelPrice 路径伪条目价格行（字段与 CartItemRelationsInput["modelPrice"] 对齐） */
interface GuestModelPriceData {
  modelPriceId: string;
  productName: string;
  model: string;
  unit: string;
  sellPrice: number;
  moq: number;
  condition: string | null;
  leadTime: string | null;
  thumbnail: string | null;
  /** 可自助下单结算（淡绿） */
  selfOrder: boolean;
  // ===== 规格参数（Datasheet 除外：资料下载仅注册用户可用）=====
  origin: string | null;
  certification: string | null;
  length: number | null;
  width: number | null;
  height: number | null;
  diameter: number | null;
  dimensionUnit: string | null;
  weight: number | null;
  packingWeight: number | null;
  weightUnit: string | null;
  batteryAttributes: string | null;
  /** 是否有资料（游客只拿布尔值，不拿地址） */
  hasDatasheet: boolean;
}

/** SupplierQuote 路径伪条目价格行 */
interface GuestQuoteData {
  productId: string;
  quoteId: string;
  product: { productName: string; model: string; unit: string; thumbnail: string | null };
  quote: {
    sellPrice: number;
    moq: number;
    leadTime: string | null;
  };
}

interface GuestLookupResult<T> {
  success: boolean;
  message: string;
  data?: T;
}

interface GuestMergeResult {
  success: boolean;
  merged: number;
  failed: number;
  message: string;
}

interface GuestMergeInput {
  productId?: string | null;
  quoteId?: string | null;
  modelPriceId?: string | null;
  quantity: number;
}

/** 游客按 ModelPrice 查价（校验同 addToCartByModelPrice：上架 + 可售库存） */
export async function getModelPriceForGuest(
  modelPriceId: string
): Promise<GuestLookupResult<GuestModelPriceData>> {
  try {
    if (!isValidIdFormat(modelPriceId)) {
      return { success: false, message: "Invalid model price ID" };
    }
    const mp = await prisma.modelPrice.findUnique({ where: { modelPriceId } });
    if (!mp || !mp.isActive) {
      return { success: false, message: "Product price not found or unavailable" };
    }
    if (mp.status !== "on_sale") {
      return { success: false, message: "Product is not on sale" };
    }
    // 售价为 0 的型号为询价商品：不可加购
    if (!(Number(mp.sellPrice) > 0)) {
      return { success: false, message: "Price on request. Please contact us for a quote." };
    }
    if (!isInStock(mp)) {
      return { success: false, message: "Product is currently out of stock" };
    }
    const selfOrder = mp.selfOrder === true;
    return {
      success: true,
      message: "OK",
      data: {
        modelPriceId: mp.modelPriceId,
        productName: mp.productName,
        model: mp.model,
        unit: mp.unit,
        sellPrice: decimalToNumber(mp.sellPrice),
        moq: mp.moq,
        condition: mp.condition,
        leadTime: mp.leadTime,
        thumbnail: mp.thumbnail,
        selfOrder: selfOrder === true,
        origin: mp.origin,
        certification: mp.certification,
        length: mp.length != null ? decimalToNumber(mp.length) : null,
        width: mp.width != null ? decimalToNumber(mp.width) : null,
        height: mp.height != null ? decimalToNumber(mp.height) : null,
        diameter: mp.diameter != null ? decimalToNumber(mp.diameter) : null,
        dimensionUnit: mp.dimensionUnit,
        weight: mp.weight != null ? decimalToNumber(mp.weight) : null,
        packingWeight: mp.packingWeight != null ? decimalToNumber(mp.packingWeight) : null,
        weightUnit: mp.weightUnit,
        batteryAttributes: mp.batteryAttributes,
        hasDatasheet: Boolean(mp.datasheetLink),
      },
    };
  } catch {
    return { success: false, message: "An error occurred while fetching product price" };
  }
}

/** 游客按 SupplierQuote 查价（校验同 addToCart：有效报价 + 产品上架 + 可售库存） */
export async function getQuoteForGuest(
  productId: string,
  quoteId: string
): Promise<GuestLookupResult<GuestQuoteData>> {
  try {
    if (!isValidIdFormat(productId) || !isValidIdFormat(quoteId)) {
      return { success: false, message: "Invalid product or quote ID" };
    }
    const quote = await prisma.supplierQuote.findUnique({
      where: { quoteId },
      include: { product: true },
    });
    if (!quote || !quote.isValid) {
      return { success: false, message: "Product quote not found or unavailable" };
    }
    if (quote.productId !== productId) {
      return { success: false, message: "Invalid product-quote combination" };
    }
    if (quote.product.status !== "on_sale") {
      return { success: false, message: "Product is not on sale" };
    }
    if (!isInStock(quote)) {
      return { success: false, message: "Product is currently out of stock" };
    }
    return {
      success: true,
      message: "OK",
      data: {
        productId: quote.productId,
        quoteId: quote.quoteId,
        product: {
          productName: quote.product.productName,
          model: quote.product.model,
          unit: quote.product.unit,
          thumbnail: quote.product.thumbnail,
        },
        quote: {
          sellPrice: decimalToNumber(quote.sellPrice),
          moq: quote.moq,
          leadTime: quote.leadTime,
        },
      },
    };
  } catch {
    return { success: false, message: "An error occurred while fetching product quote" };
  }
}

/**
 * 登录后合并游客购物车：逐行走既有 addToCart / addToCartByModelPrice
 * （自带 MOQ/库存/上限校验与同型号数量合并）。失效行跳过并在 failed 计数，
 * 不阻塞其余行入库。
 */
export async function mergeGuestCart(inputs: GuestMergeInput[]): Promise<GuestMergeResult> {
  try {
    const customerId = await getCurrentUserId();
    if (!customerId) {
      return { success: false, merged: 0, failed: inputs.length, message: "Please login first" };
    }
    if (!Array.isArray(inputs) || inputs.length === 0) {
      return { success: true, merged: 0, failed: 0, message: "Nothing to merge" };
    }

    let merged = 0;
    let failed = 0;
    for (const input of inputs.slice(0, 100)) {
      const quantity = Number.isInteger(input.quantity) && input.quantity >= 1 ? input.quantity : 1;
      let result;
      if (input.modelPriceId && input.quoteId) {
        failed++;
        continue;
      } else if (input.modelPriceId) {
        result = await addToCartByModelPrice(input.modelPriceId, quantity);
      } else if (input.productId && input.quoteId) {
        result = await addToCart(input.productId, input.quoteId, quantity);
      } else {
        result = null;
      }
      if (result && result.success) merged++;
      else failed++;
    }
    return {
      success: true,
      merged,
      failed,
      message: failed === 0 ? `Merged ${merged} item(s)` : `Merged ${merged}, skipped ${failed} unavailable item(s)`,
    };
  } catch {
    return { success: false, merged: 0, failed: inputs.length, message: "Failed to merge guest cart" };
  }
}
