import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

const COUPON_TYPE_NAMES: Record<number, string> = { 1: '满减券', 2: '无门槛券', 4: '免单券', 5: '折扣券' };

const autoPrizeName = (e: any) => {
  if (Number(e.type) === 1) {
    const n = Number(e.pointsAmount);
    return n > 0 ? `${n}积分` : '积分';
  }
  const ct = Number(e.couponType);
  if (ct === 4) return '免单券';
  if (ct === 5) {
    const rate = Number(e.discountRate);
    if (!rate || rate <= 0 || rate >= 1) return '折扣券';
    return `${(rate * 10).toFixed(1).replace(/\.0$/, '')}折券`;
  }
  if (ct === 1) {
    const full = e.thresholdCents === '' || e.thresholdCents == null ? '' : String(e.thresholdCents);
    const off = e.discountCents === '' || e.discountCents == null ? '' : String(e.discountCents);
    if (full && off) return `满${full}减${off}券`;
    return '满减券';
  }
  const amt = e.discountCents === '' || e.discountCents == null ? '' : String(e.discountCents);
  return amt ? `${amt}元无门槛券` : '无门槛券';
};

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
  percent: 10,
  sortOrder: 0,
};

const Lottery = () => {
  const [cfg, setCfg] = useState<any>({ enabled: 0, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 1, chancesPerOrder: 1 });
  const [list, setList] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const { flash, node: toast } = useToast();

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
    const costPoints = Number(cfg.drawCostPoints) || 0;
    const onRegister = Number(cfg.chancesOnRegister) || 0;
    const perOrder = Number(cfg.chancesPerOrder) || 0;
    if (Number(cfg.drawCostType || 0) === 1 && (!Number.isInteger(costPoints) || costPoints < 1)) {
      flash('积分抽奖的每次消耗需为 ≥1 的整数');
      return;
    }
    if (onRegister < 0 || perOrder < 0) {
      flash('赠送抽奖次数不能为负数');
      return;
    }
    setBusy(true);
    try {
      await adminApi.updateLotteryConfig({
        enabled: cfg.enabled ? 1 : 0,
        drawCostType: Number(cfg.drawCostType || 0),
        drawCostPoints: costPoints,
        chancesOnRegister: onRegister,
        chancesPerOrder: perOrder,
      });
      flash('已保存');
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const setCfgField = (field: string, value: any) => setCfg({ ...cfg, [field]: value });

  const othersPercent = (id?: number) =>
    list.filter((p) => p.enabled && p.id !== id).reduce((s, p) => s + (Number(p.weight) || 0), 0);

  const startCreate = () => {
    const left = Math.max(1, 100 - othersPercent());
    setEditing({ _id: 0, ...emptyPrize, percent: Math.min(10, left) });
  };
  const startEdit = (p: any) => setEditing({
    _id: p.id,
    name: p.name,
    type: p.type,
    couponType: p.couponType ?? 2,
    couponName: p.couponName ?? '',
    thresholdCents: p.thresholdCents != null && p.thresholdCents !== '' ? String(Number(p.thresholdCents) / 100) : '',
    discountCents: p.discountCents != null && p.discountCents !== '' ? String(Number(p.discountCents) / 100) : '',
    discountRate: p.discountRate != null ? String(Number(p.discountRate)) : '',
    validDays: p.validDays ?? 30,
    pointsAmount: p.pointsAmount ?? '',
    percent: Number(p.weight) || 10,
    sortOrder: p.sortOrder ?? 0,
  });
  const cancelEdit = () => setEditing(null);
  const update = (field: string, value: any) => setEditing({ ...editing, [field]: value });

  const submit = async () => {
    if (!editing) return;
    const num = (v: any) => (v === '' || v == null ? undefined : Number(v));
    const isPoints = Number(editing.type) === 1;
    const name = autoPrizeName(editing);
    const percent = Number(editing.percent);
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
      flash('中奖概率填 1 到 100 的整数');
      return;
    }
    const others = othersPercent(editing._id || undefined);
    if (others + percent > 100) {
      flash(`启用奖品加起来不能超过 100%，别人已经占了 ${others}%`);
      return;
    }
    const payload: any = {
      name,
      type: isPoints ? 1 : 0,
      weight: percent,
      sortOrder: Number(editing.sortOrder) || 0,
    };
    if (isPoints) {
      const amt = num(editing.pointsAmount);
      if (!amt || amt <= 0) { flash('积分数必须大于 0'); return; }
      payload.pointsAmount = amt;
    } else {
      payload.validDays = Number(editing.validDays) || 30;
      payload.couponType = Number(editing.couponType);
      payload.couponName = name;
      if (Number(editing.couponType) === 1) payload.thresholdCents = Math.round((num(editing.thresholdCents) ?? 0) * 100);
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
        payload.discountCents = Math.round(dc * 100);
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
  const missPct = Math.max(0, 100 - totalWeight);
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
      <div className="card card-flush">
        <div className="card-head"><h3>活动开关与抽奖条件</h3></div>
        <div className="p-5">
          <div className="form-row">
            <label>活动总开关</label>
            <Select
              value={cfg.enabled ? 1 : 0}
              onChange={(v) => setCfgField('enabled', Number(v))}
              options={[
                { value: '1', label: '开启（用户端可抽奖）' },
                { value: '0', label: '关闭（用户端提示“活动已结束”）' },
              ]}
              aria-label="活动总开关"
            />
          </div>
          <div className="form-row">
            <label>抽一次消耗</label>
            <Select
              value={Number(cfg.drawCostType || 0)}
              onChange={(v) => setCfgField('drawCostType', Number(v))}
              options={[
                { value: '0', label: '免费抽奖机会' },
                { value: '1', label: '积分' },
              ]}
              aria-label="抽一次消耗"
            />
          </div>
          {Number(cfg.drawCostType || 0) === 1 && (
            <div className="form-row"><label>每次消耗积分</label><input type="number" min="1" value={cfg.drawCostPoints ?? 100} onChange={(e) => setCfgField('drawCostPoints', e.target.value)} /></div>
          )}
          {Number(cfg.drawCostType || 0) === 0 && (
            <>
              <p className="text-3 mb-3">赠送次数可只开一项，也可两项一起（叠加）。关掉那项填 0。</p>
              <div className="form-row">
                <label>新客注册送</label>
                <div className="row gap-2 items-center">
                  <Select
                    value={Number(cfg.chancesOnRegister || 0) > 0 ? 1 : 0}
                    onChange={(v) => setCfgField('chancesOnRegister', Number(v) ? (Number(cfg.chancesOnRegister) || 1) : 0)}
                    options={[{ value: '0', label: '不送' }, { value: '1', label: '送' }]}
                    aria-label="新客注册送开关"
                  />
                  {Number(cfg.chancesOnRegister || 0) > 0 && (
                    <input className="input w-24" type="number" min="1" value={cfg.chancesOnRegister} onChange={(e) => setCfgField('chancesOnRegister', e.target.value)} />
                  )}
                  {Number(cfg.chancesOnRegister || 0) > 0 && <span className="text-3 text-xs">次</span>}
                </div>
              </div>
              <div className="form-row">
                <label>每支付一单送</label>
                <div className="row gap-2 items-center">
                  <Select
                    value={Number(cfg.chancesPerOrder || 0) > 0 ? 1 : 0}
                    onChange={(v) => setCfgField('chancesPerOrder', Number(v) ? (Number(cfg.chancesPerOrder) || 1) : 0)}
                    options={[{ value: '0', label: '不送' }, { value: '1', label: '送' }]}
                    aria-label="每支付一单送开关"
                  />
                  {Number(cfg.chancesPerOrder || 0) > 0 && (
                    <input className="input w-24" type="number" min="1" value={cfg.chancesPerOrder} onChange={(e) => setCfgField('chancesPerOrder', e.target.value)} />
                  )}
                  {Number(cfg.chancesPerOrder || 0) > 0 && <span className="text-3 text-xs">次</span>}
                </div>
              </div>
            </>
          )}
          <div className="form-actions">
            <button className="btn" onClick={saveConfig} disabled={busy}>保存活动配置</button>
          </div>
        </div>
      </div>

      {/* 奖池 */}
      <div className="card table-card">
        <div className="card-head">
          <h3>奖池</h3>
          <button className="btn" onClick={startCreate}>+ 新增奖品</button>
        </div>
        <table>
          <thead><tr><th>名称</th><th>奖品</th><th>中奖概率</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{prizeDesc(p)}</td>
                <td>{p.enabled ? `${Number(p.weight) || 0}%` : '—'}</td>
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
        {list.length > 0 && (
          <div className="text-3 px-5 py-3">启用合计 {totalWeight}%{missPct > 0 ? `，没中奖 ${missPct}%` : ''}{totalWeight > 100 ? '（超过 100% 了，请改小）' : ''}</div>
        )}
        {toast}
      </div>

      <Modal
        open={!!editing}
        title={editing?._id ? '编辑奖品' : '新增奖品'}
        onClose={cancelEdit}
        footer={<>
          <button type="button" className="btn btn-ghost btn-sm" onClick={cancelEdit} disabled={busy}>取消</button>
          <button type="button" className="btn btn-sm" onClick={submit} disabled={busy}>保存</button>
        </>}
      >
        {editing && (
          <>
            <div className="form-row"><label>奖品类型</label>
              <Select
                value={editing.type}
                onChange={(v) => update('type', Number(v))}
                options={[
                  { value: '0', label: '优惠券' },
                  { value: '1', label: '积分' },
                ]}
                aria-label="奖品类型"
              />
            </div>
            {Number(editing.type) === 1 ? (
              <div className="form-row"><label>积分数</label><input type="number" min="1" value={editing.pointsAmount} onChange={(e) => update('pointsAmount', e.target.value)} placeholder="如：50" /></div>
            ) : (
              <>
                <div className="form-row"><label>券类型</label>
                  <Select
                    value={editing.couponType}
                    onChange={(v) => update('couponType', Number(v))}
                    options={[
                      { value: '1', label: '满减券' },
                      { value: '2', label: '无门槛券' },
                      { value: '4', label: '免单券（整单免单）' },
                      { value: '5', label: '折扣券' },
                    ]}
                    aria-label="券类型"
                  />
                </div>
                {Number(editing.couponType) === 1 && (
                  <div className="form-row"><label>满（元）</label><input type="number" step="0.01" value={editing.thresholdCents} onChange={(e) => update('thresholdCents', e.target.value)} placeholder="如：50" /></div>
                )}
                {Number(editing.couponType) === 5 ? (
                  <div className="form-row"><label>折扣（0-1，如 0.88 = 88 折）</label><input type="number" step="0.01" min="0.01" max="0.99" value={editing.discountRate} onChange={(e) => update('discountRate', e.target.value)} placeholder="如：0.88" /></div>
                ) : Number(editing.couponType) !== 4 && (
                  <div className="form-row"><label>面值（元）</label><input type="number" step="0.01" value={editing.discountCents} onChange={(e) => update('discountCents', e.target.value)} placeholder="如：5" /></div>
                )}
                <div className="form-row"><label>券有效期（天）</label><input type="number" value={editing.validDays} onChange={(e) => update('validDays', e.target.value)} /></div>
              </>
            )}
            <div className="form-row">
              <label>中奖概率（%）</label>
              <input inputMode="numeric" value={editing.percent} onChange={(e) => update('percent', e.target.value.replace(/[^0-9]/g, ''))} placeholder="1～100" />
              <p className="text-3 mt-1">填 1 到 100。你填 80 就是 80% 中这奖，剩下 20% 算没中。启用的加起来不要超过 100%。</p>
            </div>
            <div className="form-row"><label>排序（小的靠前展示）</label><input type="number" value={editing.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
          </>
        )}
      </Modal>
    </div>
  );
};

export default Lottery;
