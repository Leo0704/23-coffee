import { useEffect, useState } from 'react';
import { Gift } from 'lucide-react';
import { adminApi } from '../api';
import Modal from '../components/Modal';
import Select from '../components/Select';
import Pager from '../components/Pager';
import { useToast } from '../components/Toast';

// 积分商城：店主配"哪个商品/规格 用多少积分可兑换"；顾客在会员中心进积分商城兑换。
interface Item {
  id: number;
  productId: number;
  specName: string | null;
  pointsCost: number;
  sortOrder: number;
  isActive: number;
  productName: string;
}

interface RedeemOrder {
  id: number; orderNo: string; status: number; pickupCode: string; pointsUsed: number;
  nickname: string; name: string; specName: string | null; createdAt: string;
}

const fmtDate = (v: any) => (v ? String(v).slice(0, 16).replace('T', ' ') : '—');

const Redeem = () => {
  const [list, setList] = useState<Item[]>([]);
  const [prods, setProds] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [bigCat, setBigCat] = useState<string>('');
  const [subCat, setSubCat] = useState<string>('');
  const [editing, setEditing] = useState<Partial<Item> | null>(null);
  const [prodId, setProdId] = useState<string>('');
  const [specName, setSpecName] = useState<string>('');
  const [points, setPoints] = useState('');
  const [busy, setBusy] = useState(false);
  // 兑换记录
  const [tab, setTab] = useState<'items' | 'orders'>('items');
  const [orders, setOrders] = useState<RedeemOrder[]>([]);
  const [oTotal, setOTotal] = useState(0);
  const [oPage, setOPage] = useState(1);
  const [oStatus, setOStatus] = useState<string>('');
  const { flash, node: toast } = useToast();
  const [itemsErr, setItemsErr] = useState(false);
  const [ordersErr, setOrdersErr] = useState(false);
  const PAGE = 20;

  const loadItems = () =>
    adminApi
      .listRedeemItems()
      .then((d: any) => {
        setList(d || []);
        setItemsErr(false);
      })
      .catch((e: any) => {
        // 失败不能渲染成「还没有兑换品，去添加」：店主会真的去重复添加
        if (e?.code === undefined) setItemsErr(true);
      });
  const loadProds = () => { adminApi.listProducts().then((d: any) => setProds((d || []).filter((p: any) => p.isActive && p.contactOnly !== 1))).catch(() => {}); adminApi.listCategories().then((d: any) => setCats(d || [])).catch(() => {}); };
  const loadOrders = () => adminApi.listRedeemOrders({ status: oStatus ? Number(oStatus) : undefined, page: oPage, pageSize: PAGE })
    .then((d: any) => { setOrders(d?.list || []); setOTotal(d?.total || 0); setOrdersErr(false); })
    .catch((e: any) => {
      if (e?.code === undefined) setOrdersErr(true);
    });
  useEffect(() => {
    loadItems(); loadProds(); loadOrders();
    // eslint-disable-next-line
  }, []);
  useEffect(() => { if (tab === 'orders') loadOrders(); /* eslint-disable-next-line */ }, [tab, oPage, oStatus]);

  const resetPick = () => { setProdId(''); setSpecName(''); setBigCat(''); setSubCat(''); setPoints(''); };
  const openCreate = () => { resetPick(); setEditing({ id: undefined as any }); };
  const openEdit = (it: Item) => {
    resetPick();
    const p = prods.find((x: any) => x.id === Number(it.productId));
    if (p) {
      setBigCat(String(p.categoryRel?.parentId || p.categoryRel?.id || ''));
      if (p.categoryRel?.parentId) setSubCat(String(p.categoryRel?.id || ''));
    }
    setProdId(String(it.productId));
    setSpecName(it.specName || '');
    setPoints(String(it.pointsCost));
    setEditing(it);
  };

  const curProd = prods.find((p: any) => p.id === Number(prodId));
  const specOptions = (Array.isArray(curProd?.specConfig) ? curProd.specConfig : []).map((s: any) => ({ value: String(s.name), label: `${s.name}（¥${(Number(s.price) / 100).toFixed(0)}）` }));
  // —— 三段选择：大标签 → 小标签 → 商品 ——
  // 商品直接挂大类的（parentId 为空）视为“未分类商品”，单独一组
  const prodsOfBig = (bigId: number) => (prods || []).filter((p: any) => Number(p.categoryRel?.parentId) === bigId);
  const prodsDirect = (prods || []).filter((p: any) => !p.categoryRel?.parentId && !p.categoryRel?.id);
  const catById = new Map((cats || []).flatMap((c: any) => [c, ...((c.children || []) as any[])].map((x: any) => [x.id, x])));
  // 可点的大类（含商品）
  const bigList = (cats || [])
    .filter((c: any) => prodsOfBig(c.id).length > 0)
    .map((c: any) => ({ id: c.id, name: c.name, count: prodsOfBig(c.id).length }));
  // 当前大类下的小类
  const curBig = (cats || []).find((c: any) => String(c.id) === bigCat);
  const subList = (curBig?.children || [])
    .filter((sub: any) => prodsOfBig(curBig.id).some((p: any) => Number(p.categoryRel?.id) === sub.id))
    .map((sub: any) => ({ id: sub.id, name: sub.name, count: prodsOfBig(curBig.id).filter((p: any) => Number(p.categoryRel?.id) === sub.id).length }));
  // 当前层商品：选了小类→该小类商品；只选大类→大类全部商品；直接商品（无分类）
  const curSubId = Number(subCat);
  const layerProds = bigCat
    ? (subCat ? prodsOfBig(Number(bigCat)).filter((p: any) => Number(p.categoryRel?.id) === curSubId) : prodsOfBig(Number(bigCat)))
    : prodsDirect;
  const pickBig = (id: number) => { setBigCat(String(id)); setSubCat(''); setProdId(''); setSpecName(''); };
  const pickSub = (id: number) => { setSubCat(String(id)); setProdId(''); setSpecName(''); };
  const pickProd = (id: number) => { setProdId(String(id)); setSpecName(''); };

  const save = async () => {
    const pid = Number(prodId);
    if (!pid) { flash('请选择商品'); return; }
    const pt = Number(points);
    if (!Number.isFinite(pt) || pt <= 0) { flash('请填正确的所需积分'); return; }
    setBusy(true);
    try {
      await adminApi.saveRedeemItem({
        id: editing?.id, productId: pid,
        specName: specName || undefined,
        pointsCost: pt,
      });
      flash('已保存');
      setEditing(null);
      loadItems();
    } catch (e: any) { flash(e?.message || '保存失败'); }
    finally { setBusy(false); }
  };

  const toggle = async (it: Item) => {
    try {
      await adminApi.toggleRedeemItem(it.id);
      loadItems();
    } catch { flash('操作失败'); }
  };
  const doVoid = async (o: RedeemOrder) => {
    if (!confirm(`作废「${o.name}」兑换单（取货码 ${o.pickupCode}）？将退回 ${o.pointsUsed} 积分并回补库存。`)) return;
    try {
      await adminApi.voidRedeemOrder(o.id);
      flash('已作废，积分已退回');
      loadOrders();
    } catch (e: any) { flash(e?.message || '作废失败'); }
  };

  const doDelete = async (it: Item) => {
    if (!confirm(`删除「${it.productName}${it.specName ? '·' + it.specName : ''}」兑换项？已产生的兑换单不受影响。`)) return;
    try { await adminApi.deleteRedeemItem(it.id); flash('已删除'); loadItems(); }
    catch (e: any) { flash(e?.message || '操作失败'); }
  };

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>积分商城</h2>
          <p className="page-desc">顾客在「会员中心 → 积分商城」用积分兑换饮品/甜品（兑换=0元订单，到店报取货码取）。每件可单独定所需积分、可带规格。</p>
        </div>
        {tab === 'items' && <button className="btn" onClick={openCreate}>+ 添加兑换品</button>}
      </div>

      <div className="card table-card">
        <div className="card-head">
          <div className="row gap-2">
            <button type="button" className={'btn btn-sm ' + (tab === 'items' ? '' : 'btn-ghost')} onClick={() => setTab('items')}>兑换品</button>
            <button type="button" className={'btn btn-sm ' + (tab === 'orders' ? '' : 'btn-ghost')} onClick={() => setTab('orders')}>兑换记录</button>
          </div>
          {tab === 'orders' && (
            <Select className="w-40" value={oStatus} onChange={(v) => { setOStatus(String(v)); setOPage(1); }} placeholder="全部状态"
              options={[{ value: '', label: '全部' }, { value: '2', label: '待取货' }, { value: '8', label: '已完成' }]} aria-label="状态" />
          )}
        </div>

        {tab === 'items' ? (
          itemsErr ? (
            <div className="empty-state">
              加载失败：网络或服务异常，<button className="btn btn-sm btn-ghost" onClick={() => loadItems()}>重试</button>
            </div>
          ) : list.length === 0 ? (
            <div className="empty-state">还没有兑换品，点右上「添加兑换品」配置（如：美式 300 积分）。</div>
          ) : (
            <table>
              <thead><tr><th>状态</th><th>商品</th><th>规格</th><th>所需积分</th><th>排序</th><th>操作</th></tr></thead>
              <tbody>
                {list.map((it) => (
                  <tr key={it.id}>
                    <td>{it.isActive ? <span className="tag tag-success">上架</span> : <span className="tag tag-gray">下架</span>}</td>
                    <td><b>{it.productName}</b></td>
                    <td>{it.specName || '默认'}</td>
                    <td><b className="text-brand-main">{it.pointsCost} 分</b></td>
                    <td>{it.sortOrder}</td>
                    <td><div className="row gap-1">
                      <button className="btn btn-sm" onClick={() => openEdit(it)}>编辑</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => toggle(it)}>{it.isActive ? '下架' : '上架'}</button>
                      <button className="btn btn-sm btn-ghost is-danger" onClick={() => doDelete(it)}>删除</button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : (
          ordersErr ? (
            <div className="empty-state">
              加载失败：网络或服务异常，<button className="btn btn-sm btn-ghost" onClick={() => loadOrders()}>重试</button>
            </div>
          ) : orders.length === 0 ? (
            <div className="empty-state">还没有积分兑换记录。</div>
          ) : (
            <table>
              <thead><tr><th>时间</th><th>会员</th><th>兑换</th><th>积分</th><th>取货码</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td className="text-3 whitespace-nowrap">{fmtDate(o.createdAt)}</td>
                    <td>{o.nickname}</td>
                    <td>{o.name}{o.specName ? `（${o.specName}）` : ''}</td>
                    <td>{o.pointsUsed} 分</td>
                    <td><b>{o.pickupCode}</b></td>
                    <td>{o.status === 8 ? <span className="tag tag-success">已完成</span> : o.status === 10 ? <span className="tag tag-gray">已作废</span> : <span className="tag tag-warning">待取货</span>}</td>
                    <td>
                      {o.status === 2 && (
                        <button className="btn btn-sm btn-ghost is-danger" onClick={() => doVoid(o)}>作废并退积分</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
        {tab === 'orders' && oTotal > PAGE && <Pager page={oPage} total={oTotal} hasMore={oPage * PAGE < oTotal} onChange={setOPage} />}
      </div>

      {toast}

      <Modal open={!!editing} title={editing?.id ? '编辑兑换品' : '添加兑换品'} onClose={() => setEditing(null)} width={780} height="72vh"
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)} disabled={busy}>取消</button>
          <button className="btn btn-sm" onClick={save} disabled={busy || !prodId}>{busy ? '保存中…' : '保存'}</button>
        </>}>
        {editing && (
          <div className="rp">
            {/* 三段选择：大分类 | 小分类 | 商品 */}
            <div className="rp-cols">
              <div className="rp-col">
                <div className="rp-col-t">① 大分类</div>
                <div className="rp-col-l">
                  {bigList.length === 0 && <div className="rp-empty">无可选分类</div>}
                  {bigList.map((c: any) => (
                    <div key={c.id} className={'rp-it' + (bigCat === String(c.id) ? ' on' : '')} onClick={() => pickBig(c.id)}>
                      <span>{c.name}</span><em>{c.count}</em>
                      {bigCat === String(c.id) && <b className="rp-tick">✓</b>}
                    </div>
                  ))}
                  {prodsDirect.length > 0 && (
                    <div className={'rp-it' + (bigCat === '' ? ' on' : '')} onClick={() => { setBigCat(''); setSubCat(''); setProdId(''); setSpecName(''); }}>
                      <span>未分类</span><em>{prodsDirect.length}</em>
                      {bigCat === '' && <b className="rp-tick">✓</b>}
                    </div>
                  )}
                </div>
              </div>

              <div className="rp-col" style={{ display: curBig ? undefined : 'none' }}>
                <div className="rp-col-t">② 小分类</div>
                <div className="rp-col-l">
                  {subList.length === 0 ? (
                    <div className="rp-empty">该类无小分类</div>
                  ) : subList.map((sub: any) => (
                    <div key={sub.id} className={'rp-it' + (subCat === String(sub.id) ? ' on' : '')} onClick={() => pickSub(sub.id)}>
                      <span>{sub.name}</span><em>{sub.count}</em>
                      {subCat === String(sub.id) && <b className="rp-tick">✓</b>}
                    </div>
                  ))}
                </div>
              </div>

              <div className="rp-col rp-col-prod" style={{ display: (bigCat || prodsDirect.length) ? undefined : 'none' }}>
                <div className="rp-col-t">③ 选商品</div>
                <div className="rp-col-l">
                  {layerProds.length === 0 ? (
                    <div className="rp-empty">请先选左边分类</div>
                  ) : layerProds.map((p: any) => (
                    <div key={p.id} className={'rp-it' + (prodId === String(p.id) ? ' on' : '')} onClick={() => pickProd(p.id)}>
                      <span>{p.name}</span>
                      {prodId === String(p.id) && <b className="rp-tick">✓</b>}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* 底部：已选 + 规格 + 积分 */}
            <div className="rp-foot">
              <div className="rp-selected">
                {prodId
                  ? <>已选商品：<b>{curProd?.name || ''}</b></>
                  : <span className="text-3">按 ①大分类 → ②小分类 → ③商品 选择要上架的兑换品</span>}
              </div>
              <div className="rp-rows">
                {specOptions.length > 0 && (
                  <div className="rp-row"><span className="rp-row-lb">规格</span>
                    <Select value={specName} onChange={(v) => setSpecName(String(v || ''))} placeholder="不选=默认" options={specOptions} aria-label="规格" />
                  </div>
                )}
                <div className="rp-row"><span className="rp-row-lb">所需积分 *</span>
                  <input type="number" value={points} onChange={(e) => setPoints(e.target.value)} placeholder="如：300" />
                </div>
              </div>
              <p className="text-3 mt-2 mb-0"><Gift size={13} className="inline align-[-2px]" /> 兑换=0元订单、即时出取货码、到店核销。需预约/定制款后端会拦截。</p>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default Redeem;
