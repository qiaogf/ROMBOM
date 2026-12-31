import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/cron/cleanup-registrations — 未验证注册自动失效清理
 *
 * 鉴权：?secret=xxx 或 Header x-cron-secret，需匹配环境变量 CRON_SECRET
 * 动作：① 删除超过 24 小时仍未完成邮箱验证的注册申请（三张账号表）
 *      ② 清理已过期的验证令牌
 *
 * 只清理「无任何业务数据」的账号：名下已有订单 / 品牌 / 报价 / 导入批次的记录
 * 会被跳过（外键 RESTRICT，也避免误删历史数据）。
 */
export const dynamic = "force-dynamic";

/** 注册申请有效期：与验证链接 24h 一致 */
const CLEANUP_AFTER_MS = 24 * 60 * 60 * 1000;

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

  const now = new Date();
  const cutoff = new Date(now.getTime() - CLEANUP_AFTER_MS);

  try {
    // ── 1. 过期的验证令牌 ──
    const expiredTokens = await prisma.emailVerificationToken.deleteMany({
      where: { expiresAt: { lt: now } },
    });

    // ── 2. 未验证的买家（无订单才删；Cart/Session 级联删除）──
    const customers = await prisma.customer.findMany({
      where: {
        emailVerifiedAt: null,
        createdAt: { lt: cutoff },
        salesOrders: { none: {} },
      },
      select: { customerId: true },
    });
    const customerIds = customers.map((c) => c.customerId);
    const deletedCustomers = customerIds.length
      ? (
          await prisma.customer.deleteMany({
            where: { customerId: { in: customerIds } },
          })
        ).count
      : 0;

    // ── 3. 未验证的供应商（名下无品牌/报价/型号/订单/批次才删）──
    const suppliers = await prisma.supplier.findMany({
      where: {
        emailVerifiedAt: null,
        createdAt: { lt: cutoff },
        brands: { none: {} },
        supplierQuotes: { none: {} },
        modelPrices: { none: {} },
        importBatches: { none: {} },
        purchaseOrders: { none: {} },
      },
      select: { supplierId: true },
    });
    const supplierIds = suppliers.map((s) => s.supplierId);
    const deletedSuppliers = supplierIds.length
      ? (
          await prisma.supplier.deleteMany({
            where: { supplierId: { in: supplierIds } },
          })
        ).count
      : 0;

    // ── 4. 未验证的工程师/管理者（无导入批次才删）──
    const admins = await prisma.adminUser.findMany({
      where: {
        emailVerifiedAt: null,
        createdAt: { lt: cutoff },
        importBatches: { none: {} },
        approvedBatches: { none: {} },
      },
      select: { adminId: true },
    });
    const adminIds = admins.map((a) => a.adminId);
    const deletedAdmins = adminIds.length
      ? (
          await prisma.adminUser.deleteMany({
            where: { adminId: { in: adminIds } },
          })
        ).count
      : 0;

    return json({
      success: true,
      cutoff: cutoff.toISOString(),
      expiredTokens: expiredTokens.count,
      deletedCustomers,
      deletedSuppliers,
      deletedAdmins,
    });
  } catch (error) {
    console.error("cleanup-registrations error:", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return json({ success: false, error: message }, 500);
  }
}
