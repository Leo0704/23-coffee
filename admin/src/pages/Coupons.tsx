import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';
import Select from '../components/Select';
import ScopePicker, { emptyScope } from '../components/ScopePicker';
import { useToast } from '../components/Toast';

// 券类型字典（单一来源：用户详情页复用）
export const TYPE_NAMES: Record<number, string> = { 1: '满减券', 2: '无门槛券', 4: '免单券', 5: '折扣券', 6: '商品兑换券' };

const emptyForm = {
  name: '',
  type: 1,
  thresholdCents: '',
  discountCents: '',
  discountRate: '',
  validDays: 30,
  totalQuota: '',
  perUserLimit: 1,
  expiresAt: '',
  showInMember: 0,
  scope: emptyScope(),
};


const Coupons = () => {
  const [list, setList] = useState<any[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [issuing, setIssuing] = useState<any>(null);
  const [issueIds, setIssueIds] = useState('');
  const [busy, setBusy] = useState(false);
  const [cats, setCats] = useState<any[]>([]);
  const [prods, setProds] = useState<any[]>([]);
  const { flash, node: toast } = useToast();

  const load = () => { adminApi.listCoupons().then((d: any) => setList(d || [])).catch(() => {}); adminApi.listCategories().then((d: any) => setCats(d || [])).catch(() => {}); adminApi.listProducts().then((d: any) => setProds(d || [])).catch(() => {}); };
  useEffect(() => { load(); }, []);

  const startCreate = () => setEditing({ _id: 0, ...emptyForm });
  const startEdit = (c: any) => setEditing({
    _id: c.id,
    name: c.name,
    type: c.type,
    thresholdCents: c.thresholdCents != null ? String(Number(c.thresholdCents) / 100) : '',
    discountCents: c.discountCents != null && c.type !== 4 && c.type !== 6 ? String(Number(c.discountCents) / 100) : '',
    discountRate: c.discountRate != null ? String(Number(c.discountRate)) : '',
    validDays: c.validDays,
    totalQuota: c.totalQuota ?? '',
    perUserLimit: c.perUserLimit ?? 1,
    expiresAt: c.expiresAt ? String(c.expiresAt).slice(0, 10) : '',
    showInMember: c.showInMember ?? 0,
    scope: c.scope || emptyScope(),
  });
  const cancelEdit = () => setEditing(null);

  const update = (field: string, value: any) => setEditing({ ...editing, [field]: value });

  const submit = async () => {
    if (!editing) return;
    if (!editing.name.trim()) { flash('券名称必填'); return; }
    const num = (v: any) => (v === '' || v == null ? undefined : Number(v));
    const toCents = (v: any) => { const n = num(v); return n == null ? undefined : Math.round(n * 100); };
    const payload: any = {
      name: editing.name.trim(),
      type: Number(editing.type),
      // 门槛/面值按“元”录入 → 后端存“分”（乘 100）
      discountCents: toCents(editing.discountCents),
      discountRate: num(editing.discountRate),
      validDays: Number(editing.validDays) || 30,
    };
    if (editing.type === 1) payload.thresholdCents = toCents(editing.thresholdCents) ?? 0;
    if (editing.totalQuota !== '') payload.totalQuota = Number(editing.totalQuota);
    if (editing.perUserLimit !== '') payload.perUserLimit = Number(editing.perUserLimit);
    if (editing.expiresAt) payload.expiresAt = editing.expiresAt;
    payload.showInMember = Number(editing.showInMember) ? 1 : 0;
    if (editing.type === 4) payload.discountCents = 0;
    if (editing.type === 5) {
      payload.discountCents = 0;
      const rate = Number(editing.discountRate);
      if (!rate || rate <= 0 || rate >= 1) { flash('折扣需在 0-1 之间，如 0.88'); return; }
      payload.discountRate = rate;
    } else if (editing.type !== 4 && editing.type !== 6 && (!payload.discountCents || payload.discountCents <= 0)) { flash('面值必须大于 0'); return; }
    if (editing.type === 6) {
      // 商品兑换券：免“勾选范围”内任选一件，不需面值
      payload.discountCents = 0;
      const scope = editing.scope || emptyScope();
      const hasAny = (scope.categoryIds || []).length || (scope.subCategoryIds || []).length || (scope.productIds || []).length || Object.keys(scope.specs || {}).length;
      if (!hasAny) { flash('请勾选至少一个可兑换范围'); return; }
      payload.scope = scope;
    }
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

  const toggleShowMember = async (c: any) => {
    try {
      await adminApi.toggleShowInMember(c.id);
      await load();
      flash(c.showInMember ? '已从会员玩法隐藏' : '已展示在会员玩法');
    } catch (e: any) {
      flash(e?.message || '操作失败');
    }
  };

  const desc = (c: any) => {
    const name = TYPE_NAMES[c.type] || '未知';
    if (c.type === 6) return `${name} · 任选一件`;
    if (c.type === 4) return `${name} · 整单免单`;
    if (c.type === 5) return `${name} · ${(Number(c.discountRate) * 10).toFixed(1)} 折`;
    if (c.type === 2) return `${name} · 无门槛`;
    return `${name} · 满 ${money(c.thresholdCents || 0)} 减 ${money(c.discountCents)}`;
  };

  const toggle = async (c: any) => {
    await adminApi.toggleCoupon(c.id);
    await load();
    flash(c.isActive ? '已停用' : '已启用');
  };

  const remove = async (c: any) => {
    if (!confirm(`确认删除「${c.name}」？删除不可恢复。
（若已被领取或用过，系统会拦截并提示改用“停用”）`)) return;
    try {
      await adminApi.deleteCoupon(c.id);
      await load();
      flash('已删除');
    } catch (e: any) {
      flash(e?.message || '删除失败');
    }
  };

  const startIssue = (c: any) => {
    setIssuing(c);
    setIssueIds('');
  };
  const submitIssue = async () => {
    if (!issuing) return;
    const userIds = issueIds.split(/[,，\s]+/).map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0);
    if (!userIds.length) { flash('请填写用户 ID'); return; }
    setBusy(true);
    try {
      const res: any = await adminApi.issueCoupon(issuing.id, userIds);
      setIssuing(null);
      await load();
      const skip = (res?.skipped || []).length;
      flash(skip ? `已发给 ${res.issued} 人，${skip} 人跳过` : `已发给 ${res.issued} 人`);
    } catch (e: any) {
      flash(e?.message || '发放失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-title">
        <h2>优惠券管理</h2>
      </div>
      <div className="row justify-between items-center mb-2">
        <p className="text-3 mt-0 mb-0">券模板启用后可供发放与核销；停用只影响后续发放，已发到用户手里的券不受影响。</p>
        <button className="btn btn-sm" onClick={startCreate}>+ 新增优惠券</button>
      </div>
      <div className="card table-card">
        <table>
          <thead><tr><th>ID</th><th>名称</th><th>面值</th><th>有效期(天)</th><th>总量</th><th>会员玩法</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id}>
                <td>{c.id}</td>
                <td>{c.name}</td>
                <td>{desc(c)}</td>
                <td>{c.validDays}</td>
                <td>{c.totalQuota ?? '不限'}</td>
                <td>
                  <button
                    type="button"
                    className={'btn btn-sm ' + (c.showInMember ? '' : 'btn-ghost')}
                    onClick={() => toggleShowMember(c)}
                    title="打开后，若该券被发放规则引用且规则启用，将展示在会员中心「会员玩法」卡"
                  >
                    {c.showInMember ? '展示中' : '不展示'}
                  </button>
                </td>
                <td>{c.isActive ? <span className="tag tag-success">启用</span> : <span className="tag tag-gray">停用</span>}</td>
                <td>
                  <div className="row gap-2">
                    <button className="btn btn-sm" onClick={() => startEdit(c)}>编辑</button>
                    {!!c.isActive && <button className="btn btn-sm" onClick={() => startIssue(c)}>发给用户</button>}
                    <button className="btn btn-sm btn-ghost" onClick={() => toggle(c)}>{c.isActive ? '停用' : '启用'}</button>
                    <button className="btn btn-sm btn-ghost is-danger" onClick={() => remove(c)}>删除</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">还没有优惠券模板，点右上角新增第一个。</div>}
      </div>

      <Modal
        open={!!editing}
        title={editing?._id ? '编辑优惠券' : '新增优惠券'}
        onClose={cancelEdit}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={cancelEdit} disabled={busy}>取消</button>
          <button className="btn btn-sm" onClick={submit} disabled={busy}>保存</button>
        </>}
      >
        {editing && (
          <>
            <div className="form-row"><label>名称 *</label><input value={editing.name} onChange={(e) => update('name', e.target.value)} placeholder="如：满100减15券" /></div>
            <div className="form-row"><label>类型</label>
              <Select
                value={editing.type}
                onChange={(v) => update('type', Number(v))}
                options={[
                  { value: '1', label: '满减券' },
                  { value: '2', label: '无门槛券' },
                  { value: '4', label: '免单券（整单免单）' },
                  { value: '5', label: '折扣券（如生日 88 折）' },
                  { value: '6', label: '商品兑换券（免指定分类任选一件）' },
                ]}
                aria-label="券类型"
              />
            </div>
            {editing.type === 1 && (
              <div className="form-row"><label>满（元）</label><input type="number" step="0.01" value={editing.thresholdCents} onChange={(e) => update('thresholdCents', e.target.value)} placeholder="如：100" /></div>
            )}
            {editing.type === 5 ? (
              <div className="form-row"><label>折扣（0-1，如 0.88 = 88 折）</label><input type="number" step="0.01" min="0.01" max="0.99" value={editing.discountRate} onChange={(e) => update('discountRate', e.target.value)} placeholder="如：0.88" /></div>
            ) : editing.type !== 4 && editing.type !== 6 && (
              <div className="form-row"><label>面值（元）</label><input type="number" step="0.01" value={editing.discountCents} onChange={(e) => update('discountCents', e.target.value)} placeholder="如：15" /></div>
            )}
            {editing.type === 4 && (
              <p className="text-3 mt-0 mb-4">免单券不需要填面值，核销时整单免单。</p>
            )}
            {editing.type === 6 && (
              <div className="form-row">
                <label>可兑换范围（任选一件整件免）*</label>
                <ScopePicker cats={cats} products={prods} scope={editing.scope || emptyScope()} onChange={(scope) => update('scope', scope)} />
              </div>
            )}
            <div className="form-row"><label>有效期（天）</label><input type="number" value={editing.validDays} onChange={(e) => update('validDays', e.target.value)} /></div>
            <div className="form-row"><label>发放总量（留空=不限）</label><input type="number" value={editing.totalQuota} onChange={(e) => update('totalQuota', e.target.value)} /></div>
            <div className="form-row"><label>每人限领（默认 1）</label><input type="number" value={editing.perUserLimit} onChange={(e) => update('perUserLimit', e.target.value)} /></div>
            <div className="form-row"><label>绝对到期日（留空=按有效天数）</label><input type="date" value={editing.expiresAt} onChange={(e) => update('expiresAt', e.target.value)} /></div>
            <div className="form-row"><label>展示在会员玩法</label>
              <label className="row gap-1.5 items-center text-sm">
                <input
                  type="checkbox"
                  checked={!!Number(editing.showInMember)}
                  onChange={(e) => update('showInMember', e.target.checked ? 1 : 0)}
                />
                打开后，若该券被「发放规则」引用且规则启用，将展示在会员中心玩法卡
              </label>
            </div>
          </>
        )}
      </Modal>
      <Modal
        open={!!issuing}
        title={issuing ? `发放「${issuing.name}」` : ''}
        onClose={() => setIssuing(null)}
        width={420}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setIssuing(null)} disabled={busy}>取消</button>
          <button className="btn btn-sm" onClick={submitIssue} disabled={busy}>发放</button>
        </>}
      >
        <p className="text-3 mt-0">填写用户 ID，逗号或换行分隔。每人一张，受「每人限领」和发放总量限制。</p>
        <div className="form-row"><label>用户 ID</label><textarea rows={4} value={issueIds} onChange={(e) => setIssueIds(e.target.value)} placeholder="如：3, 5, 12" /></div>
      </Modal>
      {toast}
    </div>
  );
};

export default Coupons;
