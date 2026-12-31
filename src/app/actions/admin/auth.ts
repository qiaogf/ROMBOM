"use server";

import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import { isHttpsRequest } from "@/lib/auth";
import {
  hashPassword,
  verifyPasswordLegacyCompatible,
  signSessionToken,
} from "@/lib/security";
import { issueVerificationEmail } from "@/lib/email-verification";

const ADMIN_COOKIE = "admin_session";
const ROLE_COOKIE = "user_role";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;

interface AdminLoginResult {
  success: boolean;
  message: string;
  adminId?: string;
  email?: string;
  name?: string;
}

/**
 * 管理员登录 — Server Action
 * 与 auth-admin.ts 的 adminLogin 保持一致（SHA-256 校验），
 * 但作为 Server Action 可被弹窗直接调用。
 */
export async function adminLoginAction(formData: FormData): Promise<AdminLoginResult> {
  const rawEmail = (formData.get("email") as string)?.trim() || "";
  const rawPassword = (formData.get("password") as string) || "";

  if (!rawEmail || !rawPassword) {
    return { success: false, message: "Email and password are required." };
  }

  const email = rawEmail.toLowerCase();

  const admin = await prisma.adminUser.findUnique({ where: { email } });
  if (!admin) {
    return { success: false, message: "Invalid email or password." };
  }
  if (!admin.emailVerifiedAt) {
    // 未验证邮箱：凭据可能正确，不计入失败尝试
    return {
      success: false,
      message:
        "Please verify your email address first. Check your inbox for the verification link (valid 24 hours), or use \"Resend verification email\".",
    };
  }
  if (!admin.isActive) {
    // AdminUser 无 lastLoginAt，无法区分"待审"与"被停用"，统一提示
    return {
      success: false,
      message: "Your account is pending super-admin approval. Login available once approved.",
    };
  }

  // 密码验证：兼容旧 SHA-256，成功后自动升级为 scrypt+salt
  const { valid, needsUpgrade } = verifyPasswordLegacyCompatible(rawPassword, admin.passwordHash);
  if (!valid) {
    return { success: false, message: "Invalid email or password." };
  }
  if (needsUpgrade) {
    await prisma.adminUser.update({
      where: { adminId: admin.adminId },
      data: { passwordHash: hashPassword(rawPassword) },
    });
  }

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

  return {
    success: true,
    message: "Login successful.",
    adminId: admin.adminId,
    email: admin.email,
    name: admin.name ?? undefined,
  };
}

// ── Admin 自助注册（Create login） ──
export async function adminRegister(formData: FormData): Promise<{ success: boolean; message: string; adminId?: string }> {
  const email = ((formData.get("email") as string) || "").trim().toLowerCase();
  const password = (formData.get("password") as string) || "";
  const name = ((formData.get("name") as string) || "").trim();

  if (!email || !password || !name) {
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
  const [existing, usedByCustomer, usedBySupplier] = await Promise.all([
    prisma.adminUser.findUnique({ where: { email } }),
    prisma.customer.findUnique({ where: { email } }),
    prisma.supplier.findUnique({ where: { email } }),
  ]);
  if (existing) {
    return { success: false, message: "An account with this email already exists. Please log in." };
  }
  if (usedByCustomer || usedBySupplier) {
    return { success: false, message: "This email is already registered. Please use a different email or log in." };
  }

  try {
    const admin = await prisma.adminUser.create({
      data: {
        email,
        passwordHash,
        name,
        // 注册即「待邮箱验证」：isActive 保持 false，验证通过后仍需 Super Admin 审批
        isActive: false,
        // Engineer 身份：登录后仅可访问后台价格表与产品表
        role: "engineer",
      },
    });

    const mail = await issueVerificationEmail(email, "engineer");

    return {
      success: true,
      message: mail.sent
        ? "Registration successful! We sent a verification link to your email (valid 24 hours). After verifying, your application goes to super-admin approval."
        : "Registration successful, but the verification email could not be sent. Please use \"Resend verification email\" to try again.",
      adminId: admin.adminId,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return { success: false, message: `Registration failed: ${msg}` };
  }
}
