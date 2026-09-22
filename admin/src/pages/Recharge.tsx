import { useEffect, useState } from 'react';
import { Plus, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import Modal from '../components/Modal';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

// 充值管理：会员在线储值档位配置（金额 / 赠券 / 张数 / 开关）
// 会员在“会员中心”充值：充 N 元到余额，按档位送赠券（如四寸蛋糕兑换券）。
interface Tier {
  id: number;
  amount: number;
  couponId: number | null;
  giftCount: number;
  sortOrder: number;
  isActive: number;
  giftName: string;
}

const Recharge = () => {
  const [list, setList] = useState<Tier[]>([]);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [editing, setEditing] = useState<Partial<Tier> | null>(null);
  const [amount, setAmount] = useState('');
  const [couponId, setCouponId] = useState<string>('');
  const [giftCount, setGiftCount] = useState('1');
  const [busy, setBusy] = useState(false);
  const { flash, node: toast } = useToast();

  const load = () => {
    adminApi.listRechargeTiers().then((d: any) => setList(d || [])).catch(() => {});
    // 全量保存（含停用）：下拉里要能显示“已被本档引用的停用券”，避免编辑档位时误以为没送券
    adminApi.listCoupons().then((d: any) => setCoupons(d || [])).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const openCreate = () => {
    setAmount(''); setCouponId(''); setGiftCount('1');
    setEditing({ id: undefined as any });
  };
  const openEdit = (t: Tier) => {
    setAmount(String(t.amount / 100));
    setCouponId(t.couponId ? String(t.couponId) : '');
    setGiftCount(String(t.giftCount));
    setEditing(t);
  };

  const save = async () => {
    const amt = Math.round(Number(amount) * 100);
    if (!Number.isFinite(amt) || amt <= 0) { flash('请填正确的充值金额'); return; }
    setBusy(true);
    try {
      await adminApi.saveRechargeTier({
        id: editing?.id,
        amount: amt,
        couponId: couponId ? Number(couponId) : null,
        giftCount: Number(giftCount) || 0,
      });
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
          <p className="page-desc">会员在小程序「会员中心」可在线充值（充到余额，须已绑手机号）。每档可配赠送的券（如四寸蛋糕兑换券），每充一次送一次。充值不送积分、不计满额。</p>
        </div>
        <button className="btn" onClick={openCreate}>+ 新增充值档</button>
      </div>

      {active.length === 0 && (
        <div className="alert-card">
          <div className="row gap-1.5 items-start">
            <Wallet size={15} className="text-brand-error shrink-0 mt-0.5" />
            <span className="min-w-0"><b className="text-brand-error">还没启用任何充值档：</b><span className="ml-1">小程序端不显示充值入口。先加档并启用（记得先在「优惠券管理」建好要赠的券）。</span></span>
          </div>
        </div>
      )}

      <div className="card table-card">
        <div className="card-head"><h3>充值档位</h3><span className="text-3">{list.length} 档</span></div>
        {list.length === 0 ? (
          <div className="empty-state">还没有充值档，点右上「新增充值档」开始（如：充 300 元送 1 张四寸蛋糕券）。</div>
        ) : (
          <table>
            <thead><tr><th>状态</th><th>充值金额</th><th>到账</th><th>赠送</th><th>排序</th><th>操作</th></tr></thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id}>
                  <td>{t.isActive ? <span className="tag tag-success">启用</span> : <span className="tag tag-gray">停用</span>}</td>
                  <td><b>¥{(t.amount / 100).toFixed(0)}</b></td>
                  <td>余额 ¥{(t.amount / 100).toFixed(0)}</td>
                  <td>
                    {t.couponId
                      ? `${t.giftName || '赠券'} × ${t.giftCount}`
                      : <span className="text-3">不送</span>}
                  </td>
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
              <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="如：300" />
            </div>
            <div className="form-row">
              <label>赠送优惠券（选填）</label>
              <Select
                value={couponId}
                onChange={(v) => setCouponId(String(v || ''))}
                placeholder="不送 / 选一张券"
                aria-label="赠送券"
                options={(() => {
                  const refIds = new Set<number>();
                  list.forEach((t) => { if (t.couponId) refIds.add(t.couponId); });
                  return (coupons || [])
                    .filter((c: any) => c.isActive || refIds.has(c.id))
                    .map((c: any) => ({
                      value: String(c.id),
                      label: c.isActive ? c.name : `${c.name}（已停用）`,
                    }));
                })()}
              />
              <p className="text-3 mt-1">选一张要送的券（如「满额3元券」）。注意：商品兑换券（免单件）暂未开放——后台已不允许新建，请用满减券或无门槛券。</p>
            </div>
            <div className="form-row">
              <label>送几张</label>
              <input value={giftCount} onChange={(e) => setGiftCount(e.target.value)} placeholder="如：1" />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default Recharge;
