import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { adminApi } from '../api';
import Modal from '../components/Modal';
import { useToast } from '../components/Toast';
import { COFFEE_BEAN_MATERIAL_MSG, isCoffeeBeanMaterialName } from '../utils/coffeeBeanMaterial';

// 耗材管理：原材料档案 + 补货 + 低量告急。详见根目录「耗材库存管理方案.md」
interface Material {
  id: number;
  name: string;
  unit: string;
  stock: number;
  alertThreshold: number;
  alerting: boolean;
  alerted: boolean;
  isActive: number;
}
interface MaterialLog {
  id: number;
  materialName: string;
  unit: string;
  changeAmount: number;
  afterAmount: number;
  reason: string;
  orderId?: number;
  note?: string;
  createdAt: string;
}

const REASON_TEXT: Record<string, string> = {
  'order-deduct': '订单扣料',
  manual: '手动调整',
  restock: '补货',
};

const Materials = () => {
  const [list, setList] = useState<Material[]>([]);
  const [logs, setLogs] = useState<MaterialLog[]>([]);
  const [editing, setEditing] = useState<Partial<Material> | null>(null);
  const [restocking, setRestocking] = useState<Material | null>(null);
  const [restockMode, setRestockMode] = useState<'amount' | 'target'>('amount');
  const [restockValue, setRestockValue] = useState('');
  const [restockNote, setRestockNote] = useState('');
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('');
  const [threshold, setThreshold] = useState('');
  const [initialStock, setInitialStock] = useState('0');
  const [busy, setBusy] = useState(false);
  const [kw, setKw] = useState('');
  const { flash, node: toast } = useToast();

  const load = () => {
    // 咖啡豆不进耗材管理：存量豆耗材即便后端列表漏滤，前端也不展示（后端建档/配方/扣料另有拦截）
    adminApi.listMaterials().then((d: any) => setList((d || []).filter((m: any) => !isCoffeeBeanMaterialName(m?.name)))).catch(() => {});
    adminApi.listMaterialLogs({ pageSize: 15 }).then((d: any) => setLogs(d?.list || [])).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const openCreate = () => {
    setName(''); setUnit(''); setThreshold('0'); setInitialStock('0');
    setEditing({ id: undefined as any });
  };
  const openEdit = (m: Material) => {
    setName(m.name); setUnit(m.unit); setThreshold(String(m.alertThreshold));
    setEditing(m);
  };

  const saveEdit = async () => {
    if (!editing) return;
    if (!name.trim()) { flash('请填耗材名称'); return; }
    if (isCoffeeBeanMaterialName(name)) { flash(COFFEE_BEAN_MATERIAL_MSG); return; }
    if (!unit.trim()) { flash('请填单位（如 L / g / 个）'); return; }
    const t = Number(threshold);
    if (!Number.isFinite(t) || t < 0) { flash('警戒线必须是 ≥0 的数字'); return; }
    const stock = Number(initialStock);
    if (!editing.id && (!Number.isFinite(stock) || stock < 0)) { flash('初始库存必须是 ≥0 的数字'); return; }
    setBusy(true);
    try {
      if (editing.id) {
        await adminApi.updateMaterial(editing.id, { name: name.trim(), unit: unit.trim(), alertThreshold: t });
        flash('已保存');
      } else {
        await adminApi.createMaterial({ name: name.trim(), unit: unit.trim(), alertThreshold: t, stock });
        flash('已创建');
      }
      setEditing(null);
      load();
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const saveRestock = async () => {
    if (!restocking) return;
    const v = Number(restockValue);
    if (!Number.isFinite(v)) { flash('请填数字'); return; }
    if (restockMode === 'amount' && v === 0) { flash('调整量不能为 0'); return; }
    if (restockMode === 'target' && v < 0) { flash('目标值不能为负'); return; }
    setBusy(true);
    try {
      await adminApi.restockMaterial(restocking.id, restockMode === 'amount' ? { amount: v, note: restockNote.trim() || undefined } : { target: v, note: restockNote.trim() || undefined });
      flash('已入账');
      setRestocking(null);
      setRestockValue(''); setRestockNote('');
      load();
    } catch (e: any) {
      flash(e?.message || '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const doRemove = async (m: Material) => {
    if (!confirm(`确定删除「${m.name}」？删除后不再出现在列表，历史流水保留；后台没有恢复入口。\n如果还有商品配方在用这个耗材，请先改配方，否则配方行会失去对应耗材。`)) return;
    try {
      await adminApi.deleteMaterial(m.id);
      flash('已删除');
      load();
    } catch (e: any) {
      flash(e?.message || '操作失败');
    }
  };

  const alerting = list.filter((m) => m.alerting);
  const visible = kw.trim()
    ? list.filter((m) => String(m.name || '').toLowerCase().includes(kw.trim().toLowerCase()))
    : list;

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>耗材管理</h2>
        </div>
        <button className="btn" onClick={openCreate}>+ 新建耗材</button>
      </div>

      {alerting.length > 0 && (
        <div className="alert-card">
          <div className="row gap-1.5 items-start">
            <AlertTriangle size={15} className="text-brand-error shrink-0 mt-0.5" />
            <span className="min-w-0">
              <b className="text-brand-error">{alerting.length} 项耗材告急：</b>
              <span className="ml-1">{alerting.map((m) => `${m.name}（剩 ${m.stock}${m.unit}）`).join('、')}</span>
            </span>
          </div>
        </div>
      )}

      <div className="card table-card">
        <div className="card-head">
          <h3>耗材列表</h3>
          <div className="row gap-2">
            <input
              className="input"
              style={{ width: 220 }}
              placeholder="搜耗材名…"
              value={kw}
              onChange={(e) => setKw(e.target.value)}
            />
            <span className="text-3">{visible.length} 项</span>
          </div>
        </div>
        {visible.length === 0 ? (
          <div className="empty-state">{kw.trim() ? '没有匹配的耗材，换个关键词试试。' : '还没有耗材，点右上角「新建耗材」开始（如：牛奶 / 单位 L）。'}</div>
        ) : (
          <table>
            <thead>
              <tr><th>状态</th><th>名称</th><th>现存量</th><th>警戒线</th><th>操作</th></tr>
            </thead>
            <tbody>
              {visible.map((m) => (
                <tr key={m.id}>
                  <td>
                    {Number(m.stock) <= 0
                      ? <span className="tag tag-error">缺货</span>
                      : m.alerting
                        ? (m.alerted ? <span className="tag tag-error">告急</span> : <span className="tag tag-warning">预警</span>)
                        : <span className="tag tag-success">正常</span>}
                  </td>
                  <td><b>{m.name}</b></td>
                  <td className={(Number(m.stock) <= 0 || m.alerting) ? 'text-brand-error font-semibold' : ''}>{m.stock} {m.unit}</td>
                  <td>{m.alertThreshold} {m.unit}</td>
                  <td>
                    <div className="row gap-1">
                      <button className="btn btn-sm" onClick={() => { setRestocking(m); setRestockMode('amount'); setRestockValue(''); setRestockNote(''); }}>补货/调整</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => openEdit(m)}>编辑</button>
                      <button className="btn btn-sm btn-ghost is-danger" onClick={() => doRemove(m)}>删除</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card table-card">
        <div className="card-head"><h3>变动流水</h3><span className="text-3">最近 15 条</span></div>
        {logs.length === 0 ? (
          <div className="empty-state">暂无流水。</div>
        ) : (
          <table>
            <thead>
              <tr><th>时间</th><th>耗材</th><th>变动</th><th>结余</th><th>原因</th><th>备注</th></tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="text-3">{new Date(l.createdAt).toLocaleString('zh-CN', { hour12: false })}</td>
                  <td>{l.materialName}</td>
                  <td className={l.changeAmount < 0 ? 'text-brand-error' : 'text-brand-success'}>{l.changeAmount > 0 ? '+' : ''}{l.changeAmount} {l.unit}</td>
                  <td>{l.afterAmount} {l.unit}</td>
                  <td>{REASON_TEXT[l.reason] || l.reason}{l.orderId ? ` #${l.orderId}` : ''}</td>
                  <td className="text-3">{l.note || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {toast}

      {/* 新建/编辑耗材 */}
      <Modal
        open={!!editing}
        title={editing?.id ? '编辑耗材' : '新建耗材'}
        onClose={() => setEditing(null)}
        width={380}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)} disabled={busy}>取消</button>
          <button className="btn btn-sm" onClick={saveEdit} disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </>}
      >
        {editing && (
          <div>
            <div className="form-row"><label>名称</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：牛奶" /><p className="text-3 mt-1">咖啡豆不建耗材——豆子只在「店铺设置」选品种/加价，不记库存。</p></div>
            <div className="form-row"><label>单位</label><input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="如：L / g / 个" /></div>
            <div className="form-row"><label>警戒线（跌破告急）</label><input value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="如：2" /></div>
            {!editing?.id && (
              <div className="form-row"><label>初始库存（选填）</label><input value={initialStock} onChange={(e) => setInitialStock(e.target.value)} placeholder="如：10（不填按 0）" /></div>
            )}
          </div>
        )}
      </Modal>

      {/* 补货/调整 */}
      <Modal
        open={!!restocking}
        title={`补货/调整 — ${restocking?.name || ''}`}
        onClose={() => setRestocking(null)}
        width={380}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setRestocking(null)} disabled={busy}>取消</button>
          <button className="btn btn-sm" onClick={saveRestock} disabled={busy}>{busy ? '提交中…' : '确认入账'}</button>
        </>}
      >
        {restocking && (
          <div>
            <div className="form-row">
              <label>方式</label>
              <div className="row gap-2">
                <button type="button" className={'btn btn-sm ' + (restockMode === 'amount' ? '' : 'btn-ghost')} onClick={() => setRestockMode('amount')}>按增量（+10 = 入 10{restocking.unit}）</button>
                <button type="button" className={'btn btn-sm ' + (restockMode === 'target' ? '' : 'btn-ghost')} onClick={() => setRestockMode('target')}>设为目标值</button>
              </div>
            </div>
            <div className="form-row">
              <label>{restockMode === 'amount' ? `变动量（${restocking.unit}）` : `目标值（${restocking.unit}）`}</label>
              <input value={restockValue} onChange={(e) => setRestockValue(e.target.value)} placeholder={restockMode === 'amount' ? '如：10，盘亏填负数' : `如：${restocking.stock}`} />
            </div>
            <div className="form-row"><label>备注（选填）</label><input value={restockNote} onChange={(e) => setRestockNote(e.target.value)} placeholder="如：周三进货" /></div>
            <p className="text-3 mt-0">现存量 {restocking.stock} {restocking.unit}，警戒线 {restocking.alertThreshold} {restocking.unit}</p>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default Materials;
