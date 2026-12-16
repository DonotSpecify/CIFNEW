/**
 * 个人收藏页
 *
 * 展示当前浏览器收藏过的公司：
 *  - 收藏数据来自 collectCompanyService（localStorage），按收藏时间倒序；
 *  - companies 为 App 当前公司列表（含 OrbitDB 新增），优先用最新数据覆盖收藏快照；
 *  - 点击卡片在公司详情覆盖层中查看，可返回收藏列表；
 *  - 监听收藏变化事件 / storage 事件，取消收藏后列表实时更新。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faStar } from '@fortawesome/free-solid-svg-icons';
import CompanyCard from './CompanyCard';
import CompanyDetail from './CompanyDetail';
import { companyKeyOf } from '../../services/companyRelatedService';
import { getCollectedCompanies, COLLECT_CHANGED_EVENT } from '../../services/collectCompanyService';

function CollectPage({ companies = [] }) {
  const navigate = useNavigate();
  const [collectedCompanies, setCollectedCompanies] = useState(() => getCollectedCompanies());
  const [selectedCompany, setSelectedCompany] = useState(null);

  // 同标签页（自定义事件）与跨标签页（storage）同步收藏列表
  useEffect(() => {
    const sync = () => setCollectedCompanies(getCollectedCompanies());
    sync();
    window.addEventListener(COLLECT_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(COLLECT_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // 收藏快照 → 当前公司列表中的最新对象（找不到时回退快照，避免 OrbitDB 未加载时丢卡片）
  const collectedList = useMemo(() => {
    const currentMap = new Map();
    (Array.isArray(companies) ? companies : []).forEach((company) => {
      const key = companyKeyOf(company);
      if (key) currentMap.set(key, company);
    });
    return collectedCompanies
      .map((item) => currentMap.get(companyKeyOf(item)) || item)
      .filter((item) => companyKeyOf(item));
  }, [companies, collectedCompanies]);

  // 查看收藏公司详情（覆盖层，关闭后回到收藏列表）
  if (selectedCompany) {
    return (
      <CompanyDetail
        company={selectedCompany}
        onClose={() => setSelectedCompany(null)}
      />
    );
  }

  return (
    <div className="max-w-6xl mx-auto p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <FontAwesomeIcon icon={faStar} className="text-yellow-400" />
            个人收藏
            <span className="text-sm font-normal text-gray-500">（{collectedList.length}）</span>
          </h1>
          <p className="text-sm text-gray-500 mt-1">收藏保存在当前浏览器，换设备后需重新收藏</p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-primary-600 bg-primary-50 rounded-lg hover:bg-primary-100 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
          返回公司列表
        </button>
      </div>

      {collectedList.length === 0 ? (
        <div className="bg-white rounded-2xl shadow-sm p-12 text-center">
          <FontAwesomeIcon icon={faStar} className="text-5xl text-gray-300 mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">还没有收藏的公司</h3>
          <p className="text-gray-500 mb-6">在公司列表或公司详情页点击星标即可收藏</p>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-primary-600 rounded-lg hover:bg-primary-700 transition-colors"
          >
            去公司列表看看
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {collectedList.map((company) => (
            <CompanyCard
              key={companyKeyOf(company)}
              company={company}
              onClick={setSelectedCompany}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default CollectPage;
