import { useEffect, useState } from 'react';
import { adminApi } from '../api';

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// 紧急关单：某天临时不接单（如停电/生病）。关单后该日不可下单。
// 产能规则（每周/某日最大接单数）已移除，不再需要。
const Capacity = () => {
  const [shopId, setShopId] = useState<number | null>(null);
  const [closeDate, setCloseDate] = useState(todayStr());
  const [closeReason, setCloseReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');

  const flash = (msg: string) => {
    setHint(msg);
    setTimeout(() => setHint(''), 2500);
  };

  useEffect(() => {
    adminApi.getShop().then((s: any) => setShopId(s?.id ?? null)).catch(() => {});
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
    } catch (e: any) {
      flash(e?.message || '关单失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-title"><h2>紧急关单</h2></div>

      <div className="card form-card">
        <div className="card-head"><h3>紧急关单</h3></div>
        <div className="p-5">
        <p className="text-3 mt-0">
          关单后该日不可再下单。待付款的会自动取消；已经付过款的会通知顾客，钱不会自动退，需要你们自己处理。
        </p>
        <div className="form-row">
          <label>关单日期</label>
          <input type="date" value={closeDate} min={todayStr()} onChange={(e) => setCloseDate(e.target.value)} />
        </div>
        <div className="form-row">
          <label>关单原因（会发给用户）</label>
          <textarea rows={2} value={closeReason} onChange={(e) => setCloseReason(e.target.value)} placeholder="例如：临时停电 / 师傅身体不适" />
        </div>
        <div className="form-actions">
          <button className="btn btn-danger" onClick={submitClose} disabled={busy || shopId == null}>关闭该日</button>
          {hint && <span className="ml-3 self-center">{hint}</span>}
        </div>
        </div>
      </div>
    </div>
  );
};

export default Capacity;
