import { readFile, writeFile } from "fs/promises";
import path from "path";
import sharp from "sharp";

/**
 * 运行时上传的热点图（见 actions/admin/hotspots.ts 的 uploadHotspotImage）。
 * standalone 镜像里的 public 只含构建期文件，运行时上传必须落在独立的 uploads/
 * 目录并由本路由动态读取，否则线上 404；该目录通过 docker 卷持久化，部署不丢。
 *
 * 惰性压缩：早期上传的 PNG/JPG 原图可达 3MB，直接返回加载需 15~30s（后台预览会一直
 * 显示上一张旧图）。这里在首次请求时转成同尺寸 webp 落盘缓存，之后直接读缓存，
 * 体积降到 ~200KB。只转格式不缩放，热点百分比坐标不受影响。
 */
const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

const CACHE_HEADERS = {
  // 文件名 = 时间戳 + 随机串，内容不会变，可长期缓存
  "Cache-Control": "public, max-age=31536000, immutable",
};

function respond(buf: Buffer, type: string) {
  return new Response(new Uint8Array(buf), {
    headers: { "Content-Type": type, ...CACHE_HEADERS },
  });
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ filename: string }> },
) {
  const { filename } = await params;
  // 只接受纯文件名，阻断路径穿越与目录分隔符
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename) || filename.includes("..")) {
    return new Response("Not found", { status: 404 });
  }
  const ext = path.extname(filename).toLowerCase();
  const type = CONTENT_TYPES[ext];
  if (!type) return new Response("Not found", { status: 404 });

  const dir = path.join(process.cwd(), "uploads", "hotspot");
  const abs = path.join(dir, filename);

  // 早期上传的 PNG/JPG：优先返回已压缩的 webp 缓存，没有则现场转换并落盘
  if ([".png", ".jpg", ".jpeg"].includes(ext)) {
    const webpAbs = `${abs}.webp`;
    try {
      const cached = await readFile(webpAbs);
      return respond(cached, "image/webp");
    } catch {
      // 缓存不存在，继续往下现场转换
    }
    try {
      const original = await readFile(abs);
      // 只转格式不 resize：保持原始像素，热点百分比坐标依然精确
      const webpBuf = await sharp(original).webp({ quality: 82 }).toBuffer();
      // 缓存写失败不影响本次响应
      void writeFile(webpAbs, webpBuf).catch(() => {});
      return respond(webpBuf, "image/webp");
    } catch {
      // 转换失败则退回原图，保证图片可访问
    }
  }

  try {
    const buf = await readFile(abs);
    return respond(buf, type);
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
