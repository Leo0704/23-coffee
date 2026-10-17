import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Dices, Gift, Ticket, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

// 玩法场景元数据：标题 + 参数字段 + 人话陈述模板（与后端 grant_rules.params 约定一致）
const SCENE_META: Record<string, {
  title: string;
  hint: string;
  fields: { key: string; label: string; kind: 'cents' | 'int' }[];
  statement: (ctx: { params: any; reward: string }) => string;
}> = {
  referral: {
    title: '老带新返券', hint: '被邀请好友完成首笔实付单后，给邀请人发券',
    fields: [{ key: 'monthlyCap', label: '邀请人每月上限（张）', kind: 'int' }],
    statement: (c) => `好友被邀请后完成首笔实付单，邀请人得${c.reward}，每人每月最多 ${c.params.monthlyCap} 张`,
  },
  recharge_discount: {
    title: '会员 9 折', hint: '单笔充值达门槛解锁永久 9 折（余额支付时生效）',
    fields: [{ key: 'thresholdCents', label: '解锁门槛（元）', kind: 'cents' }],
    statement: (c) => `单笔充值满 ${c.params.thresholdCents} 元，永久享会员 9 折（仅余额支付时生效）`,
  },
  register: {
    title: '注册礼', hint: '新会员注册后自动发放（每人一次）',
    fields: [{ key: 'pointsAmount', label: '送积分（分）', kind: 'int' }],
    statement: (c) => `新会员注册即得${c.reward}，每人一次`,
  },
  consume_points: {
    title: '消费返积分', hint: '订单实付按比例返积分（送积分固定为 1 分）',
    fields: [{ key: 'centsPerPoint', label: '每返 1 积分需实付（元）', kind: 'cents' }],
    statement: (c) => `顾客实付 ${c.params.centsPerPoint} 元得 1 积分，积分可在积分商城兑换饮品`,
  },
};

// 顾客自己花钱/消耗的玩法：入口收拢到会员营销页，点卡片跳原原子页（旧路由保留）
const FEATURE_CARDS: { to: string; icon: any; title: string; desc: string }[] = [
  { to: '/coupons', icon: Ticket, title: '优惠券管理', desc: '发券的“原料库”：自动玩法、充值赠券、抽奖中奖发的券都引用这里的模板，还能手动给指定会员发券。' },
  { to: '/recharge', icon: Wallet, title: '充值管理', desc: '顾客往余额充钱：充值档位与赠券设置（充多少送不送券、送几张）。' },
  { to: '/redeem', icon: Gift, title: '积分商城', desc: '顾客花积分换饮品：兑换品上架、扣多少积分、兑换订单处理。' },
  { to: '/lottery', icon: Dices, title: '抽奖设置', desc: '顾客花次数/积分抽奖：活动开关、次数怎么送、奖池与中奖概率。' },
];

