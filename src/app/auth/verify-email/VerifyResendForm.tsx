"use client";

import { useState } from "react";
import { resendVerificationEmailAction } from "@/app/actions/authActions/verification";

/**
 * 重发验证邮件表单 — 验证链接失效/过期/未收到时使用。
 * 回执统一为「若该邮箱有待验证账号则已发送」，避免暴露邮箱是否注册。
 */
export function VerifyResendForm({ defaultEmail = "" }: { defaultEmail?: string }) {
  const [email, setEmail] = useState(defaultEmail);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const submit = async () => {
    setNotice("");
    setError("");
    if (!email.trim()) {
      setError("Please enter your email address.");
      return;
    }
    setBusy(true);
    try {
      const res = await resendVerificationEmailAction({ email: email.trim() });
      if (res.success) setNotice(res.message);
      else setError(res.message);
    } catch {
      setError("An unexpected error occurred. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 pt-4 border-t border-slate-100">
      <label
        htmlFor="verify-resend-email"
        className="block text-[13px] font-semibold text-slate-700 mb-1"
      >
        Resend verification email
      </label>
      <input
        id="verify-resend-email"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="your-email@example.com"
        className="w-full border border-slate-300 rounded px-2.5 py-1.5 bg-white text-[13px] leading-5 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#336633] focus:ring-1 focus:ring-[#336633]"
        autoComplete="email"
      />
      {notice && (
        <p className="mt-2 text-[13px] leading-5 text-[#336633]" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="mt-2 text-[13px] leading-5 text-rose-600" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={() => void submit()}
        disabled={busy}
        className="mt-2 w-full py-2 rounded bg-[#336633] text-white text-[13px] font-bold tracking-wide hover:bg-[#2d5a2d] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {busy ? "Sending..." : "Resend verification email"}
      </button>
    </div>
  );
}
