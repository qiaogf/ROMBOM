"use server";

// Supplier auth actions — login + self-register.
// Cookie/session consts live here (auth-scoped); batch.ts uses getSupplierSession for authorization.

import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import { isHttpsRequest } from "@/lib/auth";
import {
  hashPassword,
  verifyPasswordLegacyCompatible,
  signSessionToken,
} from "@/lib/security";
import { issueVerificationEmail } from "@/lib/email-verification";

const SUPPLIER_COOKIE = "supplier_session";
const ROLE_COOKIE = "user_role";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;

interface SupplierLoginResult {
  success: boolean;
  message: string;
  supplierId?: string;
  supplierName?: string;
}

/**
 * 供应商登录 — Server Action
 * 调用 auth-admin.ts 的 supplierLogin 会抛错（cookies() 只能在 Server Action 中安全调用），
 * 因此在此独立实现，逻辑与 auth-admin.ts 保持一致。
 */
export async function supplierLoginAction(formData: FormData): Promise<SupplierLoginResult> {
  const rawEmail = (formData.get("email") as string)?.trim() || "";
  const rawPassword = (formData.get("password") as string) || "";

  if (!rawEmail || !rawPassword) {
    return { success: false, message: "Email and password are required." };
  }

  const email = rawEmail.toLowerCase();

  const supplier = await prisma.supplier.findUnique({
    where: { email },
  });
  if (!supplier) {
    return { success: false, message: "Invalid email or password." };
  }
  if (!supplier.emailVerifiedAt) {
    return {
      success: false,
      message:
        "Please verify your email address first. Check your inbox for the verification link (valid 24 hours), or use \"Resend verification email\".",
    };
  }
  if (!supplier.isActive) {
    // 邮箱已验证但账号未激活 = 待 Super Admin 审批；登录过的 = 被停用
    const pending = !supplier.lastLoginAt;
    return {
      success: false,
      message: pending
        ? "Your account is pending super-admin approval. Login available once approved."
        : "Account is not active. Please contact support.",
    };
  }

  // 密码验证：兼容旧 SHA-256，成功后自动升级为 scrypt+salt
  const { valid, needsUpgrade } = verifyPasswordLegacyCompatible(rawPassword, supplier.passwordHash);
  if (!valid) {
    return { success: false, message: "Invalid email or password." };
  }
  if (needsUpgrade) {
    await prisma.supplier.update({
      where: { supplierId: supplier.supplierId },
      data: { passwordHash: hashPassword(rawPassword) },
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
    success: true,
    message: "Login successful.",
    supplierId: supplier.supplierId,
    supplierName: supplier.supplierName,
  };
}

// ── Supplier 自助注册（Create login） ──
interface SupplierRegisterResult {
  success: boolean;
  message: string;
  supplierId?: string;
}

export async function supplierRegister(formData: FormData): Promise<SupplierRegisterResult> {
  const email = ((formData.get("email") as string) || "").trim().toLowerCase();
  const password = (formData.get("password") as string) || "";
  // name / email / password 三项均为必填；supplierName 直接取 name
  const supplierName = ((formData.get("name") as string) || "").trim();

  if (!email || !password || !supplierName) {
    return { success: false, message: "Name, email, and password are required." };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { success: false, message: "Please enter a valid email address." };
  }
  if (password.length < 8) {
    return { success: false, message: "Password must be at least 8 characters." };
  }

  const passwordHash = hashPassword(password);

  // 邮箱唯一（三表联合校验，并行查询）
  const [usedByAdmin, usedByCustomer, usedBySupplier] = await Promise.all([
    prisma.adminUser.findUnique({ where: { email } }),
    prisma.customer.findUnique({ where: { email } }),
    prisma.supplier.findUnique({ where: { email } }),
  ]);
  if (usedByAdmin || usedByCustomer || usedBySupplier) {
    return { success: false, message: "This email is already registered. Please use a different email or log in." };
  }

  try {
    const supplier = await prisma.supplier.create({
      // 新注册：先验证邮箱（isActive 保持 false），验证通过后仍需 Super Admin 审批
      data: { supplierName, email, passwordHash, name: supplierName, isActive: false },
    });

    const mail = await issueVerificationEmail(email, "supplier");

    return {
      success: true,
      message: mail.sent
        ? "Registration successful! We sent a verification link to your email (valid 24 hours). After verifying, your application goes to super-admin approval."
        : "Registration successful, but the verification email could not be sent. Please use \"Resend verification email\" to try again.",
      supplierId: supplier.supplierId,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, message: `Registration failed: ${msg}` };
  }
}
