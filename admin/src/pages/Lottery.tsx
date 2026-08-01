import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';

const TYPE_NAMES: Record<number, string> = { 1: '满减券', 2: '无门槛券', 3: '兑换码券', 4: '免单券' };

const emptyForm = {
  name: '',
  type: 2,
  thresholdCents: '',
  discountCents: '',
  validDays: 30,
  weight: 10,
  sortOrder: 0,
};

const Lottery = () => {
  const [list, setList] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');

  const load = () => adminApi.listLotteryPrizes().then((d: any) => setList(d || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  const flash = (msg: string) => {
    setHint(msg);
    setTimeout(() => setHint(''), 2000);
  };

  const startCreate = () => setEditing({ _id: 0, ...emptyForm });
  const startEdit = (p: any) => setEditing({
    _id: p.id,
    name: p.name,
    type: p.type,
    thresholdCents: p.thresholdCents ?? '',
    discountCents: p.discountCents ?? '',
    validDays: p.validDays,
    weight: p.weight,
    sortOrder: p.sortOrder,
  });
  const cancelEdit = () => setEditing(null);

  const update = (field: string, value: any) => setEditing({ ...editing, [field]: value });

  const submit = async () => {
    if (!editing) return;
    if (!editing.name.trim()) { flash('奖品名称必填'); return; }
    const num = (v: any) => (v === '' || v == null ? undefined : Number(v));
    const payload: any = {
      name: editing.name.trim(),
      type: Number(editing.type),
      discountCents: num(editing.discountCents),
      validDays: Number(editing.validDays) || 30,
      weight: Number(editing.weight) || 0,
      sortOrder: Number(editing.sortOrder) || 0,
    };
    if (editing.type === 1) payload.thresholdCents = num(editing.thresholdCents) ?? 0;
    if (editing.type === 4) payload.discountCents = 0;
    else if (!payload.discountCents || payload.discountCents <= 0) { flash('面值必须大于 0'); return; }
    setBusy(true);
    try {
      if (editing._id) await adminApi.updateLotteryPrize(editing._id, payload);
      else await adminApi.createLotteryPrize(payload);
      setEditing(null);
      await load();
      flash(editing._id ? '已更新' : '已新增');
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (p: any) => {
    await adminApi.toggleLotteryPrize(p.id);
    await load();
    flash(p.enabled ? '已停用（不再出现在转盘）' : '已启用');
  };

  const desc = (p: any) => {
    const name = TYPE_NAMES[p.type] || '未知';
    if (p.type === 4) return `${name} · 整单免单`;
    if (p.type === 2) return `${name} · 无门槛 ¥${(p.discountCents / 100).toString()}`;
    return `${name} · 满 ${money(p.thresholdCents || 0)} 减 ${money(p.discountCents)}`;
  };

  return (
    <div>
      <div className="page-title">
        <h2>抽奖设置</h2>
        <button className="btn" onClick={startCreate}>+ 新增奖品</button>
      </div>
      <p className="text-3 mt-0">奖池出现在小程序「来点运气」转盘上，按权重随机抽取（权重越大越常见）。停用后立即从转盘移除，已发出的券不受影响。</p>
      <div className="card table-card">
        <table>
          <thead><tr><th>ID</th><th>名称</th><th>奖品</th><th>权重</th><th>排序</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.id}</td>
                <td>{p.name}</td>
                <td>{desc(p)}</td>
                <td>{p.weight}</td>
                <td>{p.sortOrder}</td>
                <td>{p.enabled ? <span className="tag tag-success">启用</span> : <span className="tag tag-gray">停用</span>}</td>
                <td>
                  <div className="row gap-2">
                    <button className="btn btn-sm" onClick={() => startEdit(p)}>编辑</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => toggle(p)}>{p.enabled ? '停用' : '启用'}</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">还没有奖品，新增后即出现在用户端转盘。</div>}
      </div>

      {editing && (
        <div className="picker-mask" onClick={cancelEdit}>
          <div className="picker-card" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="picker-head">
              <div className="picker-title">{editing._id ? '编辑奖品' : '新增奖品'}</div>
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
              <div className="form-row"><label>面值（元）</label><input type="number" step="0.01" value={editing.discountCents} onChange={(e) => update('discountCents', e.target.value)} placeholder={editing.type === 4 ? '免单券填 0' : '如：15'} /></div>
              <div className="form-row"><label>有效期（天）</label><input type="number" value={editing.validDays} onChange={(e) => update('validDays', e.target.value)} /></div>
              <div className="form-row"><label>权重（越大越常见，免单券建议 1）</label><input type="number" value={editing.weight} onChange={(e) => update('weight', e.target.value)} /></div>
              <div className="form-row"><label>排序（越小越靠前）</label><input type="number" value={editing.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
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

export default Lottery;
