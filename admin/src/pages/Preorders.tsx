import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminApi } from '../api';

const todayStr = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const STATUS_TEXT: Record<number, string> = { 1: '待付款', 2: '已付款', 8: '已完成' };

/**
 * 预约统计：只看某一天已经产生的预约单（下单日早于取货日的单）。
 * 没有预约就不显示商品行；当天进店买的算堂食库存，不算预约。
 * 上半是备货汇总（只列真有预约量的商品），下半是逐单明细。
 */
const Preorders = () => {
  const [date, setDate] = useState(todayStr());
  const [data, setData] = useState<any>(null);
  const [loadErr, setLoadErr] = useState(false);
  const nav = useNavigate();

  const load = () => {
    adminApi.preorderSummary(date)
      .then((d: any) => { setData(d); setLoadErr(false); })
      .catch(() => { setData(null); setLoadErr(true); });
  };
  useEffect(load, [date]);

  // 后端只返回有预约量的商品与已产生的预约单；老接口数据缺省时按 0 处理，页面保持空。
  const products: any[] = (data?.products || []).filter((p: any) => Number(p.preorderQty) > 0);
  const orders: any[] = data?.orders || [];
  const total = Number(data?.totalQty ?? products.reduce((s, p) => s + (Number(p.preorderQty) || 0), 0));

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>预约统计</h2>
        </div>
      </div>

      <div className="card">
        <div className="p-5">
          <div className="form-row" style={{ maxWidth: 260 }}>
            <label>取餐日期</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>

      {loadErr ? (
        <div className="card table-card">
          <div className="empty-state">
            预约统计加载失败：网络或服务异常。<button className="btn btn-sm btn-ghost ml-2" onClick={load}>重试</button>
          </div>
        </div>
      ) : orders.length === 0 ? (
        <div className="card table-card">
          <div className="empty-state">这一天还没有预约单。顾客提前订的单会出现在这里；当天进店买的算堂食库存，不算预约。</div>
        </div>
      ) : (
        <>
          <div className="card table-card">
            <div className="card-head">
              <h3>{data?.date || date} 备货汇总</h3>
              <div className="row gap-2">
                <span className="text-3">{orders.length} 笔预约 · 合计 {total} 件</span>
                <button className="btn btn-sm btn-ghost" type="button" onClick={() => nav('/products')}>去商品管理改堂食库存</button>
              </div>
            </div>
            <table>
              <thead>
                <tr><th>商品</th><th>分类</th><th>已预约</th><th>堂食库存（今日余量）</th><th>堂食每日定额</th></tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td className="text-3">{p.categoryName || '—'}</td>
                    <td><b>{p.preorderQty || 0}</b></td>
                    <td>{p.stock == null ? '不限' : p.stock}</td>
                    <td>{p.dailyQuota == null ? '不限' : p.dailyQuota}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card table-card">
            <div className="card-head"><h3>预约单明细</h3></div>
            <table>
              <thead>
                <tr><th>取货时段</th><th>订单号</th><th>商品</th><th>顾客</th><th>状态</th></tr>
              </thead>
              <tbody>
                {orders.map((o: any) => (
                  <tr key={o.id}>
                    <td className="whitespace-nowrap">{o.pickupTimeStart ? `${o.pickupTimeStart}${o.pickupTimeEnd ? `-${o.pickupTimeEnd}` : ''}` : '—'}</td>
                    <td>{o.orderNo}</td>
                    <td>
                      {(o.items || []).map((it: any, i: number) => (
                        <div key={i}>{it.name}{it.specName ? ` · ${it.specName}` : ''} × {it.qty}</div>
                      ))}
                    </td>
                    <td>{o.customer || '散客'}{o.phoneTail ? `（尾号${o.phoneTail}）` : ''}</td>
                    <td>{STATUS_TEXT[Number(o.status)] || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};

export default Preorders;
