import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { adminApi } from '../api';
import { dtLabel, itemsText, money, payText, pickupWhen } from '../utils/format';
import Pager from '../components/Pager';
import StatusTag from '../components/StatusTag';
import { useToast } from '../components/Toast';

const PAGE_SIZE = 20;
const TABS = [
  { value: '2', label: '已付款' },
  { value: '1', label: '待付款' },
  { value: '8', label: '已完成' },
  { value: '10', label: '已取消' },
  { value: 'all', label: '全部' },
];

const Orders = () => {
  const [list, setList] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loadErr, setLoadErr] = useState(false);
  const [sp, setSp] = useSearchParams();
  const raw = sp.get('status');
  const tab = !raw || raw === '2' ? '2' : (TABS.some((t) => t.value === raw) ? raw : '2');
  const nav = useNavigate();
  const { flash, node: toast } = useToast();
  // 搜索：订单号前缀 / 取餐码 / 手机尾号 / 昵称（顾客现场问「我的单呢」时不用再翻页）
  const [kwInput, setKwInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [finishing, setFinishing] = useState<number | null>(null);
  // 请求序号：搜索/翻页/自动刷新可能并发，只认最后一次响应，防旧数据盖新数据
  const seq = useRef(0);

  // silent=true 用于自动刷新：网络抖一下不要把手上的待做清单清空
  const load = (silent = false) => {
    const my = ++seq.current;
    return adminApi
      .listOrders({
        status: tab === 'all' ? undefined : Number(tab),
        keyword: keyword || undefined,
        page,
        pageSize: PAGE_SIZE,
      })
      .then((d: any) => {
        if (my !== seq.current) return;
        setList(d?.list || []);
        setTotal(d?.total || 0);
        setLoadErr(false);
      })
      .catch((e: any) => {
        if (my !== seq.current) return;
        if (silent) return; // 自动刷新失败：保留上一份列表，全局 toast 已有提示
        // 不能吞成「空列表」：店主会真的以为这一栏没订单而漏做。
        // 断网/5xx 另有全局 toast 兜底（见 api/index.ts），这里额外给页面内错误态 + 重试。
        setLoadErr(true); // 含后端 500（带错误码）：显示错误态+重试，不能吞成空列表「暂无订单」
        setList([]);
      });
  };
  // 只留一个 effect：原来「页码归 1」与「按 tab/page 加载」是两个 effect，
  // 从看板/顶栏跳进来改 status 时两者同帧触发 —— 会用旧页码与新页码各发一次请求，
  // 响应乱序时短暂显示上一 tab 的数据。现在 tab 变了先归 1，再由本 effect 跑一次。
  const lastTab = useRef(tab);
  useEffect(() => {
    if (lastTab.current !== tab) {
      lastTab.current = tab;
      if (page !== 1) { setPage(1); return; }
    }
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, page, keyword]);

  // 切回本页时静默刷新（iPad 放在柜台上切来切去很常见）。
  // 不在这里跑 60 秒定时器：列表会在手指底下重排，容易点错单；要新数据点「刷新」。
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') load(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, page, keyword]);

  const setTab = (v: string) => {
    setSp(v === '2' ? {} : { status: v });
    setPage(1);
  };

  const search = () => {
    setKeyword(kwInput.trim());
    setPage(1);
  };
  const clearSearch = () => {
    setKwInput('');
    setKeyword('');
    setPage(1);
  };

  // 行内完成：少一次「点进详情 → 确认 → 返回」。完成不可撤销，仍保留一道确认。
  const finish = async (o: any) => {
    if (finishing != null) return;
    if (!confirm(`确认把订单 ${o.orderNo} 标记为「已完成」？完成后不可撤销。`)) return;
    setFinishing(o.id);
    try {
      await adminApi.changeOrderStatus(o.id, 8);
      flash('已完成');
      load();
    } catch (e: any) {
      flash(e?.message || '操作失败，请重试');
    } finally {
      setFinishing(null);
    }
  };

  return (
    <div>
      <div className="page-title"><h2>订单管理</h2></div>
      <div className="card table-card">
        <div className="card-head">
          <div className="row gap-1 flex-wrap">
            {TABS.map((t) => (
              <button
                key={t.value}
                type="button"
                className={'btn btn-sm' + (tab === t.value ? '' : ' btn-ghost')}
                onClick={() => setTab(t.value)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="row gap-2 flex-wrap items-center">
            <input
              className="input"
              style={{ width: 240 }}
              placeholder="订单号 / 取餐码 / 手机尾号"
              value={kwInput}
              onChange={(e) => setKwInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && search()}
            />
            <button className="btn btn-sm" onClick={search}>搜索</button>
            {keyword && <button className="btn btn-sm btn-ghost" onClick={clearSearch}>清除</button>}
            <button className="btn btn-sm btn-ghost" onClick={() => load()}>刷新</button>
            <span className="text-3">共 {total} 单</span>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>会员</th>
              <th>商品</th>
              <th>取货</th>
              <th>下单 / 支付</th>
              <th>方式</th>
              <th>金额</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {list.map((o) => {
              const pay = payText(o.payMethod);
              const m = o._member;
              return (
                <tr key={o.id} className="cursor-pointer" onClick={() => nav(`/orders/${o.id}`)}>
                  <td
                    className="whitespace-nowrap"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (m?.id && !m.staff) nav(`/users?id=${m.id}`);
                    }}
                  >
                    <div className={'font-medium' + (m?.staff ? '' : ' text-brand-main')}>{m?.staff ? '店内单' : `#${m?.id ?? '—'}`}</div>
                    <div className="text-3 text-xs mt-0.5">{m?.staff ? '未绑会员' : (m?.name || m?.phone || '未留名')}</div>
                  </td>
                  <td className="whitespace-nowrap">
                    <div className="font-medium">{itemsText(o)}</div>
                    <div className="text-3 text-xs mt-0.5">{o.orderNo}</div>
                  </td>
                  <td className="whitespace-nowrap">
                    <div>{pickupWhen(o)}</div>
                    {o.pickupCode ? <div className="text-3 text-xs mt-0.5">取餐码 {o.pickupCode}</div> : null}
                  </td>
                  <td className="whitespace-nowrap text-xs">
                    <div>下单 {dtLabel(o.createdAt)}</div>
                    <div className="text-3 mt-0.5">{o.payTime ? `支付 ${dtLabel(o.payTime)}` : '未支付'}</div>
                  </td>
                  <td className="whitespace-nowrap">
                    {o._serveText || (o.deliveryType === 2 ? '外卖' : o.serveType === 1 ? '堂食' : '打包')}
                    {/* 堂食桌号：店主一眼看出这单是哪桌的，不用点进详情 */}
                    {o.tableNo ? <span className="tag tag-warning ml-2">{o.tableNo} 号桌</span> : null}
                  </td>
                  <td className="whitespace-nowrap tabular-nums">
                    <div>{money(o.finalAmount)}</div>
                    {pay ? <div className="text-3 text-xs mt-0.5">{pay}</div> : null}
                  </td>
                  <td><StatusTag status={o.status} /></td>
                  <td className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                    {o.status === 2 ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={finishing === o.id}
                        onClick={() => finish(o)}
                      >
                        {finishing === o.id ? '处理中…' : '标记完成'}
                      </button>
                    ) : (
                      <span className="text-3">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {loadErr ? (
          <div className="empty-state">
            加载失败：网络或服务异常，<button className="btn btn-sm btn-ghost" onClick={() => load()}>重试</button>
          </div>
        ) : (
          list.length === 0 && (
            <div className="empty-state">
              {keyword ? `没有匹配「${keyword}」的订单` : '这一栏没有订单'}
            </div>
          )
        )}
        {total > PAGE_SIZE && <Pager page={page} total={total} hasMore={page * PAGE_SIZE < total} onChange={setPage} />}
      </div>
      {toast}
    </div>
  );
};

export default Orders;
