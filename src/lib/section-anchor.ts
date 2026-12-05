/**
 * 首页板块锚点
 *
 * 板块 ID 由图片名称推导，格式 `section-<slug>`，供页内导航与 `<section id>` 一一对应。
 * 同一页内重名时追加 -2/-3 后缀，保证唯一。
 * 纯函数，首页渲染与后台「可用锚点」列表共用，避免两边算法漂移。
 */

/** 名称 → URL 片段（"Control cabinet" → "control-cabinet"） */
export function slugifyName(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** 按图片名称顺序生成稳定且唯一的板块 ID 列表 */
export function buildSectionAnchors(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name, index) => {
    const base = slugifyName(name ?? "") || `image-${index + 1}`;
    let anchor = `section-${base}`;
    let n = 2;
    while (used.has(anchor)) anchor = `section-${base}-${n++}`;
    used.add(anchor);
    return anchor;
  });
}
