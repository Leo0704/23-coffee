import { useEffect, useState } from 'react';
import { Coins, Package, ShoppingBag, Users, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';

const Stats = () => {
  const [d, setD] = useState<any>(null);
  useEffect(() => { adminApi.statsOverview().then(setD).catch(() => {}); }, []);
  if (!d) return <div className="page-loading">加载中…</div>;
  return (
    <div>
      <div className="page-title"><h2>统计</h2></div>
      <p className="text-3 mt-0 -mb-2">这里的“今日”按顾客付款日算（与微信到账一致）；首页工作台按取货日算，所以两处数字可能不同。</p>
      <div className="stat-row">
        <div className="stat"><div className="stat-icon"><Coins size={20} /></div><div><div className="stat-label">今日营收</div><div className="stat-value">{money(d.dailyRevenue)}</div></div></div>
        <div className="stat"><div className="stat-icon"><ShoppingBag size={20} /></div><div><div className="stat-label">今日订单</div><div className="stat-value">{d.dailyOrders}</div></div></div>
        <div className="stat"><div className="stat-icon"><Wallet size={20} /></div><div><div className="stat-label">本月营收</div><div className="stat-value">{money(d.monthlyRevenue)}</div></div></div>
        <div className="stat"><div className="stat-icon"><Package size={20} /></div><div><div className="stat-label">本月订单</div><div className="stat-value">{d.monthlyOrders}</div></div></div>
        <div className="stat"><div className="stat-icon"><Users size={20} /></div><div><div className="stat-label">总用户数</div><div className="stat-value">{d.totalUsers}</div></div></div>
      </div>
      <div className="card mt-4 p-5">
        <h3 className="mb-2">本月让利（已核销折扣 ÷ 实付）</h3>
        <p className="stat-value">{((d.monthPromoRatio || 0) * 100).toFixed(2)}%</p>
        <p className="text-3 mt-2">让利 {money(d.monthDiscountAmount || 0)} / 实付 {money(d.monthPaidAmount || 0)}。红线 5%，4.5% 起要盯。</p>
        {(d.monthPromoRatio || 0) >= (d.promoCap || 0.05) && <p className="mt-2">已碰到 5% 红线。</p>}
        {(d.monthPromoRatio || 0) >= (d.promoWarn || 0.045) && (d.monthPromoRatio || 0) < (d.promoCap || 0.05) && <p className="mt-2">已过 4.5% 告警线。</p>}
      </div>
    </div>
  );
};

export default Stats;
