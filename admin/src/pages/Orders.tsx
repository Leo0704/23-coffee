import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminApi } from '../api';
import { money } from '../utils/format';
import StatusTag from '../components/StatusTag';

const Orders = () => {
  const [list, setList] = useState<any[]>([]);
  const [status, setStatus] = useState<string>('');
  const nav = useNavigate();
  const load = () => adminApi.listOrders(status ? { status: Number(status) } : undefined).then((d: any) => setList(d?.list || [])).catch(() => {});
  useEffect(() => { load(); }, [status]);

  return (
    <div>
      <div className="page-title"><h2>订单管理</h2></div>
      <div className="card table-card">
        <div className="card-head">
          <select className="input w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">全部</option>
            <option value="1">待付款</option>
            <option value="2">已付款</option>
            <option value="3">制作中</option>
            <option value="4">已出炉</option>
            <option value="5">配送中</option>
            <option value="6">已送达</option>
            <option value="7">已自提</option>
            <option value="8">已完成</option>
            <option value="9">已退款</option>
            <option value="10">已取消</option>
          </select>
          <span className="text-3">共 {list.length} 单</span>
        </div>
        <table>
          <thead><tr><th>订单号</th><th>状态</th><th>取货日期</th><th>金额</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((o) => (
              <tr key={o.id}>
                <td>{o.orderNo}</td>
                <td><StatusTag status={o.status} /></td>
                <td>{o.pickupDate?.slice(0, 10)}</td>
                <td>{money(o.finalAmount)}</td>
                <td><button className="btn btn-sm" onClick={() => nav(`/orders/${o.id}`)}>查看</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">暂无订单</div>}
      </div>
    </div>
  );
};

export default Orders;
