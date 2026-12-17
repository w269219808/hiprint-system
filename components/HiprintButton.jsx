'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import PrinterConfigModal from './PrinterConfigModal';
import PrintOffsetTuner from './PrintOffsetTuner';

// ===== 中转服务地址 =====
const TRANSIT_HOST = process.env.NEXT_PUBLIC_TRANSIT_HOST || 'http://192.168.110.107:17521';
const TSPL_AGENT_HOST = process.env.NEXT_PUBLIC_TSPL_AGENT_HOST || 'http://192.168.110.17:17522';//打印服务

// 每次下发给打印机的标签张数（张=枚，不是码数；建议 30~50，太大易卡渲染）
const PRINT_CHUNK_SIZE = 39;

// 打印会话超时兜底（毫秒）：收不满回调也强制汇总，避免日志永不落库
const PRINT_SESSION_TIMEOUT = 90000;


// 🔑 异步获取当前登录的真实用户名
const fetchCurrentUsername = async () => {
  try {
    const res = await fetch('/api/auth/me');
    const result = await res.json();
    if (result.success && result.data?.username) {
      return result.data.username;
    }
  } catch (e) {
    // 忽略错误，走保底
  }
  return 'admin';
};


export default function HiprintButton({
  templateData,
  printData,
  buttonText = '预览/导出标签',
  silent = false,
  printerName = '',
  onBeforePrint,
  labelType = '标签',
  defaultPDFMode = true,
  disabled = false,
}) {
  const [hiprintObj, setHiprintObj] = useState(null);
  const [isReady, setIsReady] = useState(false);
  const [printerList, setPrinterList] = useState([]);
  const [selectedPrinter, setSelectedPrinter] = useState('');
  const [isClientReady, setIsClientReady] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [usePDF, setUsePDF] = useState(defaultPDFMode);

  const [printToast, setPrintToast] = useState(null); // { type: 'success' | 'error', text: string }

  useEffect(() => {
    setUsePDF(defaultPDFMode);
  }, [defaultPDFMode]);

  const [showConfigModal, setShowConfigModal] = useState(false);
  const [printerConfigs, setPrinterConfigs] = useState({});
  const [isConfigLoaded, setIsConfigLoaded] = useState(false);

  const userSelectedRef = useRef(false);
  const refreshTimerRef = useRef(null);
  const [offsetX, setOffsetX] = useState(0);

  // ===== 打印会话追踪（选择一：整体成功/失败，不追踪到具体批次） =====
  const printSessionRef = useRef({
    total: 0,       // 本次发出的批数
    settled: 0,     // 已收到回调的批数
    failed: 0,      // 失败批数
    errors: [],     // 失败信息
    dataList: null, // 本次打印数据（用于写日志）
    logged: false,  // 防止重复写最终日志
    timer: null,    // 超时兜底
    cleanup: null,  // 卸载监听函数
  });

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);


  //----------------------------新增加-------------------------------------
  // 仅当纸张为 94x10mm 3列连排时生成 TSPL
const isTraceThreeColPaper = (paperWidth, paperHeight) =>
  Number(paperWidth) === 94 && Number(paperHeight) === 10;

