import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { adminApi } from '../api';
import { dtLabel, itemsText, money, payText, pickupWhen } from '../utils/format';
import Pager from '../components/Pager';
import StatusTag from '../components/StatusTag';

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
  const load = () => adminApi.listOrders({
    status: tab === 'all' ? undefined : Number(tab),
    page,
    pageSize: PAGE_SIZE,
  }).then((d: any) => {
    setList(d?.list || []);
    setTotal(d?.total || 0);
    setLoadErr(false);
  }).catch((e: any) => {
    // 不能吞成「空列表」：店主会真的以为这一栏没订单而漏做。
    // 断网/5xx 另有全局 toast 兜底（见 api/index.ts），这里额外给页面内错误态 + 重试。
    if (e?.code === undefined) setLoadErr(true);
    setList([]);
  });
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
  }, [tab, page]);

  const setTab = (v: string) => {
    setSp(v === '2' ? {} : { status: v });
    setPage(1);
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
          <span className="text-3">共 {total} 单</span>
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
                  <td className="whitespace-nowrap">{pickupWhen(o)}</td>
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
          list.length === 0 && <div className="empty-state">这一栏没有订单</div>
        )}
        {total > PAGE_SIZE && <Pager page={page} total={total} hasMore={page * PAGE_SIZE < total} onChange={setPage} />}
      </div>
    </div>
  );
};

export default Orders;
