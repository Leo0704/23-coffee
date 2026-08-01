import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';

const TYPE_NAMES: Record<number, string> = { 1: '满减券', 2: '无门槛券', 3: '兑换码券', 4: '免单券' };

const emptyForm = {
  name: '',
  type: 1,
  thresholdCents: '',
  discountCents: '',
  validDays: 30,
  totalQuota: '',
  perUserLimit: 1,
  expiresAt: '',
};

const Coupons = () => {
  const [list, setList] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');

  const load = () => adminApi.listCoupons().then((d: any) => setList(d || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  const flash = (msg: string) => {
    setHint(msg);
    setTimeout(() => setHint(''), 2000);
  };

  const startCreate = () => setEditing({ _id: 0, ...emptyForm });
  const startEdit = (c: any) => setEditing({
    _id: c.id,
    name: c.name,
    type: c.type,
    thresholdCents: c.thresholdCents ?? '',
    discountCents: c.discountCents ?? '',
    validDays: c.validDays,
    totalQuota: c.totalQuota ?? '',
    perUserLimit: c.perUserLimit ?? 1,
    expiresAt: c.expiresAt ? String(c.expiresAt).slice(0, 10) : '',
  });
  const cancelEdit = () => setEditing(null);

  const update = (field: string, value: any) => setEditing({ ...editing, [field]: value });

  const submit = async () => {
    if (!editing) return;
    if (!editing.name.trim()) { flash('券名称必填'); return; }
    const num = (v: any) => (v === '' || v == null ? undefined : Number(v));
    const payload: any = {
      name: editing.name.trim(),
      type: Number(editing.type),
      discountCents: num(editing.discountCents),
      validDays: Number(editing.validDays) || 30,
    };
    if (editing.type === 1) payload.thresholdCents = num(editing.thresholdCents) ?? 0;
    if (editing.totalQuota !== '') payload.totalQuota = Number(editing.totalQuota);
    if (editing.perUserLimit !== '') payload.perUserLimit = Number(editing.perUserLimit);
    if (editing.expiresAt) payload.expiresAt = editing.expiresAt;
    if (editing.type === 4) payload.discountCents = 0;
    else if (!payload.discountCents || payload.discountCents <= 0) { flash('面值必须大于 0'); return; }
    setBusy(true);
    try {
      if (editing._id) await adminApi.updateCoupon(editing._id, payload);
      else await adminApi.createCoupon(payload);
      setEditing(null);
      await load();
      flash(editing._id ? '已更新' : '已新增');
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (c: any) => {
    await adminApi.toggleCoupon(c.id);
    await load();
    flash(c.isActive ? '已停用' : '已启用');
  };

  const desc = (c: any) => {
    const name = TYPE_NAMES[c.type] || '未知';
    if (c.type === 4) return `${name} · 整单免单`;
    if (c.type === 2) return `${name} · 无门槛`;
    return `${name} · 满 ${money(c.thresholdCents || 0)} 减 ${money(c.discountCents)}`;
  };

  return (
    <div>
      <div className="page-title">
        <h2>优惠券管理</h2>
        <button className="btn" onClick={startCreate}>+ 新增优惠券</button>
      </div>
      <p className="text-3 mt-0">券模板创建后由「抽奖」自动发放给用户；停用只影响后续发放，已发到用户手里的券不受影响。</p>
      <div className="card table-card">
        <table>
          <thead><tr><th>ID</th><th>名称</th><th>面值</th><th>有效期(天)</th><th>总量</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id}>
                <td>{c.id}</td>
                <td>{c.name}</td>
                <td>{desc(c)}</td>
                <td>{c.validDays}</td>
                <td>{c.totalQuota ?? '不限'}</td>
                <td>{c.isActive ? <span className="tag tag-success">启用</span> : <span className="tag tag-gray">停用</span>}</td>
                <td>
                  <div className="row gap-2">
                    <button className="btn btn-sm" onClick={() => startEdit(c)}>编辑</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => toggle(c)}>{c.isActive ? '停用' : '启用'}</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">还没有优惠券模板，点右上角新增第一个。</div>}
      </div>

      {editing && (
        <div className="picker-mask" onClick={cancelEdit}>
          <div className="picker-card" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="picker-head">
              <div className="picker-title">{editing._id ? '编辑优惠券' : '新增优惠券'}</div>
            </div>
            <div className="picker-body">
              <div className="form-row"><label>名称 *</label><input value={editing.name} onChange={(e) => update('name', e.target.value)} placeholder="如：满100减15券" /></div>
              <div className="form-row"><label>类型</label>
                <select value={editing.type} onChange={(e) => update('type', Number(e.target.value))}>
                  <option value={1}>满减券</option>
                  <option value={2}>无门槛券</option>
                  <option value={4}>免单券（整单免单）</option>
                </select>
              </div>
              {editing.type === 1 && (
                <div className="form-row"><label>满（元）</label><input type="number" step="0.01" value={editing.thresholdCents} onChange={(e) => update('thresholdCents', e.target.value)} placeholder="如：100" /></div>
              )}
              <div className="form-row"><label>面值（元）</label><input type="number" step="0.01" value={editing.discountCents} onChange={(e) => update('discountCents', e.target.value)} placeholder="如：15" /></div>
              <div className="form-row"><label>有效期（天）</label><input type="number" value={editing.validDays} onChange={(e) => update('validDays', e.target.value)} /></div>
              <div className="form-row"><label>发放总量（留空=不限）</label><input type="number" value={editing.totalQuota} onChange={(e) => update('totalQuota', e.target.value)} /></div>
              <div className="form-row"><label>每人限领（默认 1）</label><input type="number" value={editing.perUserLimit} onChange={(e) => update('perUserLimit', e.target.value)} /></div>
              <div className="form-row"><label>绝对到期日（留空=按有效天数）</label><input type="date" value={editing.expiresAt} onChange={(e) => update('expiresAt', e.target.value)} /></div>
            </div>
            <div className="picker-foot">
              <button className="btn btn-ghost btn-sm" onClick={cancelEdit} disabled={busy}>取消</button>
              <button className="btn btn-sm" onClick={submit} disabled={busy}>保存</button>
            </div>
          </div>
        </div>
      )}
      {hint && <div className="text-3 mt-3">{hint}</div>}
    </div>
  );
};

export default Coupons;
