import { NextRequest, NextResponse } from "next/server";
import { runPriceComparison } from "@/lib/price-compare";
import { releaseExpiredOrders } from "@/lib/order-lock";
import { cleanupStaleRegistrations } from "@/lib/email-verification";

/**
 * GET /api/cron/price-compare — 定时任务入口（每日 05:00 / 13:00 由 Windows 计划任务调用）
 *
 * 鉴权：?secret=xxx 或 Header x-cron-secret，需匹配环境变量 CRON_SECRET
 * 动作：① 比价择优（含过期报价失效）② 逾期未支付订单取消并释放库存
 *      ③ 清理超 24h 未完成邮箱验证的注册申请与过期令牌
 */
export const dynamic = "force-dynamic";

function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status });
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const secret = process.env.CRON_SECRET;
  const provided =
    req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret");

  if (!secret || provided !== secret) {
    return json({ success: false, error: "Unauthorized." }, 401);
  }

  const compare = await runPriceComparison();
  const released = await releaseExpiredOrders();
  // 注册清理失败不应影响比价 / 释放库存这两个主任务
  let registrations: unknown = null;
  try {
    registrations = await cleanupStaleRegistrations();
  } catch (error) {
    console.error("cleanupStaleRegistrations error:", error);
    registrations = { error: error instanceof Error ? error.message : "Unknown error" };
  }

  return json({ success: true, compare, released, registrations });
}
