/**
 * 公司「个人收藏」本地存储服务
 *
 * 设计说明：
 *  - 收藏属于「个人」数据，当前项目没有后端用户体系，故按浏览器保存在 localStorage；
 *  - 存储结构为 Company[]（最新收藏在前），唯一键复用 companyKeyOf：String(_id ?? id)，
 *    与 companyRelatedService / orbitCompanyService 的去重键保持一致，兼容 OrbitDB 新增公司；
 *  - 写入后派发 COLLECT_CHANGED_EVENT 自定义事件，供同页面的卡片 / 收藏页实时同步；
 *    跨标签页由各组件监听原生 storage 事件；
 *  - 读取遇到损坏 JSON / 非数组时只告警并返回空数组，不抛错。
 */
import { companyKeyOf } from './companyRelatedService';

const STORAGE_KEY = 'collectedCompanies';

/** 收藏变化事件名（同标签页内跨组件同步） */
export const COLLECT_CHANGED_EVENT = 'collectedCompaniesChanged';

/** localStorage 存储键（导出便于排查） */
export const COLLECT_STORAGE_KEY = STORAGE_KEY;

/** 安全获取 localStorage（隐私模式 / SSR 下可能不可用） */
const getStorage = () => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch (err) {
    return null;
  }
};

/** 派发收藏变化事件 */
const notify = (companies) => {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  if (typeof CustomEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(COLLECT_CHANGED_EVENT, { detail: companies }));
};

/**
 * 读取收藏公司列表（按收藏时间倒序，最新在前）
 * 损坏数据 / 非数组 / 无标识的条目会被过滤，不抛错。
 * @returns {Object[]} 公司对象数组
 */
export function getCollectedCompanies() {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    return parsed.filter((company) => {
      const key = companyKeyOf(company);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } catch (err) {
    console.warn('⚠️ 读取个人收藏失败，已忽略损坏数据:', err);
    return [];
  }
}

/**
 * 写入收藏列表并通知订阅方
 * @param {Object[]} companies
 * @returns {Object[]} 写入后的列表
 */
export function saveCollectedCompanies(companies) {
  const list = Array.isArray(companies) ? companies : [];
  const storage = getStorage();
  try {
    if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch (err) {
    console.warn('⚠️ 保存个人收藏失败:', err);
  }
  notify(list);
  return list;
}

/**
 * 是否已收藏该公司（以 companyKeyOf 判重）
 * @param {Object} company
 * @returns {boolean}
 */
export function isCollectedCompany(company) {
  const key = companyKeyOf(company);
  if (!key) return false;
  return getCollectedCompanies().some((item) => companyKeyOf(item) === key);
}

/**
 * 收藏公司（已收藏则保持原样；最新收藏排在最前）
 * @param {Object} company
 * @returns {Object[]} 更新后的收藏列表
 */
export function addCollectedCompany(company) {
  const key = companyKeyOf(company);
  const companies = getCollectedCompanies();
  if (!key) return companies;
  if (companies.some((item) => companyKeyOf(item) === key)) return companies;
  return saveCollectedCompanies([company, ...companies]);
}

/**
 * 取消收藏公司
 * @param {Object} company
 * @returns {Object[]} 更新后的收藏列表
 */
export function removeCollectedCompany(company) {
  const key = companyKeyOf(company);
  const companies = getCollectedCompanies();
  if (!key) return companies;
  return saveCollectedCompanies(companies.filter((item) => companyKeyOf(item) !== key));
}

/**
 * 切换收藏状态
 * @param {Object} company
 * @returns {{companies: Object[], isCollected: boolean}}
 */
export function toggleCollectedCompany(company) {
  const key = companyKeyOf(company);
  const companies = getCollectedCompanies();
  if (!key) return { companies, isCollected: false };

  const exists = companies.some((item) => companyKeyOf(item) === key);
  const next = exists
    ? companies.filter((item) => companyKeyOf(item) !== key)
    : [company, ...companies];
  saveCollectedCompanies(next);
  return { companies: next, isCollected: !exists };
}

const collectCompanyService = {
  getCollectedCompanies,
  saveCollectedCompanies,
  isCollectedCompany,
  addCollectedCompany,
  removeCollectedCompany,
  toggleCollectedCompany,
};

export default collectCompanyService;
