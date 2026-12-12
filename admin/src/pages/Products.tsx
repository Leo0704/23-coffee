import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { adminApi } from '../api';
import { money } from '../utils/format';
import { persistCatOrder, reorderById, usePointerReorder } from '../utils/reorder';
import CategoryPanel from '../components/CategoryPanel';
import Modal from '../components/Modal';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const specPrices = (p: any) => (Array.isArray(p.specConfig) ? p.specConfig : []).map((s: any) => Number(s?.price)).filter((n: number) => n > 0);
const sellCents = (p: any) => {
  const ps = specPrices(p);
  return ps.length ? Math.min(...ps) : p.basePrice;
};
// 现做记件数口径与后端一致：stockMode=1 现做；缺失时按 stock 是否为空兜底
const isInstantP = (p: any) => (p.stockMode != null ? Number(p.stockMode) === 1 : p.stock == null);

// 商品管理：大分类标签页 → 小分类筛选条 → 通栏商品表格。
// 分类的新增就在标签行当场做；改名/停用/删除/星期设置收进「管理分类」弹窗。
const Products = () => {
  const [list, setList] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [sp, setSp] = useSearchParams();
  const activeCat = sp.get('cat') ? Number(sp.get('cat')) : null; // null = 全部
  const activeSub = sp.get('sub') ? Number(sp.get('sub')) : null; // null = 该大分类全部
  const setTab = (cat: number | null, sub: number | null) => {
    const next = new URLSearchParams();
    if (cat != null) next.set('cat', String(cat));
    if (sub != null) next.set('sub', String(sub));
    setSp(next, { replace: true });
  };
  const [manageOpen, setManageOpen] = useState(false);
  const nav = useNavigate();
  const q = sp.toString();
  const goEdit = (id: number) => nav(q ? `/products/${id}/edit?${q}` : `/products/${id}/edit`);
  const goNew = () => nav(q ? `/products/new?${q}` : '/products/new');

  // 当场新增大分类
  const [addingParent, setAddingParent] = useState(false);
  const [newParentName, setNewParentName] = useState('');
  // 当场新增小分类
  const [addingChild, setAddingChild] = useState(false);
  const [newChildName, setNewChildName] = useState('');
  const [newChildWeekday, setNewChildWeekday] = useState<number | null>(null);
  // 新建小分类当场选能力（与管理分类弹窗同口径）：现做/饮品/仅联系/预约，建完不用再去找齿轮设置
  const CHILD_CAPS = [
    { f: 'madeNow', label: '现做' },
    { f: 'sugarIce', label: '饮品（糖/冰）' },
    { f: 'contactOnly', label: '仅联系定制' },
  ] as const;
  const emptyChildCaps = () => ({ madeNow: false, sugarIce: false, contactOnly: false });
  const [newChildCaps, setNewChildCaps] = useState(emptyChildCaps());
  const { flash, node: toast } = useToast();

  const catsRef = useRef(cats);
  catsRef.current = cats;
  const { bind, swallowClick } = usePointerReorder();
  const saveParentOrder = async () => {
    try {
      await persistCatOrder(catsRef.current);
      flash('顺序已保存');
    } catch (e: any) {
      flash(e?.message || '排序失败');
      loadCats();
    }
  };
  const saveChildOrder = async () => {
    const parent = catsRef.current.find((c: any) => c.id === activeCat);
    try {
      await persistCatOrder(parent?.children || []);
      flash('顺序已保存');
    } catch (e: any) {
      flash(e?.message || '排序失败');
      loadCats();
    }
  };

  const [loadErr, setLoadErr] = useState(false);
  const [kw, setKw] = useState('');

  const loadCats = () => adminApi.listCategories().then((d: any) => setCats(d || [])).catch(() => {});
  const loadProducts = () =>
    adminApi
      .listProducts()
      .then((d: any) => {
        setList(d || []);
        setLoadErr(false);
      })
      .catch((e: any) => {
        // 失败不能渲染成「还没有商品，先去新增」：店主会真的去重复建商品
        setLoadErr(true); // 含后端 500（带错误码）：显示错误态+重试，不能渲染成「还没有商品」
      });
  const load = () => { loadCats(); loadProducts(); };
  useEffect(() => { load(); }, []);

  const curCat = activeCat == null ? null : cats.find((c: any) => c.id === activeCat);

  const filtered = activeCat == null
    ? list
    : list.filter((p: any) => {
        const rel = p.categoryRel;
        if (!rel) return false;
        if (activeSub != null) return rel.id === activeSub;
        return rel.id === activeCat || rel.parentId === activeCat;
      });

  const visible = kw.trim()
    ? filtered.filter((p: any) => String(p.name || '').toLowerCase().includes(kw.trim().toLowerCase()))
    : filtered;

  const catName = (p: any) => {
    const rel = p.categoryRel;
    if (!rel) return '未分类';
    const text = rel.parentId ? `${rel.parentName || ''} / ${rel.name}` : rel.name;
    // 分类停用后，下面的商品在顾客端菜单里没有入口；父分类停用同样没有入口。
    const stopped = Number(rel.isActive) === 0 || Number((rel as any).parentActive) === 0;
    return stopped ? `${text}（停用）` : text;
  };

  const addParent = async () => {
    const name = newParentName.trim();
    if (!name) return;
    try {
      await adminApi.createCategory({ name });
      setNewParentName(''); setAddingParent(false);
      loadCats();
      flash('大分类已创建');
    } catch (e: any) { flash(e?.message || '新增失败'); }
  };

  const addChild = async () => {
    const name = newChildName.trim();
    if (!name || activeCat == null) return;
    try {
      await adminApi.createCategory({
        name, parentId: activeCat, weekday: newChildWeekday ?? undefined,
        madeNow: newChildCaps.madeNow ? 1 : 0,
        sugarIce: newChildCaps.sugarIce ? 1 : 0,
        contactOnly: newChildCaps.contactOnly ? 1 : 0,
      });
      setNewChildName(''); setNewChildWeekday(null); setNewChildCaps(emptyChildCaps()); setAddingChild(false);
      loadCats();
      flash('小分类已创建');
    } catch (e: any) { flash(e?.message || '新增失败'); }
  };

  const removeCat = async (c: any) => {
    if (!confirm(`删除「${c.name}」？下面的小分类会一起删掉。\n注意：分类下还挂着商品时系统会拒绝删除，请先把商品移到别的分类，或把商品删掉。`)) return;
    try {
      await adminApi.deleteCategory(c.id);
      if (activeCat === c.id) setTab(null, null);
      else if (activeSub === c.id) setTab(activeCat, null);
      loadCats();
    } catch (e: any) { flash(e?.message || '删除失败'); }
  };

  const removeProduct = async (p: any) => {
    if (!confirm(
      `删除「${p.name}」？删除后不可恢复，它的库存流水会一并清掉。\n\n` +
      `如果这个商品已经有历史订单，系统会拒绝删除（删了订单记录会断）——那种情况请用「下架」。`
    )) return;
    try {
      await adminApi.deleteProduct(p.id);
      loadProducts();
      flash('商品已删除');
    } catch (e: any) { flash(e?.message || '删除失败'); }
  };

  const tabCls = (on: boolean) => 'btn btn-sm ' + (on ? '' : 'btn-ghost');

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>商品管理</h2>
        </div>
        <div className="row gap-2">
          <button className="btn" onClick={() => setManageOpen(true)}>管理分类</button>
          <button className="btn" onClick={goNew}>+ 新增产品</button>
        </div>
      </div>

      {/* 大分类标签页：按住拖到另一个标签上松手即可换位 */}
      <div className="filter-tabs">
        <button className={tabCls(activeCat == null)} onClick={() => setTab(null, null)}>全部</button>
        {cats.map((c: any) => (
          <button
            key={c.id}
            type="button"
            className={tabCls(activeCat === c.id) + ' cursor-grab touch-none select-none'}
            title="按住拖动换位置"
            {...bind({
              id: c.id,
              group: 'parent',
              onOver: (overId) => setCats((prev) => reorderById(prev, c.id, overId) || prev),
              onCommit: saveParentOrder,
            })}
            onClick={() => {
              if (swallowClick()) return;
              setTab(c.id, null);
              setAddingChild(false);
            }}
          >
            {c.name}
            {!c.isActive && <span className="text-xs opacity-60 ml-1">·停</span>}
            <span data-no-drag className="ml-1 opacity-50" title="删除" onClick={(e) => { e.stopPropagation(); removeCat(c); }}>×</span>
          </button>
        ))}
        {addingParent ? (
          <span className="row gap-1">
            <input className="input w-36" autoFocus placeholder="大分类名称" value={newParentName} onChange={(e) => setNewParentName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addParent()} />
            <button className="btn btn-sm" onClick={addParent}>存</button>
            <button className="btn btn-sm btn-ghost" onClick={() => setAddingParent(false)}>×</button>
          </span>
        ) : (
          <button className="btn btn-sm btn-ghost" onClick={() => { setAddingParent(true); setNewParentName(''); }}>+ 大分类</button>
        )}
      </div>

      {/* 小分类筛选条（选中大分类才显示） */}
      {curCat && (
        <div className="filter-tabs is-sub">
          <button className={'btn btn-sm btn-ghost ' + (activeSub == null ? '!bg-brand-main-light !text-brand-main' : '')} onClick={() => setTab(activeCat, null)}>全部</button>
          {(curCat.children || []).filter((c: any) => c.isActive).map((c: any) => (
            <button
              key={c.id}
              type="button"
              className={'btn btn-sm btn-ghost cursor-grab touch-none select-none ' + (activeSub === c.id ? '!bg-brand-main-light !text-brand-main' : '')}
              title="按住拖动换位置"
              {...bind({
                id: c.id,
                group: 'child-' + activeCat,
                onOver: (overId) => setCats((prev) => prev.map((p: any) => {
                  if (p.id !== activeCat) return p;
                  const next = reorderById(p.children || [], c.id, overId);
                  return next ? { ...p, children: next } : p;
                })),
                onCommit: saveChildOrder,
              })}
              onClick={() => {
                if (swallowClick()) return;
                setTab(activeCat, c.id);
              }}
            >
              {c.name}{c.weekday != null && <span className="text-xs ml-1 opacity-70">·{WEEKDAYS[c.weekday]}</span>}
              <span data-no-drag className="ml-1 opacity-50" title="删除" onClick={(e) => { e.stopPropagation(); removeCat(c); }}>×</span>
            </button>
          ))}
          {addingChild ? (
            <span className="row gap-1">
              <input className="input w-28" autoFocus placeholder="小分类名称" value={newChildName} onChange={(e) => setNewChildName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addChild()} />
              {CHILD_CAPS.map((cap) => (
                <button
                  key={cap.f}
                  type="button"
                  className={'cap-chip' + (newChildCaps[cap.f] ? ' is-on' : '')}
                  onClick={() => setNewChildCaps((c) => ({ ...c, [cap.f]: !c[cap.f] }))}
                >
                  {cap.label}
                </button>
              ))}
              {/* 星期为选填：放能力之后，只在整组只在某天卖时才改（不选即每天都卖） */}
              <Select
                size="sm"
                className="w-24"
                value={newChildWeekday ?? ''}
                onChange={(v) => setNewChildWeekday(v === '' ? null : Number(v))}
                options={[{ value: '', label: '每天都卖' }, ...WEEKDAYS.map((w, i) => ({ value: String(i), label: `只${w}` }))]}
                aria-label="星期供应（选填）"
              />
              <button className="btn btn-sm" onClick={addChild}>存</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setAddingChild(false)}>×</button>
            </span>
          ) : (
            <button className="btn btn-sm btn-ghost" onClick={() => { setAddingChild(true); setNewChildName(''); setNewChildWeekday(null); setNewChildCaps(emptyChildCaps()); }}>+ 小分类</button>
          )}
        </div>
      )}

      {/* 通栏商品表格 */}
      <div className="card table-card">
        <div className="card-head">
          <h3>商品列表</h3>
          <input
            className="input"
            style={{ width: 220 }}
            placeholder="搜商品名…"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
        </div>
        <table>
          <thead><tr><th>ID</th><th>名称</th><th>分类</th><th>价格</th><th>定额</th><th>今日余量</th><th>状态</th><th>排序</th><th>操作</th></tr></thead>
          <tbody>
            {visible.map((p) => (
              <tr key={p.id}>
                <td>{p.id}</td>
                <td>
                  {p.name}
                  <div className="row gap-1 mt-1 flex-wrap">
                    <span className={'tag ' + ((p.stockMode != null ? Number(p.stockMode) === 1 : p.stock == null) ? 'tag-warning' : 'tag-gray')} title="商品级销售方式（编辑页可改）；现做不记件数，记库存的今日余量在本表改">
                      {isInstantP(p) ? '现做' : '记库存'}
                    </span>
                    {Number(p.sugarIce) === 1 && <span className="tag">饮品</span>}
                    {Number(p.isRecommend) === 1 && <span className="tag" title="出现在小程序今日推荐（编辑页可改）">今日推荐</span>}
                  </div>
                </td>
                <td>{catName(p)}</td>
                <td>{money(sellCents(p))}{new Set(specPrices(p)).size > 1 ? ' 起' : ''}</td>
                <td>{isInstantP(p) ? '—' : (p.dailyQuota ?? 0)}</td>
                <td>{isInstantP(p) ? '不限' : p.stock === 0 ? <span className="text-brand-error">售罄</span> : (p.stock ?? 0)}</td>
                <td>
                  {!p.isActive
                    ? <span className="tag tag-gray">下架</span>
                    : (Number(p.categoryRel?.isActive) === 0 || Number((p.categoryRel as any)?.parentActive) === 0)
                      ? <span className="tag tag-warning" title="所属分类已停用，顾客端菜单里没有入口">分类停用</span>
                      : <span className="tag tag-success">在售</span>}
                </td>
                <td>{p.sortOrder}</td>
                <td>
                  <div className="row gap-2">
                    <button className="btn btn-sm" onClick={() => goEdit(p.id)}>编辑</button>
                    {!isInstantP(p) && (
                      <>
                        <button className="btn btn-sm btn-ghost" title="改今天还能卖多少件（定额在编辑页改）" onClick={async () => {
                          const v = prompt(`「${p.name}」今日余量改成多少？`, String(p.stock ?? 0));
                          if (v == null) return;
                          const n = Number(v);
                          if (!Number.isInteger(n) || n < 0) { flash('需为非负整数'); return; }
                          try { await adminApi.setStock(p.id, n, '手动调整'); flash('已保存'); loadProducts(); }
                          catch (e: any) { flash(e?.message || '操作失败'); }
                        }}>改库存</button>
                        <button className={`btn btn-sm ${p.stock === 0 ? 'btn-ghost' : 'btn-danger'}`} onClick={async () => {
                          if (p.stock !== 0 && !confirm(`确认把「${p.name}」设为今日售罄（库存 0）？`)) return;
                          const target = p.stock === 0 ? Math.max(1, Number(p.dailyQuota) || 0) : 0;
                          try { await adminApi.setStock(p.id, target, p.stock === 0 ? '重新上架' : '售罄'); loadProducts(); }
                          catch (e: any) { flash(e?.message || '操作失败'); }
                        }}>{p.stock === 0 ? '重新上架' : '今日售罄'}</button>
                      </>
                    )}
                    <button className="btn btn-sm btn-ghost" onClick={async () => { await adminApi.toggleProduct(p.id); loadProducts(); }}>{p.isActive ? '下架' : '上架'}</button>
                    <button className="btn btn-sm btn-ghost is-danger" title="只有从未被下过单的商品才能删除" onClick={() => removeProduct(p)}>删除</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {loadErr ? (
          <div className="empty-state">
            加载失败：网络或服务异常，<button className="btn btn-sm btn-ghost" onClick={() => load()}>重试</button>
          </div>
        ) : (
          visible.length === 0 && (
            <div className="empty-state">
              {kw.trim()
                ? '没有匹配的商品，换个关键词试试。'
                : activeCat == null
                  ? '还没有商品。先点上面的「+ 大分类」「+ 小分类」建好分类，再点右上角「+ 新增产品」。'
                  : activeSub == null
                    ? '这个大分类下还没有商品。'
                    : '这个小分类下还没有商品。'}
            </div>
          )
        )}
      </div>
      {toast}

      <Modal
        open={manageOpen}
        title="管理分类"
        onClose={() => { setManageOpen(false); load(); }}
        width={720}
        height="80vh"
        bodyClass="!p-0 !overflow-hidden"
      >
        <CategoryPanel embedded />
      </Modal>
    </div>
  );
};

export default Products;
