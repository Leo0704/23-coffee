import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Minus, Plus, ShoppingCart, Trash2 } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';

// 收银台：替到店顾客下单（顾客已扫码/现金支付，这里只建单留记录）。
// 商品按“大分类 → 小分类”分组展示，和小程序菜单一致；甜品按星期，今天不卖的不显示。
interface Line {
  productId: number;
  name: string;
  specName?: string;
  unitPrice: number; // 分
  qty: number;
  isPreorder: boolean; // 预约类（蛋糕）：可选未来取货日期；现做锁今天
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// 今天起未来 7 天，用于“取货日期”选择（蛋糕可约明后天，咖啡只今天）
const dateOptions = () => {
  const opts: { date: string; label: string }[] = [];
  const today = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const m = d.getMonth() + 1, day = d.getDate();
    opts.push({ date, label: i === 0 ? `今天 ${m}/${day}` : i === 1 ? `明天 ${m}/${day}` : `${m}/${day} ${WEEKDAYS[d.getDay()]}` });
  }
  return opts;
};
const specChoices = (p: any) => (Array.isArray(p.specConfig) ? p.specConfig : []);
const hasSpec = (p: any) => p.specType === 2 && specChoices(p).length > 0;
// 商品是否预约类（蛋糕）：分类 preorder=1，需提前订、可选未来日期
const isPreorderProd = (p: any) => (p?.categoryRel?.preorder === 1) || (p?.preorder === 1);
const prodWeekday = (p: any) => p.categoryRel?.weekday ?? null;

