import { useEffect, useState } from 'react';
import { Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';
import { useToast } from '../components/Toast';

// 充值管理：会员在线储值档位（充多少进余额）。v3 起充值不再赠券，改为单笔满门槛自动入会。
interface Tier {
  id: number;
  amount: number;
  sortOrder: number;
  isActive: number;
}

const Recharge = () => {
  const [list, setList] = useState<Tier[]>([]);
  const [editing, setEditing] = useState<Partial<Tier> | null>(null);
  const [amount, setAmount] = useState('');
  const [sortOrder, setSortOrder] = useState('0');
  const [busy, setBusy] = useState(false);
  const { flash, node: toast } = useToast();

  const load = () => {
    adminApi.listRechargeTiers().then((d: any) => setList(d || [])).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const openCreate = () => {
    setAmount('');
    setSortOrder(String((list.length ? Math.max(...list.map((t) => Number(t.sortOrder) || 0)) : 0) + 1));
    setEditing({ id: undefined as any });
  };
  const openEdit = (t: Tier) => {
    setAmount(String(t.amount / 100));
    setSortOrder(String(t.sortOrder ?? 0));
    setEditing(t);
  };

  const save = async () => {
    const amt = Math.round(Number(amount) * 100);
    if (!Number.isFinite(amt) || amt <= 0) { flash('请填正确的充值金额'); return; }
    setBusy(true);
    try {
      await adminApi.saveRechargeTier({ id: editing?.id, amount: amt, sortOrder: Number(sortOrder) || 0 });
      flash('已保存');
      setEditing(null);
      load();
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally { setBusy(false); }
  };

  const toggle = async (t: Tier) => {
    try {
      await adminApi.toggleRechargeTier(t.id);
      load();
    } catch { flash('操作失败'); }
  };

  const doDelete = async (t: Tier) => {
    if (!confirm(`删除档位「充 ${t.amount / 100} 元」？已有用户充过会转为停用而非删除。`)) return;
    try {
      const r: any = await adminApi.deleteRechargeTier(t.id);
      flash(r?.disabled ? '该档已有充值记录，已停用' : '已删除');
      load();
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };

  const active = list.filter((t) => t.isActive);

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>充值管理</h2>
          <p className="page-desc">会员在小程序「会员中心」在线充值（钱进余额，须已绑手机号）。单笔充值达到「会员设置」里的门槛即自动成为会员（永久），并送 1 杯免费饮品。</p>
        </div>
        <button className="btn" onClick={openCreate}>+ 新增充值档</button>
      </div>

      {active.length === 0 && (
        <div className="alert-card">
          <div className="row gap-1.5 items-start">
            <Wallet size={15} className="text-brand-error shrink-0 mt-0.5" />
            <span className="min-w-0"><b className="text-brand-error">还没启用任何充值档：</b><span className="ml-1">小程序端不显示充值入口。先加档并启用（建议至少有一个 ≥ 入会门槛的档，如 100 元）。</span></span>
          </div>
        </div>
      )}

      <div className="card table-card">
        <div className="card-head"><h3>充值档位</h3><span className="text-3">{list.length} 档</span></div>
        {list.length === 0 ? (
          <div className="empty-state">还没有充值档，点右上「新增充值档」开始（如：充 100 元 / 充 300 元）。</div>
        ) : (
          <table>
            <thead><tr><th>状态</th><th>充值金额</th><th>到账</th><th>排序</th><th>操作</th></tr></thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id}>
                  <td>{t.isActive ? <span className="tag tag-success">启用</span> : <span className="tag tag-gray">停用</span>}</td>
                  <td><b>{money(t.amount)}</b></td>
                  <td>余额 {money(t.amount)}</td>
                  <td>{t.sortOrder}</td>
                  <td>
                    <div className="row gap-1">
                      <button className="btn btn-sm" onClick={() => openEdit(t)}>编辑</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => toggle(t)}>{t.isActive ? '停用' : '启用'}</button>
                      <button className="btn btn-sm btn-ghost is-danger" onClick={() => doDelete(t)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {toast}

      <Modal
        open={!!editing}
        title={editing?.id ? '编辑充值档' : '新增充值档'}
        onClose={() => setEditing(null)}
        width={400}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)} disabled={busy}>取消</button>
          <button className="btn btn-sm" onClick={save} disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </>}
      >
        {editing && (
          <div>
            <div className="form-row">
              <label>充值金额（元）*</label>
              <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="如：100" />
              <p className="text-3 mt-1">充多少进多少余额。达到入会门槛的档位会在小程序里标「够入会，送 1 杯」。</p>
            </div>
            <div className="form-row">
              <label>排序（小的靠前）</label>
              <input value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} placeholder="如：1" />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default Recharge;
