import React, { useState, useEffect, useCallback } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faDatabase, faTriangleExclamation, faCheck } from '@fortawesome/free-solid-svg-icons';
import { ARCHIVE_MONTHS, ARCHIVE_SOURCE_GROUPS } from '../data/archiveSources';
import { saveIPFSContent, getAllIPFSContent } from '../../services/indexedDBService';

/** 合法的年月（YYYY-MM），与 backendClient.fetchMonthDBs 保持同一规则 */
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 单个源请求超时（毫秒） */
const REQUEST_TIMEOUT = 15000;

/** 归档记录在 IndexedDB 中 from 元数据的前缀（后接 `源组:年月`） */
const ARCHIVE_FROM_PREFIX = 'archive-source-';

/** 2026-07 → 2026 年 07 月 */
function formatMonthLabel(month) {
  const [year, m] = month.split('-');
  return `${year} 年 ${m} 月`;
}

/**
 * 生成要展示的源行
 *
 * 优先按 ARCHIVE_MONTHS 的顺序展示（map 中缺失地址时该月显示为未配置）；
 * ARCHIVE_MONTHS 为空时回退为该 map 的键（按月倒序），兼容旧配置。
 */
function listSources(sources = {}, months = ARCHIVE_MONTHS) {
  const configured = Object.keys(sources || {}).filter((month) => MONTH_RE.test(month));
  const monthList = Array.isArray(months) && months.length
    ? Array.from(new Set(months.filter((month) => MONTH_RE.test(month))))
    : configured.sort((a, b) => b.localeCompare(a));

  return monthList.map((month) => ({
    month,
    label: formatMonthLabel(month),
    address: String((sources || {})[month] || '').trim(),
  }));
}

/**
 * 容错解析源返回的数据，提取文档数组
 */
function normalizeDocs(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];

  const listKeys = ['messages', 'docs', 'items', 'data', 'documents', 'articles'];
  for (const key of listKeys) {
    if (Array.isArray(payload[key])) return payload[key];
  }

  // 单条文档（含 OrbitDB 的 { hash, key, value } 包装）
  if (payload.value || payload._id || payload.cid || payload.key) return [payload];
  return [];
}

/**
 * 前端 fetch 拉取源地址的 JSON
 */
async function fetchSourceJson(address) {
  const hasAbort = typeof AbortController !== 'undefined';
  const controller = hasAbort ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT) : null;

  try {
    const options = { headers: { Accept: 'application/json' } };
    if (controller) options.signal = controller.signal;

    const response = await fetch(address, options);
    if (!response.ok) {
      throw new Error(`源请求失败：[${response.status}] ${response.statusText || ''}`.trim());
    }

    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('源数据不是合法 JSON');
    }
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('源请求超时，请检查网络或地址');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 归档记录的假 CID 前缀，用于区分真实 IPFS CID */
const ARCHIVE_ID_PREFIX = 'Archive';

/**
 * 生成归档记录的假 CID
 *
 * 示例：Archive-2026-07-100000001（有源 id）
 *       Archive-2026-07-3        （无源 id，用数组下标）
 *
 * 使用「月份 + 源 id / 下标」保证同一源重复导入时命中同一条记录（put 覆盖），
 * 不会因重复点击产生副本。
 */
function buildArchiveCid(month, item, index) {
  const sourceId = item && (item.id ?? item.cid ?? item._id);
  const suffix =
    sourceId !== undefined && sourceId !== null && String(sourceId) !== ''
      ? String(sourceId)
      : String(index);
  return `${ARCHIVE_ID_PREFIX}-${month}-${suffix}`;
}

/**
 * 把源文档映射为 IndexedDB 记录（MOCK_ARTICLES 结构）
 *
 * content 存整条文档 JSON，与 ipfsDB.saveMarkdown 的存储格式一致：
 * saveIPFSContent 可从中解析 companyId，mapRecordToArticle 可还原
 * title/content/companyId/tags/category/timestamp/author 等字段。
 */
function mapSourceItem(month, doc, index) {
  const wrapped = doc && typeof doc === 'object' && doc.value && typeof doc.value === 'object';
  const item = wrapped ? doc.value : doc;
  if (!item || typeof item !== 'object') return null;

  const cid = buildArchiveCid(month, item, index);

  // tagObject("前端+React") → tags 数组，供 mapRecordToArticle 还原 tagObject
  const tags = Array.isArray(item.tags)
    ? item.tags
    : (typeof item.tagObject === 'string' && item.tagObject
        ? item.tagObject.split('+').filter(Boolean)
        : []);

  return {
    cid,
    title: item.title || '',
    companyId: item.companyId || '',
    content: JSON.stringify({ ...item, tags }),
  };
}

/**
 * 拉取单个源，并遍历文档逐条写入 IndexedDB
 *
 * @param {string} group - 源组标识（A/B/C），用于区分不同 map 的已加载状态
 * @param {string} month - 年月（YYYY-MM）
 * @param {string} address - 源地址
 * @param {(stats: Object) => void} [onProgress] - 进度回调
 * @returns {Promise<{total: number, synced: number, skipped: number, errors: number}>}
 */
