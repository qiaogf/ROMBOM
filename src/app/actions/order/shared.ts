// Shared types, constants, and pure helpers for order actions.
// Imported by both queries.ts and mutations.ts.

import type { SalesOrder, SalesOrderItem, ModelPrice } from "@/../prisma/generated/client";
import { toNumber, serializeDecimals } from "@/lib/db/types";

export { toNumber, serializeDecimals };

export interface OrderActionResult {
  success: boolean;
  message: string;
  order?: OrderWithItems;
}

export type OrderWithItems = SalesOrder & {
  items: (SalesOrderItem & { modelPrice?: ModelPrice | null })[];
};

export interface CreateOrderData {
  shippingCountry: string;
  shippingCity?: string;
  shippingAddress?: string;
  shippingZip?: string;
  shippingName?: string;
  shippingPhone?: string;
  paymentMethod?: string;
  notes?: string;
  shippingCost?: string | number;
  taxAmount?: string | number;
  /** 部分支付：标记哪些组件本次支付。默认全付 */
  paySubtotal?: boolean;
  payShipping?: boolean;
  payTax?: boolean;
}

