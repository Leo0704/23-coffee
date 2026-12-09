import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { adminApi } from '../api';
import ImagePicker from '../components/ImagePicker';
import Select from '../components/Select';
import { useToast } from '../components/Toast';
import { useUnsavedGuard } from '../utils/useUnsavedGuard';

interface SpecItem { name: string; desc?: string; price: number; priceYuan: string }

const ProductForm = () => {
  const { id } = useParams();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const isEdit = Boolean(id);
  const listPath = () => {
    const q = sp.toString();
    return q ? `/products?${q}` : '/products';
  };
  const [form, setForm] = useState<any>({
    name: '', categoryId: sp.get('sub') || '', description: '', mainImages: [], basePrice: 0,
    sortOrder: 0, freeCupEligible: 0,
    // 商品级饮品选项：0=不分 1=只有冰 2=冰热都有 3=只有热；cupSize/beanOption 1=开
    tempOption: 2, cupSize: 1, beanOption: 0,
  });
  const [specs, setSpecs] = useState<SpecItem[]>([]);
  // 配方：该商品每做 1 份消耗哪些耗材各多少；scene 1=仅外带(包装，堂食不计)；temp 0=所有温度 1=仅热 2=仅冰
  const [recipe, setRecipe] = useState<{ materialId: number; qtyPerUnit: string; scene: number; temp: number }[]>([]);
  const [materials, setMaterials] = useState<any[]>([]);
  const [catTree, setCatTree] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [imgUrl, setImgUrl] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const { flash, node: toast } = useToast();

  useEffect(() => {
    adminApi.listCategories().then((d: any) => setCatTree(d || [])).catch(() => {});
    // 停用的耗材也要带上：否则老配方行会显示成空白下拉框，看着像配方丢了
    adminApi.listMaterials().then((d: any) => setMaterials(d || [])).catch(() => {});
    if (isEdit) {
      adminApi.getProduct(Number(id)).then((p: any) => {
        setForm({
          name: p.name, categoryId: p.categoryId ?? '',
          description: p.description || '', mainImages: p.mainImages || [],
          basePrice: p.basePrice / 100,
          sortOrder: p.sortOrder,
          freeCupEligible: Number(p.freeCupEligible) === 1 ? 1 : 0,
          tempOption: Number(p.tempOption) || 0,
          cupSize: Number(p.cupSize) === 1 ? 1 : 0,
          beanOption: Number(p.beanOption) === 1 ? 1 : 0,
        });
        // 后端 specConfig 存的是分，编辑时转成元输入框
        setSpecs((p.specConfig || []).map((s: any) => ({
          ...s, priceYuan: s.priceYuan ?? String((s.price ?? 0) / 100),
        })));
        // 已有配方回显
        adminApi.getProductRecipe(Number(id)).then((r: any) => {
          setRecipe((r || []).map((x: any) => ({ materialId: x.materialId, qtyPerUnit: String(x.qtyPerUnit), scene: Number(x.scene) === 1 ? 1 : 0, temp: Number(x.temp) === 1 || Number(x.temp) === 2 ? Number(x.temp) : 0 })));
        }).catch(() => {});
      }).catch(() => {});
    }
  }, [id, isEdit]);

  const update = (field: string, value: any) => { setForm({ ...form, [field]: value }); setDirty(true); };

  useUnsavedGuard(dirty);

  const updateSpec = (idx: number, field: keyof SpecItem, value: any) => {
    setSpecs(specs.map((s, i) => (i === idx ? { ...s, [field]: value } : s)));
    setDirty(true);
  };

  const addSpec = () => { setSpecs([...specs, { name: '', desc: '', price: 0, priceYuan: '' }]); setDirty(true); };

  const removeSpec = (idx: number) => { setSpecs(specs.filter((_, i) => i !== idx)); setDirty(true); };

  // —— 图片管理 ——
  const addImage = () => {
    if (!imgUrl.trim()) return;
    setForm({ ...form, mainImages: [...form.mainImages, imgUrl.trim()] });
    setDirty(true);
    setImgUrl('');
  };

  const removeImage = (idx: number) => {
    setForm({ ...form, mainImages: form.mainImages.filter((_: any, i: number) => i !== idx) });
    setDirty(true);
  };

  const onPickImage = (url: string) => {
    setForm({ ...form, mainImages: [...form.mainImages, url] });
    setDirty(true);
  };

  // 配方行没有统一入口：集中到一个 setter，顺带记脏
  const applyRecipe = (next: any[]) => { setRecipe(next); setDirty(true); };

  const submit = async (e: any) => {
    e.preventDefault();
    // 规格只保留有效行：名称非空、价格 > 0；价格元→分
    const cleanSpecs = specs
      .filter((s) => s.name.trim() && Number(s.priceYuan) > 0)
      .map((s) => ({ name: s.name.trim(), desc: s.desc?.trim() || undefined, price: Math.round(Number(s.priceYuan) * 100) }));
    const useCup = isDrink && Number(form.cupSize) === 1;
    if (!useCup && !cleanSpecs.length && !(Number(form.basePrice) > 0)) {
      flash('没规格时必须填价格');
      return;
    }
    const basePrice = !useCup && cleanSpecs.length
      ? Math.min(...cleanSpecs.map((s) => s.price))
      : Math.round(Number(form.basePrice) * 100);
    const payload = {
      name: form.name,
      categoryId: form.categoryId === '' || form.categoryId == null ? undefined : Number(form.categoryId),
      description: form.description,
      mainImages: form.mainImages,
      basePrice,
      sortOrder: Number(form.sortOrder),
      // 统一杯型的商品不用自己配规格（后端也会清掉，避免菜单同时出现两套尺寸）
      specType: useCup ? 1 : cleanSpecs.length > 0 ? 2 : 1,
      specConfig: useCup ? null : cleanSpecs.length > 0 ? cleanSpecs : null,
      freeCupEligible: Number(form.freeCupEligible) === 1 ? 1 : 0,
      tempOption: isDrink ? Number(form.tempOption) || 0 : 0,
      cupSize: useCup ? 1 : 0,
      beanOption: isDrink && Number(form.beanOption) === 1 ? 1 : 0,
    };
    // 库存不在此维护：商品库存统一在「库存管理」页调整
    // 配方行只保留有效行：选了耗材且数量 > 0
    const cleanRecipe = recipe
      .filter((r) => r.materialId > 0 && Number(r.qtyPerUnit) > 0)
      .map((r) => ({ materialId: Number(r.materialId), qtyPerUnit: Number(r.qtyPerUnit), scene: Number(r.scene) === 1 ? 1 : 0, temp: [1, 2].includes(Number(r.temp)) ? Number(r.temp) : 0 }));
    if (busy) return; // 提交锁：防双击重复建商品
    setBusy(true);
    try {
    if (isEdit) {
      await adminApi.updateProduct(Number(id), payload);
      await adminApi.saveProductRecipe(Number(id), cleanRecipe);
      setDirty(false);
      flash('已保存');
    } else {
      const created: any = await adminApi.createProduct(payload);
      const newId = created?.id;
      // 商品已经落库：后续即使配方失败，也不该再拦“未保存”
      setDirty(false);
      if (newId) {
        try {
          await adminApi.saveProductRecipe(newId, cleanRecipe);
        } catch (e: any) {
          // 商品已经建出来了：这里再报「保存失败，请重试」会诱导店主重填一遍 → 多一个重名商品。
          // 明确告知「商品已创建、只是配方没存上」，并跳到编辑页让他直接重存配方。
          flash(`商品已创建，但配方保存失败：${e?.message || '请重试'}`);
          nav(`/products/${newId}/edit?${sp.toString()}`, { replace: true });
          return;
        }
        nav(`/products/${newId}/edit?${sp.toString()}`, { replace: true });
      } else {
        nav(listPath());
      }
    }
    } catch (e: any) {
      flash(e?.message || '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  // 当前所选分类：决定这是不是饮品（饮品才显示冰热/杯型/豆子）
  const selectedCat = (() => {
    const cid = Number(form.categoryId);
    if (!cid) return null;
    for (const parent of catTree) {
      if (Number(parent.id) === cid) return parent;
      const child = (parent.children || []).find((c: any) => Number(c.id) === cid);
      if (child) return child;
    }
    return null;
  })();
  const isDrink = Number(selectedCat?.sugarIce) === 1;
  // 配方行的温度选项要跟商品的冰热能力一致：只冰的商品配「仅热」永远命不中
  const recipeTempOptionsFor = (cur: number) => {
    const opt = Number(form.tempOption) || 0;
    const list: { value: string; label: string }[] = [{ value: '0', label: '全部温度' }];
    if (opt === 2 || opt === 3) list.push({ value: '1', label: '仅热' });
    if (opt === 1 || opt === 2) list.push({ value: '2', label: '仅冰' });
    if (!list.some((o) => Number(o.value) === cur)) {
      list.push({ value: String(cur), label: cur === 1 ? '仅热（商品不支持）' : '仅冰（商品不支持）' });
    }
    return list;
  };

  // 已停用的小分类也要留在下拉里：否则编辑老商品时分类会显示成「请选择」，看起来像数据丢了。
  // 只有当前商品已挂的那个停用分类可选；其它停用分类置灰，防止把商品挂进顾客看不到的分类。
  const curCatId = Number(form.categoryId);
  const catGroups = catTree.map((parent) => ({
    label: parent.name,
    options: (parent.children || []).map((c: any) => {
      const inactive = Number(c.isActive) === 0;
      return {
        value: String(c.id),
        label: inactive ? `${c.name}（已停用）` : c.name,
        disabled: inactive && Number(c.id) !== curCatId,
      };
    }),
  })).filter((g) => g.options.length);

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <button type="button" className="page-back" onClick={() => nav(listPath())}>
            <ChevronLeft size={14} /> 商品管理
          </button>
          <h2>{isEdit ? '编辑产品' : '新增产品'}</h2>
        </div>
      </div>
      <form className="card form-card card-flush form-card--sticky" onSubmit={submit}>
        <div className="card-head"><h3>产品信息</h3></div>
        <div className="p-5">
          <div className="form-grid">
          <div className="form-row"><label>名称 *</label><input value={form.name} onChange={(e) => update('name', e.target.value)} required /></div>
          <div className="form-row"><label>分类 *</label>
            <Select
              value={form.categoryId}
              onChange={(v) => update('categoryId', v)}
              placeholder="请选择分类"
              groups={catGroups}
              aria-label="分类"
            />
          </div>
          <div className="form-row">
            <label>{isDrink && Number(form.cupSize) === 1 ? '标准杯价格（元） *' : specs.length > 0 ? '价格（元）' : '价格（元） *'}</label>
            <input type="number" step="0.01" value={form.basePrice} onChange={(e) => update('basePrice', e.target.value)} required={specs.length === 0} disabled={!isDrink && specs.length > 0} />
            {!isDrink && specs.length > 0 && <p className="text-3 mt-1">有规格时按最低一档卖，上面价格不用填。</p>}
          </div>
          <div className="form-row"><label>排序</label><input type="number" value={form.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
          </div>

          {isDrink ? (
            <>
              <div className="form-row">
                <label>冰热</label>
                <Select
                  className="w-[260px]"
                  value={String(Number(form.tempOption) || 0)}
                  onChange={(v) => update('tempOption', Number(v))}
                  options={[
                    { value: '2', label: '冰 / 热 都有（顾客必选）' },
                    { value: '1', label: '只有冰（不显示选择）' },
                    { value: '3', label: '只有热（不显示选择）' },
                    { value: '0', label: '不分冰热（不显示选择）' },
                  ]}
                  aria-label="冰热"
                />
                <p className="text-3 mt-1">只有一种时顾客看不到选择器，直接按那个记——不会出现「只有一个冰按钮」。</p>
              </div>
              <div className="form-row">
                <label>杯型</label>
                <label className="row gap-2 items-center" style={{ cursor: 'pointer' }}>
                  <input type="checkbox" checked={Number(form.cupSize) === 1} onChange={(e) => update('cupSize', e.target.checked ? 1 : 0)} />
                  可选「标准杯 / 大杯」
                </label>
                <p className="text-3 mt-1">大杯加多少钱全店统一，在「店铺设置 → 饮品选项」里填（没填就不出现大杯）。</p>
              </div>
              <div className="form-row">
                <label>豆子</label>
                <label className="row gap-2 items-center" style={{ cursor: 'pointer' }}>
                  <input type="checkbox" checked={Number(form.beanOption) === 1} onChange={(e) => update('beanOption', e.target.checked ? 1 : 0)} />
                  顾客可选豆子
                </label>
                <p className="text-3 mt-1">两个豆子的名字和加价也全店统一，在「店铺设置 → 饮品选项」里填。只填了一个名字时不显示选择。</p>
              </div>
            </>
          ) : (
          <div className="form-row"><label>规格（尺寸/大小，选填）</label>
            {specs.length > 0 ? (
              <div>
                {specs.map((s, idx) => (
                  <div key={idx} className="row mt-1 items-center gap-2">
                    <input className="input w-32" placeholder="规格名，如 6寸" value={s.name} onChange={(e) => updateSpec(idx, 'name', e.target.value)} />
                    <input className="input w-36" placeholder="说明，选填" value={s.desc || ''} onChange={(e) => updateSpec(idx, 'desc', e.target.value)} />
                    <span>¥</span>
                    <input type="number" step="0.01" className="input w-24" placeholder="价格" value={s.priceYuan} onChange={(e) => updateSpec(idx, 'priceYuan', e.target.value)} />
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => removeSpec(idx)}>删除</button>
                  </div>
                ))}
                <button type="button" className="btn btn-sm btn-ghost mt-1" onClick={addSpec}>+ 加一档</button>
              </div>
            ) : (
              <div className="row gap-2">
                <button type="button" className="btn btn-sm btn-ghost" onClick={addSpec}>+ 添加规格（如 6寸/8寸）</button>
                <span className="text-3 text-xs">蛋糕类建议加上，顾客可自己挑大小</span>
              </div>
            )}
            <p className="text-3 mt-1">一档就按这个价卖，不会出现「选大小」。两档以上顾客才选，列表显示最低价「起」。</p>
          </div>
          )}

          {/* 会员免费杯标签：只有勾了的商品，会员下单时才能拿它抵扣免费杯 */}
          <div className="form-row">
            <label>会员可免一杯</label>
            <label className="row gap-2 items-center" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Number(form.freeCupEligible) === 1}
                onChange={(e) => update('freeCupEligible', e.target.checked ? 1 : 0)}
              />
              <span>勾选后，会员的免费杯可以抵扣这一件商品（每杯按设置封顶，超出补差）</span>
            </label>
          </div>

          {/* 商品能力开关：已上收至小分类（挂哪个小分类就继承哪个的配置），此处不再逐商品勾选 */}
          <div className="form-row">
            <label>顾客下单选项</label>
            <div className="text-3 mt-1">
              糖度冰量 / 仅联系定制 / 提前预约 已由所属<b>小分类</b>统一决定（商品管理里点「管理分类」配置），商品自动继承，无需在此设置。
            </div>
          </div>

          <div className="form-row"><label>详情</label><textarea value={form.description} onChange={(e) => update('description', e.target.value)} rows={4} /></div>
          <div className="form-row"><label>图片</label>
            <div className="row gap-2">
              <input className="flex-1 min-w-0" value={imgUrl} onChange={(e) => setImgUrl(e.target.value)} placeholder="图片 URL" />
              <button type="button" className="btn btn-sm whitespace-nowrap" onClick={addImage}>添加</button>
              <button type="button" className="btn btn-sm btn-ghost whitespace-nowrap" onClick={() => setPickerOpen(true)}>从已上传选择</button>
            </div>
            <div className="mt-2">
              {form.mainImages.map((url: string, idx: number) => (
                <div key={idx} className="row mt-1 items-center gap-2">
                  <img src={url} alt="" className="w-12 h-12 object-cover rounded-md border border-brand-border" />
                  <span className="text-3 flex-1 truncate">{url}</span>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => removeImage(idx)}>删除</button>
                </div>
              ))}
              {form.mainImages.length === 0 && <span className="text-3 text-xs">还没加图片</span>}
            </div>
          </div>
        </div>

        {/* 配方：每做 1 份消耗哪些耗材各多少；订单支付后按 qty × 数量自动扣料 */}
        <div className="card-head"><h3>配方（耗材消耗）</h3><span className="text-3">选填；订单支付后自动扣料，不配则不扣</span></div>
        <div className="p-5">
          {recipe.map((r, idx) => (
            <div className="row gap-2 items-center mb-2" key={idx}>
              <Select
                className="w-[200px]"
                value={r.materialId || ''}
                onChange={(v) => {
                  const next = recipe.slice();
                  next[idx] = { ...next[idx], materialId: Number(v) };
                  setRecipe(next);
                  setDirty(true);
                }}
                placeholder="选择耗材…"
                options={materials.map((m: any) => ({
                  value: String(m.id),
                  label: `${m.name}（${m.unit}）${m.isActive ? '' : '（已停用）'}`,
                  disabled: !m.isActive && Number(r.materialId) !== Number(m.id),
                }))}
                aria-label="耗材"
              />
              <span className="text-3">每份耗</span>
              <input
                className="input w-[110px]"
                value={r.qtyPerUnit}
                onChange={(e) => {
                  const next = recipe.slice();
                  next[idx] = { ...next[idx], qtyPerUnit: e.target.value };
                  setRecipe(next);
                  setDirty(true);
                }}
                placeholder="如：0.25"
              />
              <Select
                className="w-[120px]"
                value={String(r.temp || 0)}
                onChange={(v) => {
                  const next = recipe.slice();
                  next[idx] = { ...next[idx], temp: Number(v) };
                  setRecipe(next);
                  setDirty(true);
                }}
                options={recipeTempOptionsFor(Number(r.temp) || 0)}
                aria-label="温度"
              />
              <span className="text-3 whitespace-nowrap">
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={r.scene === 1}
                    onChange={(e) => {
                      const next = recipe.slice();
                      next[idx] = { ...next[idx], scene: e.target.checked ? 1 : 0 };
                      setRecipe(next);
                      setDirty(true);
                    }}
                  />
                  仅外带（包装）
                </label>
              </span>
              <button type="button" className="btn btn-sm btn-ghost is-danger" onClick={() => applyRecipe(recipe.filter((_, i) => i !== idx))}>删除</button>
            </div>
          ))}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => applyRecipe([...recipe, { materialId: 0, qtyPerUnit: '', scene: 0, temp: 0 }])}>
            + 添加耗材
          </button>
          {materials.length === 0 && <p className="text-3 text-xs mt-1">还没有耗材，先到「耗材管理」新建（如：牛奶 / L）。</p>}
          <p className="text-3 text-xs mt-1">勾选「仅外带」的包装耗材（纸杯/打包袋等），只在打包/外卖单扣，堂食不扣。原料（牛奶/咖啡豆）保持不勾，任何单都扣。</p>
          <p className="text-3 text-xs mt-1">温度选「全部温度」= 基础量（冰热都扣）；再添一行「仅冰」= 冰款额外多扣的量。例如拿铁：牛奶 0.20 全部温度 + 0.05 仅冰 → 冰的扣 0.25、热的扣 0.20。</p>
        </div>
        <div className="form-actions-sticky">
          <button className="btn btn-ghost" type="button" onClick={() => nav(listPath())}>返回列表</button>
          <button className="btn" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
      {toast}
      <ImagePicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onPick={onPickImage}
        sub="products"
        title="从已上传商品图选择"
      />
    </div>
  );
};

export default ProductForm;
