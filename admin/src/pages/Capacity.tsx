import { useEffect, useState } from 'react';
import { adminApi } from '../api';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const emptyRule = () => ({
  type: 1,
  weekday: 1,
  specificDate: '',
  maxCapacity: 10,
  enabled: 1,
  note: '',
});

const Capacity = () => {
  const [shopId, setShopId] = useState<number | null>(null);
  const [rules, setRules] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [closeDate, setCloseDate] = useState(todayStr());
  const [closeReason, setCloseReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');

  const load = async () => {
    if (shopId == null) return;
    try {
      const list: any = await adminApi.listCapacityRules(shopId);
      setRules(Array.isArray(list) ? list : []);
    } catch {
      setRules([]);
    }
  };

  useEffect(() => {
    adminApi.getShop().then((s: any) => setShopId(s?.id ?? null)).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [shopId]);

  const flash = (msg: string) => {
    setHint(msg);
    setTimeout(() => setHint(''), 2000);
  };

  const startCreate = () => setEditing(emptyRule());
  const startEdit = (r: any) => setEditing({
    type: r.type,
    weekday: r.weekday ?? 1,
    specificDate: r.specificDate ? r.specificDate.slice(0, 10) : '',
    maxCapacity: r.maxCapacity,
    enabled: r.enabled,
    note: r.note || '',
    _id: r.id,
  });
  const cancelEdit = () => setEditing(null);

  const submitRule = async () => {
    if (shopId == null || !editing) return;
    if (!editing.maxCapacity || Number(editing.maxCapacity) <= 0) {
      flash('容量上限必须大于 0');
      return;
    }
    if (editing.type === 1 && (editing.weekday == null || editing.weekday === '')) {
      flash('请选择星期');
      return;
    }
    if (editing.type === 2 && !editing.specificDate) {
      flash('请选择具体日期');
      return;
    }
    setBusy(true);
    try {
      const payload: any = {
        type: Number(editing.type),
        maxCapacity: Number(editing.maxCapacity),
        enabled: Number(editing.enabled ?? 1),
        note: editing.note || undefined,
      };
      if (editing.type === 1) payload.weekday = Number(editing.weekday);
      if (editing.type === 2) payload.specificDate = editing.specificDate;
      if (editing._id) {
        await adminApi.updateCapacityRule(shopId, editing._id, payload);
      } else {
        await adminApi.addCapacityRule(shopId, payload);
      }
      setEditing(null);
      await load();
      flash(editing._id ? '已更新' : '已新增');
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const removeRule = async (r: any) => {
    if (shopId == null) return;
    if (!confirm(`确定删除这条规则吗？`)) return;
    await adminApi.deleteCapacityRule(shopId, r.id);
    await load();
    flash('已删除');
  };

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

  const describe = (r: any) => {
    if (r.type === 1) return `每${WEEKDAYS[r.weekday ?? 0]}`;
    if (r.type === 2) {
      const d = r.specificDate ? new Date(r.specificDate) : null;
      if (!d) return r.specificDate;
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    return '未知类型';
  };

  return (
    <div>
      <div className="page-title"><h2>产能与关单</h2></div>

      {/* 关单日 */}
      <div className="card form-card">
        <h3 className="mt-0">紧急关单</h3>
        <p className="text-3 mt-0">
          关单后该日不可下单；该日待付款订单会自动取消，已付款订单会通知用户（由用户决定是否申请退款）。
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

      {/* 产能规则 */}
      <div className="card form-card">
        <div className="card-head">
          <h3>产能规则</h3>
          <button className="btn" onClick={startCreate} disabled={shopId == null}>+ 新增规则</button>
        </div>
        <div className="p-5">
          <p className="text-3 mt-0">
            设置每周某天或某具体日期最多能接多少单。未匹配到规则时默认不限制。
          </p>
          <table>
            <thead>
              <tr><th>类型</th><th>适用范围</th><th>容量上限</th><th>状态</th><th>备注</th><th>操作</th></tr>
            </thead>
            <tbody>
              {rules.length === 0 && (
                <tr><td colSpan={6} className="text-3 text-center">暂无规则</td></tr>
              )}
              {rules.map((r) => (
                <tr key={r.id}>
                  <td>{r.type === 1 ? '按星期' : r.type === 2 ? '按日期' : '其他'}</td>
                  <td>{describe(r)}</td>
                  <td>{r.maxCapacity}</td>
                  <td>{r.enabled ? <span className="tag tag-success">启用</span> : <span className="tag tag-gray">停用</span>}</td>
                  <td>{r.note || '-'}</td>
                  <td>
                    <div className="row gap-2">
                      <button className="btn btn-sm" onClick={() => startEdit(r)}>编辑</button>
                      <button className="btn btn-sm btn-danger" onClick={() => removeRule(r)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 编辑弹层 */}
      {editing && (
        <div className="picker-mask" onClick={cancelEdit}>
          <div className="picker-card" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="picker-head">
              <div className="picker-title">{editing._id ? '编辑规则' : '新增规则'}</div>
            </div>
            <div className="picker-body">
              <div className="form-row">
                <label>规则类型</label>
                <select value={editing.type} onChange={(e) => setEditing({ ...editing, type: Number(e.target.value) })}>
                  <option value={1}>按星期（每周循环）</option>
                  <option value={2}>按日期（仅一次）</option>
                </select>
              </div>
              {editing.type === 1 && (
                <div className="form-row">
                  <label>星期几</label>
                  <select value={editing.weekday} onChange={(e) => setEditing({ ...editing, weekday: Number(e.target.value) })}>
                    {WEEKDAYS.map((w, i) => <option key={i} value={i}>{w}</option>)}
                  </select>
                </div>
              )}
              {editing.type === 2 && (
                <div className="form-row">
                  <label>具体日期</label>
                  <input type="date" value={editing.specificDate} onChange={(e) => setEditing({ ...editing, specificDate: e.target.value })} />
                </div>
              )}
              <div className="form-row">
                <label>容量上限（单数）</label>
                <input type="number" min={1} value={editing.maxCapacity} onChange={(e) => setEditing({ ...editing, maxCapacity: e.target.value })} />
              </div>
              <div className="form-row">
                <label>状态</label>
                <select value={editing.enabled} onChange={(e) => setEditing({ ...editing, enabled: Number(e.target.value) })}>
                  <option value={1}>启用</option>
                  <option value={0}>停用</option>
                </select>
              </div>
              <div className="form-row">
                <label>备注（可选）</label>
                <input value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} placeholder="例如：周末加产能 / 春节暂停" />
              </div>
            </div>
            <div className="picker-foot">
              <button className="btn btn-ghost btn-sm" onClick={cancelEdit} disabled={busy}>取消</button>
              <button className="btn btn-sm" onClick={submitRule} disabled={busy}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Capacity;