import { useEffect, useState } from 'react';
import { Coins, Package, ShoppingBag, Users, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';

const Stats = () => {
  const [d, setD] = useState<any>(null);
  useEffect(() => { adminApi.statsOverview().then(setD).catch(() => {}); }, []);
  if (!d) return <div>加载中…</div>;
  return (
    <div>
      <div className="page-title"><h2>统计</h2></div>
      <div className="stat-row">
        <div className="stat"><div className="stat-icon"><Coins size={20} /></div><div><div className="stat-label">今日营收</div><div className="stat-value">{money(d.dailyRevenue)}</div></div></div>
        <div className="stat"><div className="stat-icon"><ShoppingBag size={20} /></div><div><div className="stat-label">今日订单</div><div className="stat-value">{d.dailyOrders}</div></div></div>
        <div className="stat"><div className="stat-icon"><Wallet size={20} /></div><div><div className="stat-label">本月营收</div><div className="stat-value">{money(d.monthlyRevenue)}</div></div></div>
        <div className="stat"><div className="stat-icon"><Package size={20} /></div><div><div className="stat-label">本月订单</div><div className="stat-value">{d.monthlyOrders}</div></div></div>
        <div className="stat"><div className="stat-icon"><Users size={20} /></div><div><div className="stat-label">总用户数</div><div className="stat-value">{d.totalUsers}</div></div></div>
      </div>
    </div>
  );
};

export default Stats;
