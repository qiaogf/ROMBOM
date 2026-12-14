"use client";

/**
 * 客户登录页 — 直接复用站内统一登录弹窗（AuthModal）
 *
 * 为什么不再单独维护一套表单：
 *   旧实现是独立页面 + 独立 action（login），与页头弹窗（loginUnified）字段、
 *   样式、登录后行为都不一致，且登录后不刷新全局登录态导致页头仍显示 Log in。
 *   现在只保留 URL（proxy.ts 对 /customer/* 未登录会重定向到此），
 *   页面内容与页头弹窗完全同源。
 */
import { Suspense, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LoginModal } from "@/components/layout/LoginModal";
import { useCart } from "@/components/cart/CartProvider";
import type { AccountRole } from "@/components/layout/AuthModal";

function CustomerLoginInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirect = searchParams.get("redirect") || "/cart";
  const { rehydrate } = useCart();

  const handleLoggedIn = useCallback(
    async (role?: AccountRole) => {
      // 与页头弹窗一致：先合并游客购物车、刷新全局登录态，再跳转
      await rehydrate();
      if (role === "admin") {
        router.push("/admin/import-price");
      } else if (role === "supplier") {
        router.push("/supplier/import-price");
      } else {
        router.push(redirect);
        router.refresh();
      }
    },
    [rehydrate, redirect, router]
  );

  return (
    <LoginModal
      initialView="login"
      onClose={() => router.push("/")}
      onLoggedIn={handleLoggedIn}
    />
  );
}

// Suspense 包裹：useSearchParams() 静态预渲染必须置于 Suspense 边界内
export default function CustomerLoginPage() {
  return (
    <Suspense fallback={null}>
      <CustomerLoginInner />
    </Suspense>
  );
}
