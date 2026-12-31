/**
 * 注册邮箱验证 — 一次性令牌的签发 / 发信 / 消费。
 *
 * 流程：注册 → 建号（emailVerifiedAt 为空、isActive=false）→ 发验证邮件
 *      （链接 24 小时有效、只能用一次）→ 用户点击 /auth/verify-email 消费令牌
 *      → Buyer 自动激活并成为会员；Supplier / Engineer 转「待管理员审批」。
 *
 * 库里只存 tokenHash（SHA-256），明文 token 仅存在于邮件链接中。
 */
import { randomBytes, createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { prisma } from "./prisma";

/** 验证链接有效期 24 小时（与自动清理窗口一致） */
export const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
/** 同一邮箱重发冷却，避免被当作发信工具 */
const RESEND_COOLDOWN_MS = 60 * 1000;

export type SignupRole = "buyer" | "supplier" | "engineer";

export interface VerifyResult {
  ok: boolean;
  message: string;
  email?: string;
  role?: SignupRole;
}

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function appUrl(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://mrobom.com";
  return raw.replace(/\/+$/, "");
}

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim().length > 0 ? v.trim() : undefined;
}

const ROLE_LABEL: Record<SignupRole, string> = {
  buyer: "Buyer",
  supplier: "Supplier",
  engineer: "Engineer",
};

/** 各身份验证成功后的提示语（幂等重访 / 首次成功共用） */
function successMessage(role: SignupRole): string {
  return role === "buyer"
    ? "Email verified. Your buyer account is now active with full membership access — you can log in."
    : "Email verified. Your application is now pending super-admin approval — you can log in once it is approved.";
}

/** 账号是否已完成邮箱验证（用于链接被重复打开时的幂等判定） */
async function isAccountVerified(email: string, role: SignupRole): Promise<boolean> {
  if (role === "buyer") {
    const c = await prisma.customer.findUnique({
      where: { email },
      select: { emailVerifiedAt: true },
    });
    return !!c?.emailVerifiedAt;
  }
  if (role === "supplier") {
    const s = await prisma.supplier.findUnique({
      where: { email },
      select: { emailVerifiedAt: true },
    });
    return !!s?.emailVerifiedAt;
  }
  const a = await prisma.adminUser.findUnique({
    where: { email },
    select: { emailVerifiedAt: true },
  });
  return !!a?.emailVerifiedAt;
}

/** 发送验证邮件；SMTP 未配置时返回失败但不抛错（账号已建好，可稍后重发） */
async function sendVerificationMail(
  email: string,
  role: SignupRole,
  rawToken: string
): Promise<{ sent: boolean; error?: string }> {
  const host = env("SMTP_HOST");
  const user = env("SMTP_USER");
  const pass = env("SMTP_PASS");

  if (!host || !user || !pass) {
    return { sent: false, error: "Email service is not configured." };
  }

  const port = Number.parseInt(env("SMTP_PORT") ?? "587", 10);
  const secure = port === 465;
  const fromEmail = env("INQUIRY_FROM_EMAIL") ?? user;
  const link = `${appUrl()}/auth/verify-email?token=${rawToken}`;
  const label = ROLE_LABEL[role];

  const text =
    `Welcome to ROMBOM.\n\n` +
    `Please verify your email address to continue your ${label} registration:\n${link}\n\n` +
    `This link expires in 24 hours and can only be used once.\n` +
    `If you did not create this account, please ignore this email.`;

  const html =
    `<p>Welcome to ROMBOM.</p>` +
    `<p>Please verify your email address to continue your <strong>${label}</strong> registration:</p>` +
    `<p><a href="${link}" target="_blank" rel="noopener">Verify my email address</a></p>` +
    `<p style="color:#666">Or paste this link into your browser:<br>${link}</p>` +
    `<p style="color:#666">This link expires in 24 hours and can only be used once.<br>` +
    `If you did not create this account, please ignore this email.</p>`;

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
    });
    await transporter.sendMail({
      from: fromEmail,
      to: email,
      subject: "Verify your ROMBOM account email",
      text,
      html,
    });
    return { sent: true };
  } catch (error) {
    console.error("sendVerificationMail error:", error);
    return { sent: false, error: "Failed to send the verification email." };
  }
}

/**
 * 签发新令牌并发信：同一邮箱只保留一条未使用链接（旧的直接删除，旧邮件立即失效）。
 */
export async function issueVerificationEmail(
  email: string,
  role: SignupRole
): Promise<{ sent: boolean; error?: string }> {
  const normalized = email.trim().toLowerCase();
  const rawToken = randomBytes(32).toString("hex");

  await prisma.emailVerificationToken.deleteMany({
    where: { email: normalized, usedAt: null },
  });
  await prisma.emailVerificationToken.create({
    data: {
      tokenHash: hashToken(rawToken),
      email: normalized,
      role,
      expiresAt: new Date(Date.now() + VERIFICATION_TTL_MS),
    },
  });

  return sendVerificationMail(normalized, role, rawToken);
}

