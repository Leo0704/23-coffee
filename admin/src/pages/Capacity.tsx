import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../components/Toast';

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const weekdayOf = (date: string) => {
  const d = new Date(`${date}T00:00:00`);
  return Number.isNaN(d.getTime()) ? '' : `周${'日一二三四五六'[d.getDay()]}`;
};

// 紧急关单：某天临时不接单（如停电/生病）。关单后该日不可下单。
// 产能规则（每周/某日最大接单数）已移除，不再需要。
const Capacity = () => {
  const [shopId, setShopId] = useState<number | null>(null);
  const [closeDate, setCloseDate] = useState(todayStr());
  const [closeReason, setCloseReason] = useState('');
  const [busy, setBusy] = useState(false);
  // 已关闭日期：给一个恢复入口，避免误点后只能干瞪眼
  const [closed, setClosed] = useState<{ date: string }[]>([]);
  const [capErr, setCapErr] = useState(false);
  const [reopening, setReopening] = useState<string | null>(null);
  const { flash, node: toast } = useToast();

  const loadClosed = async (sid: number, focusDate = closeDate) => {
    setCapErr(false);
    try {
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      const months = new Set([monthOf(now), monthOf(next)]);
      const focusMonth = String(focusDate || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(focusMonth)) months.add(focusMonth);
      const res: any[] = await Promise.all([...months].map((m) => adminApi.capacityMonth(sid, m)));
      const today = todayStr();
      const map = new Map<string, { date: string }>();
      for (const r of res) {
        for (const d of (r?.days || [])) {
          if (d?.status === 'closed' && d.date >= today) map.set(d.date, { date: d.date });
        }
      }
      setClosed([...map.values()].sort((a, b) => a.date.localeCompare(b.date)));
    } catch {
      setCapErr(true);
    }
  };

  useEffect(() => {
    adminApi.getShop().then((s: any) => {
      const id = s?.id ?? null;
      setShopId(id);
      if (id != null) void loadClosed(id);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitClose = async () => {
    if (shopId == null) return;
    if (!closeDate) { flash('请选择日期'); return; }
    if (!closeReason.trim()) { flash('请填写关单原因'); return; }
    if (!confirm(`确定关闭 ${closeDate} 的接单吗？已有订单会发通知给用户。`)) return;
    setBusy(true);
    try {
      await adminApi.closeDay(shopId, closeDate, closeReason.trim());
      setCloseReason('');
      flash('已关闭该日接单');
      await loadClosed(shopId, closeDate);
    } catch (e: any) {
      flash(e?.message || '关单失败');
    } finally {
      setBusy(false);
    }
  };

  // 恢复接单只放开「还能下单」；被取消的订单、已发出的通知不会自动撤回
  const reopen = async (date: string) => {
    if (shopId == null || reopening) return;
    if (!confirm(`恢复 ${date} 的接单？\n之前因关单被取消的订单不会恢复，已通知顾客的消息也撤不回。`)) return;
    setReopening(date);
    try {
      await adminApi.reopenDay(shopId, date);
      flash('已恢复该日接单');
      await loadClosed(shopId, date);
    } catch (e: any) {
      flash(e?.message || '恢复失败');
    } finally {
      setReopening(null);
    }
  };

  return (
    <div>
      <div className="page-title"><h2>紧急关单</h2></div>

      <div className="card form-card card-flush">
        <div className="card-head"><h3>紧急关单</h3></div>
        <div className="p-5">
        <p className="text-3 mt-0">
          关单后该日不可再下单。待付款的会自动取消；已经付过款的会通知顾客，钱不会自动退，需要你们自己处理。
          如果点错了，可在下方「近期已关闭的日期」里恢复接单。
        </p>
        <div className="form-row max-w-[320px]">
          <label>关单日期</label>
          <input type="date" value={closeDate} min={todayStr()} onChange={(e) => setCloseDate(e.target.value)} />
        </div>
        <div className="form-row">
          <label>关单原因（会发给用户）</label>
          <textarea rows={2} value={closeReason} onChange={(e) => setCloseReason(e.target.value)} placeholder="例如：临时停电 / 师傅身体不适" />
        </div>
        <div className="form-actions">
          <button className="btn btn-danger" onClick={submitClose} disabled={busy || shopId == null}>关闭该日</button>
        </div>
        </div>
      </div>

      <div className="card table-card">
        <div className="card-head">
          <h3>近期已关闭的日期</h3>
          <span className="text-3">恢复后顾客可重新下单；已取消的订单不会回来</span>
        </div>
        {capErr ? (
          <div className="empty-state">
            关闭日期加载失败：网络或服务异常。
            <button className="btn btn-sm btn-ghost ml-2" onClick={() => shopId != null && loadClosed(shopId)}>重试</button>
          </div>
        ) : closed.length === 0 ? (
          <div className="empty-state">近期没有关闭的日期</div>
        ) : (
          <table>
            <thead><tr><th>日期</th><th>操作</th></tr></thead>
            <tbody>
              {closed.map((x) => (
                <tr key={x.date}>
                  <td className="whitespace-nowrap">{x.date} <span className="text-3 text-xs">{weekdayOf(x.date)}</span></td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={reopening === x.date}
                      onClick={() => reopen(x.date)}
                    >
                      {reopening === x.date ? '处理中…' : '恢复营业'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {toast}
    </div>
  );
};

export default Capacity;
