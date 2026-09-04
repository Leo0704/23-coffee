import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';

const COUPON_TYPE_NAMES: Record<number, string> = { 1: '满减券', 2: '无门槛券', 4: '免单券', 5: '折扣券' };

const emptyPrize = {
  name: '',
  type: 0, // 0券 1积分
  couponType: 2,
  couponName: '',
  thresholdCents: '',
  discountCents: '',
  discountRate: '',
  validDays: 30,
  pointsAmount: '',
  weight: 10,
  sortOrder: 0,
};

const Lottery = () => {
  const [cfg, setCfg] = useState<any>({ enabled: 0, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 1, chancesPerOrder: 1 });
  const [list, setList] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  const [savedCfg, setSavedCfg] = useState(false);

  const flash = (msg: string) => { setHint(msg); setTimeout(() => setHint(''), 2500); };

  const load = async () => {
    try {
      const c: any = await adminApi.getLotteryConfig();
      const p: any = await adminApi.listLotteryPrizes();
      setCfg(c || {});
      setList(p || []);
    } catch {}
  };
  useEffect(() => { load(); }, []);

  const saveConfig = async () => {
    setBusy(true);
    try {
      await adminApi.updateLotteryConfig({
        enabled: cfg.enabled ? 1 : 0,
        drawCostType: Number(cfg.drawCostType || 0),
        drawCostPoints: Number(cfg.drawCostPoints) || 0,
        chancesOnRegister: Number(cfg.chancesOnRegister) || 0,
        chancesPerOrder: Number(cfg.chancesPerOrder) || 0,
      });
      setSavedCfg(true);
      setTimeout(() => setSavedCfg(false), 2000);
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const setCfgField = (field: string, value: any) => setCfg({ ...cfg, [field]: value });

  const startCreate = () => setEditing({ _id: 0, ...emptyPrize });
  const startEdit = (p: any) => setEditing({
    _id: p.id,
    name: p.name,
    type: p.type,
    couponType: p.couponType ?? 2,
    couponName: p.couponName ?? '',
    thresholdCents: p.thresholdCents ?? '',
    discountCents: p.discountCents ?? '',
    discountRate: p.discountRate != null ? String(Number(p.discountRate)) : '',
    validDays: p.validDays ?? 30,
    pointsAmount: p.pointsAmount ?? '',
    weight: p.weight ?? 10,
    sortOrder: p.sortOrder ?? 0,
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
      weight: Number(editing.weight) || 0,
      validDays: Number(editing.validDays) || 30,
      sortOrder: Number(editing.sortOrder) || 0,
    };
    if (editing.type === 1) {
      const amt = num(editing.pointsAmount);
      if (!amt || amt <= 0) { flash('积分数必须大于 0'); return; }
      payload.pointsAmount = amt;
    } else {
      payload.couponType = Number(editing.couponType);
      payload.couponName = editing.couponName.trim() || editing.name.trim();
      if (Number(editing.couponType) === 1) payload.thresholdCents = num(editing.thresholdCents) ?? 0;
      if (Number(editing.couponType) === 5) {
        payload.discountCents = 0;
        const rate = num(editing.discountRate);
        if (!rate || rate <= 0 || rate >= 1) { flash('折扣需在 0-1 之间，如 0.88'); return; }
        payload.discountRate = rate;
      } else if (Number(editing.couponType) === 4) {
        payload.discountCents = 0;
      } else {
        const dc = num(editing.discountCents);
        if (!dc || dc <= 0) { flash('面值必须大于 0'); return; }
        payload.discountCents = dc;
      }
    }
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
    try {
      await adminApi.toggleLotteryPrize(p.id);
      await load();
      flash(p.enabled ? '已停用' : '已启用');
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };

  const remove = async (p: any) => {
    if (!confirm(`确认删除奖品「${p.name}」？已抽到用户手里的奖品不受影响。`)) return;
    try {
      await adminApi.deleteLotteryPrize(p.id);
      await load();
      flash('已删除');
    } catch (e: any) { flash(e?.message || '删除失败'); }
  };

  const totalWeight = list.filter((p) => p.enabled).reduce((s, p) => s + (Number(p.weight) || 0), 0);
  const prizeDesc = (p: any) => {
    if (p.type === 1) return `${p.pointsAmount ?? 0} 积分`;
    const t = COUPON_TYPE_NAMES[p.couponType] || '券';
    if (p.couponType === 4) return `${t} · 整单免单`;
    if (p.couponType === 5) return `${t} · ${(Number(p.discountRate) * 10).toFixed(1)} 折`;
    if (p.couponType === 1) return `${t} · 满 ${money(p.thresholdCents || 0)} 减 ${money(p.discountCents || 0)}`;
    return `${t} · ${money(p.discountCents || 0)} 无门槛`;
  };

  return (
    <div>
      <div className="page-title"><h2>抽奖设置</h2></div>

      {/* 活动配置 */}
      <div className="card">
        <div className="card-head"><h3>活动开关与抽奖条件</h3></div>
        <div className="p-5">
          <div className="form-row">
            <label>活动总开关</label>
            <select value={cfg.enabled ? 1 : 0} onChange={(e) => setCfgField('enabled', Number(e.target.value))}>
              <option value={1}>开启（用户端可抽奖）</option>
              <option value={0}>关闭（用户端提示“活动已结束”）</option>
            </select>
          </div>
          <div className="form-row">
            <label>抽一次消耗</label>
            <select value={Number(cfg.drawCostType || 0)} onChange={(e) => setCfgField('drawCostType', Number(e.target.value))}>
              <option value={0}>免费抽奖机会</option>
              <option value={1}>积分</option>
            </select>
          </div>
          {Number(cfg.drawCostType || 0) === 1 && (
            <div className="form-row"><label>每次消耗积分</label><input type="number" min="1" value={cfg.drawCostPoints ?? 100} onChange={(e) => setCfgField('drawCostPoints', e.target.value)} /></div>
          )}
          {Number(cfg.drawCostType || 0) === 0 && (
            <>
              <div className="form-row"><label>新客注册送（次）</label><input type="number" min="0" value={cfg.chancesOnRegister ?? 1} onChange={(e) => setCfgField('chancesOnRegister', e.target.value)} /></div>
              <div className="form-row"><label>每支付一单送（次）</label><input type="number" min="0" value={cfg.chancesPerOrder ?? 1} onChange={(e) => setCfgField('chancesPerOrder', e.target.value)} /></div>
            </>
          )}
          <div className="form-actions">
            <button className="btn" onClick={saveConfig} disabled={busy}>保存活动配置</button>
            {savedCfg && <span className="tag tag-success self-center">已保存</span>}
          </div>
        </div>
      </div>

      {/* 奖池 */}
      <div className="card table-card">
        <div className="card-head">
          <h3>奖池（概率 = 该奖品权重 / 全部启用权重之和）</h3>
          <button className="btn" onClick={startCreate}>+ 新增奖品</button>
        </div>
        <table>
          <thead><tr><th>名称</th><th>奖品</th><th>权重</th><th>概率</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{prizeDesc(p)}</td>
                <td>{p.weight}</td>
                <td>{p.enabled && totalWeight > 0 ? ((Number(p.weight) / totalWeight) * 100).toFixed(1) + '%' : '—'}</td>
                <td>{p.enabled ? <span className="tag tag-success">参与</span> : <span className="tag tag-gray">停用</span>}</td>
                <td>
                  <div className="row gap-2">
                    <button className="btn btn-sm" onClick={() => startEdit(p)}>编辑</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => toggle(p)}>{p.enabled ? '停用' : '启用'}</button>
                    <button className="btn btn-sm btn-danger" onClick={() => remove(p)}>删除</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">奖池还是空的，点右上角添加第一个奖品。</div>}
        {hint && <div className="text-3 mt-3">{hint}</div>}
      </div>

      {/* 奖品编辑弹层 */}
      {editing && (
        <div className="picker-mask" onClick={cancelEdit}>
          <div className="picker-card" style={{ width: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="picker-head"><div className="picker-title">{editing._id ? '编辑奖品' : '新增奖品'}</div></div>
            <div className="picker-body">
              <div className="form-row"><label>奖品名称 *</label><input value={editing.name} onChange={(e) => update('name', e.target.value)} placeholder="如：满50减5券 / 50积分" /></div>
              <div className="form-row"><label>奖品类型</label>
                <select value={editing.type} onChange={(e) => update('type', Number(e.target.value))}>
                  <option value={0}>优惠券</option>
                  <option value={1}>积分</option>
                </select>
              </div>
              {editing.type === 1 ? (
                <div className="form-row"><label>积分数</label><input type="number" min="1" value={editing.pointsAmount} onChange={(e) => update('pointsAmount', e.target.value)} placeholder="如：50" /></div>
              ) : (
                <>
                  <div className="form-row"><label>券类型</label>
                    <select value={editing.couponType} onChange={(e) => update('couponType', Number(e.target.value))}>
                      <option value={1}>满减券</option>
                      <option value={2}>无门槛券</option>
                      <option value={4}>免单券（整单免单）</option>
                      <option value={5}>折扣券</option>
                    </select>
                  </div>
                  {Number(editing.couponType) === 1 && (
                    <div className="form-row"><label>满（元）</label><input type="number" step="0.01" value={editing.thresholdCents} onChange={(e) => update('thresholdCents', e.target.value)} placeholder="如：50" /></div>
                  )}
                  {Number(editing.couponType) === 5 ? (
                    <div className="form-row"><label>折扣（0-1，如 0.88 = 88 折）</label><input type="number" step="0.01" min="0.01" max="0.99" value={editing.discountRate} onChange={(e) => update('discountRate', e.target.value)} placeholder="如：0.88" /></div>
                  ) : Number(editing.couponType) !== 4 && (
                    <div className="form-row"><label>面值（元）</label><input type="number" step="0.01" value={editing.discountCents} onChange={(e) => update('discountCents', e.target.value)} placeholder="如：5" /></div>
                  )}
                </>
              )}
              <div className="form-row"><label>概率权重（越大越容易中）</label><input type="number" min="1" value={editing.weight} onChange={(e) => update('weight', e.target.value)} placeholder="如：10" /></div>
              {editing.type === 0 && (
                <div className="form-row"><label>券有效期（天）</label><input type="number" value={editing.validDays} onChange={(e) => update('validDays', e.target.value)} /></div>
              )}
              <div className="form-row"><label>排序（小的靠前展示）</label><input type="number" value={editing.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
            </div>
            <div className="picker-foot">
              <button className="btn btn-ghost btn-sm" onClick={cancelEdit} disabled={busy}>取消</button>
              <button className="btn btn-sm" onClick={submit} disabled={busy}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Lottery;
