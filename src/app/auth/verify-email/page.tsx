import Link from "next/link";
import { verifyRegistrationToken } from "@/lib/email-verification";
import { VerifyResendForm } from "./VerifyResendForm";

/**
 * 邮箱验证落地页 — /auth/verify-email?token=xxx
 *
 * 注册邮件里的链接点进来即消费一次性令牌（24h 有效、仅一次）：
 *   - Buyer：自动激活 + 直接获得买家会员权限
 *   - Supplier / Engineer：转「待管理员审批」，审批通过后才能登录
 */
export const dynamic = "force-dynamic";

const LOGIN_PATH: Record<string, { href: string; label: string }> = {
  buyer: { href: "/auth/customer-login", label: "Go to buyer login" },
  supplier: { href: "/auth/supplier-login", label: "Go to supplier login" },
  engineer: { href: "/auth/admin-login", label: "Go to engineer login" },
};

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const raw = sp.token;
  const token = typeof raw === "string" ? raw : "";

  const result = await verifyRegistrationToken(token);
  const login = result.role ? LOGIN_PATH[result.role] : undefined;

  return (
    <div className="w-full max-w-md bg-white rounded-lg shadow-lg border border-slate-200 p-6">
      <h1 className="text-[17px] font-bold text-slate-900 mb-2">Email verification</h1>

      <p
        className={`text-[13px] leading-6 ${result.ok ? "text-[#336633]" : "text-rose-600"}`}
        role="status"
      >
        {result.message}
      </p>

      {result.ok ? (
        <div className="mt-4 space-y-2">
          <Link
            href={login?.href ?? "/"}
            className="block w-full text-center py-2 rounded bg-[#336633] text-white text-[13px] font-bold tracking-wide hover:bg-[#2d5a2d] transition-colors"
          >
            {login?.label ?? "Continue"}
          </Link>
          <Link
            href="/"
            className="block w-full text-center text-[13px] leading-6 text-[#336633] hover:underline"
          >
            Back to store
          </Link>
        </div>
      ) : (
        <>
          <VerifyResendForm defaultEmail={result.email ?? ""} />
          <div className="mt-3">
            <Link
              href={login?.href ?? "/"}
              className="block text-[13px] leading-6 text-[#336633] hover:underline"
            >
              Back to login
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
