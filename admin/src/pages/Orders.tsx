import { useEffect, useState } from 'react';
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
  const [sp, setSp] = useSearchParams();
  const raw = sp.get('status');
  const tab = !raw || raw === '2' ? '2' : (TABS.some((t) => t.value === raw) ? raw : '2');
  const nav = useNavigate();
  // 外部跳转改 status（如看板卡片/顶栏提醒）时页码归 1，防停在旧页码显示空页却标「共 N 单」
  useEffect(() => { setPage(1); }, [raw]);
  const load = () => adminApi.listOrders({
    status: tab === 'all' ? undefined : Number(tab),
    page,
    pageSize: PAGE_SIZE,
  }).then((d: any) => {
    setList(d?.list || []);
    setTotal(d?.total || 0);
  }).catch(() => {});
  useEffect(() => { load(); }, [tab, page]);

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
                  <td className="whitespace-nowrap">{o._serveText || (o.deliveryType === 2 ? '外卖' : o.serveType === 1 ? '堂食' : '打包')}</td>
                  <td className="whitespace-nowrap tabular-nums">
                    <div>{money(o.finalAmount)}</div>
                    {pay ? <div className="text-3 text-xs mt-0.5">{pay}</div> : null}
                  </td>
                  <td><StatusTag status={o.status} refundSettled={o.refundSettled} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">这一栏没有订单</div>}
        {total > PAGE_SIZE && <Pager page={page} total={total} hasMore={page * PAGE_SIZE < total} onChange={setPage} />}
      </div>
    </div>
  );
};

export default Orders;
