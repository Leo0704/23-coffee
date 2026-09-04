import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, FolderPlus, Plus, Image as ImageIcon } from 'lucide-react';
import { adminApi } from '../api';
import ImagePicker from '../components/ImagePicker';

// 分类管理：大分类（点单页顶部标签）+ 每个大分类下的小分类（商品归属），全部可自定义
const Categories = () => {
  const [tree, setTree] = useState<any[]>([]);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [addingParent, setAddingParent] = useState(false);
  const [newParentName, setNewParentName] = useState('');
  const [addingChildOf, setAddingChildOf] = useState<number | null>(null);
  const [newChildName, setNewChildName] = useState('');
  const [hint, setHint] = useState('');

  const flash = (msg: string) => { setHint(msg); setTimeout(() => setHint(''), 3000); };

  const load = () => adminApi.listCategories().then((d: any) => {
    setTree(d || []);
    setExpanded(new Set((d || []).map((c: any) => c.id)));
  }).catch((e: any) => flash(e?.message || '加载失败'));
  useEffect(() => { load(); }, []);

  const startEdit = (c: any) => { setEditingId(c.id); setEditName(c.name); };
  const saveEdit = async (c: any) => {
    if (!editName.trim()) return;
    try {
      await adminApi.updateCategory(c.id, { name: editName.trim() });
      setEditingId(null);
      load();
    } catch (e: any) { flash(e?.message || '保存失败'); }
  };
  const move = async (c: any, dir: -1 | 1) => {
    try {
      await adminApi.updateCategory(c.id, { sortOrder: c.sortOrder + dir });
      load();
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };
  const toggleActive = async (c: any) => {
    try {
      await adminApi.updateCategory(c.id, { isActive: c.isActive ? 0 : 1 });
      load();
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };
  const remove = async (c: any) => {
    if (!confirm(`删除「${c.name}」？删除后不可恢复。`)) return;
    try {
      await adminApi.deleteCategory(c.id);
      load();
    } catch (e: any) { flash(e?.message || '删除失败'); }
  };
  const addParent = async () => {
    if (!newParentName.trim()) return;
    try {
      await adminApi.createCategory({ name: newParentName.trim() });
      setNewParentName(''); setAddingParent(false);
      load();
    } catch (e: any) { flash(e?.message || '新增失败'); }
  };
  const addChild = async () => {
    if (!newChildName.trim() || addingChildOf == null) return;
    try {
      await adminApi.createCategory({ name: newChildName.trim(), parentId: addingChildOf });
      setNewChildName(''); setAddingChildOf(null);
      load();
    } catch (e: any) { flash(e?.message || '新增失败'); }
  };

  // —— 分类展示卡（点单页底部/入口卡，如来图定制）——
  const [cardCat, setCardCat] = useState<any>(null);
  const [cardForm, setCardForm] = useState<any>(null);
  const [imgPicker, setImgPicker] = useState(false);

  const openCard = (c: any) => {
    const card = c.card || {};
    setCardCat(c);
    setCardForm({
      title: card.title ?? '',
      desc: card.desc ?? '',
      priceYuan: card.priceCents ? String(card.priceCents / 100) : '',
      image: card.image ?? '',
      showPhone: card.showPhone !== 0 && card.showPhone !== false,
      showWechat: card.showWechat !== 0 && card.showWechat !== false,
    });
  };
  const saveCard = async () => {
    if (!cardCat || !cardForm) return;
    const priceCents = cardForm.priceYuan === '' || cardForm.priceYuan == null
      ? null
      : Math.round(Number(cardForm.priceYuan) * 100);
    if (cardForm.priceYuan !== '' && !(priceCents! > 0)) { flash('价格需大于 0 或留空'); return; }
    try {
      await adminApi.updateCategory(cardCat.id, {
        card: {
          title: cardForm.title.trim(),
          desc: cardForm.desc.trim(),
          priceCents,
          image: cardForm.image.trim(),
          showPhone: cardForm.showPhone ? 1 : 0,
          showWechat: cardForm.showWechat ? 1 : 0,
        },
      });
      setCardCat(null); setCardForm(null);
      load();
      flash('展示卡已保存');
    } catch (e: any) { flash(e?.message || '保存失败'); }
  };
  const clearCard = async () => {
    if (!cardCat || !confirm(`移除「${cardCat.name}」的展示卡？`)) return;
    try {
      await adminApi.updateCategory(cardCat.id, { card: null });
      setCardCat(null); setCardForm(null);
      load();
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };

  return (
    <div>
      <div className="page-title">
        <h2>分类管理</h2>
        <span className="text-3">大分类显示在点单页顶部，小分类是商品归属；改动保存后顾客端立即生效</span>
      </div>
      <div className="card table-card">
        <div className="card-head">
          <h3>分类树</h3>
          <button className="btn btn-sm" onClick={() => { setAddingParent(true); setNewParentName(''); }}>
            <FolderPlus size={14} /> 新增大分类
          </button>
        </div>
        {addingParent && (
          <div className="row px-5 py-3 border-b border-brand-border">
            <input className="input w-56" autoFocus placeholder="大分类名称，如：咖啡" value={newParentName} onChange={(e) => setNewParentName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addParent()} />
            <button className="btn btn-sm" onClick={addParent}>保存</button>
            <button className="btn btn-sm btn-ghost" onClick={() => setAddingParent(false)}>取消</button>
          </div>
        )}
        <table>
          <thead><tr><th style={{ width: '45%' }}>名称</th><th>排序</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {tree.map((p) => (
              <>
                <tr key={p.id}>
                  <td>
                    <div className="row">
                      <button className="border-none bg-transparent cursor-pointer p-0 flex items-center" onClick={() => setExpanded((s) => { const n = new Set(s); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n; })}>
                        {expanded.has(p.id) ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      </button>
                      {editingId === p.id ? (
                        <div className="row">
                          <input className="input w-44" autoFocus value={editName} onChange={(e) => setEditName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveEdit(p)} />
                          <button className="btn btn-sm" onClick={() => saveEdit(p)}>保存</button>
                          <button className="btn btn-sm btn-ghost" onClick={() => setEditingId(null)}>取消</button>
                        </div>
                      ) : (
                        <b>{p.name}</b>
                      )}
                      <span className="tag tag-gray">{(p.children || []).length} 个小分类</span>
                    </div>
                  </td>
                  <td>
                    <div className="row">
                      <button className="btn btn-sm btn-ghost" onClick={() => move(p, -1)}>↑</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => move(p, 1)}>↓</button>
                    </div>
                  </td>
                  <td>{p.isActive ? <span className="tag tag-success">启用</span> : <span className="tag tag-gray">停用</span>}</td>
                  <td>
                    <div className="row">
                      <button className="btn btn-sm btn-ghost" onClick={() => startEdit(p)}>改名</button>
                      <button className="btn btn-sm" onClick={() => openCard(p)}><ImageIcon size={13} /> {p.card ? '改卡片' : '配置卡片'}</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => toggleActive(p)}>{p.isActive ? '停用' : '启用'}</button>
                      <button className="btn btn-sm btn-danger" onClick={() => remove(p)}>删除</button>
                    </div>
                  </td>
                </tr>
                {expanded.has(p.id) && (p.children || []).map((c: any) => (
                  <tr key={c.id}>
                    <td style={{ paddingLeft: 48 }}>
                      {editingId === c.id ? (
                        <div className="row">
                          <input className="input w-44" autoFocus value={editName} onChange={(e) => setEditName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveEdit(c)} />
                          <button className="btn btn-sm" onClick={() => saveEdit(c)}>保存</button>
                          <button className="btn btn-sm btn-ghost" onClick={() => setEditingId(null)}>取消</button>
                        </div>
                      ) : (
                        <span>{c.name}</span>
                      )}
                    </td>
                    <td>
                      <div className="row">
                        <button className="btn btn-sm btn-ghost" onClick={() => move(c, -1)}>↑</button>
                        <button className="btn btn-sm btn-ghost" onClick={() => move(c, 1)}>↓</button>
                      </div>
                    </td>
                    <td>{c.isActive ? <span className="tag tag-success">启用</span> : <span className="tag tag-gray">停用</span>}</td>
                    <td>
                      <div className="row">
                        <button className="btn btn-sm btn-ghost" onClick={() => startEdit(c)}>改名</button>
                        <button className="btn btn-sm btn-ghost" onClick={() => toggleActive(c)}>{c.isActive ? '停用' : '启用'}</button>
                        <button className="btn btn-sm btn-danger" onClick={() => remove(c)}>删除</button>
                      </div>
                    </td>
                  </tr>
                ))}
                {expanded.has(p.id) && addingChildOf === p.id && (
                  <tr key={`add-${p.id}`}>
                    <td style={{ paddingLeft: 48 }} colSpan={4}>
                      <div className="row">
                        <Plus size={14} className="text-3" />
                        <input className="input w-56" autoFocus placeholder="小分类名称，如：季节限定" value={newChildName} onChange={(e) => setNewChildName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addChild()} />
                        <button className="btn btn-sm" onClick={addChild}>保存</button>
                        <button className="btn btn-sm btn-ghost" onClick={() => setAddingChildOf(null)}>取消</button>
                      </div>
                    </td>
                  </tr>
                )}
                {expanded.has(p.id) && addingChildOf !== p.id && (
                  <tr key={`addbtn-${p.id}`}>
                    <td style={{ paddingLeft: 48 }} colSpan={4}>
                      <button className="btn btn-sm btn-ghost" onClick={() => { setAddingChildOf(p.id); setNewChildName(''); }}>
                        <Plus size={13} /> 新增小分类
                      </button>
                    </td>
                  </tr>
                )}
              </>
            ))}
          </tbody>
        </table>
        {tree.length === 0 && <div className="empty-state">还没有分类，点右上角「新增大分类」开始</div>}
        {hint && <div className="text-3 px-5 pb-4">{hint}</div>}
      </div>

      {cardCat && cardForm && (
        <div className="picker-mask" onClick={() => setCardCat(null)}>
          <div className="picker-card" style={{ width: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="picker-head">
              <div className="picker-title">「{cardCat.name}」的展示卡（显示在该分类点单列表底部）</div>
              <button className="btn btn-sm btn-ghost" onClick={() => setCardCat(null)}>关闭</button>
            </div>
            <div className="picker-body">
              <div className="form-row"><label>标题</label><input value={cardForm.title} onChange={(e) => setCardForm({ ...cardForm, title: e.target.value })} placeholder="如来图定制" /></div>
              <div className="form-row"><label>介绍</label><textarea rows={2} value={cardForm.desc} onChange={(e) => setCardForm({ ...cardForm, desc: e.target.value })} placeholder="任意图案都能做…" /></div>
              <div className="form-row"><label>价格（元，留空不显示）</label><input type="number" step="0.01" value={cardForm.priceYuan} onChange={(e) => setCardForm({ ...cardForm, priceYuan: e.target.value })} placeholder="88" /></div>
              <div className="form-row"><label>图片</label>
                <div className="row">
                  {cardForm.image && <img src={cardForm.image} alt="" className="w-16 h-16 rounded object-cover" />}
                  <button className="btn btn-sm" onClick={() => setImgPicker(true)}>
                    <ImageIcon size={13} /> {cardForm.image ? '换图' : '选图'}
                  </button>
                  {cardForm.image && <button className="btn btn-sm btn-ghost" onClick={() => setCardForm({ ...cardForm, image: '' })}>移除</button>}
                </div>
              </div>
              <div className="form-row">
                <label>按钮</label>
                <div className="row gap-4">
                  <label className="row"><input type="checkbox" checked={cardForm.showPhone} onChange={(e) => setCardForm({ ...cardForm, showPhone: e.target.checked })} /> 打电话</label>
                  <label className="row"><input type="checkbox" checked={cardForm.showWechat} onChange={(e) => setCardForm({ ...cardForm, showWechat: e.target.checked })} /> 复制老板微信</label>
                </div>
              </div>
            </div>
            <div className="picker-foot">
              <button className="btn btn-ghost btn-sm" onClick={clearCard}>移除卡片</button>
              <div className="row">
                <button className="btn btn-ghost btn-sm" onClick={() => setCardCat(null)}>取消</button>
                <button className="btn btn-sm" onClick={saveCard}>保存</button>
              </div>
            </div>
          </div>
        </div>
      )}
      <ImagePicker open={imgPicker} onClose={() => setImgPicker(false)} onPick={(url) => setCardForm({ ...cardForm, image: url })} />
    </div>
  );
};

export default Categories;