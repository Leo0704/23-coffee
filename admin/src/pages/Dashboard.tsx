import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Check, Clock, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import StatusTag from '../components/StatusTag';
import { useToast } from '../components/Toast';

const Dashboard = () => {
  const [d, setD] = useState<any>(null);
  const [materialAlerts, setMaterialAlerts] = useState<any[]>([]);
  const [busyIds, setBusyIds] = useState<Set<number>>(new Set());
  const { flash, node: toast } = useToast();
  const nav = useNavigate();

  const load = useCallback(() => {
    adminApi.dashboard().then(setD).catch(() => {});
    // 告急耗材：每次加载实时查，红条置顶提醒
    adminApi.listMaterials().then((ms: any) => {
      setMaterialAlerts((ms || []).filter((m: any) => m.alerting));
    }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  // 首页直接做状态流转，省去跳详情；不同单可并行处理，同单防重复点
  const quickStatus = async (id: number, status: number) => {
    if (busyIds.has(id)) return;
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      await adminApi.changeOrderStatus(id, status);
      load();
      flash('操作成功');
    } catch (e: any) {
      flash(e?.message || '操作失败');
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  if (!d) return <div className="page-loading">加载中…</div>;

  const list: any[] = d.todayList || [];

  return (
    <div>
      <div className="page-title"><h2>今日工作台</h2></div>

      {materialAlerts.length > 0 && (
        <div
          className="card mb-3 p-3 cursor-pointer border-brand-error bg-brand-error-bg"
          onClick={() => nav('/materials')}
          role="button"
        >
          <div className="row gap-1.5 items-start">
            <AlertTriangle size={15} className="text-brand-error shrink-0 mt-0.5" />
            <span className="min-w-0">
              <b className="text-brand-error">耗材告急：</b>
              <span className="ml-1">
                {materialAlerts.map((m) => `${m.name}（剩 ${m.stock}${m.unit} / 警戒 ${m.alertThreshold}${m.unit}）`).join('、')}
              </span>
              <span className="text-3 text-xs ml-2">点击去补货 →</span>
            </span>
          </div>
        </div>
      )}

      {/* 今日概览 */}
      <div className="stat-row">
        <div className="stat">
          <div className="stat-icon"><Clock size={20} /></div>
          <div><div className="stat-label">已付款（待完成）</div><div className="stat-value">{d.paidCount}</div></div>
        </div>
        <div className="stat">
          <div className="stat-icon"><Wallet size={20} /></div>
          <div><div className="stat-label">今日订单</div><div className="stat-value">{d.todayOrders}</div></div>
        </div>
      </div>

      {/* 今日待办：可直接操作状态 */}
      <div className="card table-card">
        <div className="card-head">
          <h3>今日已付款 {list.length} 单</h3>
          <span className="text-3">今日交付金额 {money(d.todayRevenue)}</span>
        </div>
        {list.length === 0 ? (
          <div className="empty-state">今天还没有需要处理的订单</div>
        ) : (
          <div className="todo-list">
            {list.map((o: any) => {
              const actions: { label: string; to: number }[] = o._nextActions || [];
              return (
                <div key={o.id} className="todo-item">
                  <div className="todo-time">
                    <span className="todo-clock"><Clock size={13} /></span>
                    <span>{o._pickupStart || '—'}{o._pickupEnd ? `-${o._pickupEnd}` : ''}</span>
                  </div>
                  <div className="todo-main" onClick={() => nav(`/orders/${o.id}`)}>
                    <div className="todo-row1">
                      <span className="todo-no">{o.orderNo}</span>
                      <StatusTag status={o.status} />
                      {o._isCash && <span className="tag tag-warning">到店现金</span>}
                      <span className="todo-code">{o.deliveryType === 2 ? '配送' : `取餐码 ${o.pickupCode || '待生成'}`}</span>
                    </div>
                    <div className="todo-row2">{o._itemsText || '—'} · {money(o.finalAmount)}</div>
                  </div>
                  <div className="todo-actions">
                    {actions.map((a) => {
                      const busy = busyIds.has(o.id);
                      return (
                        <button
                          key={a.to}
                          type="button"
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => quickStatus(o.id, a.to)}
                        >
                          <Check size={13} />
                          {busy ? '处理中…' : a.label}
                        </button>
                      );
                    })}
                    {actions.length === 0 && (
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav(`/orders/${o.id}`)}>查看</button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-3 mt-1">已完成/已取消的单不在此列；完整操作请前往“订单管理”。</p>
      {toast}
    </div>
  );
};

export default Dashboard;
