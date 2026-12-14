"use client";

/**
 * /orders 未登录提示 — 按钮改为打开站内统一登录弹窗
 *
 * 旧实现链接到 /auth/customer-login、/auth/customer-register 两个独立页面，
 * 表单字段与样式都与页头弹窗不同，登录后也不同步全局登录态。
 * 现在直接弹同一个 LoginModal，登录成功后就地 router.refresh() 显示订单列表。
 */
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { Package } from "lucide-react";
import { LoginModal } from "@/components/layout/LoginModal";
import { useCart } from "@/components/cart/CartProvider";
import type { AccountRole, AuthView } from "@/components/layout/AuthModal";

export function OrdersGuestPrompt() {
  const [view, setView] = useState<AuthView | null>(null);
  const router = useRouter();
  const { rehydrate } = useCart();

  const handleLoggedIn = useCallback(
    async (role?: AccountRole) => {
      setView(null);
      await rehydrate();
      if (role === "admin") {
        router.push("/admin/import-price");
      } else if (role === "supplier") {
        router.push("/supplier/import-price");
      } else {
        // 停留在 /orders：让服务端以登录态重新渲染出订单列表
        router.refresh();
      }
    },
    [rehydrate, router]
  );

  return (
    <>
      <div className="px-4 py-16 text-center">
        <div className="w-20 h-20 bg-slate-100 rounded-full flex items-center justify-center mx-auto mb-5">
          <Package className="w-10 h-10 text-slate-300" />
        </div>
        <h1 className="text-lg font-bold text-slate-900 mb-1.5">My Orders</h1>
        <p className="text-sm text-slate-500 mb-8">
          Please log in to view your order history.
        </p>
        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => setView("login")}
            className="inline-flex items-center px-5 py-2.5 rounded bg-[#336633] text-white text-sm font-bold hover:bg-[#2d5a2d] transition-colors"
          >
            Log in
          </button>
          <button
            type="button"
            onClick={() => setView("register")}
            className="inline-flex items-center px-5 py-2.5 rounded border border-slate-300 text-slate-700 text-sm font-bold hover:bg-slate-50 transition-colors"
          >
            Create login
          </button>
        </div>
      </div>

      {view && (
        <LoginModal
          initialView={view}
          onClose={() => setView(null)}
          onLoggedIn={handleLoggedIn}
        />
      )}
    </>
  );
}