async function importSource(group, month, address, onProgress) {
  const payload = await fetchSourceJson(address);
  const docs = normalizeDocs(payload);
  const stats = { total: docs.length, synced: 0, skipped: 0, errors: 0 };

  for (let i = 0; i < docs.length; i += 1) {
    try {
      const mapped = mapSourceItem(month, docs[i], i);

      if (!mapped) {
        stats.skipped += 1;
      } else {
        await saveIPFSContent(mapped.cid, mapped.content, {
          title: mapped.title,
          from: `${ARCHIVE_FROM_PREFIX}${group}:${month}`,
          companyId: mapped.companyId, // 仅作标识，实际 companyId 由 content JSON 解析
        });
        stats.synced += 1;
      }
    } catch {
      stats.errors += 1;
    }

    if (typeof onProgress === 'function') onProgress({ ...stats });
  }

  return stats;
}

/**
 * 首页「归档」下拉栏
 *
 * 默认按 ARCHIVE_MONTHS 展示年月列表；「选择源」可在多个
 * 源配置（ARCHIVE_SOURCE_GROUPS 中的 map）之间切换，
 * 选中某个年月后由前端直接 fetch 该地址，遍历文档逐条写入 IndexedDB。
 */
const ArchiveTooltip = () => {
  // 多个可选的源（map）；配置为空时给一个占位组
  const groups = Array.isArray(ARCHIVE_SOURCE_GROUPS) && ARCHIVE_SOURCE_GROUPS.length
    ? ARCHIVE_SOURCE_GROUPS
    : [{ key: 'default', label: '默认源', sources: {} }];

  const [groupKey, setGroupKey] = useState(groups[0].key);
  // 「选择源」下拉是否展开
  const [showGroups, setShowGroups] = useState(false);
  // { [`${groupKey}:${month}`]: { status, synced, total, skipped, errors, error } }
  const [sourceStates, setSourceStates] = useState({});
  // 数据库预检结果：{ 'A:2026-07': 3 }
  const [loadedStats, setLoadedStats] = useState({});

  const activeGroup = groups.find((group) => group.key === groupKey) || groups[0];
  const sources = listSources(activeGroup.sources);
  const configuredCount = sources.filter((source) => source.address).length;

  // 从 IndexedDB 统计各「源组:年月」已加载的条目数
  const refreshLoadedStats = useCallback(async () => {
    try {
      const records = await getAllIPFSContent();
      const stats = {};
      records.forEach((record) => {
        const from = String((record && record.from) || '');
        if (!from.startsWith(ARCHIVE_FROM_PREFIX)) return;
        const key = from.slice(ARCHIVE_FROM_PREFIX.length); // 'A:2026-07'
        stats[key] = (stats[key] || 0) + 1;
      });
      setLoadedStats(stats);
    } catch {
      // 读取失败不阻塞面板展示
    }
  }, []);

  // 打开面板先查数据库，确认哪些源已经加载过
  useEffect(() => {
    refreshLoadedStats();
  }, [refreshLoadedStats]);

  // 状态按「源组:年月」隔离，切换源组不会串台
  const stateKey = (month) => `${activeGroup.key}:${month}`;

  const patchState = (month, patch) => {
    setSourceStates((prev) => {
      const key = stateKey(month);
      return { ...prev, [key]: { ...prev[key], ...patch } };
    });
  };

  // 当前源组在数据库中的已加载条目合计
  const loadedOfGroup = sources.reduce(
    (sum, source) => sum + (loadedStats[stateKey(source.month)] || 0),
    0,
  );

  const handleImport = async (source) => {
    const state = sourceStates[stateKey(source.month)];
    if (!source.address || (state && state.status === 'loading')) return;

    patchState(source.month, { status: 'loading', synced: 0, total: 0, error: '' });

    try {
      const stats = await importSource(
        activeGroup.key,
        source.month,
        source.address,
        (progress) => {
          patchState(source.month, progress);
        },
      );

      const failed = stats.errors > 0 && stats.synced === 0;
      patchState(source.month, {
        ...stats,
        status: failed ? 'error' : 'done',
        error: failed ? '文档写入失败，请重试' : '',
      });

      // 刷新数据库预检结果，让「已加载 N 条」即时更新
      refreshLoadedStats();
    } catch (err) {
      patchState(source.month, {
        status: 'error',
        error: (err && err.message) || '加载失败',
      });
    }
  };

  return (
    <div
      role="dialog"
      aria-label="内容归档"
      className="absolute top-full left-0 mt-2 w-[400px] bg-white rounded-xl shadow-2xl border border-gray-200 p-5 z-[9999]"
      style={{ transform: 'translateX(-10%)' }}
    >
      {/* 标题 */}
      <div className="mb-4">
        <h3 className="text-base font-bold text-gray-900">📦 内容归档</h3>
        <p className="text-xs text-gray-500 mt-0.5">选择归档源，从网络加载并写入本地 IndexedDB</p>
      </div>

      {/* 「选择源」下拉：三个源（map）单选 */}
      {showGroups ? (
        <div className="mb-3 space-y-1">
          {groups.map((group) => {
            const groupSources = listSources(group.sources);
            const ready = groupSources.filter((item) => item.address).length;
            const active = group.key === activeGroup.key;

            return (
              <button
                type="button"
                key={group.key}
                onClick={() => {
                  setGroupKey(group.key);
                  setShowGroups(false);
                }}
                className={`w-full flex items-center justify-between px-2 py-2 rounded-lg text-sm transition-colors ${
                  active ? 'bg-blue-50 text-blue-700' : 'text-gray-700 hover:bg-gray-50'
                }`}
              >
                <span className="font-medium">{group.label}</span>
                <span className="text-[10px] text-gray-400 inline-flex items-center">
                  {ready}/{groupSources.length} 已配置
                  {active ? <FontAwesomeIcon icon={faCheck} className="ml-2 text-blue-500" /> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* 源列表：按 ARCHIVE_MONTHS 默认展示 */}
      {sources.length === 0 ? (
        <div className="py-8 text-center text-xs text-gray-400 leading-relaxed">
          暂无可展示的年月，请在
          <span className="font-mono text-gray-500"> src/components/data/archiveSources.js </span>
          的 ARCHIVE_MONTHS 中填写
        </div>
      ) : (
        <>
          {/* 表头 */}
          <div className="flex items-center text-xs font-semibold text-gray-500 uppercase tracking-wider border-b border-gray-200 pb-2 mb-2">
            <div className="flex-1">源（年月）</div>
            <div className="w-24 text-right">状态</div>
          </div>

          {/* 源列表 */}
          <div className="space-y-1 max-h-[400px] overflow-y-auto">
            {sources.map((source) => {
              const state = sourceStates[stateKey(source.month)] || {};
              const loaded = loadedStats[stateKey(source.month)] || 0;
              const loading = state.status === 'loading';
              const disabled = !source.address || loading;

              return (
                <button
                  type="button"
                  key={source.month}
                  disabled={disabled}
                  onClick={() => handleImport(source)}
                  title={
                    state.error
                    || (loaded > 0 ? `已加载 ${loaded} 条，点击可重新导入并覆盖` : '')
                    || source.address
                    || '未配置源地址'
                  }
                  className={`w-full flex items-center py-2.5 px-2 rounded-lg text-sm text-left transition-colors ${
                    disabled ? 'cursor-not-allowed opacity-70' : 'hover:bg-gray-50'
                  }`}
                >
                  <div className="flex-1 min-w-0 pr-2">
                    <div className="font-medium text-gray-800">{source.label}</div>
                    <div className="text-[10px] text-gray-400 truncate">
                      {source.address || '未配置'}
                    </div>
                    {state.status === 'error' && state.error ? (
                      <div className="text-[10px] text-red-500 truncate" title={state.error}>
                        {state.error}
                      </div>
                    ) : null}
                  </div>
                  <div className="w-24 text-right flex items-center justify-end">
                    {loading ? (
                      <span className="inline-block w-4 h-4 border-2 border-blue-400 border-t-transparent rounded-full animate-spin"></span>
                    ) : state.status === 'done' ? (
                      <span className="text-blue-600 font-mono text-[10px] bg-blue-50 px-2 py-0.5 rounded-full">
                        已写入 {state.synced} 条
                      </span>
                    ) : state.status === 'error' ? (
                      <span className="text-red-500 text-[10px] inline-flex items-center gap-1">
                        <FontAwesomeIcon icon={faTriangleExclamation} />
                        重试
                      </span>
                    ) : loaded > 0 ? (
                      <span className="text-gray-500 font-mono text-[10px] bg-gray-100 px-2 py-0.5 rounded-full">
                        已加载 {loaded} 条
                      </span>
                    ) : (
                      <span className="text-gray-300 text-xs">
                        {source.address ? '点击加载' : '未配置'}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* 底部信息 + 选择源按钮 */}
      <div className="mt-3 pt-2 border-t border-gray-100 flex items-center justify-between">
        <span className="text-[10px] text-gray-400">
          {activeGroup.label} · 共 {sources.length} 个源
          {loadedOfGroup > 0 ? ` · 已加载 ${loadedOfGroup} 条` : ''}
          {configuredCount < sources.length ? ` · ${sources.length - configuredCount} 个未配置` : ''}
        </span>
        <button
          type="button"
          aria-expanded={showGroups}
          onClick={() => setShowGroups((prev) => !prev)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs text-blue-600 bg-blue-50 hover:bg-blue-100 transition-colors"
        >
          <FontAwesomeIcon icon={faDatabase} />
          选择源
        </button>
      </div>
    </div>
  );
};

export default ArchiveTooltip;
