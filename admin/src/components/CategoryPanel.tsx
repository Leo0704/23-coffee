import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FolderPlus, Pencil, Percent, Plus, Power, Settings2, Trash2 } from 'lucide-react';
import { adminApi } from '../api';
import { persistCatOrder, reorderById, usePointerReorder } from '../utils/reorder';
import Select from './Select';
import { useToast } from './Toast';

const WEEKDAYS = [
  { value: '', label: '每天都卖' },
  { value: '0', label: '周日' }, { value: '1', label: '周一' }, { value: '2', label: '周二' },
  { value: '3', label: '周三' }, { value: '4', label: '周四' }, { value: '5', label: '周五' }, { value: '6', label: '周六' },
];
const weekdayLabel = (v: number | null | undefined) =>
  v == null ? '每天都卖' : (WEEKDAYS.find((w) => w.value === String(v))?.label || '');

const CAPS = [
  { f: 'madeNow', label: '现做' },
  // sugarIce 即“这是饮品”总开关（决定商品页出现冰热/杯型/豆子与顾客端糖度选择），不能只叫糖度冰量误导成小选项
  { f: 'sugarIce', label: '饮品（糖/冰）' },
  { f: 'contactOnly', label: '仅联系定制' },
  { f: 'preorder', label: '需提前预约' },
] as const;

type CapKey = (typeof CAPS)[number]['f'];
const emptyCaps = (): Record<CapKey, boolean> => ({ madeNow: false, sugarIce: false, contactOnly: false, preorder: false });

