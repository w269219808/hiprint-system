'use client';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { TRACE_PAPER_CONFIG } from '@/lib/traceTemplate';

function getTodayLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const PAGE_SIZE = 20;

export default function ReprintTracePanel({ onReprint }) {
  const [datePrefix, setDatePrefix] = useState(getTodayLocal());
  const [keyword, setKeyword] = useState('');
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);

  // 统一打印份数
  const [copies, setCopies] = useState(1);

  // { [code]: item }
  const [selectedMap, setSelectedMap] = useState({});

  const normalizedCopies = useMemo(
    () => Math.min(999, Math.max(1, Number(copies) || 1)),
    [copies]
  );

  const selectedCodes = useMemo(() => Object.keys(selectedMap), [selectedMap]);

  // 监听 selectedMap 和 copies 变化，把选中的码和统一份数同步给父组件

    const onReprintRef = useRef(onReprint);
    useEffect(() => {
      onReprintRef.current = onReprint;
    }, [onReprint]);

    useEffect(() => {
      onReprintRef.current?.(selectedCodes, normalizedCopies);
    }, [selectedCodes, normalizedCopies]);

  // ===== 1. 查询历史追溯码 =====
  const handleSearch = useCallback(
    async (targetPage = 1, overrideDate) => {
      const date = overrideDate ?? datePrefix;
      if (!date && !keyword.trim()) {
        alert('请至少填写日期或关键词后再搜索');
        return;
      }

      setLoading(true);
      setSearched(true);
      setSelectedMap({});

      try {
        const params = new URLSearchParams();
        if (date) params.set('datePrefix', date.replace(/-/g, ''));
        if (keyword.trim()) params.set('keyword', keyword.trim());
        params.set('page', String(targetPage));
        params.set('pageSize', String(PAGE_SIZE));

        const res = await fetch(`/api/trace/search?${params.toString()}`);
        const result = await res.json();
        if (!result.success) throw new Error(result.message || '查询失败');

        const data = result.data;
        if (Array.isArray(data)) {
          setList(data);
          setTotal(data.length);
        } else {
          setList(data?.list || []);
          setTotal(data?.total || 0);
        }
        setPage(targetPage);
      } catch (err) {
        console.error('❌ 查询历史追溯码失败:', err);
        alert('查询失败: ' + err.message);
        setList([]);
        setTotal(0);
      } finally {
        setLoading(false);
      }
    },
    [datePrefix, keyword]
  );

  // 挂载时自动查当天
  useEffect(() => {
    handleSearch(1, getTodayLocal());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSearch(1);
    }
  };

  // ===== 2. 复选控制 =====
  const toggleItem = (item) => {
    if (!item?.code) return;
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (next[item.code]) {
        delete next[item.code];
      } else {
        next[item.code] = item;
      }
      return next;
    });
  };

  const validPageItems = useMemo(
    () => list.filter((item) => Boolean(item?.code)),
    [list]
  );

  const allCurrentSelected =
    validPageItems.length > 0 &&
    validPageItems.every((item) => Boolean(selectedMap[item.code]));

  const toggleSelectAllCurrent = () => {
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (allCurrentSelected) {
        for (const item of validPageItems) {
          delete next[item.code];
        }
      } else {
        for (const item of validPageItems) {
          if (!next[item.code]) {
            next[item.code] = item;
          }
        }
      }
      return next;
    });
  };

  const clearAll = () => {
    setSelectedMap({});
  };

  const totalPrintCount = selectedCodes.length * normalizedCopies;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="w-full bg-white p-4 rounded-lg border border-gray-200">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <h3 className="font-semibold text-gray-700">🔄 补打历史追溯码</h3>
        <span className="px-2 py-0.5 rounded-full text-xs bg-blue-50 text-blue-700 border border-blue-200 font-medium">
          📐 {TRACE_PAPER_CONFIG?.preview || '94×10mm'} (3列连排)
        </span>
      </div>

      {/* 搜索过滤 + 统一打印份数 */}
      <div className="flex flex-wrap gap-3 mb-4 items-end">
        <div>
          <label className="block text-xs text-gray-500 mb-1">按日期筛选</label>
          <input
            type="date"
            value={datePrefix}
            onChange={(e) => setDatePrefix(e.target.value)}
            className="p-1.5 border border-gray-300 rounded text-xs"
          />
        </div>

        <div>
          <label className="block text-xs text-gray-500 mb-1">统一打印份数</label>
          <input
            type="number"
            min={1}
            max={999}
            value={copies}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw === '') {
                setCopies('');
                return;
              }
              const parsed = parseInt(raw, 10);
              setCopies(
                Number.isNaN(parsed) ? 1 : Math.min(999, Math.max(1, parsed))
              );
            }}
            onBlur={() => {
              if (!copies || Number(copies) < 1) setCopies(1);
            }}
            className="w-24 p-1.5 border border-gray-300 rounded text-xs text-center font-medium bg-white"
          />
        </div>

        <div className="flex-1 min-w-[200px]">
          <label className="block text-xs text-gray-500 mb-1">
            关键词搜索（追溯码/型号）
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="输入完整或部分追溯码，回车搜索..."
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={handleKeyDown}
              className="flex-1 p-1.5 border border-gray-300 rounded text-xs"
            />
            <button
              type="button"
              onClick={() => handleSearch(1)}
              disabled={loading}
              className="px-4 py-1.5 bg-blue-600 text-white rounded text-xs hover:bg-blue-700 transition-colors disabled:opacity-50"
            >
              {loading ? '查询中...' : '搜索'}
            </button>
          </div>
        </div>
      </div>

      {/* 已选汇总提示条 */}
      {selectedCodes.length > 0 && (
        <div className="mb-3 p-2 bg-blue-50 border border-blue-100 rounded text-xs text-blue-700 flex justify-between items-center">
          <span>
            🎯 已选 <strong>{selectedCodes.length}</strong> 个码，每个打{' '}
            <strong>{normalizedCopies}</strong> 份，共{' '}
            <strong>{totalPrintCount}</strong> 份
          </span>
          <button
            type="button"
            onClick={clearAll}
            className="text-blue-600 hover:text-blue-800 underline"
          >
            清空选择
          </button>
        </div>
      )}

      {/* 结果表格 */}
      <div className="border border-gray-200 rounded max-h-[350px] overflow-y-auto text-xs">
        <table className="w-full text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-gray-50 shadow-sm">
            <tr className="border-b border-gray-200 text-gray-500">
              <th className="p-2 w-10 text-center">
                <input
                  type="checkbox"
                  checked={allCurrentSelected}
                  onChange={toggleSelectAllCurrent}
                  disabled={validPageItems.length === 0}
                  title="全选当前页"
                  className="cursor-pointer rounded border-gray-300"
                />
              </th>
              <th className="p-2">追溯码</th>
              <th className="p-2">型号</th>
              <th className="p-2">容量</th>
              <th className="p-2">颜色</th>
              <th className="p-2">操作人</th>
            </tr>
          </thead>
          <tbody>
            {list.length === 0 ? (
              <tr>
                <td colSpan="6" className="text-center py-8 text-gray-400">
                  {searched && !loading
                    ? '未找到匹配的历史追溯码'
                    : '暂无数据，请先输入条件点击搜索'}
                </td>
              </tr>
            ) : (
              list.map((item, idx) => {
                const rowKey = item.id ?? item.code ?? idx;
                const hasCode = Boolean(item?.code);
                const isSelected = hasCode && Boolean(selectedMap[item.code]);

                return (
                  <tr
                    key={rowKey}
                    onClick={() => hasCode && toggleItem(item)}
                    className={`border-b border-gray-100 transition-colors ${
                      hasCode ? 'cursor-pointer' : 'opacity-60'
                    } ${isSelected ? 'bg-blue-50/70' : 'hover:bg-gray-50'}`}
                  >
                    <td
                      className="p-2 text-center"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={!hasCode}
                        onChange={() => toggleItem(item)}
                        className="cursor-pointer rounded border-gray-300"
                      />
                    </td>
                    <td className="p-2 font-mono text-blue-600 font-medium">
                      {item.code || '-'}
                    </td>
                    <td className="p-2">{item.model || '-'}</td>
                    <td className="p-2">{item.capacity || '-'}</td>
                    <td className="p-2">{item.color || '-'}</td>
                    <td className="p-2 text-gray-400">{item.printedBy || '-'}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* 分页 */}
      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between mt-3 text-xs text-gray-500">
          <span>
            共 {total} 条，第 {page} / {totalPages} 页
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => handleSearch(page - 1)}
              className="px-3 py-1 border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-40"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => handleSearch(page + 1)}
              className="px-3 py-1 border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      )}
    </div>
  );
}