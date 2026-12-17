'use client';

import React, { useState, useEffect } from 'react';

// 支持微调的纸张尺寸（目前只给 94x10 开绿灯）
const TARGET_PAPER_SIZES = ['94x10'];
const STEP = 2; // 每次步进 2 dot（600 DPI 下 24 dot ≈ 1mm，2 dot ≈ 0.08mm）
const MAX_OFFSET = 120; // 最大微调范围 ±120 dot（约 ±5mm）

export default function PrintOffsetTuner({ paperSize, onChange }) {
  const [isOpen, setIsOpen] = useState(false);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);

  // 安全写入 localStorage
  const writeOffsetStorage = (axis, value) => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(`print_offset_${paperSize}_${axis}`, String(value));
    } catch {
      // 忽略存储写入异常
    }
  };

  // 安全读取 localStorage
  useEffect(() => {
    if (!TARGET_PAPER_SIZES.includes(paperSize)) return;
    if (typeof window === 'undefined') return;

    let nextX = 0;
    let nextY = 0;

    try {
      const savedX = window.localStorage.getItem(`print_offset_${paperSize}_x`);
      const savedY = window.localStorage.getItem(`print_offset_${paperSize}_y`);
      nextX = savedX !== null ? Math.round(Number(savedX)) || 0 : 0;
      nextY = savedY !== null ? Math.round(Number(savedY)) || 0 : 0;
    } catch {
      nextX = 0;
      nextY = 0;
    }

    setOffsetX(nextX);
    setOffsetY(nextY);
    onChange?.({ x: nextX, y: nextY });
  }, [paperSize]);

  if (!TARGET_PAPER_SIZES.includes(paperSize)) return null;

  const handleAdjust = (axis, delta) => {
    const current = axis === 'x' ? offsetX : offsetY;
    const newVal = Math.round(current + delta);
    if (newVal < -MAX_OFFSET || newVal > MAX_OFFSET) return;

    if (axis === 'x') {
      setOffsetX(newVal);
      writeOffsetStorage('x', newVal);
      onChange?.({ x: newVal, y: offsetY });
    } else {
      setOffsetY(newVal);
      writeOffsetStorage('y', newVal);
      onChange?.({ x: offsetX, y: newVal });
    }
  };

  return (
    <div className="inline-block">
      {/* 小按钮：不再悬浮 */}
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        className="px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded border border-gray-300 transition-colors"
        title="打印微调 (单位: dot)"
      >
        🛠️ 微调{offsetX !== 0 || offsetY !== 0 ? ` (${offsetX},${offsetY})` : ''}
      </button>

      {/* 面板：跟在按钮下面，不再 fixed */}
      {isOpen && (
        <div className="mt-2 bg-white p-3 rounded-lg shadow border border-gray-200 w-56">
          <div className="flex justify-between items-center mb-2 border-b pb-1">
            <h4 className="font-semibold text-xs text-gray-700">
              微调 ({paperSize} · dot)
            </h4>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="text-gray-400 hover:text-gray-600 text-xs"
            >
              ✕
            </button>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleAdjust('y', -STEP)}
              className="px-3 py-1 bg-gray-100 hover:bg-gray-200 rounded text-xs"
              title="向上移动 (-5 dot)"
            >
              ↑
            </button>

            <div className="flex gap-1.5 items-center">
              <button
                type="button"
                onClick={() => handleAdjust('x', -STEP)}
                className="px-3 py-1 bg-gray-100 hover:bg-gray-200 rounded text-xs"
                title="向左移动 (-5 dot)"
              >
                ←
              </button>

              <div className="text-[11px] text-gray-600 text-center w-20">
                X: {offsetX}
                <br />
                Y: {offsetY}
              </div>

              <button
                type="button"
                onClick={() => handleAdjust('x', STEP)}
                className="px-3 py-1 bg-gray-100 hover:bg-gray-200 rounded text-xs"
                title="向右移动 (+5 dot)"
              >
                →
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleAdjust('y', STEP)}
              className="px-3 py-1 bg-gray-100 hover:bg-gray-200 rounded text-xs"
              title="向下移动 (+5 dot)"
            >
              ↓
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setOffsetX(0);
              setOffsetY(0);
              writeOffsetStorage('x', 0);
              writeOffsetStorage('y', 0);
              onChange?.({ x: 0, y: 0 });
            }}
            className="mt-2 w-full text-[11px] text-gray-500 hover:text-red-600 underline"
          >
            归零
          </button>
        </div>
      )}
    </div>
  );
}