import { cookies } from "next/headers";
import { cache } from "react";
import { prisma } from "./prisma";
import { isHttpsRequest } from "./auth";
import {
  hashPassword,
  verifyPasswordLegacyCompatible,
  signSessionToken,
  verifySessionToken,
} from "./security";

/**
 * 管理员 / 供应商认证模块
 *
 * 与客户认证 (auth.ts) 分离，使用独立 cookie:
 *   - admin_session     → AdminUser 会话 token
 *   - supplier_session  → SupplierUser 会话 token
 *   - user_role         → 当前登录角色 (admin/supplier/customer)
 *
 * middleware.ts 读取 user_role cookie 做路由拦截，
 * 各页面通过 getAdminSession / getSupplierSession 做数据库二次校验。
 */

const ADMIN_COOKIE = "admin_session";
const SUPPLIER_COOKIE = "supplier_session";
const ROLE_COOKIE = "user_role";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7天

/**
 * 最高管理者邮箱 — 仅此账号对其他管理员拥有审核权
 * （Confirm 启用 / Reject 停用 / Delete 删除）。
 * 该账号本身不可被停用或删除。
 */
const SUPER_ADMIN_EMAIL = "406756076@qq.com";

export function isSuperAdminEmail(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
}

/**
 * 非 Super Admin 的后台可见范围：
 *   - Engineer（role=engineer）：价格表 + 产品表
 *   - 其他管理者（role=admin）：仅价格表
 * Super Admin 拥有全部后台页面权限。
 */
export const ADMIN_ONLY_PRICE_PATH = "/admin/model-price";
export const ADMIN_PRODUCT_PATH = "/admin/import-price";

/** 某后台账号可访问的路径前缀；null 表示全部（Super Admin） */
export function adminAllowedPaths(
  email: string | null | undefined,
  role?: string | null,
): string[] | null {
  if (isSuperAdminEmail(email)) return null;
  if (role === "engineer") return [ADMIN_ONLY_PRICE_PATH, ADMIN_PRODUCT_PATH];
  return [ADMIN_ONLY_PRICE_PATH];
}

