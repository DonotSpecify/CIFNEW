import React, { useEffect, useState, useCallback } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import Navigation from './components/Layout/Navigation';
import MarkdownEditor from './components/Editor/MarkdownEditor';
import ALLArticles from './components/Articles/ALLArticles';
import MyDocuments from './components/Articles/MyDocuments';
import HappyFooter from './components/Articles/AppFooter';
import ArticleDetail from './components/Articles/ArticleDetail';
import { SearchProvider, useSearch } from './context/SearchContext';
import { QaChapterProvider } from './context/QaChapterContext';
// import { loadAndStoreData } from "./services/loadCompInfo";
import CompanySearchBar from './components/Home/CompanySearchBar';
import CompanyList from './components/Home/CompanyList';
import CompanyDetail from './components/Home/CompanyDetail';
import CollectPage from './components/Home/CollectPage';
import HomeTour from './components/Home/HomeTour';
import StandardizePage from './components/Standardization/StandardizePage';
import NotFoundPage from './components/Home/NotFoundPage';
import { mockCompanies as initialCompanies } from './components/data/transformed_companies';


import CytoscapeTree from './components/Editor/CytoscapeTree';
// import pubsubAggregator from './services/pubsubAggregator';
import backendClient from './services/backendClient';
import { syncAllMonthsToIndexedDB } from './services/orbitUpdateService';
import { fetchOrbitCompanies, mergeCompanies } from './services/orbitCompanyService';
import MonthlyDbTest from './components/Test/MonthlyDbTest';
import OrbitDbDocTest from './components/Test/OrbitDbDocTest';
import OrbitServerTest from './components/Test/OrbitServerTest';
import TestRouter from './components/Test/TestRouter';
import CommonQAPage from './components/QA/CommonQAPage';


/** 归一化：去掉首尾空白并转小写（中文无影响，英文城市/行业大小写兼容） */
const normalizeText = (v) => String(v === undefined || v === null ? '' : v).trim().toLowerCase();

/**
 * 双向包含匹配：任意一方包含另一方即命中
 * 深圳 ↔ 深圳市 ↔ 深圳市南山区
 */
const isLooseMatch = (value, keyword) => {
  const field = normalizeText(value);
  const query = normalizeText(keyword);
  if (!query) return true;   // 未填写 → 不参与过滤
  if (!field) return false;  // 公司侧为空 → 不匹配
  return field.includes(query) || query.includes(field);
};

/** 关键词匹配：名称 / 描述 / 行业 任一字段双向包含关键词即通过 */
const matchKeyword = (company, keyword) => {
  const query = normalizeText(keyword);
  if (!query) return true;
  return [company.name, company.description, company.industry]
    .some((field) => isLooseMatch(field, query));
};

/**
 * 公司列表过滤：关键词 + 行业 + 地区 同时生效
 *
 * 地区/行业使用双向包含（深圳 ↔ 深圳市），避免下拉值「深圳」
 * 匹配不到数据里的「深圳市」「深圳市南山区」。
 * 地区还会同时匹配 province 字段：输入「河北」可命中该省所有市的公司。
 *
 * @param {Array} companies
 * @param {{query?: string, industry?: string, city?: string}} [filters]
 * @returns {Array}
 */
const filterCompanies = (companies, { query = '', industry = '', city = '' } = {}) => {
  const list = Array.isArray(companies) ? companies : [];
  return list.filter((company) => (
    matchKeyword(company, query)
    && isLooseMatch(company.industry, industry)
    && (isLooseMatch(company.city, city) || isLooseMatch(company.province, city))
  ));
};

/**
 * 汇总公司列表里真实出现的行业，供首页搜索栏的「行业」下拉动态展示
 * （写死选项会与数据对不上，例如数据里是「软件开发」而不是「互联网」）
 * 排序：公司数量多的在前，同数量按名称排序，保证刷数据后顺序稳定
 */
const buildIndustryOptions = (companies) => {
  const counter = new Map();
  (Array.isArray(companies) ? companies : []).forEach((company) => {
    const name = String(company && company.industry || '').trim();
    if (!name) return;
    counter.set(name, (counter.get(name) || 0) + 1);
  });
  return [...counter.entries()]
    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([name]) => name);
};