const Cashier = () => {
  const [prods, setProds] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]); // 大分类（含 children 小分类）
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState('');
  const [pickupDate, setPickupDate] = useState(todayStr()); // 默认今天
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  const [activeCat, setActiveCat] = useState<number | null>(null); // null = 全部
  const [pick, setPick] = useState<any>(null);
  const [pickSpec, setPickSpec] = useState<string>('');
  const nav = useNavigate();

  const flash = (msg: string) => { setHint(msg); setTimeout(() => setHint(''), 3000); };

  const load = () => {
    adminApi.listCategories().then((d: any) => setCats(d || [])).catch(() => {});
    adminApi.listProducts()
      .then((d: any) => setProds((d || []).filter((p: any) => p.isActive && p.contactOnly !== 1))) // 收银台不显示“仅联系定制”商品
      .catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const addLine = (p: any, specName?: string) => {
    const unitPrice = specName
      ? (specChoices(p).find((s: any) => s.name === specName)?.price ?? p.basePrice)
      : p.basePrice;
    setLines((prev) => {
      const idx = prev.findIndex((l) => l.productId === p.id && (l.specName || '') === (specName || ''));
      if (idx >= 0) {
        const next = prev.slice();
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [...prev, { productId: p.id, name: p.name, specName, unitPrice, qty: 1, isPreorder: isPreorderProd(p) }];
    });
  };

  const tapProduct = (p: any) => {
    if (hasSpec(p)) {
      setPick(p);
      setPickSpec(specChoices(p)[0]?.name || '');
    } else {
      addLine(p);
    }
  };

  const changeQty = (i: number, delta: number) => {
    setLines((prev) => prev.map((l, idx) => idx === i ? { ...l, qty: Math.max(1, l.qty + delta) } : l));
  };
  const removeLine = (i: number) => setLines((prev) => prev.filter((_, idx) => idx !== i));

  // 本单不再含预约商品时，取货日期回到今天（避免残留明天导致现做单被拒）
  const hasPreorder = lines.some((l) => l.isPreorder);
  useEffect(() => {
    if (!hasPreorder && pickupDate !== todayStr()) setPickupDate(todayStr());
  }, [hasPreorder]);

  const total = useMemo(() => lines.reduce((s, l) => s + l.unitPrice * l.qty, 0), [lines]);

  // —— 按分类组织商品 ——
  const todayIdx = new Date().getDay();
  // 可售商品：今天卖（甜品按 weekday 过滤）
  const sellable = prods.filter((p) => prodWeekday(p) == null || prodWeekday(p) === todayIdx);
  const todayCats = useMemo(() => {
    return cats
      .filter((c: any) => c.isActive)
      .map((c: any) => ({
        ...c,
        // 该大分类下今天能卖的小分类
        subs: (c.children || []).filter((s: any) => s.isActive && (s.weekday == null || s.weekday === todayIdx)),
      }))
      .filter((c: any) => c.subs.length > 0); // 今天没有可售小分类的大分类不显示
  }, [cats, sellable]);
  const catIdOf = (p: any) => p.categoryRel?.parentId ?? p.categoryRel?.id; // 所属大分类
  const visibleProds = activeCat == null ? sellable : sellable.filter((p) => catIdOf(p) === activeCat);
  // 按大分类分组（组内按小分类+商品 sort 排）
  const groups = todayCats
    .filter((c: any) => activeCat == null || c.id === activeCat)
    .map((c: any) => ({
      cat: c,
      items: c.subs.map((s: any) => ({
        sub: s,
        prods: visibleProds
          .filter((p) => (p.categoryRel?.id) === s.id)
          .sort((a: any, b: any) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
      })).filter((g: any) => g.prods.length > 0),
    }))
    .filter((g: any) => g.items.length > 0);

  const submit = async () => {
    if (!lines.length) { flash('请先选商品'); return; }
    if (!confirm(`确认收款 ¥${(total / 100).toFixed(2)}？顾客已扫码/现金支付后点确定。`)) return;
    setBusy(true);
    try {
      const res: any = await adminApi.createCashOrder({
        items: lines.map((l) => ({ productId: l.productId, specName: l.specName, qty: l.qty })),
        pickupDate,
        deliveryType: 1,
        notes: notes.trim() || undefined,
      });
      flash(`下单成功，订单号 ${res.orderNo}`);
      setLines([]);
      setNotes('');
      setTimeout(() => nav(`/orders/${res.orderId}`), 800);
    } catch (e: any) {
      flash(e?.message || '下单失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-title"><h2>收银台（替顾客下单）</h2></div>
      <p className="text-3 mt-0 -mb-2">顾客到店但不用小程序下单时，在这里选商品收银。钱已由顾客扫码/现金支付，系统只建单留记录。</p>

      {/* 分类标签：全部 + 各大分类 */}
      <div className="row gap-2 flex-wrap my-3">
        <button type="button" className={'btn btn-sm ' + (activeCat == null ? '' : 'btn-ghost')} onClick={() => setActiveCat(null)}>全部</button>
        {todayCats.map((c: any) => (
          <button key={c.id} type="button" className={'btn btn-sm ' + (activeCat === c.id ? '' : 'btn-ghost')} onClick={() => setActiveCat(c.id)}>
            {c.name}
          </button>
        ))}
      </div>

      <div className="cashier-grid">
        {/* 左：商品（按大分类分组 → 小分类小组） */}
        <div className="card table-card cashier-products">
          <div className="card-head"><h3>商品</h3><span className="text-3">点商品加入本单 · {activeCat == null ? '全部' : todayCats.find((c: any) => c.id === activeCat)?.name}</span></div>
          {groups.length === 0 ? (
            <div className="empty-state">今天没有可售商品，先去“商品管理”上架。</div>
          ) : (
            <div className="cashier-groups">
              {groups.map((g) => (
                <div key={g.cat.id} className="cashier-group">
                  {activeCat == null && <div className="cashier-group-title">{g.cat.name}</div>}
                  {g.items.map((gi) => (
                    <div key={gi.sub.id} className="cashier-sub">
                      {gi.sub.name && gi.sub.name !== g.cat.name && (
                        <div className="cashier-sub-title">
                          {gi.sub.name}
                          {gi.sub.weekday != null && <span className="text-xs opacity-60 ml-1">· {WEEKDAYS[gi.sub.weekday]}特供</span>}
                        </div>
                      )}
                      <div className="cashier-prod-list">
                        {gi.prods.map((p) => (
                          <button key={p.id} type="button" className="cashier-prod" onClick={() => tapProduct(p)}>
                            <div className="cashier-prod-name">{p.name}</div>
                            <div className="cashier-prod-price">
                              {money(p.basePrice)}{hasSpec(p) ? ' 起' : ''}
                              {hasSpec(p) && <span className="cashier-prod-spec">选规格</span>}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 右：本单清单（不变） */}
        <div className="card table-card cashier-cart">
          <div className="card-head"><h3><ShoppingCart size={15} /> 本单</h3><span className="text-3">{lines.length} 项</span></div>
          {lines.length === 0 ? (
            <div className="empty-state">左边点商品，加入本单</div>
          ) : (
            <div className="cashier-lines">
              {lines.map((l, i) => (
                <div key={i} className="cashier-line">
                  <div className="cashier-line-main">
                    <div className="cashier-line-name">{l.name}{l.specName ? ` · ${l.specName}` : ''}</div>
                    <div className="cashier-line-price">{money(l.unitPrice)} × {l.qty} = {money(l.unitPrice * l.qty)}</div>
                  </div>
                  <div className="row gap-1">
                    <button className="btn btn-sm btn-ghost" onClick={() => changeQty(i, -1)}><Minus size={13} /></button>
                    <span className="cashier-line-qty">{l.qty}</span>
                    <button className="btn btn-sm btn-ghost" onClick={() => changeQty(i, 1)}><Plus size={13} /></button>
                    <button className="btn btn-sm btn-ghost is-danger" onClick={() => removeLine(i)}><Trash2 size={13} /></button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="cashier-foot">
            {lines.some((l) => l.isPreorder) ? (
              <div className="form-row mb-2">
                <label>取货日期</label>
                <div className="row gap-1.5 flex-wrap">
                  {dateOptions().map((o) => (
                    <button
                      key={o.date}
                      type="button"
                      className={'btn btn-sm ' + (pickupDate === o.date ? '' : 'btn-ghost')}
                      onClick={() => setPickupDate(o.date)}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-brand-text-3 mt-1.5">蛋糕需预订，请选好取货日期；单里的咖啡只能今天取，若日期选了未来请把咖啡分单。</p>
              </div>
            ) : (
              <div className="text-xs text-brand-text-3 mb-2">本单均为现做，今天取。</div>
            )}
            <div className="form-row mb-2">
              <label>备注（选填，如桌号/口味要求）</label>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="例：3号桌 / 少冰" />
            </div>
            <div className="row justify-between items-center">
              <div className="cashier-total">合计 <b>{money(total)}</b></div>
              <button className="btn" onClick={submit} disabled={busy || !lines.length}>
                {busy ? '提交中…' : `确认收款 ¥${(total / 100).toFixed(2)}`}
              </button>
            </div>
          </div>
        </div>
      </div>

      {hint && <div className="todo-hint">{hint}</div>}

      <Modal open={!!pick} title={pick?.name} onClose={() => setPick(null)} width={380}>
        {pick && (
          <div>
            <div className="form-row">
              <label>规格</label>
              <div className="row gap-2 flex-wrap">
                {specChoices(pick).map((s: any) => (
                  <button
                    key={s.name}
                    type="button"
                    className={'btn btn-sm ' + (pickSpec === s.name ? '' : 'btn-ghost')}
                    onClick={() => setPickSpec(s.name)}
                  >
                    {s.name} · {money(s.price)}
                  </button>
                ))}
              </div>
            </div>
            <div className="row justify-end gap-2 mt-3">
              <button className="btn btn-ghost" onClick={() => setPick(null)}>取消</button>
              <button className="btn" onClick={() => { addLine(pick, pickSpec); setPick(null); }}>加入本单</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default Cashier;