/** 判断某个 AdminUser 是否有权访问指定后台路径 */
export function canAccessAdminPanelPath(
  email: string | null | undefined,
  pathname: string,
  role?: string | null,
): boolean {
  const allowed = adminAllowedPaths(email, role);
  if (!allowed) return true;
  return allowed.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

// ── Admin ──

export async function adminLogin(email: string, password: string) {
  const admin = await prisma.adminUser.findUnique({ where: { email } });
  if (!admin || !admin.isActive) return null;

  // 密码验证：兼容旧 SHA-256，成功后自动升级为 scrypt+salt
  const { valid, needsUpgrade } = verifyPasswordLegacyCompatible(password, admin.passwordHash);
  if (!valid) return null;
  if (needsUpgrade) {
    await prisma.adminUser.update({
      where: { adminId: admin.adminId },
      data: { passwordHash: hashPassword(password) },
    });
  }

  // Session cookie 用 HMAC 签名 token，防止伪造 adminId
  const cookieStore = await cookies();
  const secureCookie = await isHttpsRequest();

  cookieStore.set({
    name: ADMIN_COOKIE,
    value: signSessionToken(admin.adminId),
    httpOnly: true,
    secure: secureCookie,
    sameSite: "strict" as const,
    maxAge: SESSION_MAX_AGE,
    path: "/",
  });
  cookieStore.set({
    name: ROLE_COOKIE,
    value: "admin",
    httpOnly: true,
    secure: secureCookie,
    sameSite: "strict" as const,
    maxAge: SESSION_MAX_AGE,
    path: "/",
  });

  // 不再改写 role：engineer 角色决定后台可见范围（价格表 + 产品表）

  return { adminId: admin.adminId, email: admin.email, name: admin.name };
}

// React cache：同一次请求内（layout + page + 嵌套调用）只查一次库。
// admin layout 与各 admin 页面都会调用本函数，跨境库单次 RTT 0.5–1.7s，去重收益明显。
export const getAdminSession = cache(async () => {
  const cookieStore = await cookies();
  const adminToken = cookieStore.get(ADMIN_COOKIE)?.value;
  const role = cookieStore.get(ROLE_COOKIE)?.value;

  if (!adminToken || role !== "admin") return null;

  // 验证签名 token，防止伪造
  const adminId = verifySessionToken(adminToken);
  if (!adminId) return null;

  const admin = await prisma.adminUser.findUnique({
    where: { adminId },
    select: { adminId: true, email: true, name: true, role: true, isActive: true },
  });

  if (!admin || !admin.isActive) {
    return null;
  }

  return admin;
});

export async function clearAdminSession() {
  const cookieStore = await cookies();
  cookieStore.delete({ name: ADMIN_COOKIE, path: "/" });
  cookieStore.delete({ name: ROLE_COOKIE, path: "/" });
}

// ── Supplier ──

export async function supplierLogin(email: string, password: string) {
  const supplier = await prisma.supplier.findUnique({
    where: { email },
    include: { brands: true },
  });
  if (!supplier || !supplier.isActive) return null;

  // 密码验证：兼容旧 SHA-256，成功后自动升级为 scrypt+salt
  const { valid, needsUpgrade } = verifyPasswordLegacyCompatible(password, supplier.passwordHash);
  if (!valid) return null;
  if (needsUpgrade) {
    await prisma.supplier.update({
      where: { supplierId: supplier.supplierId },
      data: { passwordHash: hashPassword(password) },
    });
  }

  const cookieStore = await cookies();
  const secureCookie = await isHttpsRequest();

  cookieStore.set({
    name: SUPPLIER_COOKIE,
    value: signSessionToken(supplier.supplierId),
    httpOnly: true,
    secure: secureCookie,
    sameSite: "strict" as const,
    maxAge: SESSION_MAX_AGE,
    path: "/",
  });
  cookieStore.set({
    name: ROLE_COOKIE,
    value: "supplier",
    httpOnly: true,
    secure: secureCookie,
    sameSite: "strict" as const,
    maxAge: SESSION_MAX_AGE,
    path: "/",
  });

  await prisma.supplier.update({
    where: { supplierId: supplier.supplierId },
    data: { lastLoginAt: new Date() },
  });

  return {
    supplierId: supplier.supplierId,
    email: supplier.email,
    name: supplier.name,
    supplierName: supplier.supplierName,
    brandIds: supplier.brands.map((b) => b.brandId),
  };
}

// React cache：同一次请求内只查一次库（supplier layout 与页面会重复调用）。
export const getSupplierSession = cache(async () => {
  const cookieStore = await cookies();
  const supplierToken = cookieStore.get(SUPPLIER_COOKIE)?.value;
  const role = cookieStore.get(ROLE_COOKIE)?.value;

  if (!supplierToken || role !== "supplier") return null;

  // 验证签名 token，防止伪造
  const supplierId = verifySessionToken(supplierToken);
  if (!supplierId) return null;

  const supplier = await prisma.supplier.findUnique({
    where: { supplierId },
    include: {
      brands: { select: { brandId: true, brandName: true, slug: true } },
    },
  });

  if (!supplier || !supplier.isActive) {
    return null;
  }

  return {
    supplierId: supplier.supplierId,
    email: supplier.email,
    name: supplier.name,
    supplierName: supplier.supplierName,
    brandIds: supplier.brands.map((b) => b.brandId),
    brands: supplier.brands,
  };
});

export async function clearSupplierSession() {
  const cookieStore = await cookies();
  cookieStore.delete({ name: SUPPLIER_COOKIE, path: "/" });
  cookieStore.delete({ name: ROLE_COOKIE, path: "/" });
}

// ── Customer role cookie (与现有 auth.ts 互补) ──

export async function setCustomerRoleCookie() {
  const cookieStore = await cookies();
  const secureCookie = await isHttpsRequest();
  cookieStore.set({
    name: ROLE_COOKIE,
    value: "customer",
    httpOnly: true,
    secure: secureCookie,
    sameSite: "strict" as const,
    maxAge: SESSION_MAX_AGE,
    path: "/",
  });
}
