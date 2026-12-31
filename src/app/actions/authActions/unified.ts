"use server";

// 统一登录 / 注册（customer / supplier / admin 共用同一弹窗）。

import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { generateSession, isHttpsRequest } from "@/lib/auth";
import {
  validateEmailFormat,
  verifyPassword,
  verifyPasswordLegacyCompatible,
  checkLoginRateLimit,
  recordLoginAttempt,
  getClientIP,
  sanitizeEmail,
  hashPassword,
  signSessionToken,
} from "@/lib/security";
import { supplierRegister } from "@/app/actions/supplier/auth";
import { adminRegister } from "@/app/actions/admin/auth";
import { register } from "./customer";
import type {
  AuthResult,
  LoginData,
  UnifiedLoginResult,
  UnifiedRegisterData,
} from "./shared";

const SUPPLIER_COOKIE = "supplier_session";
const ADMIN_COOKIE = "admin_session";
const ROLE_COOKIE = "user_role";
const ROLE_SESSION_MAX_AGE = 60 * 60 * 24 * 7;

/**
 * 按邮箱自动识别角色：customer（scrypt）/ supplier、admin（SHA-256）
 * 三种账号邮箱互斥，命中即返回对应角色并写入各自的会话 Cookie
 */
export async function loginUnified(data: LoginData): Promise<UnifiedLoginResult> {
  try {
    const rawEmail = data.email;
    const rawPassword = data.password;
    const stayLoggedIn = data.stayLoggedIn ?? true;

    if (!rawEmail || !rawPassword) {
      return { success: false, message: "Email and password are required" };
    }

    const email = sanitizeEmail(rawEmail);
    if (!validateEmailFormat(email)) {
      return { success: false, message: "Please enter a valid email address" };
    }

    const [customer, supplier, admin] = await Promise.all([
      prisma.customer.findUnique({ where: { email } }),
      prisma.supplier.findUnique({ where: { email } }),
      prisma.adminUser.findUnique({ where: { email } }),
    ]);

    // ── Customer：沿用原有速率限制 + scrypt 校验 ──
    if (customer) {
      const clientIp = getClientIP(await headers());
      const rateLimitCheck = checkLoginRateLimit(email, clientIp);
      if (!rateLimitCheck.allowed) {
        const minutes = Math.ceil(rateLimitCheck.lockoutTime / 60);
        return {
          success: false,
          message: `Too many login attempts. Please try again in ${minutes} minute(s).`,
        };
      }
      if (!customer.emailVerifiedAt) {
        return {
          success: false,
          message:
            "Please verify your email address first. Check your inbox for the verification link (valid 24 hours), or use \"Resend verification email\".",
        };
      }
      if (!customer.isActive) {
        // 邮箱已验证但账号被停用
        return { success: false, message: "Account is not active. Please contact support." };
      }
      if (!verifyPassword(rawPassword, customer.passwordHash)) {
        recordLoginAttempt(email, clientIp, false);
        return { success: false, message: "Invalid email or password" };
      }

      recordLoginAttempt(email, clientIp, true);
      await prisma.customer.update({
        where: { customerId: customer.customerId },
        data: { lastLoginAt: new Date() },
      });
      await generateSession(customer.customerId, { persistent: stayLoggedIn });

      const { setCustomerRoleCookie } = await import("@/lib/auth-admin");
      await setCustomerRoleCookie();

      return {
        success: true,
        message: "Login successful",
        role: "customer",
        userId: customer.customerId,
      };
    }

    const cookieStore = await cookies();
    const secureCookie = await isHttpsRequest();

    // ── Supplier：先验密码，再判断激活状态（避免错误密码被误判为 pending） ──
    if (supplier) {
      const { valid, needsUpgrade } = verifyPasswordLegacyCompatible(rawPassword, supplier.passwordHash);
      if (!valid) {
        recordLoginAttempt(email, getClientIP(await headers()), false);
        return { success: false, message: "Invalid email or password" };
      }
      if (!supplier.emailVerifiedAt) {
        return {
          success: false,
          message:
            "Please verify your email address first. Check your inbox for the verification link (valid 24 hours), or use \"Resend verification email\".",
        };
      }
      if (!supplier.isActive) {
        // 密码正确但未激活：从未登录 = 待审批；登录过 = 被停用
        const pending = !supplier.lastLoginAt;
        return {
          success: false,
          message: pending
            ? "Your account is pending super-admin approval. Login available once approved."
            : "Account is not active. Please contact support.",
        };
      }
      // 密码正确 + 已激活：升级哈希（如有需要）并发放会话
      if (needsUpgrade) {
        await prisma.supplier.update({
          where: { supplierId: supplier.supplierId },
          data: { passwordHash: hashPassword(rawPassword) },
        });
      }
      recordLoginAttempt(email, getClientIP(await headers()), true);
      cookieStore.set({
        name: SUPPLIER_COOKIE,
        value: signSessionToken(supplier.supplierId),
        httpOnly: true,
        secure: secureCookie,
        sameSite: "strict" as const,
        maxAge: ROLE_SESSION_MAX_AGE,
        path: "/",
      });
      cookieStore.set({
        name: ROLE_COOKIE,
        value: "supplier",
        httpOnly: true,
        secure: secureCookie,
        sameSite: "strict" as const,
        maxAge: ROLE_SESSION_MAX_AGE,
        path: "/",
      });
      await prisma.supplier.update({
        where: { supplierId: supplier.supplierId },
        data: { lastLoginAt: new Date() },
      });
      return {
        success: true,
        message: "Login successful",
        role: "supplier",
        userId: supplier.supplierId,
      };
    }

    // ── Admin：同样先验密码，pending 仅在密码正确时才告知 ──
    if (admin) {
      const { valid, needsUpgrade } = verifyPasswordLegacyCompatible(rawPassword, admin.passwordHash);
      if (!valid) {
        recordLoginAttempt(email, getClientIP(await headers()), false);
        return { success: false, message: "Invalid email or password" };
      }
      if (!admin.emailVerifiedAt) {
        return {
          success: false,
          message:
            "Please verify your email address first. Check your inbox for the verification link (valid 24 hours), or use \"Resend verification email\".",
        };
      }
      if (!admin.isActive) {
        return {
          success: false,
          message: "Your account is pending super-admin approval. Login available once approved.",
        };
      }
      if (needsUpgrade) {
        await prisma.adminUser.update({
          where: { adminId: admin.adminId },
          data: { passwordHash: hashPassword(rawPassword) },
        });
      }
      recordLoginAttempt(email, getClientIP(await headers()), true);
      cookieStore.set({
        name: ADMIN_COOKIE,
        value: signSessionToken(admin.adminId),
        httpOnly: true,
        secure: secureCookie,
        sameSite: "strict" as const,
        maxAge: ROLE_SESSION_MAX_AGE,
        path: "/",
      });
      cookieStore.set({
        name: ROLE_COOKIE,
        value: "admin",
        httpOnly: true,
        secure: secureCookie,
        sameSite: "strict" as const,
        maxAge: ROLE_SESSION_MAX_AGE,
        path: "/",
      });
      // 不再改写 role：engineer 角色决定后台可见范围（价格表 + 产品表）
      return {
        success: true,
        message: "Login successful",
        role: "admin",
        userId: admin.adminId,
      };
    }

    return { success: false, message: "Invalid email or password" };
  } catch (error) {
    console.error("Unified login error:", error);
    return { success: false, message: "An unexpected error occurred. Please try again later." };
  }
}

/**
 * 统一注册入口：按 Account Type 分发到 customer / supplier / admin 注册逻辑。
 * 注册弹窗已用 Account Type 替代 Name，展示名取邮箱前缀。
 */
export async function registerUnified(data: UnifiedRegisterData): Promise<AuthResult> {
  const derivedName = data.email.trim().split("@")[0]?.trim() || "Member";

  if (data.accountRole === "supplier") {
    const fd = new FormData();
    fd.set("email", data.email);
    fd.set("password", data.password);
    fd.set("name", derivedName);
    const res = await supplierRegister(fd);
    return { success: res.success, message: res.message };
  }

  if (data.accountRole === "admin") {
    const fd = new FormData();
    fd.set("email", data.email);
    fd.set("password", data.password);
    fd.set("name", derivedName);
    const res = await adminRegister(fd);
    return { success: res.success, message: res.message };
  }

  return register({ email: data.email, password: data.password, name: derivedName });
}
