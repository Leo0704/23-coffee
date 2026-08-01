import { useEffect, useState } from 'react';
import { Clock, ShoppingBag, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';

const Dashboard = () => {
  const [d, setD] = useState<any>(null);
  useEffect(() => { adminApi.dashboard().then(setD).catch(() => {}); }, []);
  if (!d) return <div>加载中…</div>;
  return (
    <div>
      <div className="page-title"><h2>看板</h2></div>
      <div className="stat-row">
        <div className="stat"><div className="stat-icon"><Clock size={20} /></div><div><div className="stat-label">待处理订单</div><div className="stat-value">{d.pendingOrders}</div></div></div>
        <div className="stat"><div className="stat-icon"><ShoppingBag size={20} /></div><div><div className="stat-label">今日订单</div><div className="stat-value">{d.todayOrders}</div></div></div>
        <div className="stat"><div className="stat-icon"><Wallet size={20} /></div><div><div className="stat-label">今日营收</div><div className="stat-value">{money(d.todayRevenue)}</div></div></div>
      </div>
    </div>
  );
};

export default Dashboard;
