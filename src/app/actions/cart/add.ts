"use server";

// Cart add actions — addToCart (SupplierQuote path) + addToCartByModelPrice (ModelPrice path).
// Both keep their own validation then delegate the cart transaction to shared.ts.

import { prisma } from "@/lib/prisma";
import { getCurrentUserId } from "@/lib/auth";
import { isValidIdFormat } from "@/lib/security";
import type { CartActionResult } from "./types";
import { validateQuantity, isInStock, addItemToCart } from "./shared";

export async function addToCart(productId: string, quoteId: string, quantity: number = 1): Promise<CartActionResult> {
  try {
    if (!isValidIdFormat(productId)) {
      return { success: false, message: "Invalid product ID" };
    }

    if (!isValidIdFormat(quoteId)) {
      return { success: false, message: "Invalid quote ID" };
    }

    if (!validateQuantity(quantity)) {
      return { success: false, message: "Quantity must be a positive integer (1-9999)" };
    }

    const customerId = await getCurrentUserId();
    if (!customerId) {
      return { success: false, message: "Please login to add items to cart" };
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

    if (quote.moq > 1 && quantity < quote.moq) {
      return { success: false, message: `Minimum order quantity is ${quote.moq}` };
    }

    const txResult = await addItemToCart(customerId, { productId, quoteId }, quantity);

    return txResult;
  } catch (error) {
    console.error("Add to cart error:", error);
    return { success: false, message: "An error occurred while adding item to cart" };
  }
}

/**
 * 按 ModelPrice 加购（新业务路径）
 *
 * 与 addToCart 的差异：
 *   - 入参只需 modelPriceId，无需 productId/quoteId
 *   - 唯一约束走 @@unique([cartId, modelPriceId])
 *   - 价格与 MOQ 直接从 ModelPrice 表读取
 *
 * 与 addToCart 的共同点：
 *   - 同样校验 customerId / quantity / 库存 / MOQ
 *   - 同样合并相同型号条目
 *   - 同样返回完整 CartWithItems
 */
export async function addToCartByModelPrice(
  modelPriceId: string,
  quantity: number = 1
): Promise<CartActionResult> {
  try {
    if (!isValidIdFormat(modelPriceId)) {
      return { success: false, message: "Invalid model price ID" };
    }

    if (!validateQuantity(quantity)) {
      return { success: false, message: "Quantity must be a positive integer (1-9999)" };
    }

    const customerId = await getCurrentUserId();
    if (!customerId) {
      return { success: false, message: "Please login to add items to cart" };
    }

    const modelPrice = await prisma.modelPrice.findUnique({
      where: { modelPriceId },
    });

    if (!modelPrice || !modelPrice.isActive) {
      return { success: false, message: "Model price not found or unavailable" };
    }

    if (modelPrice.status !== "on_sale") {
      return { success: false, message: "Product is not on sale" };
    }

    // 售价为 0 的型号为询价商品：前台展示 Inquiry 且不可加购
    if (!(Number(modelPrice.sellPrice) > 0)) {
      return { success: false, message: "Price on request. Please contact us for a quote." };
    }

    if (!isInStock(modelPrice)) {
      return { success: false, message: "Product is currently out of stock" };
    }

    if (modelPrice.moq > 1 && quantity < modelPrice.moq) {
      return { success: false, message: `Minimum order quantity is ${modelPrice.moq}` };
    }

    const txResult = await addItemToCart(customerId, { modelPriceId }, quantity);

    return txResult;
  } catch (error) {
    console.error("Add to cart by model price error:", error);
    return { success: false, message: "An error occurred while adding item to cart" };
  }
}
