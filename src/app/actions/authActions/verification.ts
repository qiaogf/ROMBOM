"use server";

// 注册邮箱验证相关 action（重发验证邮件）。
// 校验令牌本身在 /auth/verify-email 页面里直接调用 lib，无需 action。

import { resendVerificationEmail } from "@/lib/email-verification";
import { validateEmailFormat, sanitizeEmail } from "@/lib/security";

export async function resendVerificationEmailAction(input: {
  email: string;
}): Promise<{ success: boolean; message: string }> {
  const email = sanitizeEmail(input?.email ?? "");
  if (!email || !validateEmailFormat(email)) {
    return { success: false, message: "Please enter a valid email address." };
  }
  const result = await resendVerificationEmail(email);
  return { success: result.ok, message: result.message };
}
