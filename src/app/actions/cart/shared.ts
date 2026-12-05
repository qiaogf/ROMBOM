// Cart shared helpers — pure functions used by queries.ts and mutations.ts.
// No "use server" directive: this module exports sync helpers, which are forbidden in
// server-action modules. The "use server" boundary lives in queries.ts / mutations.ts.

import { toCartItemDisplayList, computeCartTotals } from "@/lib/cart-display";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/../prisma/generated/client";
import type { CartActionResult, CartItemWithProduct, CartWithItems } from "./types";

export const MAX_QUANTITY_PER_ITEM = 9999;
export const MAX_CART_ITEMS = 100;

export function validateItemId(itemId: string): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(itemId) && itemId.length <= 255;
}

export function validateQuantity(quantity: number): boolean {
  return Number.isInteger(quantity) && quantity >= 1 && quantity <= MAX_QUANTITY_PER_ITEM;
}

/** 通用可购性校验：Leadtime 统一字段语义，仅 "Out of Stock" 不可加购（SupplierQuote/ModelPrice 结构兼容） */
export function isInStock(item: { leadTime: string | null }): boolean {
  const t = item.leadTime?.trim().toLowerCase() ?? "";
  return !t.includes("out of stock");
}

/** 计算 cart items 的总数与总金额（双路径） */
export function calcTotals(items: CartItemWithProduct[]): { totalQuantity: number; totalAmount: number } {
  const { totalItems, totalAmount } = computeCartTotals(toCartItemDisplayList(items));
  return { totalQuantity: totalItems, totalAmount };
}

/** 递归将 Prisma Decimal 转为 number，避免服务端→客户端序列化报错 */
export function serializeCartDecimals<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (obj instanceof Date) return obj;
  const objAny = obj as unknown as { toNumber?: () => number };
  if (typeof objAny.toNumber === "function") {
    return objAny.toNumber() as unknown as T;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => serializeCartDecimals(item)) as unknown as T;
  }
  if (typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as unknown as Record<string, unknown>)) {
      result[key] = serializeCartDecimals(value);
    }
    return result as T;
  }
  return obj;
}

/** 事务内重读购物车（含条目关系）—— add / update / remove 共用同一张 include 图 */
export async function reloadCartInTx(
  tx: Prisma.TransactionClient,
  customerId: string
): Promise<CartWithItems | null> {
  return (await tx.cart.findFirst({
    where: { customerId },
    include: {
      items: {
        include: {
          product: { include: { category: true } },
          supplierQuote: true,
          modelPrice: true,
        },
      },
    },
  })) as unknown as CartWithItems | null;
}

/** 加购目标：旧业务（报价行）走 productId + quoteId，新业务（型号行）只走 modelPriceId */
export type CartAddTarget =
  | { productId: string; quoteId: string }
  | { modelPriceId: string };

/**
 * 事务内完成加购：建车 → 同条目合并数量 / 新条目插入 → 重读整车。
 * 两条加购路径（SupplierQuote / ModelPrice）的合并与上限校验共用这一份实现，
 * 只在调用前做各自的入参与业务校验。
 */
export async function addItemToCart(
  customerId: string,
  target: CartAddTarget,
  quantity: number
): Promise<CartActionResult> {
  return (await prisma.$transaction(async (tx) => {
    let cart = await tx.cart.findFirst({ where: { customerId } });
    if (!cart) {
      cart = await tx.cart.create({ data: { customerId } });
    }

    const existingItem =
      "quoteId" in target
        ? await tx.cartItem.findUnique({
            where: { cartId_quoteId: { cartId: cart.cartId, quoteId: target.quoteId } },
          })
        : await tx.cartItem.findUnique({
            where: { cartId_modelPriceId: { cartId: cart.cartId, modelPriceId: target.modelPriceId } },
          });

    if (existingItem) {
      const newQuantity = existingItem.quantity + quantity;
      if (newQuantity > MAX_QUANTITY_PER_ITEM) {
        return { success: false, message: `Maximum quantity per item is ${MAX_QUANTITY_PER_ITEM}` };
      }

      await tx.cartItem.update({
        where: { itemId: existingItem.itemId },
        data: { quantity: newQuantity },
      });
    } else {
      const itemCount = await tx.cartItem.count({ where: { cartId: cart.cartId } });
      if (itemCount >= MAX_CART_ITEMS) {
        return { success: false, message: `Cart is full (maximum ${MAX_CART_ITEMS} items)` };
      }

      await tx.cartItem.create({
        data:
          "quoteId" in target
            ? { cartId: cart.cartId, quoteId: target.quoteId, productId: target.productId, quantity }
            : { cartId: cart.cartId, modelPriceId: target.modelPriceId, quantity },
      });
    }

    const updatedCart = (await reloadCartInTx(tx, customerId))!;
    const { totalQuantity, totalAmount } = calcTotals(updatedCart.items);

    return {
      success: true,
      message: `Added ${quantity} item(s) to cart`,
      cart: serializeCartDecimals(updatedCart),
      totalQuantity,
      totalAmount,
    };
  })) as CartActionResult;
}
