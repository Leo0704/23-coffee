import { useState } from 'react';

// 兑换券"可兑换范围"勾选器：大类 → 小类 → 商品(可再精确到规格)。勾到哪层=哪层范围可兑（父级=其下全部）。
interface Scope {
  categoryIds: number[]; // 勾了大类（整类可兑）
  subCategoryIds: number[]; // 勾了小类
  productIds: number[]; // 勾了商品（任意规格）
  specs: Record<number, string[]>; // 勾了某商品的某规格：{ [productId]: [规格名...] }
}

interface Props {
  cats: any[]; // 分类树：[{id,name,children:[{id,name}]}]
  products: any[]; // 商品（含 categoryId/specType/specConfig/name）
  scope: Scope;
  onChange: (s: Scope) => void;
}

export function emptyScope(): Scope { return { categoryIds: [], subCategoryIds: [], productIds: [], specs: {} }; }

const prodSpecs = (p: any): string[] =>
  (Array.isArray(p.specConfig) ? p.specConfig : []).map((s: any) => String(s.name || '')).filter(Boolean);

export default function ScopePicker({ cats, products, scope, onChange }: Props) {
  const [openCat, setOpenCat] = useState<number | null>(null);
  const [openSub, setOpenSub] = useState<number | null>(null);

  const prodsOfSub = (subId: number) => (products || []).filter((p: any) => Number(p.categoryId) === subId);

  const toggle = (key: 'categoryIds' | 'subCategoryIds' | 'productIds', id: number) => {
    const cur = scope[key] || [];
    onChange({ ...scope, [key]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
  };
  const toggleSpec = (pid: number, spec: string) => {
    const cur = scope.specs || {};
    const arr = cur[pid] || [];
    const next = arr.includes(spec) ? arr.filter((s) => s !== spec) : [...arr, spec];
    const specs = { ...cur, [pid]: next };
    if (!next.length) delete specs[pid];
    // 勾了规格：把该商品从"任意规格(productIds)"里移除（更精确）
    const productIds = (scope.productIds || []).filter((x) => x !== pid);
    onChange({ ...scope, specs, productIds });
  };
  // 勾了大类 → 清除其下已勾的小类/商品/规格（防止重复/混乱），勾掉大类同理不自动清（宽松保留也行）
  const toggleCat = (cid: number) => {
    const cur = scope.categoryIds || [];
    const on = cur.includes(cid);
    onChange({ ...scope, categoryIds: on ? cur.filter((x) => x !== cid) : [...cur, cid] });
  };

  const has = (k: 'categoryIds' | 'subCategoryIds' | 'productIds', id: number) => (scope[k] || []).includes(id);

  return (
    <div className="scope-picker">
      <p className="text-3 mt-0">勾选可兑换范围：勾到大类=整类都能兑；下钻到商品/规格=只有它可兑。建议甜品勾大类（按当天在售任选）、蛋糕勾到具体尺寸。</p>
      {(cats || []).map((cat: any) => {
        const subs = (cat.children || []).filter((c: any) => prodsOfSub(c.id).length || (scope.subCategoryIds || []).includes(c.id));
        return (
          <div key={cat.id} className="scope-cat">
            <div className="scope-row">
              <label className="scope-check">
                <input type="checkbox" checked={has('categoryIds', cat.id)} onChange={() => toggleCat(cat.id)} />
                <b>{cat.name}</b>
              </label>
              {subs.length > 0 && (
                <button type="button" className="btn btn-xs btn-ghost" onClick={() => setOpenCat(openCat === cat.id ? null : cat.id)}>
                  {openCat === cat.id ? '收起' : '选小类 ›'}
                </button>
              )}
            </div>
            {openCat === cat.id && subs.map((sub: any) => {
              const prods = prodsOfSub(sub.id);
              return (
                <div key={sub.id} className="scope-sub">
                  <div className="scope-row">
                    <label className="scope-check">
                      <input type="checkbox" checked={has('subCategoryIds', sub.id)} onChange={() => toggle('subCategoryIds', sub.id)} />
                      {sub.name}
                    </label>
                    {prods.length > 0 && (
                      <button type="button" className="btn btn-xs btn-ghost" onClick={() => setOpenSub(openSub === sub.id ? null : sub.id)}>
                        {openSub === sub.id ? '收起' : '选商品 ›'}
                      </button>
                    )}
                  </div>
                  {openSub === sub.id && prods.map((p: any) => {
                    const specs = prodSpecs(p);
                    const checkedSpecs = (scope.specs || {})[p.id] || [];
                    return (
                      <div key={p.id} className="scope-prod">
                        <label className="scope-check">
                          <input type="checkbox" checked={has('productIds', p.id)} onChange={() => toggle('productIds', p.id)} />
                          {p.name}
                        </label>
                        {specs.length > 0 && (
                          <div className="scope-specs">
                            {specs.map((s: string) => (
                              <label key={s} className="scope-spec">
                                <input type="checkbox" checked={checkedSpecs.includes(s)} onChange={() => toggleSpec(p.id, s)} />
                                {s}
                              </label>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        );
      })}
      {(cats || []).length === 0 && <p className="text-3">还没有分类，先去商品管理建分类。</p>}
    </div>
  );
}
