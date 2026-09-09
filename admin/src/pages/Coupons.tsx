import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import { useToast } from '../components/Toast';

const TYPE_NAMES: Record<number, string> = { 1: '满减券', 2: '折扣券', 3: '兑换券', 4: '现金券' };
const WEEK = [
  { v: 1, l: '一' }, { v: 2, l: '二' }, { v: 3, l: '三' }, { v: 4, l: '四' },
  { v: 5, l: '五' }, { v: 6, l: '六' }, { v: 0, l: '日' },
];
const WHEN = [
  { v: 'order.paid', label: '每次付款成功' },
  { v: 'order.first', label: '第一次买单' },
  { v: 'member.birthday', label: '生日当天' },
  { v: 'member.levelup', label: '会员升级' },
];

function cond(r: any, t: string) {
  return (r.conditions || []).find((c: any) => c.type === t);
}
function act(r: any, t: string) {
  return (r.actions || []).find((a: any) => a.type === t);
}
function isEarnRule(r: any) {
  return r?.name === '消费返积分' || act(r, 'grantPoints')?.params?.source === 'net-goods';
}
function toForm(r: any) {
  const hour = cond(r, 'hour');
  let hourFrom = '', hourTo = '';
  if (hour) {
    const raw = String(hour.value ?? '');
    if (raw.includes('-')) {
      [hourFrom, hourTo] = raw.split('-');
    } else {
      hourFrom = String(hour.start ?? hour.value ?? '');
      hourTo = String(hour.end ?? hour.value2 ?? hourFrom);
    }
  }
  const gp = act(r, 'grantPoints');
  const earn = isEarnRule(r);
  return {
    id: r.id || 0,
    name: r.name || '',
    event: r.event || 'order.paid',
    onlyFirst: r.event === 'order.first' || Number(cond(r, 'first')?.value) === 1,
    minYuan: cond(r, 'amount') ? String(Number(cond(r, 'amount').value) / 100) : '',
    minLevelId: cond(r, 'level')?.value ?? '',
    weekdays: cond(r, 'weekday')
      ? String(cond(r, 'weekday').value).split(',').map((x: string) => Number(x.trim())).filter((n: number) => !Number.isNaN(n))
      : [] as number[],
    hourFrom, hourTo,
    date: cond(r, 'date')?.value || '',
    idleDays: cond(r, 'lastPaidDays')?.value ?? '',
    givePoints: earn ? '' : (gp?.params?.amount ?? ''),
    pointsPerYuan: earn ? String(Math.round(100 / Math.max(1, Number(gp?.params?.centsPerPoint) || 100))) : '',
    couponId: act(r, 'grantCoupon')?.params?.templateId ?? '',
    multiplier: act(r, 'setEarnMultiplier')?.params?.times ?? '',
    perUserLimit: r.perUserLimit ?? '',
    dailyLimit: r.dailyLimit ?? '',
    totalBudget: r.totalBudget ?? '',
    stackable: r.stackable === 0 ? 0 : 1,
    status: r.status === 0 ? 0 : 1,
    priority: r.priority ?? 100,
  };
}
function fromForm(f: any) {
  const conditions: any[] = [];
  if (f.onlyFirst && f.event !== 'order.first') conditions.push({ type: 'first', op: '=', value: 1 });
  if (f.minYuan !== '' && f.minYuan != null) conditions.push({ type: 'amount', op: '>=', value: Math.round(Number(f.minYuan) * 100) });
  if (f.minLevelId !== '' && f.minLevelId != null) conditions.push({ type: 'level', op: '>=', value: Number(f.minLevelId) });
  if ((f.weekdays || []).length) conditions.push({ type: 'weekday', op: '=', value: f.weekdays.join(',') });
  if (f.hourFrom !== '' && f.hourFrom != null) {
    const a = Number(f.hourFrom);
    const b = f.hourTo !== '' && f.hourTo != null ? Number(f.hourTo) : a;
    conditions.push({ type: 'hour', op: '=', value: `${a}-${b}` });
  }
  if (f.date) conditions.push({ type: 'date', op: '=', value: f.date });
  if (f.idleDays !== '' && f.idleDays != null) conditions.push({ type: 'lastPaidDays', op: '>=', value: Number(f.idleDays) });

  const actions: any[] = [];
  if (f.pointsPerYuan !== '' && f.pointsPerYuan != null) {
    const n = Math.max(1, Number(f.pointsPerYuan) || 1);
    actions.push({ type: 'grantPoints', params: { source: 'net-goods', centsPerPoint: Math.round(100 / n) } });
  } else if (f.givePoints !== '' && f.givePoints != null) {
    actions.push({ type: 'grantPoints', params: { amount: Math.trunc(Number(f.givePoints) || 0) } });
  }
  if (f.couponId !== '' && f.couponId != null) {
    actions.push({ type: 'grantCoupon', params: { templateId: Number(f.couponId) } });
  }
  if (f.multiplier !== '' && f.multiplier != null) {
    actions.push({ type: 'setEarnMultiplier', params: { times: Number(f.multiplier) } });
  }
  const event = f.onlyFirst && f.event === 'order.paid' ? 'order.first' : f.event;
  const numOrNull = (v: any) => (v === '' || v == null ? null : Number(v));
  return {
    id: f.id || undefined,
    name: f.name,
    event,
    conditions,
    actions,
    priority: Number(f.priority) || 100,
    stackable: f.stackable === 0 ? 0 : 1,
    status: f.status === 0 ? 0 : 1,
    perUserLimit: numOrNull(f.perUserLimit),
    dailyLimit: numOrNull(f.dailyLimit),
    totalBudget: numOrNull(f.totalBudget),
  };
}
function actionText(r: any) {
  const parts: string[] = [];
  const gp = act(r, 'grantPoints');
  if (gp?.params?.source === 'net-goods') {
    const n = Math.round(100 / Math.max(1, Number(gp.params.centsPerPoint) || 100));
    parts.push(`每消费1元送${n}分`);
  } else if (gp?.params?.amount) parts.push(`发${gp.params.amount}分`);
  if (act(r, 'grantCoupon')) parts.push('发券');
  if (act(r, 'setEarnMultiplier')) parts.push(`返分${act(r, 'setEarnMultiplier').params?.times || ''}倍`);
  return parts.join('、') || '未配奖励';
}

