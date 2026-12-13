import type { MetadataRoute } from "next";

const siteUrl = "https://mrobom.com";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          // 后台与敏感路径不允许索引
          "/admin",
          "/supplier",
          "/customer",
          "/auth",
          "/api",
          "/checkout",
          "/cart",
          "/orders",
          "/account",
        ],
      },
      // 阻止常见 AI 爬虫 UA（反爬辅助，非硬性防护）
      // 注意：Google-Extended 不在此列——放开它只影响 Gemini 的引用/训练，不影响 Google 搜索排名与收录。
      {
        userAgent: ["GPTBot", "CCBot", "ChatGPT-User", "anthropic-ai", "Claude-Web"],
        disallow: ["/"],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}