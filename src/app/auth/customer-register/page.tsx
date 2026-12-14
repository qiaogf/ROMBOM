"use client";

/**
 * 客户注册页 — 直接复用站内统一注册弹窗（AuthModal 的 register 视图）
 *
 * 旧实现是独立页面 + 独立字段（Name / Country / Phone），与页头弹窗不一致。
 * 现在保留 URL，内容与页头弹窗同源：Account Type / Email / Password。
 * 姓名由邮箱前缀派生（registerUnified 内处理），与弹窗注册行为一致。
 */
import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { LoginModal } from "@/components/layout/LoginModal";
import { useCart } from "@/components/cart/CartProvider";
import type { AccountRole } from "@/components/layout/AuthModal";

export default function CustomerRegisterPage() {
  const router = useRouter();
  const { rehydrate } = useCart();

  const handleLoggedIn = useCallback(
    async (role?: AccountRole) => {
      await rehydrate();
      if (role === "admin") {
        router.push("/admin/import-price");
      } else if (role === "supplier") {
        router.push("/supplier/import-price");
      } else {
        router.push("/cart");
        router.refresh();
      }
    },
    [rehydrate, router]
  );

  return (
    <LoginModal
      initialView="register"
      onClose={() => router.push("/auth/customer-login")}
      onLoggedIn={handleLoggedIn}
    />
  );
}
