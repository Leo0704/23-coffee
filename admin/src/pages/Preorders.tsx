import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminApi } from '../api';

const todayStr = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * 预约统计：只看“某天各商品已预约多少”。
 * 预约不占到店现货（两条线分开），所以这里不显示“超计划/拦截”，只给店主排人力用。
 * 到店现货与每日定额仍在「库存管理」里改。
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

  const products: any[] = data?.products || [];
  const total = products.reduce((s, p) => s + (Number(p.preorderQty) || 0), 0);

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

      <div className="card table-card">
        <div className="card-head">
          <h3>{data?.date || date} 预约</h3>
          <div className="row gap-2">
            <span className="text-3">合计 {total} 件</span>
            <button className="btn btn-sm btn-ghost" type="button" onClick={() => nav('/stocks')}>去库存管理改现货</button>
          </div>
        </div>
        <table>
          <thead>
            <tr><th>商品</th><th>分类</th><th>已预约</th><th>到店现货</th><th>每日定额</th><th>状态</th></tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td className="text-3">{p.categoryName || '—'}</td>
                <td><b>{p.preorderQty || 0}</b></td>
                <td>{p.stock == null ? '不限' : p.stock}</td>
                <td>{p.dailyQuota == null ? '不限' : p.dailyQuota}</td>
                <td>{Number(p.isActive) === 1 ? <span className="tag tag-success">在售</span> : <span className="tag tag-gray">已下架</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {loadErr && (
          <div className="empty-state">
            预约统计加载失败：网络或服务异常。<button className="btn btn-sm btn-ghost ml-2" onClick={load}>重试</button>
          </div>
        )}
        {!loadErr && products.length === 0 && (
          <div className="empty-state">这一天没有预约类商品。先把甜品/蛋糕的小分类设成“需提前预约”，商品才会出现在这里。</div>
        )}
      </div>
    </div>
  );
};

export default Preorders;