// 转义双引号，防止编号或文本中出现引号破坏 TSPL 语法
const escapeTsplString = (str = '') => String(str).replace(/"/g, '');

// 整批 TSPL 拼装：整批开头只发一次纸张与定位参数，每行只发 CLS + 内容 + PRINT 1,1
function buildBatchTspl(rows = [], offsetX = 0) {
  const dx = Number(offsetX) || 0;
  const header = [
    'SIZE 94 mm,10 mm',
    'GAP 2 mm,0 mm',
    // 'SPEED 3',
    // 'DENSITY 10',
    'DIRECTION 1',
    'REFERENCE 0,0',
    'OFFSET 0 mm',
    'SHIFT 0',
    'SET TEAR ON',
  ];

  const body = rows.flatMap((row) => {
    const lines = ['CLS'];
    const cols = [
      {
        code: row.code1,
        text: row.showCode1 || row.code1,
        barX: 80 + dx,
        barY: 22,
        textX: 190 + dx,
        textY: 188,
        fontSize: '5,5',
      },
      {
        code: row.code2,
        text: row.showCode2 || row.code2,
        barX: 836 + dx,
        barY: 22,
        textX: 955 + dx,
        textY: 188,
        fontSize: '5,5',
      },
      {
        code: row.code3,
        text: row.showCode3 || row.code3,
        barX: 1592 + dx,
        barY: 22,
        textX: 1700 + dx,
        textY: 188,
        fontSize: '5,5',
      },
    ];

    cols.forEach((col) => {
      if (!col.code) return;
      const safeCode = escapeTsplString(col.code);
      const safeText = escapeTsplString(col.text);
      lines.push(`BARCODE ${col.barX},${col.barY},"128",160,0,0,4,8,"${safeCode}"`);
      lines.push(`TEXT ${col.textX},${col.textY},"0",0,${col.fontSize},"${safeText}"`);
    });

    lines.push('PRINT 1,1');
    return lines;
  });

  return [...header, ...body].join('\r\n') + '\r\n';
}

// 发送单批 TSPL 到 Go 打印服务
async function sendTsplBatch({ tspl, printer }) {
  const res = await fetch(`${TSPL_AGENT_HOST}/print-tspl`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({
      printerName: printer,
      tspl,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.message || `TSPL 打印请求失败 (HTTP ${res.status})`);
  }
  return data;
}
//------------------------------------------------------------------


  const toastTimerRef = useRef(null);

  const notifyPrintResult = (allOk, text) => {
    setPrintToast({
      type: allOk ? 'success' : 'error',
      text: text || (allOk ? '✅ 打印完成' : '❌ 打印失败，请检查打印机状态'),
    });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setPrintToast(null), 3000);
  };

  // ===== 3. 加载配置 =====
  useEffect(() => {
    const loadConfigs = async () => {
      try {
        const res = await fetch('/api/printer-configs');
        const data = await res.json();
        const configMap = {};
        data.forEach(item => {
          const key = item.paperSize || item.paper_size;
          const value = item.printerName || item.printer_name;
          if (key && value) {
            configMap[key] = value;
          }
        });
        setPrinterConfigs(configMap);
        setIsConfigLoaded(true);
        console.log('📋 加载打印机配置:', configMap);
      } catch (error) {
        console.warn('加载打印机配置失败:', error);
        setIsConfigLoaded(true);
      }
    };

    loadConfigs();
  }, []);


  // ✅ 自动匹配：仅当用户未手动选择时执行，避免覆盖用户选择
  useEffect(() => {
    if (!isConfigLoaded) return;
    if (!templateData) return;
    if (printerList.length === 0) return;
    if (userSelectedRef.current) return;

    const panel = templateData?.panels?.[0] || {};
    const sizeKey = `${panel.width}x${panel.height}`;
    const matchedPrinter = printerConfigs[sizeKey];

    console.log('🔍 自动匹配检查:', { sizeKey, matchedPrinter });

    if (matchedPrinter) {
      const exists = printerList.some(p => p.name === matchedPrinter);
      if (exists && selectedPrinter !== matchedPrinter) {
        setSelectedPrinter(matchedPrinter);
        console.log(`✅ 自动匹配: ${sizeKey} → ${matchedPrinter}`);
      }
    }
  }, [isConfigLoaded, templateData, printerList, printerConfigs, selectedPrinter]);


  // ===== 4. 保存配置 =====
  const handleSaveConfigs = async (configs) => {
    try {
      const payload = Object.entries(configs).map(([paperSize, printerName]) => ({
        paperSize,
        printerName,
      }));

      await fetch('/api/printer-configs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      setPrinterConfigs(configs);
      alert('✅ 配置保存成功！');
    } catch (error) {
      alert('❌ 保存失败：' + error.message);
    }
  };

  // ===== 获取模板纸张尺寸 =====
  const getPaperSize = (template) => {
    const panel = template?.panels?.[0] || {};
    if (!panel.width || !panel.height) {
      console.warn('⚠️ 模板缺少纸张尺寸，使用默认 60x30mm');
    }
    return {
      width: panel.width || 60,
      height: panel.height || 30,
    };
  };

  // ===== 构建日志摘要 =====
  const buildLogSummary = (dataList) => {
    const list = Array.isArray(dataList) ? dataList : dataList ? [dataList] : [];
    const first = list[0] || {};
    const chunksCount = Number(list.chunksCount || first.chunksCount) || 1;
    const barcodes = [
      ...new Set(
        list
          .flatMap((d) => [d.barcode, d.labelText, d.sequence, d.code1, d.code2, d.code3])
          .filter(Boolean)
      ),
    ];

    const calculatedTotalCount = list.totalCount || first.totalCount || barcodes.length || list.length;

    const currentUsername =
      list.username ||
      first.username ||
      (typeof window !== 'undefined' ? localStorage.getItem('username') || 'admin' : 'admin');

    return {
      username: currentUsername,
      totalCount: calculatedTotalCount,
      copiesPerCode: list.copiesPerCode || first.copiesPerCode || 1,
      copies: calculatedTotalCount,
      chunksCount,
      model: list.model || first.model,
      capacity: list.capacity || first.capacity,
      color: list.color || first.color,
      customer: list.customer || first.customer,
      barcodes: barcodes.length > 6 ? [barcodes[0], barcodes[barcodes.length - 1]] : barcodes,
      rawBarcodeCount: barcodes.length,
    };
  };

  // ===== 上报打印日志 =====
  const sendPrintLog = async ({ dataList, status = 'SUCCESS', mode = '打印', errorMessage }) => {
    if (mode === '预览' || status === 'PREVIEW') {
      console.log('当前为预览模式，不写入数据库日志');
      return;
    }

    try {
      const currentUsername = await fetchCurrentUsername();

      const summary = buildLogSummary(dataList);
      if (errorMessage) summary.error = errorMessage;
      summary.username = currentUsername;

      await fetch('/api/print-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          printType: `${labelType} ${mode}`,
          contentSummary: summary,
          printerName: selectedPrinter || printerName || '',
          copies: summary.copies || summary.totalCount || 1,
          status,
        }),
      });
    } catch (error) {
      console.error('写入打印日志失败:', error);
    }
  };

  // ===== 打印会话汇总：收满所有批次后写最终日志 =====
  const maybeFinalizePrintLog = () => {
    const session = printSessionRef.current;
    if (session.logged) return;
    if (session.total <= 0) return;
    if (session.settled < session.total) return;

    session.logged = true;
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }

    const allOk = session.failed === 0;

       // 👇 新增：弹出结果提示
    notifyPrintResult(allOk,allOk ? `✅ 打印任务已提交成功（共 ${session.total} 批）`
              : `❌ 打印异常：${session.errors[0] || '部分批次未完成'}`);

    sendPrintLog({
      dataList: session.dataList,
      status: allOk ? 'SUCCESS' : 'FAILED',
      mode: allOk ? '打印(成功)' : '打印(部分失败)',
      errorMessage: allOk ? undefined : session.errors.join('; '),
    });
  };

  // ===== 给 PrintTemplate 实例挂监听，返回清理函数 =====
  const attachSessionListeners = (customTemplate) => {
    const session = printSessionRef.current;

    const onSuccess = () => {
      session.settled += 1;
      console.log(`✅ 打印回调成功 ${session.settled}/${session.total}`);
      maybeFinalizePrintLog();
    };
    const onError = (data) => {
      session.settled += 1;
      session.failed += 1;
      const msg = data?.msg || data?.message || data?.error || '未知打印错误';
      session.errors.push(msg);
      console.error(`❌ 打印回调失败 ${session.settled}/${session.total}`, data);
      maybeFinalizePrintLog();
    };

    // vue-plugin-hiprint 0.0.60：print2 封装层事件为 printSuccess / printError
    customTemplate.on?.('printSuccess', onSuccess);
    customTemplate.on?.('printError', onError);
    // 兜底：部分版本 socket 层用 success / error，但为避免双计数这里不挂，
    // 若实测 printSuccess/printError 不触发，再注释上面两行、放开下面两行。
    // customTemplate.on?.('success', onSuccess);
    // customTemplate.on?.('error', onError);

    return () => {
      try {
        customTemplate.off?.('printSuccess', onSuccess);
        customTemplate.off?.('printError', onError);
        customTemplate.off?.('success', onSuccess);
        customTemplate.off?.('error', onError);
      } catch (e) {
        // ignore
      }
    };
  };

  // ===== 1. 初始化 Hiprint =====
  useEffect(() => {
    let isMounted = true;
    let socketRef = null;
    const handlers = {};

    import('vue-plugin-hiprint').then((module) => {
      if (!isMounted) return;

      const targetHiprint = module.hiprint || module.default?.hiprint || window.hiprint;
      if (!targetHiprint) return;

      try {
        const defaultProvider = function () {
          this.addElementTypes = function (context) {
            context.addPrintElementTypes('default', []);
          };
        };

        targetHiprint.init({
          host: TRANSIT_HOST,
          token: 'hiprint',
          providers: [new defaultProvider()],
        });
        console.log('✅ Hiprint 已连接到中转服务:', TRANSIT_HOST);

        const socket = targetHiprint.hiwebSocket?.socket;
        if (socket) {
          socketRef = socket;

          if (!socket.connected) {
            console.log('🔄 WebSocket 未连接，手动连接...');
            socket.connect();
          }

          handlers.connect = () => {
            if (!isMounted) return;
            console.log('✅ WebSocket 已连接');
            setIsLoading(true);
            socket.emit('getClients');
          };

          handlers.printerList = (list) => {
            if (!isMounted) return;
            if (list && list.length > 0) {
              setPrinterList(list);
              setIsClientReady(true);
              setIsLoading(false);
              clearRefreshTimer();

              if (!userSelectedRef.current) {
                const defaultPrinter = list.find((p) => p.isDefault);
                if (defaultPrinter) setSelectedPrinter(defaultPrinter.name);
                else setSelectedPrinter(list[0].name);
              }
            }
          };

          handlers.clients = (data) => {
            if (!isMounted) return;
            const allPrinters = [];
            for (const id in data) {
              if (data[id].printerList) {
                allPrinters.push(
                  ...data[id].printerList.map((printer) => ({
                    ...printer,
                    clientId: printer.clientId || id,
                  }))
                );
              }
            }
            if (allPrinters.length > 0) {
              setPrinterList(allPrinters);
              setIsClientReady(true);
              setIsLoading(false);
              clearRefreshTimer();

              if (!userSelectedRef.current) {
                const defaultPrinter = allPrinters.find((p) => p.isDefault);
                if (defaultPrinter) setSelectedPrinter(defaultPrinter.name);
                else setSelectedPrinter(allPrinters[0].name);
              }
            }
          };

          handlers.disconnect = () => {
            if (!isMounted) return;
            console.warn('⚠️ WebSocket 断开连接');
            setIsClientReady(false);
            setIsLoading(false);
          };

          handlers.connect_error = (err) => {
            if (!isMounted) return;
            console.error('❌ WebSocket 连接错误:', err);
            setIsLoading(false);
          };

          socket.on('connect', handlers.connect);
          socket.on('printerList', handlers.printerList);
          socket.on('clients', handlers.clients);
          socket.on('disconnect', handlers.disconnect);
          socket.on('connect_error', handlers.connect_error);

          if (socket.connected) {
            console.log('✅ Socket 已连接，直接请求');
            socket.emit('getClients');
          }
        } else {
          console.warn('⚠️ 未找到 WebSocket 实例，使用轮询方式');
          let retryCount = 0;
          const maxRetries = 10;
          const pollInterval = setInterval(() => {
            if (!isMounted) { clearInterval(pollInterval); return; }
            try {
              const template = new targetHiprint.PrintTemplate({ template: { panels: [] } });
              const list = template.getPrinterList();
              if (list && list.length > 0) {
                setPrinterList(list);
                setIsClientReady(true);
                setIsLoading(false);
                const defaultPrinter = list.find((p) => p.isDefault);
                if (!userSelectedRef.current) {
                  if (defaultPrinter) setSelectedPrinter(defaultPrinter.name);
                  else setSelectedPrinter(list[0].name);
                }
                clearInterval(pollInterval);
              } else {
                retryCount++;
                if (retryCount >= maxRetries) {
                  clearInterval(pollInterval);
                  setIsLoading(false);
                  console.warn('⚠️ 轮询获取打印机列表超时');
                }
              }
            } catch (e) {
              retryCount++;
              if (retryCount >= maxRetries) {
                clearInterval(pollInterval);
                setIsLoading(false);
              }
            }
          }, 1000);
        }
      } catch (e) {
        console.warn('hiprint init bypassed:', e);
      }

      if (isMounted) {
        setHiprintObj(targetHiprint);
        setIsReady(true);
      }
    });

    return () => {
      isMounted = false;
      clearRefreshTimer();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current); 
      // 清理会话监听与定时器
      const session = printSessionRef.current;
      if (session.timer) clearTimeout(session.timer);
      if (session.cleanup) session.cleanup();
      if (socketRef) {
        try {
          socketRef.off('connect', handlers.connect);
          socketRef.off('printerList', handlers.printerList);
          socketRef.off('clients', handlers.clients);
          socketRef.off('disconnect', handlers.disconnect);
          socketRef.off('connect_error', handlers.connect_error);
        } catch (e) {
          // ignore
        }
      }
    };
  }, [clearRefreshTimer]);

  // ===== 2. 刷新打印机列表 =====
  const refreshPrinterList = () => {
    if (!hiprintObj) {
      alert('⚠️ Hiprint 未初始化');
      return;
    }
    const socket = hiprintObj.hiwebSocket?.socket;
    if (socket && socket.connected) {
      setIsLoading(true);
      socket.emit('getClients');
      clearRefreshTimer();
      refreshTimerRef.current = setTimeout(() => {
        setIsLoading(false);
        refreshTimerRef.current = null;
      }, 5000);
    } else {
      alert('⚠️ WebSocket 未连接，请检查中转服务');
    }
  };

  // ===== 3. 获取预览 HTML =====
  const getPreviewHtml = (dataList, template) => {
    if (!hiprintObj || !template) return null;
    const holder = document.getElementById('hiprint-hidden-holder');
    if (!holder) return null;
    holder.innerHTML = '';

    const customTemplate = new hiprintObj.PrintTemplate({ template });
    customTemplate.design('#hiprint-hidden-holder');

    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        setTimeout(() => {
          const hasMultiplePanels = template?.panels && template.panels.length > 1;
          const finalDataList = hasMultiplePanels ? [{}] : dataList;
          const $htmlElements = customTemplate.getHtml(finalDataList);
          let htmlContent = '';
          $htmlElements.each((index, element) => {
            const paperEl = element.classList?.contains('hiprint-printPaper')
              ? element
              : element.querySelector?.('.hiprint-printPaper');
            const origH = paperEl?.getAttribute('original-height');
            if (paperEl && origH && !Number.isNaN(Number(origH))) {
              paperEl.style.setProperty('height', `${Number(origH)}mm`, 'important');
            }
            htmlContent += element.outerHTML;
          });
          console.log('🔍 自动生成的HTML:', htmlContent);
          resolve(htmlContent);
        }, 50);
      });
    });
  };


  const prepareDataAndTemplate = async (isSilentFlag) => {
    let dataList = Array.isArray(printData) ? printData : [printData];
    let template = templateData;

    if (onBeforePrint) {
      try {
        const bundle = await onBeforePrint(isSilentFlag);
        if (bundle) {
          dataList = Array.isArray(bundle.printData) ? bundle.printData : [bundle.printData];
          template = bundle.template || templateData;
        } else {
          throw new Error('子面板未返回有效的打印数据');
        }
      } catch (e) {
        console.error('❌ onBeforePrint 执行失败:', e);
        sendPrintLog({
          dataList,
          status: 'FAILED',
          mode: '打印',
          errorMessage: e.message || '子面板未返回有效的打印数据',
        });
        throw new Error('打印前数据处理失败：' + e.message);
      }
    }
    return { dataList, template };
  };

  // ===== 4. 普通预览 =====
  const handlePreview = async () => {
    if (!hiprintObj || !templateData || !printData) {
      return alert('打印组件未就绪或缺失模板/数据！');
    }

    let dataList, template;
    try {
      ({ dataList, template } = await prepareDataAndTemplate(false));
    } catch (e) {
      return alert(e.message);
    }

    try {
      const htmlContent = await getPreviewHtml(dataList, template);
      if (!htmlContent) return alert('生成预览失败！');

      const win = window.open('', '_blank');
      if (!win) return alert('打开预览失败，请允许浏览器弹出窗口！');

      win.document.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8" />
            <title>标签打印预览</title>
            <link rel="stylesheet" type="text/css" href="/print-lock.css" />
            <style>
              body {
                background-color: #525659;
                margin: 0;
                padding: 20px;
                display: flex;
                flex-direction: column;
                align-items: center;
              }
              .hiprint-printPaper {
                background: #ffffff !important;
                margin-bottom: 20px !important;
                box-shadow: 0 4px 12px rgba(0,0,0,0.3);
              }
              @media print {
                body {
                  background: none !important;
                  padding: 0 !important;
                  display: block !important;
                }
                .hiprint-printPaper {
                  box-shadow: none !important;
                  margin: 0 !important;
                }
              }
            </style>
          </head>
          <body>
            ${htmlContent}
            <script>
              window.onload = function() {
                setTimeout(() => {
                  window.print();
                }, 300);
              };
            <\/script>
          </body>
        </html>
      `);

      win.document.close();
      sendPrintLog({ dataList, mode: '预览' });
    } catch (error) {
      console.error('❌ 生成预览失败:', error);
      sendPrintLog({ dataList, status: 'FAILED', mode: '预览', errorMessage: error.message });
      alert('生成打印预览失败，请查看浏览器开发者工具控制台。');
    }
  };

    // 在 handleSilentPrint 开头或组件外部
  const getLabelOffset = (paperWidth, paperHeight) => {
    if (paperWidth === 94 && paperHeight === 10) {
      const key = `${paperWidth}x${paperHeight}`;
      const x = localStorage.getItem(`print_offset_${key}_x`);
      const y = localStorage.getItem(`print_offset_${key}_y`);
      return {
        leftOffset: x !== null && x !== '' ? Number(x) : 0,
        topOffset: y !== null && y !== '' ? Number(y) : 0,
      };
    }
    return {};
  };


  // ===== 5. 静默打印 =====
  const handleSilentPrint = async () => {
    if (!hiprintObj || !templateData || !printData) {
      return alert('打印组件未就绪或缺失模板/数据！');
    }

    if (!isClientReady || printerList.length === 0) {
      return alert(
        '⚠️ 未检测到打印机！\n\n请确保：\n' +
        '1. Windows 系统已安装打印机\n' +
        '2. electron-hiprint 客户端已启动并连接中转服务\n' +
        '3. 点击"刷新"按钮获取打印机列表'
      );
    }

    const printer = selectedPrinter || printerName;
    if (!printer) {
      return alert('⚠️ 请选择一台打印机！');
    }


    let dataList, template;
    try {
      ({ dataList, template } = await prepareDataAndTemplate(true));
    } catch (e) {
      return alert(e.message);
    }

    const { width: paperWidth, height: paperHeight } = getPaperSize(template);

    // 🔑 自动判断：只有 94x10mm 3列连排才走 TSPL，其他纸张按原逻辑（PDF/HTML）走
    const isTsplPaper = isTraceThreeColPaper(paperWidth, paperHeight);

    // 🔀 根据用户开关判断使用哪种模式
    if (isTsplPaper) {
      // ====================== TSPL 打印 ======================
      const fullDataList = Array.isArray(dataList) ? dataList : [dataList];
      if (!fullDataList.length || !fullDataList[0]?.code1) {
        throw new Error('缺少可打印的追溯码数据');
      }

      const chunks = [];
      for (let i = 0; i < fullDataList.length; i += PRINT_CHUNK_SIZE) {
        chunks.push(fullDataList.slice(i, i + PRINT_CHUNK_SIZE));
      }

      if (Array.isArray(dataList)) {
        dataList.chunksCount = chunks.length;
      }

      const session = printSessionRef.current;
      session.total = chunks.length;
      session.settled = 0;
      session.failed = 0;
      session.errors = [];
      session.dataList = dataList;
      session.logged = false;
      if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
      }
      const latestOffsetX = Number(localStorage.getItem(`print_offset_${paperWidth}x${paperHeight}_x`)) ?? offsetX;
      for (let c = 0; c < chunks.length; c++) {
        // const tsplPayload = chunks[c].map(buildRowTspl).join('');

        const tsplPayload = buildBatchTspl(chunks[c], latestOffsetX);
        try {
          await sendTsplBatch({ tspl: tsplPayload, printer });
          session.settled += 1;
        } catch (err) {
          session.settled += 1;
          session.failed += 1;
          session.errors.push(err.message || 'TSPL 批次发送失败');
        }

        if (c < chunks.length - 1) {
          await new Promise((r) => setTimeout(r, 300));
        }
      }

      session.logged = true;
      const allOk = session.failed === 0;
      notifyPrintResult(
        allOk,
        allOk
          ? `✅ TSPL 打印任务已完成（共 ${session.total} 批）`
          : `❌ TSPL 打印异常：${session.errors[0] || '部分批次失败'}`
      );

      await sendPrintLog({
        dataList: session.dataList,
        status: allOk ? 'SUCCESS' : 'FAILED',
        mode: allOk ? '打印(TSPL成功)' : '打印(TSPL部分失败)',
        errorMessage: allOk ? undefined : session.errors.join('; '),
      });
      return;
    }else if (!usePDF) {
      try {
        console.log('🖨️ 尝试 print2 打印...');
        // const { width: paperWidth, height: paperHeight } = getPaperSize(template);
        const widthMicron = Math.round(paperWidth * 1000);
        const heightMicron = Math.round(paperHeight * 1000);
        const offsetOptions = getLabelOffset(paperWidth, paperHeight);

        const customTemplate = new hiprintObj.PrintTemplate({ template });

        // ✅ 挂本次打印会话监听
        printSessionRef.current.cleanup?.();
        printSessionRef.current.cleanup = attachSessionListeners(customTemplate);

        const hasMultiplePanels = template?.panels && template.panels.length > 1;
        const fullDataList = hasMultiplePanels ? [{}] : (Array.isArray(dataList) ? dataList : [dataList]);

        const selectedPrinterObj = printerList.find(p => p.name === (selectedPrinter || printerName));
        const clientId = selectedPrinterObj?.clientId || selectedPrinterObj?.server?.clientId || printerList[0]?.clientId;

        const chunks = [];
        for (let i = 0; i < fullDataList.length; i += PRINT_CHUNK_SIZE) {
          chunks.push(fullDataList.slice(i, i + PRINT_CHUNK_SIZE));
        }
        // 👇 提前写，别等 for 循环之后，把 chunksCount 写回 dataList 供日志摘要使用（不再在此写日志）
        if (Array.isArray(dataList)) {
          dataList.chunksCount = chunks.length;
        }
        console.log('共 ' + fullDataList.length + ' 张，分 ' + chunks.length + ' 批下发');

        // ✅ 初始化会话
        const session = printSessionRef.current;
        session.total = chunks.length;
        session.settled = 0;
        session.failed = 0;
        session.errors = [];
        session.dataList = dataList;
        session.logged = false;
        if (session.timer) clearTimeout(session.timer);
        session.timer = setTimeout(() => {
          if (!session.logged) {
            session.logged = true;
            const allOk = session.failed === 0 && session.settled >= session.total;

            notifyPrintResult(allOk,allOk ? `✅ 打印任务已提交成功（共 ${session.total} 批）`
              : `❌ 打印异常：${session.errors[0] || '部分批次未完成'}`);

            sendPrintLog({
              dataList: session.dataList,
              status: allOk ? 'SUCCESS' : 'FAILED',
              mode: allOk ? '打印(成功)' : '打印(超时/部分失败)',
              errorMessage: allOk ? undefined : (session.errors.join('; ') || `超时：仅收到 ${session.settled}/${session.total} 个回调`),
            });
          }
        }, PRINT_SESSION_TIMEOUT);

        for (let c = 0; c < chunks.length; c++) {
          const chunk = chunks[c];
          // 👇 就加这一行，等一帧渲染稳定
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
          customTemplate.print2(chunk, {
            ...(clientId && { client: clientId }),
            printer: printer,
            silent: true,
            copies: 1,
            paperName: 'laber_' + paperWidth + 'x' + paperHeight,
            pageSize: { width: widthMicron, height: heightMicron },
            ...(paperWidth > paperHeight && { orientation: 'landscape' }),
            ...offsetOptions,
          });
          await new Promise((r) => setTimeout(r, 2000));
        }

      } catch (error) {
        const session = printSessionRef.current;
        if (session.logged) {
          // 已经写过 SUCCESS 了，这里只提示，不再写日志
          return;
        }
        session.logged = true;
        if (session.timer) { clearTimeout(session.timer); session.timer = null; }
        alert('print2 打印失败：' + error.message);
        sendPrintLog({
          dataList,
          status: 'FAILED',
          mode: '打印(HTML调用异常)',
          errorMessage: error.message,
        });
      }
    } else {
      // ===== PDF 打印 =====
      try {
        console.log('🖨️ 尝试 PDF 打印...');

        // const { width: paperWidth, height: paperHeight } = getPaperSize(template);
        const paperName = 'laber_' + paperWidth + 'x' + paperHeight;
        const widthMicron = Math.round(paperWidth * 1000);
        const heightMicron = Math.round(paperHeight * 1000);
        const offsetOptions = getLabelOffset(paperWidth, paperHeight);

        const customTemplate = new hiprintObj.PrintTemplate({ template });

        // ✅ 挂本次打印会话监听
        // printSessionRef.current.cleanup?.();
        // printSessionRef.current.cleanup = attachSessionListeners(customTemplate);

        const hasMultiplePanels = template?.panels && template.panels.length > 1;
        const fullDataList = hasMultiplePanels ? [{}] : (Array.isArray(dataList) ? dataList : [dataList]);

        const selectedPrinterObj = printerList.find(p => p.name === (selectedPrinter || printerName));
        const clientId = selectedPrinterObj?.clientId || selectedPrinterObj?.server?.clientId || printerList[0]?.clientId;

        const chunks = [];
        for (let i = 0; i < fullDataList.length; i += PRINT_CHUNK_SIZE) {
          chunks.push(fullDataList.slice(i, i + PRINT_CHUNK_SIZE));
        }
        // 👇 提前写，别等 for 循环之后
        if (Array.isArray(dataList)) {
          dataList.chunksCount = chunks.length;
        }
        console.log('共 ' + fullDataList.length + ' 张，分 ' + chunks.length + ' 批下发');

        // ✅ 初始化会话
        const session = printSessionRef.current;
        session.total = chunks.length;
        session.settled = 0;
        session.failed = 0;
        session.errors = [];
        session.dataList = dataList;
        session.logged = false;
        if (session.timer) clearTimeout(session.timer);
        for (let c = 0; c < chunks.length; c++) {
          const chunk = chunks[c];
          // 👇 就加这一行，等一帧渲染稳定
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
          customTemplate.print2(chunk, {
            ...(clientId && { client: clientId }),
            printer: printer,
            silent: true,
            copies: 1,
            type: 'pdf',
            paperName,
            pageSize: { width: widthMicron, height: heightMicron },
            ...(paperWidth > paperHeight && { orientation: 'landscape' }),
            ...offsetOptions,
          });
          await new Promise((r) => setTimeout(r, 2000));
        }

        // 👇 直接写日志，不等回调
        if (session.timer) {
          clearTimeout(session.timer);
          session.timer = null;
        }
        session.logged = true;
        // ✅ 补上提示：PDF 模式是"下发即成功"
        notifyPrintResult(true, `✅ 打印任务已下发（共 ${session.total} 批）`);

        sendPrintLog({
          dataList: session.dataList,
          status: 'SUCCESS',
          mode: '打印(已下发)',
        });


      } catch (error) {
        const session = printSessionRef.current;
        if (session.logged) {
          // 已经写过 SUCCESS 了，这里只提示，不再写日志
          return;
        }
        session.logged = true;
        if (session.timer) { clearTimeout(session.timer); session.timer = null; }
        alert('print2 打印失败：' + error.message);
        sendPrintLog({
          dataList,
          status: 'FAILED',
          mode: '打印(PDF调用异常)',
          errorMessage: error.message,
        });
      }
    }
  };

  // ===== 8. 主入口 =====
  const handlePrint = () => {
    if (silent) {
      setShowConfirm(true);
    } else {
      handlePreview();
    }
  };

  // 组件内、return 之前
  const confirmProduct = useMemo(() => {
    const list = Array.isArray(printData) ? printData : printData ? [printData] : [];
    const first = list[0] || {};
    return {
      model: first.model || printData?.model,
      capacity: (() => {
        const raw = first.capacity || printData?.capacity;
        if (!raw) return raw;
        const idx = raw.indexOf('V-');
        return idx !== -1 ? raw.slice(idx + 2) : raw;
      })(),
      color: first.color || printData?.color,
      customer: first.customer || printData?.customer,
      lang: first.lang || printData?.lang,  
    };
  }, [printData]);

  const currentPaper = getPaperSize(templateData);
  const currentPaperSize = `${currentPaper.width}x${currentPaper.height}`;
  return (
    <>
      <div
        id="hiprint-hidden-holder"
        style={{
          position: 'absolute',
          left: '-9999px',
          top: '-9999px',
          visibility: 'hidden',
        }}
      />

      {silent ? (
        <div className="flex items-center gap-3 flex-wrap">
          <label className="text-xs text-gray-600 font-medium whitespace-nowrap">
            打印机:
          </label>
          <select
            value={selectedPrinter}
            onChange={(e) => {
              userSelectedRef.current = true;
              setSelectedPrinter(e.target.value);
            }}
            className="text-xs p-1.5 border border-gray-300 rounded-md bg-white min-w-[150px]"
            disabled={!isClientReady}
          >
            <option value="">请选择打印机</option>
            {printerList.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name} {p.isDefault ? '⭐' : ''}
              </option>
            ))}
          </select>
          <button
            onClick={refreshPrinterList}
            className="text-xs text-blue-600 hover:text-blue-800 underline whitespace-nowrap"
            disabled={!isReady || isLoading}
          >
            {isLoading ? '⏳ 获取中...' : '🔄 刷新'}
          </button>
          <span
            className={`text-xs ${isClientReady ? 'text-green-600' : 'text-red-500'} whitespace-nowrap`}
          >
            {isLoading ? '⏳ 获取中...' : isClientReady ? '✅ 已连接' : '❌ 未连接'}
          </span>
          <button
            onClick={handlePrint}
            disabled={!isReady || !isClientReady || disabled}
            className={`px-4 py-2 rounded text-white text-sm font-medium transition-colors ${
              isReady && isClientReady && !disabled
                ? 'bg-blue-600 hover:bg-blue-700 cursor-pointer'
                : 'bg-gray-400 cursor-not-allowed'
            }`}
          >
            {disabled
              ? '暂无可打印数据'
              : !isReady
                ? '⏳ 加载中...'
                : isLoading
                  ? '⏳ 获取中...'
                  : !isClientReady
                    ? '⚠️ 未连接'
                    : buttonText}
          </button>
          <button
            onClick={() => setShowConfigModal(true)}
            className="text-xs text-gray-400 hover:text-gray-600 transition-colors"
            title="打印机配置"
          >
            ⚙️
          </button>
            <div className="flex items-center gap-3 flex-wrap">
            <label
              className="flex items-center gap-1.5 text-xs cursor-pointer select-none text-gray-700 bg-gray-50 hover:bg-gray-100 px-2.5 py-1.5 rounded-md border border-gray-300 transition-colors"
              title="打勾使用PDF（精准走纸），不打勾使用默认HTML渲染"
            >
              <input
                type="checkbox"
                checked={usePDF}
                onChange={(e) => setUsePDF(e.target.checked)}
                className="w-3.5 h-3.5 rounded text-blue-600 focus:ring-0 cursor-pointer"
              />
              <span className="font-medium">PDF 模式</span>
            </label>
            
            <PrintOffsetTuner paperSize={currentPaperSize} onChange={({ x }) => {setOffsetX(x);}} />
            
          </div>
        </div>
      ) : (
        <button
          onClick={handlePrint}
          disabled={!isReady || disabled}
          className={`px-4 py-2 rounded text-white text-sm font-medium transition-colors ${
            isReady && !disabled
              ? 'bg-blue-600 hover:bg-blue-700 cursor-pointer'
              : 'bg-gray-400 cursor-not-allowed'
          }`}
        >
          {disabled ? '暂无可打印数据' : !isReady ? '⏳ 加载中...' : buttonText}
        </button>
      )}
      <PrinterConfigModal
        isOpen={showConfigModal}
        onClose={() => setShowConfigModal(false)}
        printerList={printerList}
        existingConfigs={printerConfigs}
        onSave={handleSaveConfigs}
      />

      {showConfirm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4 shadow-xl">
            <h3 className="text-lg font-semibold mb-2">🖨️ 确认打印</h3>
            <div className="text-sm text-gray-600 mb-4 space-y-1">
            <div>
                即将打印{' '}
                <strong>
                  {printData?.totalCount
                    ? printData.totalCount * (printData.copiesPerCode || 1)
                    : (Array.isArray(printData) ? printData.length : 1)}
                </strong>{' '}
                张标签
              </div>
              <div>
                打印机: <strong>{selectedPrinter || printerName || '未选择'}</strong>
              </div>

              {(confirmProduct.model ||
                confirmProduct.capacity ||
                confirmProduct.color ||
                confirmProduct.lang ||
                confirmProduct.customer) && (
                <>
                  <hr className="my-2 border-gray-200" />
                  <div className="text-xs text-gray-600 bg-gray-50 rounded-md p-3 border border-gray-200 mb-4 space-y-2">
                    {/* 第一排：型号 | 容量 */}
                    {(confirmProduct.model || confirmProduct.capacity) && (
                      <div className="grid grid-cols-2 gap-x-4">
                        {confirmProduct.model ? (
                          <div className="min-w-0 truncate" title={confirmProduct.model}>
                            型号：<span className="font-bold text-blue-900">{confirmProduct.model}</span>
                          </div>
                        ) : (
                          <div />
                        )}

                        {confirmProduct.capacity ? (
                          <div className="min-w-0 truncate" title={confirmProduct.capacity}>
                            容量：<span className="font-bold text-blue-900">{confirmProduct.capacity}</span>
                          </div>
                        ) : (
                          <div />
                        )}
                      </div>
                    )}

                    {/* 第二排：只渲染有值的字段，统一 grid-cols-2 与第一排垂直对齐 */}
                    {(confirmProduct.color || confirmProduct.lang || confirmProduct.customer) && (
                      <div className="grid grid-cols-2 gap-x-4 border-t border-gray-200 pt-2">
                        {confirmProduct.color && (
                          <div className="min-w-0 truncate" title={confirmProduct.color}>
                            颜色：<span className="font-bold text-blue-900">{confirmProduct.color}</span>
                          </div>
                        )}

                        {confirmProduct.lang && (
                          <div className="min-w-0 truncate" title={confirmProduct.lang}>
                            语言：<span className="font-bold text-blue-900">{confirmProduct.lang}</span>
                          </div>
                        )}

                        {confirmProduct.customer && (
                          <div className="min-w-0 truncate" title={confirmProduct.customer}>
                            客户：<span className="font-bold text-blue-900">{confirmProduct.customer}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => setShowConfirm(false)}
                className="flex-1 px-4 py-2 bg-gray-200 text-gray-700 rounded hover:bg-gray-300 transition-colors"
              >
                取消
              </button>
              <button
                onClick={() => {
                  setShowConfirm(false);
                  handleSilentPrint();
                }}
                className="flex-1 px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 transition-colors"
              >
                ✅ 确认打印
              </button>
            </div>
            <button
              onClick={() => {
                setShowConfirm(false);
                handlePreview();
              }}
              className="mt-2 w-full text-xs text-blue-500 hover:text-blue-700 underline text-center"
            >
              👁️ 先预览再打印
            </button>
          </div>
        </div>  
      )}
      {/* 打印结果轻提示 */}
      {printToast && (
        <div
          style={{ position: 'fixed', top: '60px',left: '50%', transform: 'translateX(-50%)', zIndex: 9999 }}
          className={`px-4 py-3 rounded-lg shadow-lg text-white font-medium text-sm transition-opacity duration-300 ${
            printToast.type === 'success' ? 'bg-green-600' : 'bg-red-600'
          }`}
        >
          {printToast.text}
        </div>
      )}
    </>
  );
}