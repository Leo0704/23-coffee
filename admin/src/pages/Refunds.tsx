import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Pager from '../components/Pager';

const PAGE_SIZE = 20;

// 台账时间（后端 ISO 时间戳 → 本地可读）
const fmtTime = (v?: string) => (v ? String(v).slice(0, 16).replace('T', ' ') : '—');

// 退款登记台账（核算用）：店主把钱线下退给顾客后登记一笔，系统不做任何线上退款
const Refunds = () => {
  const [list, setList] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [totalAmount, setTotalAmount] = useState(0);
  const [page, setPage] = useState(1);
  const [loadErr, setLoadErr] = useState(false);

  const load = () => adminApi.listManualRefunds({ page, pageSize: PAGE_SIZE })
    .then((d: any) => {
      setList(d?.list || []);
      setTotal(d?.total || 0);
      setTotalAmount(d?.totalAmount || 0);
      setLoadErr(false);
    })
    .catch((e: any) => {
      // 失败不能渲染成「还没有退款登记」：店主会以为台账是空的
      if (e?.code === undefined) setLoadErr(true);
      setList([]);
    });
  useEffect(() => { load(); }, [page]);

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>退款登记</h2>
          <p className="page-desc">线下人工退款台账：店主把钱退给顾客后在此登记，用于对账核算（系统不做线上退款；登记时待取货订单会置为已取消并回补库存）。</p>
        </div>
        <b className="text-brand-main whitespace-nowrap">累计登记 {money(totalAmount)}</b>
      </div>
      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>登记时间</th>
              <th>类型</th>
              <th>单号</th>
              <th>金额</th>
              <th>备注</th>
              <th>操作人</th>
            </tr>
          </thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id}>
                <td className="text-3 whitespace-nowrap">{fmtTime(r.createdAt)}</td>
                <td>{r.orderId != null ? <span className="tag">订单</span> : <span className="tag tag-warning">组合单</span>}</td>
                <td className="whitespace-nowrap font-medium">{r.refNo}</td>
                <td className="whitespace-nowrap tabular-nums font-medium text-brand-main">{money(r.amount)}</td>
                <td className="text-3">{r.note || '—'}</td>
                <td className="whitespace-nowrap">{r.operatorName}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {loadErr ? (
          <div className="empty-state">
            加载失败：网络或服务异常，<button className="btn btn-sm btn-ghost" onClick={() => load()}>重试</button>
          </div>
        ) : (
          list.length === 0 && <div className="empty-state">还没有退款登记。退款都在线下进行，店主在订单详情里点「登记线下退款」即可入账。</div>
        )}
        {total > PAGE_SIZE && <Pager page={page} total={total} hasMore={page * PAGE_SIZE < total} onChange={setPage} />}
      </div>
    </div>
  );
};

export default Refunds;
