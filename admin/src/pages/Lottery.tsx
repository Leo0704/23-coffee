import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

// 券模板摘要（抽奖页展示/下拉用，与优惠券管理页同一套口径）
const couponFace = (c: any) => {
  if (!c) return '';
  if (c.type === 4) return '整单免单';
  if (c.type === 5) return `${(Number(c.discountRate) * 10).toFixed(1)} 折`;
  if (c.type === 6) return '指定商品可用';
  if (c.type === 1) return `满 ${money(c.thresholdCents || 0)} 减 ${money(c.discountCents || 0)}`;
  return money(c.discountCents || 0) + ' 无门槛';
};

const emptyPrize = {
  name: '',
  type: 0, // 0券 1积分
  couponId: '',
  pointsAmount: '',
  percent: 10,
  stock: '', // 留空 = 不限量；填数字 = 总共只发这么多份
  sortOrder: 0,
};

const Lottery = () => {
  const [cfg, setCfg] = useState<any>({ enabled: 0, drawCostType: 0, drawCostPoints: 100, chancesOnRegister: 1, chancesPerOrder: 1 });
  const [list, setList] = useState<any[]>([]);
  const [coupons, setCoupons] = useState<any[]>([]);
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
    try {
      const cs: any = await adminApi.listCoupons();
      setCoupons(cs || []);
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
    couponId: p.couponId != null ? String(p.couponId) : '',
    pointsAmount: p.pointsAmount ?? '',
    percent: Number(p.weight) || 10,
    stock: p.stock == null ? '' : String(p.stock),
    sortOrder: p.sortOrder ?? 0,
  });
  const cancelEdit = () => setEditing(null);
  const update = (field: string, value: any) => setEditing({ ...editing, [field]: value });

  const submit = async () => {
    if (!editing) return;
    const isPoints = Number(editing.type) === 1;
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
    const name = String(editing.name || '').trim();
    if (!name) {
      flash('奖品名称必填（转盘与中奖提示显示这个名字）');
      return;
    }
    const payload: any = { name, type: isPoints ? 1 : 0, weight: percent, sortOrder: Number(editing.sortOrder) || 0 };
    // 份数库存：空串 = 不限量（传 null）；填了必须是 ≥0 整数
    const stockStr = String(editing.stock ?? '').trim();
    if (stockStr !== '') {
      const stock = Number(stockStr);
      if (!Number.isInteger(stock) || stock < 0) { flash('总份数请留空（不限量）或填 ≥0 的整数'); return; }
      payload.stock = stock;
    } else if (editing._id) {
      payload.stock = null; // 编辑时清空输入框 = 改回不限量
    }
    if (isPoints) {
      const amt = Number(editing.pointsAmount);
      if (!Number.isInteger(amt) || amt <= 0) { flash('积分数必须是大于 0 的整数'); return; }
      payload.pointsAmount = amt;
    } else {
      const cid = Number(editing.couponId);
      const coupon = coupons.find((c) => c.id === cid);
      if (!coupon) { flash('请选择要发放的优惠券（券在「优惠券管理」里维护）'); return; }
      payload.couponId = cid;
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
    if (!p.coupon) return '（券已删除/未配置，不会发出）';
    return `「${p.coupon.name}」· ${couponFace(p.coupon)}`;
  };
  const isCouponInactive = (p: any) => p.type === 0 && (!p.coupon || p.coupon.isActive !== 1);

  // 选券下拉：启用中的券排前；当前已绑的停用券也列出来（标「已停用」），方便店主看清再换
  const activeCoupons = coupons.filter((c) => c.isActive === 1);
  const boundInactive = editing?.couponId && coupons.find((c) => c.id === Number(editing.couponId) && c.isActive !== 1);
  const couponOptions = [
    ...activeCoupons.map((c) => ({ value: String(c.id), label: `${c.name}（${couponFace(c)}）` })),
    ...(boundInactive ? [{ value: String(boundInactive.id), label: `${boundInactive.name}（${couponFace(boundInactive)}·已停用）` }] : []),
  ];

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
          <thead><tr><th>名称</th><th>奖品</th><th>中奖概率</th><th>份数</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>
                  {prizeDesc(p)}
                  {isCouponInactive(p) && p.enabled && (
                    <div className="hint-warn mt-1">⚠ 所绑券已停用/被删，现在不会中出。请停用此奖品或换一张券。</div>
                  )}
                </td>
                <td>{p.enabled ? `${Number(p.weight) || 0}%` : '—'}</td>
                <td>
                  {p.stock == null ? <span className="text-3">不限量</span> : (
                    Number(p.stock) > 0 ? `剩 ${p.stock} 份` : <span className="hint-warn">已发完</span>
                  )}
                </td>
                <td>{p.enabled ? <span className="tag tag-success">参与</span> : <span className="tag tag-gray">停用</span>}</td>
                <td>
                  <div className="row gap-2">
                    <button className="btn btn-sm" onClick={() => startEdit(p)}>编辑</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => toggle(p)}>{p.enabled ? '停用' : '启用'}</button>
                    <button className="btn btn-sm btn-ghost is-danger" onClick={() => remove(p)}>删除</button>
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
            <div className="form-row"><label>奖品名称 *</label><input value={editing.name} onChange={(e) => update('name', e.target.value)} placeholder="转盘与中奖提示显示，如：5 元无门槛券" /></div>
            {Number(editing.type) === 1 ? (
              <div className="form-row"><label>积分数</label><input type="number" min="1" value={editing.pointsAmount} onChange={(e) => update('pointsAmount', e.target.value)} placeholder="如：50" /></div>
            ) : (
              <div className="form-row"><label>发放的优惠券 *</label>
                <Select
                  value={String(editing.couponId || '')}
                  onChange={(v) => update('couponId', v)}
                  options={[{ value: '', label: '请选择…' }, ...couponOptions]}
                  aria-label="发放的优惠券"
                />
                <p className="text-3 text-xs mt-1 mb-0">券在「优惠券管理」里维护：面额、门槛、有效期都听券模板；停用券不会中出。</p>
              </div>
            )}
            <div className="form-row">
              <label>中奖概率（%）</label>
              <input inputMode="numeric" value={editing.percent} onChange={(e) => update('percent', e.target.value.replace(/[^0-9]/g, ''))} placeholder="1～100" />
              <p className="text-3 mt-1">填 1 到 100。你填 80 就是 80% 中这奖，剩下 20% 算没中。启用的加起来不要超过 100%。</p>
            </div>
            <div className="form-row">
              <label>总份数（可选）</label>
              <input type="number" min="0" value={editing.stock} onChange={(e) => update('stock', e.target.value)} placeholder="留空 = 不限量" />
              <p className="text-3 mt-1">限制这个奖一共能中多少份。发完就不再中出、也不会在转盘上出现。高面额券建议一定要填；留空表示不限量。</p>
            </div>
            <div className="form-row"><label>排序（小的靠前展示）</label><input type="number" value={editing.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
          </>
        )}
      </Modal>
    </div>
  );
};

export default Lottery;
