import { NextRequest, NextResponse } from "next/server";
import { cleanupStaleRegistrations } from "@/lib/email-verification";

/**
 * GET /api/cron/cleanup-registrations — 未验证注册自动失效清理（手动 / 独立调度入口）
 *
 * 鉴权：?secret=xxx 或 Header x-cron-secret，需匹配环境变量 CRON_SECRET
 * 动作：① 删除超过 24 小时仍未完成邮箱验证的注册申请（三张账号表）
 *      ② 清理已过期的验证令牌
 *
 * 日常自动清理已并入 /api/cron/price-compare（每日定时），此入口用于手动补跑。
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

  try {
    const result = await cleanupStaleRegistrations();
    return json({ success: true, ...result });
  } catch (error) {
    console.error("cleanup-registrations error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return json({ success: false, error: message }, 500);
  }
}
