import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

// 会员体系 v3：抽奖返现（奖品写固定金额 + 月度预算池硬控）
const PRIZE_TYPES = [
  { value: 0, label: '立减（固定金额）' },
  { value: 1, label: '免单（返该单实付）' },
  { value: 2, label: '神秘奖（随机金额）' },
  { value: 3, label: '谢谢参与' },
];

const typeLabel = (t: number) => PRIZE_TYPES.find((p) => p.value === Number(t))?.label || '—';

const emptyPrize = {
  name: '',
  type: 0,
  amountYuan: '',
  minYuan: '',
  maxYuan: '',
  capYuan: '',
  percent: 10,
  stock: '', // 留空 = 不限量；填数字 = 总共只发这么多份
  sortOrder: 0,
};

const yuanToCents = (v: any) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
};
const centsToYuan = (v: any) => (v == null || v === '' ? '' : String(Number(v) / 100));

const Lottery = () => {
  const [cfg, setCfg] = useState<any>({ enabled: 0, marginRateBp: 6000, extractRateBp: 800 });
  const [list, setList] = useState<any[]>([]);
  const [budget, setBudget] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const { flash, node: toast } = useToast();

  const load = async () => {
    try {
      const [c, p, b]: any = await Promise.all([
        adminApi.getLotteryConfig(),
        adminApi.listLotteryPrizes(),
        adminApi.getLotteryBudget(),
      ]);
      setCfg(c || {});
      setList(p || []);
      setBudget(b || null);
    } catch {}
  };
  useEffect(() => { load(); }, []);

  const saveConfig = async () => {
    const margin = Number(cfg.marginRateBp ?? 6000);
    const extract = Number(cfg.extractRateBp ?? 800);
    if (!Number.isFinite(margin) || margin < 0 || margin > 10000) { flash('毛利率填 0～10000（6000 = 60%）'); return; }
    if (!Number.isFinite(extract) || extract < 0 || extract > 10000) { flash('提取比例填 0～10000（800 = 8%）'); return; }
    setBusy(true);
    try {
      await adminApi.updateLotteryConfig({
        enabled: cfg.enabled ? 1 : 0,
        marginRateBp: Math.round(margin),
        extractRateBp: Math.round(extract),
      });
      flash('已保存');
      await load();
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
    type: Number(p.type),
    amountYuan: centsToYuan(p.amountCents),
    minYuan: centsToYuan(p.minCents),
    maxYuan: centsToYuan(p.maxCents),
    capYuan: centsToYuan(p.capCents),
    percent: Number(p.weight) || 10,
    stock: p.stock == null ? '' : String(p.stock),
    sortOrder: p.sortOrder ?? 0,
  });
  const cancelEdit = () => setEditing(null);
  const update = (field: string, value: any) => setEditing({ ...editing, [field]: value });

  const submit = async () => {
    if (!editing) return;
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
    const type = Number(editing.type);
    const payload: any = { name, type, weight: percent, sortOrder: Number(editing.sortOrder) || 0 };
    if (type === 0) {
      const cents = yuanToCents(editing.amountYuan);
      if (!cents) { flash('立减金额要填大于 0 的元数'); return; }
      payload.amountCents = cents;
    } else if (type === 1) {
      payload.capCents = String(editing.capYuan ?? '').trim() === '' ? null : yuanToCents(editing.capYuan);
      if (payload.capCents != null && !payload.capCents) { flash('免单封顶要填大于 0 的元数，或留空不封顶'); return; }
    } else if (type === 2) {
      const min = yuanToCents(editing.minYuan);
      const max = yuanToCents(editing.maxYuan);
      if (!min || !max || max < min) { flash('神秘奖要填 0 < 下限 ≤ 上限（元）'); return; }
      payload.minCents = min;
      payload.maxCents = max;
    }
    const stockStr = String(editing.stock ?? '').trim();
    if (stockStr !== '') {
      const stock = Number(stockStr);
      if (!Number.isInteger(stock) || stock < 0) { flash('总份数请留空（不限量）或填 ≥0 的整数'); return; }
      payload.stock = stock;
    } else if (editing._id) {
      payload.stock = null;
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
    if (!confirm(`确认删除奖品「${p.name}」？已抽到用户余额里的钱不受影响。`)) return;
    try {
      await adminApi.deleteLotteryPrize(p.id);
      await load();
      flash('已删除');
    } catch (e: any) { flash(e?.message || '删除失败'); }
  };

  const totalWeight = list.filter((p) => p.enabled).reduce((s, p) => s + (Number(p.weight) || 0), 0);
  const missPct = Math.max(0, 100 - totalWeight);
  const prizeDesc = (p: any) => {
    if (Number(p.type) === 0) return `立减 ${money(Number(p.amountCents) || 0)}`;
    if (Number(p.type) === 1) return p.capCents ? `免单（封顶 ${money(Number(p.capCents))}）` : '免单（不封顶，仍受月预算约束）';
    if (Number(p.type) === 2) return `神秘 ${money(Number(p.minCents) || 0)} ~ ${money(Number(p.maxCents) || 0)}`;
    return '谢谢参与';
  };

  return (
    <div>
      <div className="page-title"><h2>抽奖设置</h2></div>

      {/* 活动配置 */}
      <div className="card card-flush">
        <div className="card-head"><h3>活动开关与奖池预算</h3></div>
        <div className="p-5">
          <div className="form-row">
            <label>活动总开关</label>
            <Select
              value={cfg.enabled ? 1 : 0}
              onChange={(v) => setCfgField('enabled', Number(v))}
              options={[
                { value: '1', label: '开启（会员实付后得抽奖券）' },
                { value: '0', label: '关闭（用户端提示“活动已结束”）' },
              ]}
              aria-label="活动总开关"
            />
          </div>
          <div className="form-row">
            <label>毛利率（万分比）</label>
            <input className="input w-32" type="number" min="0" max="10000" value={cfg.marginRateBp ?? 6000} onChange={(e) => setCfgField('marginRateBp', e.target.value)} />
            <p className="text-3 mt-1">6000 = 60%。你没有录入耗材成本时，用这个估计值算毛利。</p>
          </div>
          <div className="form-row">
            <label>提取比例（万分比）</label>
            <input className="input w-32" type="number" min="0" max="10000" value={cfg.extractRateBp ?? 800} onChange={(e) => setCfgField('extractRateBp', e.target.value)} />
            <p className="text-3 mt-1">800 = 8%。月度奖池 = 当月会员实收 × 毛利率 × 提取比例；池子见底后只出“谢谢参与”。</p>
          </div>
          <div className="form-actions">
            <button className="btn" onClick={saveConfig} disabled={busy}>保存活动配置</button>
          </div>
        </div>
      </div>

      {/* 预算看板 */}
      {budget && (
        <div className="card card-flush">
          <div className="card-head"><h3>本月奖池（{budget.month}）</h3></div>
          <div className="p-5">
            <div className="row gap-6 wrap">
              <div><div className="text-3 text-xs">预算</div><div className="text-lg">{money(budget.accruedCents || 0)}</div></div>
              <div><div className="text-3 text-xs">已发</div><div className="text-lg">{money(budget.usedCents || 0)}</div></div>
              <div><div className="text-3 text-xs">剩余</div><div className="text-lg">{money(budget.remainingCents || 0)}</div></div>
              <div><div className="text-3 text-xs">抽奖次数</div><div className="text-lg">{budget.draws || 0}</div></div>
              <div><div className="text-3 text-xs">实际中奖金额</div><div className="text-lg">{money(budget.wonCents || 0)}</div></div>
            </div>
            <p className="text-3 mt-3 mb-0">预算随会员每笔实付订单自动累加；剩余为 0 时抽奖一律返回“谢谢参与”，不会透支。</p>
          </div>
        </div>
      )}

      {/* 奖池 */}
      <div className="card table-card">
        <div className="card-head">
          <h3>奖池</h3>
          <button className="btn" onClick={startCreate}>+ 新增奖品</button>
        </div>
        <table>
          <thead><tr><th>名称</th><th>类型 / 金额</th><th>中奖概率</th><th>份数</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{typeLabel(p.type)}<div className="text-3 text-xs">{prizeDesc(p)}</div></td>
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
                options={PRIZE_TYPES.map((t) => ({ value: String(t.value), label: t.label }))}
                aria-label="奖品类型"
              />
            </div>
            <div className="form-row"><label>奖品名称 *</label><input value={editing.name} onChange={(e) => update('name', e.target.value)} placeholder="转盘与中奖提示显示，如：立减 2 元" /></div>
            {Number(editing.type) === 0 && (
              <div className="form-row"><label>立减金额（元）*</label><input type="number" min="0" step="0.01" value={editing.amountYuan} onChange={(e) => update('amountYuan', e.target.value)} placeholder="如：2" /></div>
            )}
            {Number(editing.type) === 1 && (
              <div className="form-row"><label>免单封顶（元，留空不封顶）</label><input type="number" min="0" step="0.01" value={editing.capYuan} onChange={(e) => update('capYuan', e.target.value)} placeholder="如：50" />
                <p className="text-3 mt-1">免单会返还这一单的实付金额；封顶是上限，防止大单一次占完整个月预算。</p>
              </div>
            )}
            {Number(editing.type) === 2 && (
              <>
                <div className="form-row"><label>随机下限（元）*</label><input type="number" min="0" step="0.01" value={editing.minYuan} onChange={(e) => update('minYuan', e.target.value)} placeholder="如：1" /></div>
                <div className="form-row"><label>随机上限（元）*</label><input type="number" min="0" step="0.01" value={editing.maxYuan} onChange={(e) => update('maxYuan', e.target.value)} placeholder="如：20" /></div>
              </>
            )}
            <div className="form-row">
              <label>中奖概率（%）</label>
              <input inputMode="numeric" value={editing.percent} onChange={(e) => update('percent', e.target.value.replace(/[^0-9]/g, ''))} placeholder="1～100" />
              <p className="text-3 mt-1">填 1 到 100。你填 80 就是 80% 中这奖，剩下 20% 算没中。启用的加起来不要超过 100%。</p>
            </div>
            <div className="form-row">
              <label>总份数（可选）</label>
              <input type="number" min="0" value={editing.stock} onChange={(e) => update('stock', e.target.value)} placeholder="留空 = 不限量" />
              <p className="text-3 mt-1">限制这个奖一共能中多少份。发完就不再中出。高金额建议填；留空表示不限量（仍受月预算约束）。</p>
            </div>
            <div className="form-row"><label>排序（小的靠前展示）</label><input type="number" value={editing.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
          </>
        )}
      </Modal>
    </div>
  );
};

export default Lottery;
