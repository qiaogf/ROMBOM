import { getOrders } from "@/app/actions/orderActions";
import { getCurrentUserId } from "@/lib/auth";
import { ServiceUnavailable } from "@/components/ServiceUnavailable";
import { OrdersContent } from "./OrdersContent";
import { OrdersGuestPrompt } from "./OrdersGuestPrompt";

export const dynamic = "force-dynamic";

/**
 * Order 订单页 — 中间区域显示当前用户全部订单
 * 支付成功后各订单实时显示发货状态；View Details 查看型号/价格/金额详情
 */
export default async function OrdersPage() {
  const userId = await getCurrentUserId();

  if (!userId) {
    return (
      <div className="flex-1 min-h-0 overflow-y-scroll main-scrollbar">
        <div className="h-0.5 bg-amber-400 shrink-0"></div>
        <OrdersGuestPrompt />
      </div>
    );
  }

  let orders;
  try {
    orders = await getOrders();
  } catch (error) {
    // 数据库暂时不可用：显示重试入口，而不是让用户误以为订单全没了
    console.error("Load orders page error:", error);
    return (
      <ServiceUnavailable
        retryHref="/orders"
        message="We couldn't load your orders just now. Your orders are safe — please try again in a moment."
      />
    );
  }

  return <OrdersContent orders={orders} />;
}