const MemberBenefits = () => {
  const [rules, setRules] = useState<any[]>([]);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [ruleEdit, setRuleEdit] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const { flash, node: toast } = useToast();

  const load = () => {
    adminApi.listGrantRules().then((d: any) => setRules(d?.list || [])).catch(() => {});
    adminApi.listCoupons().then((d: any) => setCoupons(d || [])).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const desc = (c: any) => {
    const names: Record<number, string> = { 1: '满减券', 2: '无门槛券', 4: '免单券', 5: '折扣券', 6: '商品兑换券' };
    const name = names[c.type] || '券';
    if (c.type === 5) return `${name} · ${(Number(c.discountRate) * 10).toFixed(1)} 折`;
    if (c.type === 2) return `${name} · 无门槛`;
    if (c.type === 4) return `${name} · 整单免单`;
    return `${name} · 满 ${money(c.thresholdCents || 0)} 减 ${money(c.discountCents)}`;
  };

  // 规则→人话陈述：奖励描述（券名/积分）+ 参数填入陈述句模板
  const ruleStatement = (r: any) => {
    const meta = SCENE_META[r.scene];
    if (!meta) return '';
    // 门槛开关型（如会员 9 折）：不发券也不发积分，只有 params
    const isGate = isGateScene(r);
    const params = (r.params && typeof r.params === 'object') ? r.params : {};
    const display: any = {};
    for (const f of meta.fields) {
      const raw = params[f.key];
      display[f.key] = raw == null ? '' : (f.kind === 'cents' ? money(Number(raw)) : String(raw));
    }
    const reward = isGate ? '' : (r.rewardType === 1
      ? (r.coupon ? `「${r.coupon.name}」` : '（还没选券）')
      : ` ${r.pointsAmount ?? 0} 积分`);
    const p = meta.fields.every((f) => display[f.key] !== '') ? display : null;
    return p ? meta.statement({ params: p, reward }) : meta.hint;
  };

  // 今天（管理端本地日期，YYYY-MM-DD 字符串比较即可）
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const inWindow = (r: any) => {
    const t = todayStr();
    if (r.startDate && r.startDate > t) return false;
    if (r.endDate && r.endDate < t) return false;
    return true;
  };

  // 门槛开关型场景（不发券不发积分，只改资格）：仅 recharge_discount
  const isGateScene = (r: any) => r?.scene === 'recharge_discount';

  // 启用中的规则若不满足发放条件，卡片上给出黄条提示
  const ruleIssue = (r: any): string | null => {
    if (r.isActive !== 1) return null;
    if (!inWindow(r)) {
      if (r.startDate && r.startDate > todayStr()) return `活动 ${r.startDate} 才开始，现在不会发放、玩法卡也不展示（可保持启用，到点自动生效）`;
      return `活动已于 ${r.endDate} 结束，现在不会发放（把结束日期改到未来或清空即可恢复）`;
    }
    // 门槛开关型：只要门槛参数配了就能用（不校验券/积分）
    if (isGateScene(r)) {
      const th = r.params?.thresholdCents;
      if (!(Number(th) > 0)) return '还没设置解锁门槛，现在不会解锁 9 折';
      return null;
    }
    if (r.rewardType === 1) {
      if (!r.couponId) return '还没选要发的券，现在不会发放';
      if (r.coupon && r.coupon.isActive !== 1) return '所绑的券已停用，现在不会发放（去「优惠券管理」启用，或换一张券）';
      if (r.coupon && r.coupon.showInMember !== 1) return null; // 展示开关与发放独立，不算问题
    } else if (!(r.pointsAmount > 0)) return '还没设置要送多少积分，现在不会发放';
    return null;
  };

  const toggleRule = async (r: any) => {
    // 启用时若存在可用性问题，直接打开编辑弹窗让店主补齐（铺路而非撞墙）
    if (r.isActive !== 1 && ruleIssue(r)) { startRuleEdit(r); return; }
    setBusy(true);
    try {
      await adminApi.updateGrantRule(r.scene, { isActive: r.isActive ? 0 : 1 });
      await load();
      flash(r.isActive ? '已停用，将不再发放也不在会员玩法展示' : '已启用');
    } catch (e: any) {
      flash(e?.message || '操作失败');
    } finally {
      setBusy(false);
    }
  };

  // 打开编辑弹窗：params JSON 展开成表单字段
  const startRuleEdit = (r: any) => {
    const meta = SCENE_META[r.scene];
    const vals: any = {};
    for (const f of meta?.fields || []) {
      const raw = (r.params || {})[f.key];
      vals[f.key] = raw != null ? String(f.kind === 'cents' ? Number(raw) / 100 : Number(raw)) : '';
    }
    // 注册礼的送积分数量存在 points_amount 列（非 params），统一进表单
    if (meta?.fields.some((f) => f.key === 'pointsAmount') && (vals.pointsAmount == null || vals.pointsAmount === '')) {
      vals.pointsAmount = r.pointsAmount != null ? String(r.pointsAmount) : '';
    }
    setRuleEdit({
      scene: r.scene,
      isActive: r.isActive,
      rewardType: r.rewardType,
      couponId: r.couponId || '',
      params: vals,
      customTitle: r.customTitle || '',
      customDesc: r.customDesc || '',
      sortOrder: r.sortOrder ?? 0,
      startDate: r.startDate || '',
      endDate: r.endDate || '',
    });
  };

  const submitRule = async () => {
    if (!ruleEdit) return;
    const meta = SCENE_META[ruleEdit.scene];
    const params: any = {};
    for (const f of meta?.fields || []) {
      const v = ruleEdit.params[f.key];
      if (v !== '' && v != null) {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) { flash(`${f.label}需大于 0`); return; }
        params[f.key] = f.kind === 'cents' ? Math.round(n * 100) : Math.round(n);
      } else {
        flash(`${f.label}必填`); return;
      }
    }
    const payload: any = {
      isActive: Number(ruleEdit.isActive) ? 1 : 0,
      params,
      customTitle: ruleEdit.customTitle || '',
      customDesc: ruleEdit.customDesc || '',
      sortOrder: Number(ruleEdit.sortOrder) || 0,
      startDate: String(ruleEdit.startDate || '').trim(),
      endDate: String(ruleEdit.endDate || '').trim(),
    };
    if (payload.startDate && payload.endDate && payload.startDate > payload.endDate) { flash('开始日期不能晚于结束日期'); return; }
    if (isGateScene(ruleEdit)) {
      // 门槛开关型：不动 rewardType/couponId/pointsAmount，只保存参数与开关
    } else if (Number(ruleEdit.rewardType) === 1) {
      payload.rewardType = 1;
      payload.couponId = Number(ruleEdit.couponId) || 0;
    } else {
      payload.rewardType = 2;
      // 送积分数量存两处：points_amount 列（发放引擎读）+ params.pointsAmount（陈述句模板读）
      payload.pointsAmount = Number(ruleEdit.params.pointsAmount) || undefined;
    }
    setBusy(true);
    try {
      await adminApi.updateGrantRule(ruleEdit.scene, payload);
      setRuleEdit(null);
      await load();
      flash('规则已保存');
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>会员营销</h2>
          <p className="page-desc">会员玩法收在一个门里：上面的卡是<b>免费送</b>（系统自动发福利，可启停），下面的卡是<b>让顾客自己花钱/花积分</b>的玩法设置入口。</p>
        </div>
      </div>

      <div className="page-section">
        <h3>自动福利玩法</h3>
        <p className="page-desc">注册、消费、老带新时自动发放，以及充值解锁会员 9 折：每个活动一张卡，一句话说明当前会怎么跑。不想搞的活动直接停用（不会删除，随时可再开）；奖励用的券在下方「优惠券管理」里维护，改面额/门槛去那里。</p>
      </div>
      <div className="rules-cards">
        {rules.map((r) => {
          const meta = SCENE_META[r.scene];
          const issue = ruleIssue(r);
          const stmt = ruleStatement(r);
          return (
            <div key={r.scene} className={'rule-card' + (r.isActive ? ' rule-card--on' : '')}>
              <div className="row justify-between items-center">
                <h3 className="m-0 text-base">{r.customTitle || meta?.title || r.scene}</h3>
                <button
                  type="button"
                  role="switch"
                  aria-checked={r.isActive === 1}
                  className={'btn btn-sm ' + (r.isActive ? '' : 'btn-ghost')}
                  disabled={busy}
                  onClick={() => toggleRule(r)}
                >
                  {r.isActive ? '已启用' : '已停用'}
                </button>
              </div>
              <p className="text-sm mt-2 mb-0">{stmt}</p>
              {issue && (
                <p className="hint-warn">⚠ {issue}</p>
              )}
              <div className="row justify-between items-center mt-3">
                <span className="text-3 text-xs">
                  {r.startDate || r.endDate
                    ? `限时活动 ${r.startDate || '?'} ～ ${r.endDate || '长期'}`
                    : (r.isActive === 1 && r.customDesc ? '已自定义文案' : '会员玩法卡展示中')}
                </span>
                <button className="btn btn-sm btn-ghost" onClick={() => startRuleEdit(r)}>调整详情</button>
              </div>
            </div>
          );
        })}
        {rules.length === 0 && <div className="empty-state">暂无玩法规则。</div>}
      </div>

      <div className="page-section">
        <h3>顾客花钱玩法 · 设置入口</h3>
        <p className="page-desc">点卡片进对应页面（页面没变，只是入口收拢到这里）。</p>
      </div>
      <div className="rules-cards">
        {FEATURE_CARDS.map((c) => {
          const Icon = c.icon;
          return (
            <button type="button" key={c.to} className="feature-card" onClick={() => nav(c.to)}>
              <div className="row justify-between items-start">
                <span className="feature-icon"><Icon size={17} /></span>
                <ArrowRight size={16} className="feature-arrow" />
              </div>
              <h3 className="m-0 mt-3 text-base">{c.title}</h3>
              <p className="text-3 text-sm m-0 mt-1">{c.desc}</p>
            </button>
          );
        })}
      </div>

      <Modal
        open={!!ruleEdit}
        title={ruleEdit ? `调整 · ${SCENE_META[ruleEdit.scene]?.title || ruleEdit.scene}` : ''}
        onClose={() => setRuleEdit(null)}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setRuleEdit(null)} disabled={busy}>取消</button>
          <button className="btn btn-sm" onClick={submitRule} disabled={busy}>保存</button>
        </>}
      >
        {ruleEdit && (
          <>
            <p className="text-3 mt-0 mb-3">{SCENE_META[ruleEdit.scene]?.hint}</p>
            <div className="form-row"><label>状态</label>
              <div className="row gap-1.5">
                {[{ v: 1, t: '启用' }, { v: 0, t: '停用' }].map((s) => (
                  <button key={s.v} type="button" className={'btn btn-sm ' + (Number(ruleEdit.isActive) === s.v ? '' : 'btn-ghost')} onClick={() => setRuleEdit({ ...ruleEdit, isActive: s.v })}>
                    {s.t}
                  </button>
                ))}
              </div>
            </div>
            {isGateScene(ruleEdit) ? (
              <p className="text-3 text-xs mt-1 mb-0">门槛开关型玩法：不发券也不发积分，只按上方参数解锁资格（余额支付时自动生效）。</p>
            ) : Number(ruleEdit.rewardType) === 1 ? (
              <div className="form-row"><label>发放的优惠券 *</label>
                <Select
                  value={String(ruleEdit.couponId || '')}
                  onChange={(v: any) => setRuleEdit({ ...ruleEdit, couponId: v })}
                  options={coupons.filter((c) => c.isActive).map((c) => ({ value: String(c.id), label: `${c.name}（${desc(c)}）` }))}
                  aria-label="发放的优惠券"
                />
                <p className="text-3 text-xs mt-1 mb-0">只列出启用中的券；改面额/门槛去「优惠券管理」。</p>
              </div>
            ) : (
              <div className="form-row"><label>送积分（分）</label><input type="number" value={ruleEdit.params.pointsAmount ?? ''} onChange={(e) => setRuleEdit({ ...ruleEdit, params: { ...ruleEdit.params, pointsAmount: e.target.value } })} placeholder="如：50" /></div>
            )}
            {(SCENE_META[ruleEdit.scene]?.fields || []).filter((f) => !((isGateScene(ruleEdit) || Number(ruleEdit.rewardType) === 2) && f.key === 'pointsAmount' && ruleEdit.scene !== 'register')).map((f) => (
              <div className="form-row" key={f.key}><label>{f.label}</label>
                <input type="number" step={f.kind === 'cents' ? '0.01' : '1'} value={ruleEdit.params[f.key] ?? ''} onChange={(e) => setRuleEdit({ ...ruleEdit, params: { ...ruleEdit.params, [f.key]: e.target.value } })} />
              </div>
            ))}
            <div className="form-row"><label>活动开始日期（留空=一直有效）</label>
              <input type="date" value={ruleEdit.startDate} onChange={(e) => setRuleEdit({ ...ruleEdit, startDate: e.target.value })} />
            </div>
            <div className="form-row"><label>活动结束日期（留空=一直有效）</label>
              <input type="date" value={ruleEdit.endDate} onChange={(e) => setRuleEdit({ ...ruleEdit, endDate: e.target.value })} />
              <p className="text-3 text-xs mt-1 mb-0">配了日期 = 限时活动：开始前/结束后都不发、会员玩法卡不展示（规则不会删，到期改日期或清空即可恢复）。</p>
            </div>
            <div className="form-row"><label>玩法卡标题（留空=自动）</label><input value={ruleEdit.customTitle} onChange={(e) => setRuleEdit({ ...ruleEdit, customTitle: e.target.value })} placeholder="如：储值有礼" /></div>
            <div className="form-row"><label>玩法卡文案（留空=自动）</label><textarea rows={2} value={ruleEdit.customDesc} onChange={(e) => setRuleEdit({ ...ruleEdit, customDesc: e.target.value })} placeholder="留空则按上方参数自动生成" /></div>
            <div className="form-row"><label>展示顺序（小的在前）</label><input type="number" value={ruleEdit.sortOrder} onChange={(e) => setRuleEdit({ ...ruleEdit, sortOrder: e.target.value })} /></div>
          </>
        )}
      </Modal>
      {toast}
    </div>
  );
};

export default MemberBenefits;
