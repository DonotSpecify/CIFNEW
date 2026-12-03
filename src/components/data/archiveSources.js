/**
 * 归档源配置
 *
 * ARCHIVE_MONTHS        内容归档默认展示的年月（顺序即展示顺序）
 * ARCHIVE_SOURCES       源 A：年月 → 数据地址
 * ARCHIVE_SOURCES_B     源 B：年月 → 数据地址
 * ARCHIVE_SOURCES_C     源 C：年月 → 数据地址
 * ARCHIVE_SOURCE_GROUPS 「选择源」中的候选项（key 唯一，label 为显示名）
 *
 * 地址需要允许浏览器跨域访问（CORS），返回的 JSON 由前端容错解析：
 * - 文档数组：[{ id | _id | cid, title, content, companyId, tagObject }]
 * - 归档桶：{ messages: [...] }
 * - 列表包装：{ docs | items | data | documents: [...] }
 * - OrbitDB 包装：[{ hash, key, value: {...} }]
 *
 * 写入 IndexedDB 时使用前端生成的假 CID（不占用源 id）：
 *   Archive-<YYYY-MM>-<源 id 或数组下标>   例：Archive-2026-07-100000001
 */

/** 内容归档默认展示的年月（顺序即展示顺序） */
export const ARCHIVE_MONTHS = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];

/** 源 A：年月 → 地址（留空表示该月未配置） */
export const ARCHIVE_SOURCES = {
  '2026-07': 'https://cdn.jsdelivr.net/gh/DonotSpecify/CompanyData@main/beijing_agg_info_result.json',
  '2026-08': 'https://cdn.jsdelivr.net/gh/DonotSpecify/CompanyData@main/shanghai_agg_info_result.json',
  '2026-09': 'https://cdn.jsdelivr.net/gh/DonotSpecify/CompanyData@main/guangdong_agg_info_result.json',
  '2026-10': 'https://cdn.jsdelivr.net/gh/DonotSpecify/CompanyData@main/tianjin_agg_info_result.json',
  '2026-11': 'https://cdn.jsdelivr.net/gh/DonotSpecify/CompanyData@main/chongqing_agg_info_result.json',
};

/** 源 B：年月 → 地址 */
export const ARCHIVE_SOURCES_B = {
  '2026-07': '',
  '2026-08': '',
  '2026-09': '',
  '2026-10': '',
  '2026-11': '',
};

/** 源 C：年月 → 地址 */
export const ARCHIVE_SOURCES_C = {
  '2026-07': '',
  '2026-08': '',
  '2026-09': '',
  '2026-10': '',
  '2026-11': '',
};

/** 「选择源」可选项：key 唯一，label 为显示名 */
export const ARCHIVE_SOURCE_GROUPS = [
  { key: 'A', label: '源 A', sources: ARCHIVE_SOURCES },
  { key: 'B', label: '源 B', sources: ARCHIVE_SOURCES_B },
  { key: 'C', label: '源 C', sources: ARCHIVE_SOURCES_C },
];

export default ARCHIVE_SOURCES;
