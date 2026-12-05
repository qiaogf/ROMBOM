import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { LayoutClientShell } from "@/components/layout/LayoutClientShell";
import { NoNativeTooltip } from "@/components/layout/NoNativeTooltip";
import "./globals.css";

// 本地 Inter 可变字体（latin 子集，覆盖 100–900 字重）
// 构建期不再请求 Google Fonts，避免网络环境导致构建失败
const inter = localFont({
  src: "../../public/fonts/inter/inter-variable.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-inter",
});

// 本地 Bebas Neue（仅 400 字重，latin 子集）— 用于左上角 MROBOM-TECH 站点标识
const bebasNeue = localFont({
  src: "../../public/fonts/bebas-neue/bebas-neue-regular.woff2",
  weight: "400",
  display: "swap",
  variable: "--font-bebas",
});

const siteUrl = "https://mrobom.com";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "MROBOM-TECH - Cross-Border MRO Industrial Supply",
    template: "%s | MROBOM-TECH",
  },
  description:
    "MROBOM-TECH supplies automation components, electrical parts, fluid power and sensors from trusted global manufacturers — cross-border MRO sourcing made simple.",
  keywords: [
    "MROBOM-TECH",
    "MRO",
    "industrial supply",
    "cross-border sourcing",
    "automation components",
    "industrial parts",
    "B2B marketplace",
  ],
  authors: [{ name: "MROBOM-TECH" }],
  openGraph: {
    type: "website",
    locale: "en_US",
    url: siteUrl,
    siteName: "MROBOM-TECH",
    title: "MROBOM-TECH - Cross-Border MRO Industrial Supply",
    description:
      "Automation components, electrical parts, fluid power and sensors from trusted global manufacturers.",
    images: [
      {
        url: "/og-image.png",
        type: "image/png",
        width: 1200,
        height: 630,
        alt: "MROBOM-TECH - Cross-Border MRO Industrial Supply",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "MROBOM-TECH - Cross-Border MRO Industrial Supply",
    description:
      "Automation components, electrical parts, fluid power and sensors from trusted global manufacturers.",
    images: [{ url: "/og-image.png", alt: "MROBOM-TECH" }],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  // 图标由 app/favicon.ico 自动注入；此处只声明 apple-touch-icon，避免重复输出 rel="icon"
  icons: { apple: "/favicon.ico" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-scroll-behavior="smooth" className={`scroll-smooth ${inter.variable} ${bebasNeue.variable}`}>
      {/* h-screen 回退 + dvh 动态视口：修复移动端浏览器地址栏可见时 100vh 大于实际可视高度、Footer 被推出屏幕且无法滚动到达的问题 */}
      <body className="h-screen supports-[height:100dvh]:h-dvh flex flex-col bg-white text-slate-900 antialiased overflow-hidden">
        <NoNativeTooltip />
        <LayoutClientShell>{children}</LayoutClientShell>
      </body>
    </html>
  );
}