/** 按邮箱重发（只对「已注册但未验证」的账号生效，其余静默成功，避免邮箱枚举） */
export async function resendVerificationEmail(
  emailRaw: string
): Promise<{ ok: boolean; message: string; cooldownSeconds?: number }> {
  const email = emailRaw.trim().toLowerCase();

  const [customer, supplier, admin] = await Promise.all([
    prisma.customer.findUnique({
      where: { email },
      select: { emailVerifiedAt: true },
    }),
    prisma.supplier.findUnique({
      where: { email },
      select: { emailVerifiedAt: true },
    }),
    prisma.adminUser.findUnique({
      where: { email },
      select: { emailVerifiedAt: true },
    }),
  ]);

  const role: SignupRole | null =
    customer && !customer.emailVerifiedAt
      ? "buyer"
      : supplier && !supplier.emailVerifiedAt
        ? "supplier"
        : admin && !admin.emailVerifiedAt
          ? "engineer"
          : null;

  const genericOk =
    "If this email belongs to an account awaiting verification, a new verification link has been sent.";

  if (!role) return { ok: true, message: genericOk };

  const last = await prisma.emailVerificationToken.findFirst({
    where: { email },
    orderBy: { lastSentAt: "desc" },
    select: { lastSentAt: true },
  });
  if (last) {
    const elapsed = Date.now() - last.lastSentAt.getTime();
    if (elapsed < RESEND_COOLDOWN_MS) {
      const wait = Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000);
      return {
        ok: false,
        message: `Please wait ${wait}s before requesting another verification email.`,
        cooldownSeconds: wait,
      };
    }
  }

  const result = await issueVerificationEmail(email, role);
  if (!result.sent) {
    return { ok: false, message: result.error ?? "Failed to send the verification email." };
  }
  return { ok: true, message: genericOk };
}

/**
 * 消费验证令牌：标记已用 → 按身份分流。
 * Buyer：自动激活 + 会员权限；Supplier / Engineer：仅标记邮箱已验证，等管理员审批。
 */
export async function verifyRegistrationToken(rawToken: string): Promise<VerifyResult> {
  const token = (rawToken ?? "").trim();
  if (!token) {
    return { ok: false, message: "The verification link is missing its token." };
  }

  const record = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash: hashToken(token) },
  });
  if (!record) {
    return { ok: false, message: "This verification link is invalid." };
  }
  if (record.usedAt) {
    // 幂等：刷新页面 / 重复点开同一链接时，只要账号已验证就仍按成功展示
    if (await isAccountVerified(record.email, record.role)) {
      return {
        ok: true,
        email: record.email,
        role: record.role,
        message: successMessage(record.role),
      };
    }
    return {
      ok: false,
      message: "This verification link has already been used. Please log in or request a new one.",
    };
  }
  if (record.expiresAt < new Date()) {
    return {
      ok: false,
      message: "This verification link has expired (valid for 24 hours). Please request a new one.",
    };
  }

  // 先标记已用：并发点击时只有一次能通过
  const consumed = await prisma.emailVerificationToken.updateMany({
    where: { tokenId: record.tokenId, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (consumed.count === 0) {
    return {
      ok: await isAccountVerified(record.email, record.role),
      email: record.email,
      role: record.role,
      message: successMessage(record.role),
    };
  }

  const now = new Date();

  if (record.role === "buyer") {
    const updated = await prisma.customer.updateMany({
      where: { email: record.email },
      data: { emailVerifiedAt: now, isActive: true, membershipStatus: "approved" },
    });
    if (updated.count === 0) {
      return { ok: false, message: "The account for this link no longer exists." };
    }
    return {
      ok: true,
      email: record.email,
      role: record.role,
      message: successMessage(record.role),
    };
  }

  if (record.role === "supplier") {
    const updated = await prisma.supplier.updateMany({
      where: { email: record.email },
      data: { emailVerifiedAt: now },
    });
    if (updated.count === 0) {
      return { ok: false, message: "The account for this link no longer exists." };
    }
  } else {
    const updated = await prisma.adminUser.updateMany({
      where: { email: record.email },
      data: { emailVerifiedAt: now },
    });
    if (updated.count === 0) {
      return { ok: false, message: "The account for this link no longer exists." };
    }
  }

  return {
    ok: true,
    email: record.email,
    role: record.role,
    message: successMessage(record.role),
  };
}

export interface RegistrationCleanupResult {
  cutoff: string;
  expiredTokens: number;
  deletedCustomers: number;
  deletedSuppliers: number;
  deletedAdmins: number;
}

/**
 * 兜底清理：超过 24 小时仍未完成邮箱验证的注册申请自动失效。
 *
 * 只删「无任何业务数据」的账号：名下已有订单 / 品牌 / 报价 / 导入批次的记录会被跳过
 * （既满足外键 RESTRICT，也避免误删历史数据）。
 * 由 /api/cron/price-compare（每日定时）与 /api/cron/cleanup-registrations（手动）调用。
 */
export async function cleanupStaleRegistrations(): Promise<RegistrationCleanupResult> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - VERIFICATION_TTL_MS);

  // 1. 过期的验证令牌
  const expiredTokens = await prisma.emailVerificationToken.deleteMany({
    where: { expiresAt: { lt: now } },
  });

  // 2. 未验证的买家（无订单才删；Cart / Session 级联删除）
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

  // 3. 未验证的供应商（名下无品牌 / 报价 / 型号 / 订单 / 批次才删）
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

  // 4. 未验证的工程师 / 管理者（无导入批次才删）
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

  return {
    cutoff: cutoff.toISOString(),
    expiredTokens: expiredTokens.count,
    deletedCustomers,
    deletedSuppliers,
    deletedAdmins,
  };
}