export default function CategoryPanel({
  onSelect,
  embedded,
}: {
  onSelect?: (catId: number | null) => void;
  embedded?: boolean;
}) {
  const [tree, setTree] = useState<any[]>([]);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [addingParent, setAddingParent] = useState(false);
  const [newParentName, setNewParentName] = useState('');
  const [addingChildOf, setAddingChildOf] = useState<number | null>(null);
  const [newChildName, setNewChildName] = useState('');
  const [newChildWeekday, setNewChildWeekday] = useState<string>('');
  const [newChildCaps, setNewChildCaps] = useState<Record<CapKey, boolean>>(emptyCaps());
  const { flash, node: toast } = useToast();
  const [activeId, setActiveId] = useState<number | null>(null);
  const [settingsId, setSettingsId] = useState<number | null>(null);
  const [draft, setDraft] = useState<{ weekday: string; madeNow: boolean; sugarIce: boolean; contactOnly: boolean; preorder: boolean } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const treeRef = useRef(tree);
  treeRef.current = tree;
  const { bind, swallowClick } = usePointerReorder();
  const saveParentOrder = async () => {
    try {
      await persistCatOrder(treeRef.current);
      flash('顺序已保存');
    } catch (e: any) {
      flash(e?.message || '排序失败');
      load();
    }
  };
  const saveChildOrder = async (parentId: number) => {
    const parent = treeRef.current.find((c: any) => c.id === parentId);
    try {
      await persistCatOrder(parent?.children || []);
      flash('顺序已保存');
    } catch (e: any) {
      flash(e?.message || '排序失败');
      load();
    }
  };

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
  const toggleActive = async (c: any) => {
    try {
      await adminApi.updateCategory(c.id, { isActive: c.isActive ? 0 : 1 });
      load();
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };
  // 会员每杯立减开关（只在大分类上生效）：甜品/蛋糕这类不参与的关掉即可
  const toggleMemberOff = async (p: any) => {
    const next = p.memberOffEligible === 0 ? 1 : 0;
    try {
      await adminApi.updateCategory(p.id, { memberOffEligible: next });
      load();
      flash(next === 1 ? '已开启：会员每杯立减' : '已关闭：会员每杯立减');
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };
  const remove = async (c: any) => {
    if (!confirm(`删除「${c.name}」？删除后不可恢复。`)) return;
    try {
      await adminApi.deleteCategory(c.id);
      if (activeId === c.id) setActiveId(null);
      if (settingsId === c.id) setSettingsId(null);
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
      await adminApi.createCategory({
        name: newChildName.trim(),
        parentId: addingChildOf,
        weekday: newChildWeekday === '' ? undefined : Number(newChildWeekday),
        // 新建即选能力：不用建完再去齿轮设置里找（默认全关是“没生效”类误会的源头）
        madeNow: newChildCaps.madeNow ? 1 : 0,
        sugarIce: newChildCaps.sugarIce ? 1 : 0,
        contactOnly: newChildCaps.contactOnly ? 1 : 0,
        preorder: newChildCaps.preorder ? 1 : 0,
      });
      setNewChildName(''); setNewChildWeekday(''); setNewChildCaps(emptyCaps()); setAddingChildOf(null);
      load();
    } catch (e: any) { flash(e?.message || '新增失败'); }
  };
  const openSettings = (c: any) => {
    if (settingsId === c.id) { setSettingsId(null); setDraft(null); return; }
    setSettingsId(c.id);
    setDraft({
      weekday: c.weekday == null ? '' : String(c.weekday),
      madeNow: c.madeNow === 1,
      sugarIce: c.sugarIce === 1,
      contactOnly: c.contactOnly === 1,
      preorder: c.preorder === 1,
    });
  };
  const saveSettings = async (c: any) => {
    const d = draftRef.current;
    if (!d) return;
    const weekday = d.weekday === '' ? null : Number(d.weekday);
    if (weekday != null && !Number.isInteger(weekday)) { flash('请选择星期'); return; }
    try {
      await adminApi.updateCategory(c.id, {
        weekday,
        madeNow: d.madeNow ? 1 : 0,
        sugarIce: d.sugarIce ? 1 : 0,
        contactOnly: d.contactOnly ? 1 : 0,
        preorder: d.preorder ? 1 : 0,
      });
      setSettingsId(null);
      setDraft(null);
      load();
      flash('已保存');
    } catch (e: any) { flash(e?.message || '保存失败'); }
  };

  const pick = (id: number | null) => {
    setActiveId(id);
    onSelect?.(id);
  };

  const rowCls = (id: number) =>
    'row justify-between rounded-[10px] px-2 py-1.5 cursor-pointer ' +
    (activeId === id ? 'bg-brand-main-light text-brand-main' : 'hover:bg-brand-bg');

  return (
    <div className={(embedded ? '' : 'card ') + 'h-full flex flex-col min-w-0'}>
      <div className="card-head px-5 py-3">
        <h3>分类</h3>
        <button className="btn btn-sm" onClick={() => { setAddingParent(true); setNewParentName(''); }}>
          <FolderPlus size={14} /> 大分类
        </button>
      </div>
      {addingParent && (
        <div className="row px-5 py-3 border-b border-brand-border flex-wrap">
          <input className="input flex-1 min-w-32" autoFocus placeholder="大分类名称，如：咖啡" value={newParentName} onChange={(e) => setNewParentName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addParent()} />
          <button className="btn btn-sm" onClick={addParent}>保存</button>
          <button className="btn btn-sm btn-ghost" onClick={() => setAddingParent(false)}>取消</button>
        </div>
      )}
      <div className="flex-1 overflow-auto p-3 min-h-0">
        {tree.length === 0 && <div className="empty-state !py-6">还没有分类，先「新增大分类」</div>}
        {tree.map((p) => (
          <div key={p.id} className="mb-1">
            <div
              className={rowCls(p.id) + ' cursor-grab touch-none select-none'}
              title="按住拖动换位置"
              {...bind({
                id: p.id,
                group: 'parent',
                onOver: (overId) => setTree((prev) => reorderById(prev, p.id, overId) || prev),
                onCommit: saveParentOrder,
              })}
              onClick={() => { if (!swallowClick()) pick(p.id); }}
            >
              <div className="row gap-1 flex-1 overflow-hidden">
                <button
                  data-no-drag
                  className="icon-btn"
                  onClick={(e) => { e.stopPropagation(); setExpanded((s) => { const n = new Set(s); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n; }); }}
                >
                  {expanded.has(p.id) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                {editingId === p.id ? (
                  <div className="row gap-1 flex-1" onClick={(e) => e.stopPropagation()}>
                    <input className="input w-28" autoFocus value={editName} onChange={(e) => setEditName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveEdit(p)} />
                    <button className="btn btn-sm" onClick={() => saveEdit(p)}>存</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => setEditingId(null)}>取消</button>
                  </div>
                ) : (
                  <span className="text-sm font-medium truncate flex-1">{p.name}</span>
                )}
                {!p.isActive && <span className="tag tag-gray">停用</span>}
                {p.memberOffEligible === 0
                  ? <span className="tag tag-gray">不参与会员立减</span>
                  : <span className="tag">会员每杯立减</span>}
              </div>
              <div data-no-drag className="row gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                <button
                  className="icon-btn"
                  title={p.memberOffEligible === 0 ? '开启：会员每杯立减' : '关闭：会员每杯立减'}
                  onClick={() => toggleMemberOff(p)}
                >
                  <Percent size={13} />
                </button>
                <button className="icon-btn" title="改名" onClick={() => startEdit(p)}><Pencil size={13} /></button>
                <button className="icon-btn" title={p.isActive ? '停用' : '启用'} onClick={() => toggleActive(p)}><Power size={13} /></button>
                <button className="icon-btn is-danger" title="删除" onClick={() => remove(p)}><Trash2 size={13} /></button>
              </div>
            </div>
            {expanded.has(p.id) && (
              <div className="pl-3 ml-3 mt-0.5 border-l border-brand-border">
                {(p.children || []).map((c: any) => (
                  <div key={c.id} className="my-0.5">
                    <div
                      className={rowCls(c.id) + ' cursor-grab touch-none select-none'}
                      title="按住拖动换位置"
                      {...bind({
                        id: c.id,
                        group: 'child-' + p.id,
                        onOver: (overId) => setTree((prev) => prev.map((row: any) => {
                          if (row.id !== p.id) return row;
                          const next = reorderById(row.children || [], c.id, overId);
                          return next ? { ...row, children: next } : row;
                        })),
                        onCommit: () => saveChildOrder(p.id),
                      })}
                      onClick={() => { if (!swallowClick()) pick(c.id); }}
                    >
                      <div className="row gap-1.5 flex-1 overflow-hidden min-w-0">
                        {editingId === c.id ? (
                          <div className="row gap-1 flex-1" onClick={(e) => e.stopPropagation()}>
                            <input className="input w-28" autoFocus value={editName} onChange={(e) => setEditName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveEdit(c)} />
                            <button className="btn btn-sm" onClick={() => saveEdit(c)}>存</button>
                            <button className="btn btn-sm btn-ghost" onClick={() => setEditingId(null)}>取消</button>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                            <span className="text-sm truncate">{c.name}</span>
                            <div className="row flex-wrap gap-1">
                              {/* 每天都卖是默认态，不占行内标签位；只有设了星期限制才显示提醒 */}
                              {c.weekday != null && <span className="tag tag-warning">{`只在${weekdayLabel(c.weekday)}卖`}</span>}
                              {CAPS.filter((cap) => (c as any)[cap.f] === 1).map((cap) => (
                                <span key={cap.f} className="tag">{cap.label}</span>
                              ))}
                              {!c.isActive && <span className="tag tag-gray">停</span>}
                            </div>
                          </div>
                        )}
                      </div>
                      <div data-no-drag className="row gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          className={'icon-btn' + (settingsId === c.id ? ' text-brand-main' : '')}
                          title="星期与能力"
                          onClick={() => openSettings(c)}
                        >
                          <Settings2 size={13} />
                        </button>
                        <button className="icon-btn" title="改名" onClick={() => startEdit(c)}><Pencil size={13} /></button>
                        <button className="icon-btn" title={c.isActive ? '停用' : '启用'} onClick={() => toggleActive(c)}><Power size={13} /></button>
                        <button className="icon-btn is-danger" title="删除" onClick={() => remove(c)}><Trash2 size={13} /></button>
                      </div>
                    </div>
                    {settingsId === c.id && draft && (
                      <div className="cat-settings" onClick={(e) => e.stopPropagation()}>
                        <div className="text-3">这里的能力仅作新建商品的预填模板，不改已建商品（单个商品的卖法去商品页改）。</div>
                        <div className="cat-settings-row">
                          <span className="cat-settings-label">能力</span>
                          {CAPS.map((cap) => {
                            const on = draft[cap.f];
                            return (
                              <button
                                key={cap.f}
                                type="button"
                                className={'cap-chip' + (on ? ' is-on' : '')}
                                onClick={() => setDraft((d) => d ? { ...d, [cap.f]: !on } : d)}
                              >
                                {cap.label}
                              </button>
                            );
                          })}
                        </div>
                        {/* 星期只是少数分类才用的选填限制（不选=每天都卖），放能力之后、弱化，不给“必填”感 */}
                        <div className="cat-settings-row">
                          <span className="cat-settings-label">星期（选填）</span>
                          <Select
                            size="sm"
                            className="w-28"
                            value={draft.weekday}
                            onChange={(v) => setDraft((d) => d ? { ...d, weekday: v } : d)}
                            options={WEEKDAYS}
                            aria-label="星期供应（选填）"
                          />
                          <span className="text-3">不选每天都卖；只有整组只在某天取货时才设（顾客可提前订）</span>
                        </div>
                        <div className="cat-settings-row justify-end">
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setSettingsId(null); setDraft(null); }}>取消</button>
                          <button type="button" className="btn btn-sm" onClick={() => saveSettings(c)}>保存</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                <div className="row gap-1 mt-1 mb-1 flex-wrap">
                  {addingChildOf === p.id ? (
                    <>
                      <input className="input w-32" autoFocus placeholder="小分类名" value={newChildName} onChange={(e) => setNewChildName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addChild()} />
                      {CAPS.map((cap) => (
                        <button
                          key={cap.f}
                          type="button"
                          className={'cap-chip' + (newChildCaps[cap.f] ? ' is-on' : '')}
                          onClick={() => setNewChildCaps((c) => ({ ...c, [cap.f]: !c[cap.f] }))}
                        >
                          {cap.label}
                        </button>
                      ))}
                      {/* 星期是选填的整组供应限制，放能力之后弱化：不选即每天都卖 */}
                      <Select
                        size="sm"
                        className="w-24"
                        value={newChildWeekday}
                        onChange={setNewChildWeekday}
                        options={WEEKDAYS}
                        aria-label="星期供应（选填）"
                      />
                      <button className="btn btn-sm" onClick={addChild}>存</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => setAddingChildOf(null)}>取消</button>
                    </>
                  ) : (
                    <button className="btn btn-sm btn-ghost ml-1" onClick={() => { setAddingChildOf(p.id); setNewChildName(''); setNewChildWeekday(''); setNewChildCaps(emptyCaps()); }}>
                      <Plus size={12} /> 小分类
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      {toast}
    </div>
  );
}
