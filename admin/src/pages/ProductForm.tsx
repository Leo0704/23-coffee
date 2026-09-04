import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { adminApi } from '../api';
import ImagePicker from '../components/ImagePicker';
import { useShopId } from '../store/useShopId';
import { ingCategoryOptions } from '../utils/format';

const ProductForm = () => {
  const { id } = useParams();
  const nav = useNavigate();
  const isEdit = Boolean(id);
  const shopId = useShopId();
  const [form, setForm] = useState<any>({
    name: '', categoryId: '', subtitle: '', description: '', mainImages: [], basePrice: 0,
    stock: null, specType: 1, specConfig: null, allergens: [], sortOrder: 0, contactOnly: 0,
    calorieTotal: '', caloriePer100g: '', weightGrams: '',
  });
  const [catTree, setCatTree] = useState<any[]>([]);
  const [imgUrl, setImgUrl] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  // 用料清单
  const [ingredients, setIngredients] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [showNewIng, setShowNewIng] = useState(false);
  const [newIng, setNewIng] = useState<any>({ name: '', category: 1, brand: '' });

  useEffect(() => {
    adminApi.listCategories().then((d: any) => setCatTree(d || [])).catch(() => {});
    if (isEdit) {
      adminApi.getProduct(Number(id)).then((p: any) => {
        setForm({
          name: p.name, categoryId: p.categoryId ?? '', subtitle: p.subtitle || '',
          description: p.description || '', mainImages: p.mainImages || [],
          basePrice: p.basePrice / 100, stock: p.stock, specType: p.specType,
          specConfig: p.specConfig ? JSON.stringify(p.specConfig, null, 2) : '',
          allergens: (p.allergens || []).join(','), sortOrder: p.sortOrder, contactOnly: p.contactOnly ?? 0,
          calorieTotal: p.calorieTotal ?? '', caloriePer100g: p.caloriePer100g ?? '', weightGrams: p.weightGrams ?? '',
        });
        setItems((p.ingredients || []).map((g: any) => ({ ingredientId: g.id, qty: g.qty ?? '', unit: g.unit || '' })));
      }).catch(() => {});
    }
  }, [id, isEdit]);

  useEffect(() => {
    if (shopId) adminApi.listIngredients(shopId).then((d: any) => setIngredients(d || [])).catch(() => {});
  }, [shopId]);

  const update = (field: string, value: any) => setForm({ ...form, [field]: value });

  const addImage = () => {
    if (!imgUrl.trim()) return;
    setForm({ ...form, mainImages: [...form.mainImages, imgUrl] });
    setImgUrl('');
  };

  const removeImage = (idx: number) => {
    setForm({ ...form, mainImages: form.mainImages.filter((_: any, i: number) => i !== idx) });
  };

  const onPickImage = (url: string) => {
    setForm({ ...form, mainImages: [...form.mainImages, url] });
  };

  const updateItem = (idx: number, field: string, value: any) => {
    setItems(items.map((it, i) => (i === idx ? { ...it, [field]: value } : it)));
  };

  const saveNewIng = async () => {
    if (!newIng.name.trim() || !shopId) return;
    const created: any = await adminApi.createIngredient(shopId, {
      name: newIng.name.trim(),
      category: Number(newIng.category),
      brand: newIng.brand.trim() || undefined,
    });
    const list: any = await adminApi.listIngredients(shopId);
    setIngredients(list || []);
    setItems([...items, { ingredientId: created.id, qty: '', unit: '' }]);
    setNewIng({ name: '', category: 1, brand: '' });
    setShowNewIng(false);
  };

  const submit = async (e: any) => {
    e.preventDefault();
    const payload = {
      ...form,
      basePrice: Math.round(Number(form.basePrice) * 100),
      stock: form.stock === '' ? null : Number(form.stock),
      specConfig: form.specConfig ? JSON.parse(form.specConfig) : null,
      allergens: form.allergens ? String(form.allergens).split(',').map((s: string) => s.trim()).filter(Boolean) : [],
      sortOrder: Number(form.sortOrder),
      calorieTotal: form.calorieTotal === '' ? null : Number(form.calorieTotal),
      caloriePer100g: form.caloriePer100g === '' ? null : Number(form.caloriePer100g),
      weightGrams: form.weightGrams === '' ? null : Number(form.weightGrams),
      subCategory: undefined,
      category: 0, // 旧编码列已废弃，填 0 占位（新代码读 categoryId）
      categoryId: form.categoryId === '' || form.categoryId == null ? undefined : Number(form.categoryId),
    };
    const ingItems = items
      .filter((it) => Number(it.ingredientId))
      .map((it) => ({
        ingredientId: Number(it.ingredientId),
        qty: it.qty === '' || it.qty == null ? undefined : Number(it.qty),
        unit: it.unit || undefined,
      }));
    if (isEdit) {
      await adminApi.updateProduct(Number(id), payload);
      await adminApi.setProductIngredients(Number(id), ingItems);
    } else {
      const created: any = await adminApi.createProduct(payload);
      if (created?.id && ingItems.length) await adminApi.setProductIngredients(created.id, ingItems);
    }
    nav('/products');
  };

  return (
    <div>
      <div className="page-title"><h2>{isEdit ? '编辑产品' : '新增产品'}</h2></div>
      <form className="card form-card" onSubmit={submit}>
        <div className="card-head"><h3>产品信息</h3></div>
        <div className="p-5">
          <div className="form-row"><label>名称 *</label><input value={form.name} onChange={(e) => update('name', e.target.value)} required /></div>
          <div className="form-row"><label>分类 *</label>
            <select value={form.categoryId} onChange={(e) => update('categoryId', e.target.value)}>
              <option value="">请选择分类</option>
              {catTree.map((parent) => (
                (parent.children || []).filter((c: any) => c.isActive).length
                  ? (
                    <optgroup key={parent.id} label={parent.name}>
                      {(parent.children || []).filter((c: any) => c.isActive).map((c: any) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </optgroup>
                  )
                  : parent.isActive && (
                    <option key={parent.id} value={parent.id}>{parent.name}（顶层）</option>
                  )
              ))}
            </select>
            <p className="text-3 mt-1">分类在「分类管理」里维护；没有合适的分类？去左侧「分类管理」新增</p>
          </div>
          <div className="form-row"><label>副标题</label><input value={form.subtitle} onChange={(e) => update('subtitle', e.target.value)} /></div>
          <div className="form-row"><label>价格（元） *</label><input type="number" step="0.01" value={form.basePrice} onChange={(e) => update('basePrice', e.target.value)} required /></div>
          <div className="form-row"><label>库存（空=按日产能）</label><input type="number" value={form.stock ?? ''} onChange={(e) => update('stock', e.target.value)} /></div>
          <div className="form-row"><label>排序</label><input type="number" value={form.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
          <div className="form-row"><label>规格类型</label>
            <select value={form.specType} onChange={(e) => update('specType', Number(e.target.value))}>
              <option value={1}>无规格</option>
              <option value={2}>多规格</option>
            </select>
          </div>
          <div className="form-row">
            <label>下单方式</label>
            <select value={form.contactOnly ? 1 : 0} onChange={(e) => update('contactOnly', Number(e.target.value))}>
              <option value={0}>正常下单结算</option>
              <option value={1}>仅联系下单（详情页显示联系老板，不结算；适合来图定制）</option>
            </select>
          </div>
          <div className="form-row"><label>规格配置（JSON）</label><textarea value={form.specConfig} onChange={(e) => update('specConfig', e.target.value)} rows={4} placeholder='[{"name":"6寸","price":12800}]' /></div>
          <div className="form-row"><label>过敏原（逗号分隔）</label><input value={form.allergens} onChange={(e) => update('allergens', e.target.value)} placeholder="鸡蛋,牛奶,坚果" /></div>
          <div className="form-row"><label>热量（kcal/个）</label><input type="number" value={form.calorieTotal} onChange={(e) => update('calorieTotal', e.target.value)} placeholder="如：2400（显示在小程序「食材小档案」）" /></div>
          <div className="form-row"><label>热量（kcal/100g）</label><input type="number" value={form.caloriePer100g} onChange={(e) => update('caloriePer100g', e.target.value)} placeholder="如：320" /></div>
          <div className="form-row"><label>重量（克）</label><input type="number" value={form.weightGrams} onChange={(e) => update('weightGrams', e.target.value)} placeholder="如：900" /></div>
          <div className="form-row"><label>详情</label><textarea value={form.description} onChange={(e) => update('description', e.target.value)} rows={4} /></div>
          <div className="form-row"><label>图片</label>
            <div className="row gap-2">
              <input value={imgUrl} onChange={(e) => setImgUrl(e.target.value)} placeholder="图片 URL" />
              <button type="button" className="btn btn-sm" onClick={addImage}>添加</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPickerOpen(true)}>从已上传选择</button>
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
          <div className="form-row"><label>用料清单（小程序商品页“原料溯源”板块）</label>
            {items.map((it: any, idx: number) => (
              <div key={idx} className="row mt-1 items-center gap-2">
                <select value={it.ingredientId} onChange={(e) => updateItem(idx, 'ingredientId', Number(e.target.value))}>
                  <option value={0}>选择原料</option>
                  {ingredients.map((g) => <option key={g.id} value={g.id}>{g.name}{g.brand ? ` · ${g.brand}` : ''}</option>)}
                </select>
                <input type="number" step="0.01" value={it.qty} onChange={(e) => updateItem(idx, 'qty', e.target.value)} placeholder="用量" className="w-24" />
                <input value={it.unit} onChange={(e) => updateItem(idx, 'unit', e.target.value)} placeholder="单位，如 克" className="w-24" />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setItems(items.filter((_: any, i: number) => i !== idx))}>删除</button>
              </div>
            ))}
            <div className="row mt-2 gap-2">
              <button type="button" className="btn btn-sm" onClick={() => setItems([...items, { ingredientId: 0, qty: '', unit: '' }])}>+ 添加用料</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowNewIng(!showNewIng)}>新建原料</button>
            </div>
            {showNewIng && (
              <div className="row mt-2 items-center gap-2">
                <input value={newIng.name} onChange={(e) => setNewIng({ ...newIng, name: e.target.value })} placeholder="原料名，如 动物奶油" />
                <select value={newIng.category} onChange={(e) => setNewIng({ ...newIng, category: Number(e.target.value) })}>
                  {ingCategoryOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                <input value={newIng.brand} onChange={(e) => setNewIng({ ...newIng, brand: e.target.value })} placeholder="品牌（可不填）" />
                <button type="button" className="btn btn-sm" onClick={saveNewIng}>保存原料</button>
              </div>
            )}
            {items.length === 0 && <div className="text-3 text-xs mt-1">不配用料也可以，小程序上会隐藏这个板块</div>}
          </div>
          <div className="form-actions">
            <button className="btn" type="submit">保存</button>
            <button className="btn btn-ghost" type="button" onClick={() => nav('/products')}>取消</button>
          </div>
        </div>
      </form>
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