const PRESETS = [
  { name: '满额送券', hint: '满多少送一张券', fill: { event: 'order.paid', minYuan: '50', couponId: '' } },
  { name: '上午双倍积分', hint: '工作日早上返分翻倍', fill: { event: 'order.paid', weekdays: [1, 2, 3, 4, 5], hourFrom: '8', hourTo: '11', multiplier: '2' } },
  { name: '指定日大促', hint: '选一天加倍或发券', fill: { event: 'order.paid', date: '', multiplier: '2' } },
  { name: '沉睡召回', hint: '很久没来送一张券', fill: { event: 'order.paid', idleDays: '30', couponId: '', perUserLimit: '1' } },
];

const Coupons = () => {
  const [templates, setTemplates] = useState<any[]>([]);
  const [rules, setRules] = useState<any[]>([]);
  const [levels, setLevels] = useState<any[]>([]);
  const [logsRule, setLogsRule] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<any>(null);
  const [sim, setSim] = useState<any>(null);
  const { flash, node: toast } = useToast();

  const load = () => {
    adminApi.listCouponTemplates().then((d: any) => setTemplates(d || [])).catch(() => {});
    adminApi.listRules().then((d: any) => setRules(d || [])).catch(() => {});
    adminApi.listMemberLevels().then((d: any) => setLevels(d || [])).catch(() => {});
  };
  useEffect(load, []);

  const patch = (p: any) => setForm((f: any) => ({ ...f, ...p }));

  const saveTemplate = async (e: any) => {
    e.preventDefault();
    try {
      const payload = {
        ...editing,
        threshold: Math.round(Number(editing.thresholdYuan || 0) * 100),
        value: editing.type === 2 ? Number(editing.value) : Math.round(Number(editing.valueYuan || 0) * 100),
      };
      await adminApi.upsertCouponTemplate(payload);
      flash('已保存');
      setEditing(null);
      load();
    } catch (err: any) { flash(err?.message || '保存失败'); }
  };

  const saveRule = async (e: any) => {
    e.preventDefault();
    try {
      const dto = fromForm(form);
      if (!dto.name) { flash('先写活动名'); return; }
      if (!dto.actions.length) { flash('至少选一项奖励：发分 / 发券 / 翻倍'); return; }
      await adminApi.upsertRule(dto);
      flash('已保存');
      setForm(null);
      load();
    } catch (err: any) { flash(err?.message || '保存失败'); }
  };

  const toggle = async (r: any) => {
    try {
      await adminApi.toggleRule(r.id, r.status === 1 ? 0 : 1);
      load();
    } catch (err: any) { flash(err?.message || '操作失败'); }
  };

  const openLogs = async (r: any) => {
    try {
      const d: any = await adminApi.ruleLogs(r.id);
      setLogsRule(r);
      setLogs(d?.list || []);
    } catch (err: any) { flash(err?.message || '加载失败'); }
  };

  const openTpl = (t?: any) => {
    if (!t) {
      setEditing({ name: '', type: 1, thresholdYuan: '', valueYuan: '', value: 95, validType: 2, validDays: 30, stackable: 1, isActive: 1, perLimit: 1 });
      return;
    }
    setEditing({
      ...t,
      thresholdYuan: t.threshold ? String(t.threshold / 100) : '',
      valueYuan: t.type === 2 ? '' : String((t.value || 0) / 100),
    });
  };

  const stopEnter = (e: any) => {
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON' && (e.target as HTMLElement).tagName !== 'TEXTAREA') e.preventDefault();
  };

  return (
    <div>
      {toast}
      <div className="page-title"><h2>券与活动</h2></div>
      <p className="text-3 text-sm mb-3">先做券，再配活动。金额一律填「元」。会员打折在「会员中心 → 等级」改，不在这里。</p>

      <div className="flex items-center justify-between mb-2">
        <h3 className="font-bold">券模板</h3>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => openTpl()}>+ 新建券模板</button>
      </div>
      <div className="card table-card mb-4">
        <table>
          <thead>
            <tr><th>名称</th><th>类型</th><th>门槛</th><th>面值</th><th>已发/总量</th><th>每人限领</th><th>状态</th><th>操作</th></tr>
          </thead>
          <tbody>
            {templates.map((t) => (
              <tr key={t.id}>
                <td className="font-medium">{t.name}</td>
                <td>{TYPE_NAMES[t.type] || t.type}</td>
                <td className="tabular-nums">{t.threshold > 0 ? money(t.threshold) : '无门槛'}</td>
                <td className="tabular-nums">{t.type === 2 ? `${t.value / 10} 折` : money(t.value)}</td>
                <td className="tabular-nums">{t.issuedCount}{t.totalLimit ? ` / ${t.totalLimit}` : ''}</td>
                <td className="tabular-nums">{t.perLimit ?? '不限'}</td>
                <td>{t.isActive === 1 ? <span className="tag">启用</span> : <span className="tag tag-warning">停用</span>}</td>
                <td><button type="button" className="btn btn-sm" onClick={() => openTpl(t)}>编辑</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {templates.length === 0 && <div className="empty-state">还没有券。先建一张，活动才能发出去。</div>}
      </div>

      <div className="flex items-center justify-between mb-2">
        <h3 className="font-bold">活动</h3>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setForm(toForm({ event: 'order.paid', actions: [], conditions: [], stackable: 1, status: 1, priority: 50 }))}>+ 新建活动</button>
      </div>
      <div className="flex flex-wrap gap-2 mb-3">
        {PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            className="btn btn-sm"
            title={p.hint}
            onClick={() => setForm({ ...toForm({ event: 'order.paid', actions: [], conditions: [], stackable: 1, status: 1, priority: 50 }), name: p.name, ...p.fill })}
          >+ {p.name}</button>
        ))}
      </div>
      <div className="card table-card">
        <table>
          <thead>
            <tr><th>活动名</th><th>什么时候</th><th>给什么</th><th>已执行</th><th>状态</th><th>操作</th></tr>
          </thead>
          <tbody>
            {rules.map((r) => (
              <tr key={r.id}>
                <td className="font-medium">{r.name}</td>
                <td>{WHEN.find((e) => e.v === r.event)?.label || r.event}</td>
                <td className="text-sm">{actionText(r)}</td>
                <td className="tabular-nums">{r.usedCount}</td>
                <td>{r.status === 1 ? <span className="tag">开启</span> : <span className="tag tag-warning">关闭</span>}</td>
                <td>
                  <div className="flex flex-wrap gap-1">
                    <button type="button" className="btn btn-sm" onClick={() => toggle(r)}>{r.status === 1 ? '关闭' : '开启'}</button>
                    <button type="button" className="btn btn-sm" onClick={() => setForm(toForm(r))}>编辑</button>
                    <button type="button" className="btn btn-sm" onClick={() => openLogs(r)}>流水</button>
                    <button type="button" className="btn btn-sm" onClick={async () => {
                      try {
                        const d = await adminApi.simulateRule(r.id);
                        setSim({ name: r.name, ...d });
                      } catch (e: any) { flash(e?.message || '试算失败'); }
                    }}>试算</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rules.length === 0 && <div className="empty-state">还没有活动。点上面常用活动，或自己新建。</div>}
      </div>

      {editing && (
        <div className="fixed inset-0 bg-black/40 flex items-start justify-center z-50 overflow-y-auto py-8" onMouseDown={(e) => { if (e.target === e.currentTarget) setEditing(null); }}>
          <form className="card p-4 w-96 max-w-[92vw] my-auto" onMouseDown={(e) => e.stopPropagation()} onSubmit={saveTemplate} onKeyDown={stopEnter}>
            <h3 className="font-bold mb-3">{editing.id ? '编辑券' : '新建券'}</h3>
            <label className="block text-xs text-3 mb-1">名称</label>
            <input className="input w-full mb-2" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} required />
            <label className="block text-xs text-3 mb-1">类型</label>
            <select className="input w-full mb-2" value={editing.type} onChange={(e) => setEditing({ ...editing, type: Number(e.target.value) })}>
              <option value={1}>满减券（满 X 减 Y）</option>
              <option value={2}>折扣券（打 N 折）</option>
              <option value={4}>无门槛现金券</option>
            </select>
            <label className="block text-xs text-3 mb-1">使用门槛（元，空=无门槛）</label>
            <input className="input w-full mb-2" inputMode="decimal" value={editing.thresholdYuan ?? ''} onChange={(e) => setEditing({ ...editing, thresholdYuan: e.target.value })} />
            {editing.type === 2 ? (
              <>
                <label className="block text-xs text-3 mb-1">折扣（95 = 95 折，即 9.5 折）</label>
                <input className="input w-full mb-2" inputMode="numeric" value={editing.value ?? 95} onChange={(e) => setEditing({ ...editing, value: Number(e.target.value) })} required />
              </>
            ) : (
              <>
                <label className="block text-xs text-3 mb-1">面值（元）</label>
                <input className="input w-full mb-2" inputMode="decimal" value={editing.valueYuan ?? ''} onChange={(e) => setEditing({ ...editing, valueYuan: e.target.value })} required />
              </>
            )}
            <div className="grid grid-cols-2 gap-2 mb-2">
              <div>
                <label className="block text-xs text-3 mb-1">总发行量（空=不限）</label>
                <input className="input w-full" inputMode="numeric" value={editing.totalLimit ?? ''} onChange={(e) => setEditing({ ...editing, totalLimit: e.target.value === '' ? null : Number(e.target.value) })} />
              </div>
              <div>
                <label className="block text-xs text-3 mb-1">每人限领（空=不限）</label>
                <input className="input w-full" inputMode="numeric" value={editing.perLimit ?? ''} onChange={(e) => setEditing({ ...editing, perLimit: e.target.value === '' ? null : Number(e.target.value) })} />
              </div>
            </div>
            <label className="block text-xs text-3 mb-1">领取后几天有效</label>
            <input className="input w-full mb-2" inputMode="numeric" value={editing.validDays ?? 30} onChange={(e) => setEditing({ ...editing, validDays: Number(e.target.value), validType: 2 })} />
            <label className="flex items-center gap-2 mb-3 text-sm">
              <input type="checkbox" checked={editing.isActive === 1} onChange={(e) => setEditing({ ...editing, isActive: e.target.checked ? 1 : 0 })} /> 启用
            </label>
            <div className="flex gap-2 justify-end">
              <button type="button" className="btn" onClick={() => setEditing(null)}>取消</button>
              <button type="submit" className="btn btn-primary">保存</button>
            </div>
          </form>
        </div>
      )}

      {form && (
        <div className="fixed inset-0 bg-black/40 flex items-start justify-center z-50 overflow-y-auto py-8" onMouseDown={(e) => { if (e.target === e.currentTarget) setForm(null); }}>
          <form className="card p-4 w-[440px] max-w-[92vw] my-auto" onMouseDown={(e) => e.stopPropagation()} onSubmit={saveRule} onKeyDown={stopEnter}>
            <h3 className="font-bold mb-3">{form.id ? '编辑活动' : '新建活动'}</h3>

            <label className="block text-xs text-3 mb-1">活动叫什么</label>
            <input className="input w-full mb-3" value={form.name} onChange={(e) => patch({ name: e.target.value })} placeholder="例如：满 50 送 5 元券" required />

            <label className="block text-xs text-3 mb-1">什么时候发</label>
            <select className="input w-full mb-2" value={form.event} onChange={(e) => patch({ event: e.target.value, onlyFirst: e.target.value === 'order.first' })}>
              {WHEN.map((x) => <option key={x.v} value={x.v}>{x.label}</option>)}
            </select>
            {form.event === 'order.paid' && (
              <label className="flex items-center gap-2 mb-3 text-sm">
                <input type="checkbox" checked={!!form.onlyFirst} onChange={(e) => patch({ onlyFirst: e.target.checked })} /> 仅限第一次买单
              </label>
            )}

            <p className="text-xs text-3 mb-1">还要满足（可不填）</p>
            <div className="border rounded p-2 mb-3 space-y-2">
              <label className="flex items-center gap-2 text-sm">满
                <input className="input w-20" inputMode="decimal" value={form.minYuan} onChange={(e) => patch({ minYuan: e.target.value })} /> 元才发
              </label>
              <label className="flex items-center gap-2 text-sm">等级至少
                <select className="input flex-1" value={form.minLevelId} onChange={(e) => patch({ minLevelId: e.target.value === '' ? '' : Number(e.target.value) })}>
                  <option value="">不限</option>
                  {levels.map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </label>
              <div className="text-sm">星期
                <div className="flex flex-wrap gap-1 mt-1">
                  {WEEK.map((d) => (
                    <button
                      key={d.v}
                      type="button"
                      className={`btn btn-sm ${form.weekdays.includes(d.v) ? 'btn-primary' : ''}`}
                      onClick={() => patch({ weekdays: form.weekdays.includes(d.v) ? form.weekdays.filter((x: number) => x !== d.v) : [...form.weekdays, d.v] })}
                    >周{d.l}</button>
                  ))}
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">时段
                <input className="input w-14" inputMode="numeric" placeholder="8" value={form.hourFrom} onChange={(e) => patch({ hourFrom: e.target.value })} />
                点 –
                <input className="input w-14" inputMode="numeric" placeholder="11" value={form.hourTo} onChange={(e) => patch({ hourTo: e.target.value })} />
                点
              </label>
              <label className="flex items-center gap-2 text-sm">指定日期
                <input className="input flex-1" type="date" value={form.date} onChange={(e) => patch({ date: e.target.value })} />
              </label>
              <label className="flex items-center gap-2 text-sm">超过
                <input className="input w-16" inputMode="numeric" value={form.idleDays} onChange={(e) => patch({ idleDays: e.target.value })} />
                天没来才发
              </label>
            </div>

            <p className="text-xs text-3 mb-1">给什么（至少填一项）</p>
            <div className="border rounded p-2 mb-3 space-y-2">
              {form.name === '消费返积分' || form.pointsPerYuan !== '' ? (
                <label className="flex items-center gap-2 text-sm">每消费 1 元送
                  <input className="input w-16" inputMode="numeric" value={form.pointsPerYuan} onChange={(e) => patch({ pointsPerYuan: e.target.value, givePoints: '' })} />
                  积分
                </label>
              ) : (
                <label className="flex items-center gap-2 text-sm">发
                  <input className="input w-20" inputMode="numeric" value={form.givePoints} onChange={(e) => patch({ givePoints: e.target.value })} />
                  积分（固定数量）
                </label>
              )}
              <label className="flex items-center gap-2 text-sm">送券
                <select className="input flex-1" value={form.couponId} onChange={(e) => patch({ couponId: e.target.value === '' ? '' : Number(e.target.value) })}>
                  <option value="">不送</option>
                  {templates.filter((t) => t.isActive === 1).map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm">消费返积分改为
                <input className="input w-16" inputMode="decimal" value={form.multiplier} onChange={(e) => patch({ multiplier: e.target.value })} />
                倍（空=不改）
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2 mb-2">
              <div>
                <label className="block text-xs text-3 mb-1">每人限几次</label>
                <input className="input w-full" inputMode="numeric" value={form.perUserLimit} onChange={(e) => patch({ perUserLimit: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs text-3 mb-1">每天限几次</label>
                <input className="input w-full" inputMode="numeric" value={form.dailyLimit} onChange={(e) => patch({ dailyLimit: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs text-3 mb-1">总共发几次</label>
                <input className="input w-full" inputMode="numeric" value={form.totalBudget} onChange={(e) => patch({ totalBudget: e.target.value })} />
              </div>
            </div>
            <label className="flex items-center gap-2 mb-3 text-sm">
              <input type="checkbox" checked={form.stackable === 1} onChange={(e) => patch({ stackable: e.target.checked ? 1 : 0 })} /> 可和其他活动一起发
            </label>
            <div className="flex gap-2 justify-end">
              <button type="button" className="btn" onClick={() => setForm(null)}>取消</button>
              <button type="submit" className="btn btn-primary">保存</button>
            </div>
          </form>
        </div>
      )}

      {sim && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onMouseDown={(e) => { if (e.target === e.currentTarget) setSim(null); }}>
          <div className="card p-4 w-80" onMouseDown={(e) => e.stopPropagation()}>
            <h3 className="font-bold mb-2">试算「{sim.name}」</h3>
            <p className="text-sm">回放最近 {sim.scanned} 笔已付单</p>
            <p className="text-sm">命中 {sim.hit} 笔</p>
            <p className="text-sm mb-2">估算发放积分 {sim.estPoints}</p>
            <p className="text-3 text-xs mb-3">{sim.note}</p>
            <button type="button" className="btn btn-sm" onClick={() => setSim(null)}>关闭</button>
          </div>
        </div>
      )}

      {logsRule && (
        <div className="fixed inset-0 bg-black/40 flex items-start justify-center z-50 overflow-auto py-8" onMouseDown={(e) => { if (e.target === e.currentTarget) setLogsRule(null); }}>
          <div className="card p-4 w-[560px] max-w-[92vw]" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-bold">「{logsRule.name}」执行流水</h3>
              <button type="button" className="btn btn-sm" onClick={() => setLogsRule(null)}>关闭</button>
            </div>
            <div className="max-h-80 overflow-auto">
              {logs.map((l) => (
                <div key={l.id} className="flex justify-between text-sm py-1 border-b border-gray-100">
                  <span className="text-3">用户 {l.userId} · {l.event} · {String(l.createdAt).slice(0, 16).replace('T', ' ')}</span>
                  <span>{l.result === 1 ? <span className="tag">成功</span> : l.result === 2 ? <span className="tag tag-warning">跳过</span> : <span className="tag tag-warning">补跑中</span>}</span>
                </div>
              ))}
              {logs.length === 0 && <p className="text-3 text-sm">还没有执行记录。</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Coupons;