// 内部组件，确保 useNavigate 在 Router 内部使用
const AppRoutes = () => {
  const [companies, setCompanies] = useState(initialCompanies);
  const [selectedCompany, setSelectedCompany] = useState(null);
  const [listCurrentPage, setListCurrentPage] = useState(1);
  const { searchQuery, industry, city, setIndustryOptions } = useSearch();
  const filteredCompanies = filterCompanies(companies, {
    query: searchQuery,
    industry,
    city,
  });

  // 行业下拉选项跟随公司列表变化（含 OrbitDB 载入 / 弹窗新增的公司）
  useEffect(() => {
    setIndustryOptions(buildIndustryOptions(companies));
  }, [companies, setIndustryOptions]);

  // 点击公司卡片时不跳转路由，改为设置选中公司以显示覆盖层
  const handleCompanyClick = useCallback((company) => {
    setSelectedCompany(company);
  }, []);

  const [isEditing, setIsEditing] = useState(false);
  const [editCompany, setEditCompany] = useState(null);

  const handleCloseDetail = useCallback(() => {
    setSelectedCompany(null);
    setIsEditing(false);
    setEditCompany(null);
  }, [setSelectedCompany, setIsEditing, setEditCompany]);

  const handleEdit = useCallback((company) => {
    setEditCompany(company);
    setIsEditing(true);
  }, []);

  const handleBackFromEdit = useCallback(() => {
    setIsEditing(false);
    setEditCompany(null);
  }, []);

  useEffect(() => {
    // loadAndStoreData(); // 加载爬取的上市公司json数据

    // 自动同步 orbit-config.json 中所有月份 OrbitDB 数据到 IndexedDB
    // （月份来源：后端 /api/dbs 返回的 YYYY-MM 月度库名）
    syncAllMonthsToIndexedDB().catch(err => {
      console.error('OrbitDB 月度同步失败:', err);
    });

    // 读取 OrbitDB companies 数据库中「新增公司节点」写入的公司，追加到列表末尾
    let cancelled = false;
    fetchOrbitCompanies().then(({ docs, error }) => {
      if (cancelled || error || docs.length === 0) return;
      setCompanies(prev => mergeCompanies(prev, docs));
      console.log(`✅ 已从 OrbitDB companies 载入 ${docs.length} 条公司数据`);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-screen bg-gray-100">
      <Navigation />

      <main className="container mx-auto py-6">
        <Routes>
          <Route
            path="/"
            element={
              <div>
                {selectedCompany ? (
                  <CompanyDetail
                    company={selectedCompany}
                    onClose={handleCloseDetail}
                    onEdit={() => handleEdit(selectedCompany)}
                    isEditing={isEditing && editCompany?.id === selectedCompany?.id}
                    onBackFromEdit={isEditing ? handleBackFromEdit : undefined}
                  />
                ) : (
                  <>
                    <CompanyList
                      companies={filteredCompanies}
                      onCompanyClick={handleCompanyClick}
                      onAddCompany={(newCompany) => setCompanies(prev => [...prev, newCompany])}
                      currentPage={listCurrentPage}
                      onPageChange={setListCurrentPage}
                    />
                    {/* 首页新手引导：仅列表视图挂载，详情页自动卸载 */}
                    <HomeTour />
                    {/* <ALLArticles /> */}
                  </>
                )}
                <HappyFooter />
              </div>
            }
          />
          <Route
            path="/editor"
            element={
              <MarkdownEditor company={null} />
            }
          />

          <Route
            path="/searchtree"
            element={
              <CytoscapeTree />
            }
          />

          <Route path="/standardize" element={<StandardizePage />} />
          <Route path="/qa" element={<CommonQAPage />} />
          <Route path="/articles" element={<MyDocuments />} />
          <Route path="/collect" element={<CollectPage companies={companies} />} />
          <Route path="/article/:id" element={<ArticleDetail />} />
          <Route path="/company/:id" element={<CompanyDetail />} />
          <Route path="/test" element={<TestRouter />} />
          <Route path="/test/orbit-server" element={<OrbitServerTest />} />
          <Route path="/test/orbitdb-doc" element={<OrbitDbDocTest />} />
          <Route path="/test/monthly-db" element={<MonthlyDbTest />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
    </div>
  );
};

const App = () => {
  const [backendReady, setBackendReady] = useState(false);

  useEffect(() => {
    // pubsubAggregator.start().catch(err => {
    //   console.error('PubSubAggregator 启动失败:', err);
    // });

    // 检测后端服务是否就绪
    let mounted = true;
    const check = async () => {
      try {
        await backendClient.ping();
        if (mounted) setBackendReady(true);
      } catch {
        // 重试
        setTimeout(check, 2000);
      }
    };
    check();

    return () => {
      mounted = false;
      // pubsubAggregator.stop().catch(err => {
      //   console.error('PubSubAggregator 停止失败:', err);
      // });
    };
  }, []);

  if (!backendReady) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-100">
        <div className="text-center">
          <div className="text-2xl mb-4">⏳ 正在连接后端 OrbitDB 服务...</div>
          <div className="text-gray-500">请等待后端(npm run backend)启动……</div>
        </div>
      </div>
    );
  }

  return (
    <SearchProvider>
      <QaChapterProvider>
        <Router>
          <AppRoutes />
        </Router>
      </QaChapterProvider>
    </SearchProvider>
  );
};

export default App;
