import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { adminApi } from '../api';
import Pager from '../components/Pager';

const REASON_NAMES: Record<string, string> = {
  'order-deduct': '下单扣减',
  'cancel-restore': '取消回补',
  'refund-restore': '退款回补',
  'timeout-restore': '超时回补',
  manual: '手动调整',
  'sold-out': '设为售罄',
  restock: '补货上架',
};

// 库存管理：固定库存商品的数量调整与出入流水；按日产能商品在此只读展示
const Stocks = () => {
  const [list, setList] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [editVal, setEditVal] = useState('');
  const [logs, setLogs] = useState<any[]>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [hint, setHint] = useState('');

  const flash = (msg: string) => { setHint(msg); setTimeout(() => setHint(''), 3000); };

  const load = () => adminApi.stockOverview().then((d: any) => setList(d || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  const showLogs = async () => {
    if (logsOpen) { setLogsOpen(false); return; }
    const d: any = await adminApi.stockLogs({ page: 1, pageSize: 20 }).catch(() => null);
    setLogs(d?.list || []);
    setLogsOpen(true);
  };

  const save = async () => {
    const v = Number(editVal);
    if (!Number.isInteger(v) || v < 0) { flash('库存需为非负整数'); return; }
    try {
      await adminApi.setStock(editing.id, v);
      setEditing(null);
      flash('已保存');
      load();
    } catch (e: any) { flash(e?.message || '保存失败'); }
  };

  return (
    <div>
      <div className="page-title">
        <h2>库存管理</h2>
        <button className="btn btn-sm btn-ghost" onClick={showLogs}>
          <History size={14} /> {logsOpen ? '收起流水' : '出入库流水'}
        </button>
      </div>

      {logsOpen && (
        <div className="card table-card">
          <div className="card-head"><h3>库存流水（最近 20 条）</h3></div>
          <table>
            <thead><tr><th>时间</th><th>商品</th><th>变动</th><th>变后余量</th><th>原因</th></tr></thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="whitespace-nowrap">{String(l.createdAt).slice(0, 16).replace('T', ' ')}</td>
                  <td>{l.product?.name}</td>
                  <td className={l.changeAmount > 0 ? 'text-emerald-600' : 'text-brand-error'}>
                    {l.changeAmount > 0 ? `+${l.changeAmount}` : l.changeAmount}
                  </td>
                  <td>{l.afterAmount}</td>
                  <td>{REASON_NAMES[l.reason] || l.reason}{l.note ? ` · ${l.note}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {logs.length === 0 && <div className="empty-state">还没有流水记录</div>}
        </div>
      )}

      <div className="card table-card mt-6">
        <div className="card-head"><h3>商品库存</h3><span className="text-3">改完即生效，顾客端实时可见</span></div>
        <table>
          <thead><tr><th>商品</th><th>分类</th><th>类型</th><th>当前库存</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td className="text-3">{p.categoryName}</td>
                <td>{p.stockType === 'daily' ? <span className="tag">按日产能</span> : <span className="tag tag-gray">固定库存</span>}</td>
                <td>
                  {p.stockType === 'daily'
                    ? <span className="text-3">—</span>
                    : editing?.id === p.id ? (
                      <div className="row">
                        <input className="input w-24" type="number" autoFocus value={editVal} onChange={(e) => setEditVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
                        <button className="btn btn-sm" onClick={save}>保存</button>
                        <button className="btn btn-sm btn-ghost" onClick={() => setEditing(null)}>取消</button>
                      </div>
                    ) : (
                      <b className={p.stock === 0 ? 'text-brand-error' : ''}>{p.stock === 0 ? '售罄' : p.stock}</b>
                    )}
                </td>
                <td>
                  {p.stockType !== 'daily' && editing?.id !== p.id && (
                    <div className="row">
                      <button className="btn btn-sm btn-ghost" onClick={() => { setEditing(p); setEditVal(String(p.stock ?? 0)); }}>改库存</button>
                      <button className={`btn btn-sm ${p.stock === 0 ? 'btn-ghost' : 'btn-danger'}`}
                        onClick={async () => {
                          const target = p.stock === 0 ? 1 : 0;
                          try {
                            await adminApi.setStock(p.id, target, p.stock === 0 ? '重新上架' : '售罄');
                            load();
                          } catch (e: any) { flash(e?.message || '操作失败'); }
                        }}>
                        {p.stock === 0 ? '重新上架' : '今日售罄'}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {hint && <div className="text-3 px-5 pb-4">{hint}</div>}
      </div>
    </div>
  );
};

export default Stocks;