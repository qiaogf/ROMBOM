import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Docker 部署依赖：Dockerfile 从 .next/standalone 拷贝运行产物并执行 server.js，
  // 因此此项必须保留 standalone，否则服务器镜像构建会失败（COPY .next/standalone 不存在）
  output: "standalone",
  reactStrictMode: true,
  typescript: {
    // Vercel 构建机上 Next 内置 TS 检查进程静默崩溃（"Running TypeScript ..." 后无输出 exit 1）；
    // 类型质量由本地 tsc --noEmit 门禁保证（已通过），此处仅跳过构建期重复检查
    ignoreBuildErrors: true,
  },
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [
      // 开发期 AI 生图接口保留；生产库无外链图片（2026-11-09 审计：
      // Brand.logo / Product.images / ModelPrice.images 全部为空，站内图均走本地 /images/）。
      // 未来若供应商导入携带外链图片，需按实际域名逐个加白名单，勿恢复 "**"。
      {
        protocol: "https",
        hostname: "neeko-copilot.bytedance.net",
        port: "",
        pathname: "/api/text_to_image/**",
      },
      // 弹窗图片存储（R2 + 自定义域名）：原图 2–3MB，经 next/image 优化后约 100KB
      {
        protocol: "https",
        hostname: "media.mrobom.com",
        port: "",
        pathname: "/products/**",
      },
    ],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    // 弹窗图片（media.mrobom.com）常以「同路径覆盖」方式更新：
    // TTL 过长会让浏览器把旧的优化结果缓存 30 天、换图后前端长时间显示旧图。
    // 1 小时：换图后最迟 1 小时自动生效，强刷/无痕可立即验证。
    minimumCacheTTL: 60 * 60,
    dangerouslyAllowSVG: true,
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },
  transpilePackages: [],
  experimental: {
    // Server Action 默认请求体上限 1MB，Hotspot Manager 上传原图会超限（413）。
    // 与 uploadImage 内 8MB 业务校验留出 multipart 开销余量。
    serverActions: {
      bodySizeLimit: "10mb",
    },
  },
  // 允许手机等局域网设备访问开发服务器资源（默认仅允许 localhost，跨源 dev 资源会被拦截）
  allowedDevOrigins: ["192.168.3.155"],
  // exceljs 依赖链 exceljs→unzipper→fstream→rimraf 含动态 require，
  // Turbopack 打包时会将 rimraf 外部化为带哈希的模块名导致运行时找不到；
  // 标记为服务端外部包，由 Node 原生 require 解析
  // sharp 同理：原生 .node 二进制不能被 Turbopack 打包，且 standalone 运行期
  // 由 route handler / server action 直接 require（图片压缩），必须保持外部包
  serverExternalPackages: ["exceljs", "sharp"],
  compress: true,
  generateEtags: true,
  onDemandEntries: {
    maxInactiveAge: 25 * 60 * 1000,
    pagesBufferLength: 5,
  },
  trailingSlash: false,
  skipTrailingSlashRedirect: false,
  turbopack: {
    // 抑制 Prisma 生成客户端内动态 require 触发的 NFT 全项目追踪告警
    // 根因在 prisma/generated/client/runtime/library.js 内部，无法直接修改
    // 此告警为良性：build 仍成功，仅记录日志噪音
    ignoreIssue: [
      {
        path: "**/next.config.ts",
        title: "Encountered unexpected file in NFT list",
      },
    ],
  },
  async redirects() {
    return [
      // 旧扁平类目 slug（discontinued）已改名为 on-sale（FLAT_CATEGORY_SLUG），
      // 历史外链/收录 URL 永久 301 到新地址，避免 GSC 报 404。
      { source: "/category/discontinued", destination: "/category/on-sale", permanent: true },
      { source: "/catalog/discontinued", destination: "/category/on-sale", permanent: true },
      { source: "/catalog/discontinued/:brand", destination: "/category/on-sale", permanent: true },
    ];
  },
  async rewrites() {
    return [];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-XSS-Protection", value: "1; mode=block" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        source: "/images/(.*)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
    ];
  },
};

export default nextConfig;
