import { readFile } from "fs/promises";
import path from "path";

/**
 * 运行时上传的热点图（见 actions/admin/hotspots.ts 的 uploadHotspotImage）。
 * standalone 镜像里的 public 只含构建期文件，运行时上传必须落在独立的 uploads/
 * 目录并由本路由动态读取，否则线上 404；该目录通过 docker 卷持久化，部署不丢。
 */
const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ filename: string }> },
) {
  const { filename } = await params;
  // 只接受纯文件名，阻断路径穿越与目录分隔符
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(filename) || filename.includes("..")) {
    return new Response("Not found", { status: 404 });
  }
  const type = CONTENT_TYPES[path.extname(filename).toLowerCase()];
  if (!type) return new Response("Not found", { status: 404 });

  try {
    const abs = path.join(process.cwd(), "uploads", "hotspot", filename);
    const buf = await readFile(abs);
    return new Response(new Uint8Array(buf), {
      headers: {
        "Content-Type": type,
        // 文件名 = 时间戳 + 随机串，内容不会变，可长期缓存
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
