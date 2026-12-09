import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Check, Clock, Coins, Users, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money, pickupWhen } from '../utils/format';
import Modal from '../components/Modal';
import StatusTag from '../components/StatusTag';
import { useToast } from '../components/Toast';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const RANGES: { value: 'today' | '7d' | 'month'; label: string; title: string }[] = [
  { value: 'today', label: '今日', title: '今日卖得怎样' },
  { value: '7d', label: '近 7 天', title: '近 7 天卖得怎样' },
  { value: 'month', label: '本月', title: '本月卖得怎样' },
];

const Dashboard = () => {
  const [d, setD] = useState<any>(null);
  const [dErr, setDErr] = useState(false);
  const [materialAlerts, setMaterialAlerts] = useState<any[]>([]);
  const [busyIds, setBusyIds] = useState<Set<number>>(new Set());
  const [ledgerRange, setLedgerRange] = useState<'today' | 'month' | null>(null);
  const [ledger, setLedger] = useState<any>(null);
  const [ledgerBusy, setLedgerBusy] = useState(false);
  const [range, setRange] = useState<'today' | '7d' | 'month'>('7d');
  const [p, setP] = useState<any>(null);
  const [pErr, setPErr] = useState('');
  const { flash, node: toast } = useToast();
  const nav = useNavigate();

  const load = useCallback(() => {
    // 失败要能看见：不能永远停在「加载中…」，店主会以为后台坏了或没单
    adminApi.dashboard().then((x) => { setD(x); setDErr(false); }).catch(() => setDErr(true));
    adminApi.listMaterials().then((ms: any) => {
      setMaterialAlerts((ms || []).filter((m: any) => m.alerting));
    }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  // 切回页面时静默刷新；不跑定时器抢在手指底下重排待办行（容易点错单）
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);
  useEffect(() => {
    let alive = true;
    setP(null);
    setPErr('');
    adminApi.statsProducts(range).then((x) => { if (alive) setP(x); }).catch((e: any) => { if (alive) setPErr(e?.message || '加载失败'); });
    return () => { alive = false; };
  }, [range]);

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

  // 点“今日/本月到账”卡片：拉同口径流水明细弹窗对账
  const openLedger = async (range: 'today' | 'month') => {
    setLedgerRange(range);
    setLedger(null);
    setLedgerBusy(true);
    try {
      setLedger(await adminApi.ledger(range));
    } catch (e: any) {
      flash(e?.message || '流水加载失败');
    } finally {
      setLedgerBusy(false);
    }
  };
  const fmtDT = (v?: string) => {
    if (!v) return '';
    const d = new Date(v);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  // 流水行（后端已按时间倒序合并）：订单收款与充值到账都是进账(+)
  const ledgerRow = (r: any) => {
    const t = r.kind;
    const tagCls = t === 'order' ? 'tag-success' : t === 'exception' ? 'tag-warning' : '';
    const label = t === 'order' ? `订单收款 · ${r.payText}` : t === 'exception' ? `异常到账 · ${r.payText}` : '充值到账';
    const who = `${r.user} · ${r.refNo}`;
    const clickable = t === 'order' || t === 'exception';
    const targetId = t === 'exception' ? r.orderId : r.id;
    return (
      <tr
        key={`${t}-${r.id}`}
        className={clickable ? 'cursor-pointer' : ''}
        role={clickable ? 'button' : undefined}
        onClick={clickable && targetId ? () => { setLedgerRange(null); nav(`/orders/${targetId}`); } : undefined}
      >
        <td className="text-3 whitespace-nowrap">{fmtDT(r.time)}</td>
        <td><span className={'tag' + (tagCls ? ' ' + tagCls : '')}>{label}</span></td>
        <td className="text-3">{who}</td>
        <td className="text-right whitespace-nowrap">+{money(r.amount)}</td>
      </tr>
    );
  };

  if (!d) {
    return dErr ? (
      <div className="card">
        <div className="empty-state">
          看板加载失败：网络或服务异常。<button className="btn btn-sm btn-ghost ml-2" onClick={load}>重试</button>
        </div>
      </div>
    ) : <div className="page-loading">加载中…</div>;
  }

  const list: any[] = d.todayList || [];
  const cur = RANGES.find((r) => r.value === range) || RANGES[1];
  const hot: any[] = (p?.hot || []).slice(0, 30);
  const hotMore = Math.max(0, (p?.hot || []).length - 30);
  const slow: any[] = p?.slow || [];
  const totalQty = p?.totalQty || 0;

  return (
    <div>
      <div className="page-title">
        <h2>工作台</h2>
        <button className="btn btn-sm btn-ghost" onClick={load}>刷新</button>
      </div>

      {dErr && (
        <div className="alert-card">
          <div className="row gap-1.5 items-start">
            <AlertTriangle size={15} className="text-brand-error shrink-0 mt-0.5" />
            <span className="min-w-0">
              <b className="text-brand-error">看板刷新失败：</b>
              <span className="ml-1">现在显示的是上一次的数据。</span>
              <button className="btn btn-sm btn-ghost ml-2" onClick={load}>重试</button>
            </span>
          </div>
        </div>
      )}

      {materialAlerts.length > 0 && (
        <div
          className="alert-card cursor-pointer"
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

      <div className="stat-row">
        <div className="stat cursor-pointer" role="button" onClick={() => nav('/orders?status=2')}>
          <div className="stat-icon"><Clock size={20} /></div>
          <div>
            <div className="stat-label">已付款未完成（含预约）</div>
            <div className="stat-value">{d.paidCount}</div>
            <div className="text-3 text-xs mt-0.5">合计 {money(d.paidAmount)}</div>
          </div>
        </div>
        <div className="stat cursor-pointer" role="button" onClick={() => openLedger('today')} title="点开看今日到账流水">
          <div className="stat-icon"><Coins size={20} /></div>
          <div>
            <div className="stat-label">今日到账</div>
            <div className="stat-value">{money(d.dailyRevenue)}</div>
            <div className="text-3 text-xs mt-0.5">{d.dailyOrders || 0} 单 · 按到账日</div>
          </div>
        </div>
        <div className="stat cursor-pointer" role="button" onClick={() => openLedger('month')} title="点开看本月到账流水">
          <div className="stat-icon"><Wallet size={20} /></div>
          <div>
            <div className="stat-label">本月到账</div>
            <div className="stat-value">{money(d.monthlyRevenue)}</div>
            <div className="text-3 text-xs mt-0.5">{d.monthlyOrders || 0} 单</div>
          </div>
        </div>
        <div className="stat">
          <div className="stat-icon"><Users size={20} /></div>
          <div>
            <div className="stat-label">会员</div>
            <div className="stat-value">{d.totalUsers}</div>
          </div>
        </div>
      </div>

      <div className="card table-card">
        <div className="card-head">
          <h3>已付款未完成（含预约）{d.paidCount} 单</h3>
          <span className="text-3">合计 {money(d.paidAmount)}</span>
        </div>
        {list.length === 0 ? (
          <div className="empty-state">没有已付款未完成的订单</div>
        ) : (
          <div className="todo-list">
            {list.map((o: any) => {
              const actions: { label: string; to: number }[] = o._nextActions || [];
              const serve = o._serveText || (o.deliveryType === 2 ? '外卖' : o.serveType === 1 ? '堂食' : '打包');
              const code = o.deliveryType === 2 ? '' : `取餐码 ${o.pickupCode || '待生成'}`;
              return (
                <div
                  key={o.id}
                  className="todo-item cursor-pointer"
                  role="button"
                  onClick={() => nav(`/orders/${o.id}`)}
                >
                  <div className="todo-main">
                    <div className="todo-items">{o._itemsText || '—'}</div>
                    <div className="todo-row2">
                      {pickupWhen(o)}
                      <span className="todo-dot">·</span>
                      {serve}{code ? ` · ${code}` : ''}
                      <span className="todo-dot">·</span>
                      <span className="todo-no">{o.orderNo}</span>
                    </div>
                  </div>
                  <div className="todo-amt">{money(o.finalAmount)}</div>
                  <div className="todo-flags">
                    <StatusTag status={o.status} />
                    {o._isCash && <span className="tag tag-warning">到店现金</span>}
                  </div>
                  <div className="todo-actions" onClick={(e) => e.stopPropagation()}>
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
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav(`/orders/${o.id}`)}>详情</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {d.paidCount > list.length && (
          <div className="empty-state cursor-pointer" role="button" onClick={() => nav('/orders?status=2')}>
            还有 {d.paidCount - list.length} 单没列在这里，点这里看全部
          </div>
        )}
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
                {slow.map((row: any) => (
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

      {toast}

      <Modal
        open={!!ledgerRange}
        title={ledgerRange === 'today' ? '今日到账流水' : '本月到账流水'}
        onClose={() => setLedgerRange(null)}
        width={700}
      >
        {ledgerBusy ? (
          <div className="empty-state">加载中…</div>
        ) : ledger ? (
          <div>
            <table>
              <thead>
                <tr>
                  <th>时间</th><th>类型</th><th>明细</th><th className="text-right">金额</th>
                </tr>
              </thead>
              <tbody>
                {(ledger.entries || []).map((r: any) => ledgerRow(r))}
              </tbody>
            </table>
            <p className="text-3 mt-2 mb-0">
              合计：收款+充值 <b>+{money(ledger.totals?.income || 0)}</b> ＝ 净到账 <b>{money(ledger.totals?.net ?? 0)}</b>
            </p>
            {!ledger.entries?.length && (
              <div className="empty-state">该时段没有到账流水</div>
            )}
          </div>
        ) : null}
      </Modal>
    </div>
  );
};

export default Dashboard;
