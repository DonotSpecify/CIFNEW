import React, { createContext, useState, useContext } from 'react';

const SearchContext = createContext();

export function SearchProvider({ children }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [industry, setIndustry] = useState('');
  const [city, setCity] = useState('');
  // 行业下拉选项：由 AppRoutes 依据当前公司列表动态汇总（含 OrbitDB 新增的公司），不写死
  const [industryOptions, setIndustryOptions] = useState([]);

  return (
    <SearchContext.Provider value={{ searchQuery, setSearchQuery, industry, setIndustry, city, setCity, industryOptions, setIndustryOptions }}>
      {children}
    </SearchContext.Provider>
  );
}

export function useSearch() {
  return useContext(SearchContext);
}
