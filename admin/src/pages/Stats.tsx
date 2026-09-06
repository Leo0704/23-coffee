import { useEffect, useState } from 'react';
import { Coins, Package, ShoppingBag, Users, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const RANGES: { value: 'today' | '7d' | 'month'; label: string; title: string }[] = [
  { value: 'today', label: '今日', title: '今日卖得怎样' },
  { value: '7d', label: '近 7 天', title: '近 7 天卖得怎样' },
  { value: 'month', label: '本月', title: '本月卖得怎样' },
];

const Stats = () => {
  const [d, setD] = useState<any>(null);
  const [range, setRange] = useState<'today' | '7d' | 'month'>('7d');
  const [p, setP] = useState<any>(null);
  const [pErr, setPErr] = useState('');
  useEffect(() => { adminApi.statsOverview().then(setD).catch(() => {}); }, []);
  useEffect(() => {
    let alive = true;
    setP(null);
    setPErr('');
    adminApi.statsProducts(range).then((d) => { if (alive) setP(d); }).catch((e: any) => { if (alive) setPErr(e?.message || '加载失败'); });
    return () => { alive = false; };
  }, [range]);
  if (!d) return <div className="page-loading">加载中…</div>;
  const cur = RANGES.find((r) => r.value === range) || RANGES[1];
  const hot: any[] = (p?.hot || []).slice(0, 30);
  const hotMore = Math.max(0, (p?.hot || []).length - 30);
  const slow: any[] = p?.slow || [];
  const totalQty = p?.totalQty || 0;
  return (
    <div>
      <div className="page-title"><h2>统计</h2></div>
      <p className="text-3 mt-0 mb-3">这里的“今日”按顾客付款日算（与微信到账一致）；首页工作台按取货日算，所以两处数字可能不同。</p>
      <div className="stat-row">
        <div className="stat"><div className="stat-icon"><Coins size={20} /></div><div><div className="stat-label">今日营收</div><div className="stat-value">{money(d.dailyRevenue)}</div></div></div>
        <div className="stat"><div className="stat-icon"><ShoppingBag size={20} /></div><div><div className="stat-label">今日订单</div><div className="stat-value">{d.dailyOrders}</div></div></div>
        <div className="stat"><div className="stat-icon"><Wallet size={20} /></div><div><div className="stat-label">本月营收</div><div className="stat-value">{money(d.monthlyRevenue)}</div></div></div>
        <div className="stat"><div className="stat-icon"><Package size={20} /></div><div><div className="stat-label">本月订单</div><div className="stat-value">{d.monthlyOrders}</div></div></div>
        <div className="stat"><div className="stat-icon"><Users size={20} /></div><div><div className="stat-label">总用户数</div><div className="stat-value">{d.totalUsers}</div></div></div>
      </div>
      <div className="card card-flush">
        <div className="card-head"><h3>本月让利（已核销折扣 ÷ 实付）</h3></div>
        <div className="p-5">
          <div className="stat-value">{((d.monthPromoRatio || 0) * 100).toFixed(2)}%</div>
          <p className="text-3 mt-2">让利 {money(d.monthDiscountAmount || 0)} / 实付 {money(d.monthPaidAmount || 0)}。红线 5%，4.5% 起要盯。</p>
          {(d.monthPromoRatio || 0) >= (d.promoCap || 0.05) && <p className="mt-2 text-brand-error font-medium">已碰到 5% 红线。</p>}
          {(d.monthPromoRatio || 0) >= (d.promoWarn || 0.045) && (d.monthPromoRatio || 0) < (d.promoCap || 0.05) && <p className="mt-2 text-brand-warning font-medium">已过 4.5% 告警线。</p>}
        </div>
      </div>

      <div className="card table-card">
        <div className="card-head">
          <h3>{cur.title}</h3>
          <div className="row gap-2">
            {RANGES.map((r) => (
              <button
                key={r.value}
                type="button"
                className={'btn btn-sm ' + (range === r.value ? '' : 'btn-ghost')}
                onClick={() => setRange(r.value)}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
        {pErr && <div className="empty-state">{pErr}</div>}
        {!p && !pErr && <div className="empty-state">加载中…</div>}
        {p && !p.hasOrders && <div className="empty-state">这段时间还没有有效订单</div>}
        {p && p.hasOrders && (
          <>
            <table>
              <thead>
                <tr>
                  <th>名次</th>
                  <th>商品</th>
                  <th>件数</th>
                  <th>金额</th>
                  <th>占比</th>
                </tr>
              </thead>
              <tbody>
                {hot.map((row, i) => (
                  <tr key={row.productId}>
                    <td>{i + 1}</td>
                    <td>
                      {row.name}
                      {row.isActive === 0 && <span className="tag tag-gray ml-1">已下架</span>}
                    </td>
                    <td>{row.qty}</td>
                    <td>{money(row.amount)}</td>
                    <td>{totalQty ? `${Math.round((row.qty / totalQty) * 100)}%` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {hot.length === 0 && <div className="empty-state">这段时间没有商品销量</div>}
            {hotMore > 0 && <p className="text-3 p-3 m-0">还有 {hotMore} 个</p>}
            <p className="text-3 p-3 m-0">金额是货值小计，未扣券和积分，加起来对不上上面的营收。</p>
          </>
        )}
      </div>

      {p && p.hasOrders && range !== 'today' && (
        <div className="card table-card">
          <div className="card-head">
            <h3>滞销（{cur.label}上架中 0 单）</h3>
          </div>
          {slow.length === 0 ? (
            <div className="empty-state">没有滞销项。新上架未满 7 天、仅私聊、没轮到的星期甜品不列入。</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>商品</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {slow.map((row) => (
                  <tr key={row.productId}>
                    <td>{row.name}</td>
                    <td className="text-3">{row.weekday != null ? `仅${WEEKDAYS[row.weekday]}供应` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
};

export default Stats;
