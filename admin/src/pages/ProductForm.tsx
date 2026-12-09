import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { adminApi } from '../api';
import ImagePicker from '../components/ImagePicker';
import Select from '../components/Select';
import { useToast } from '../components/Toast';
import { useUnsavedGuard } from '../utils/useUnsavedGuard';
import { isCoffeeBeanMaterialName } from '../utils/coffeeBeanMaterial';

interface SpecItem { name: string; desc?: string; price: number; priceYuan: string }

// 分类模板 → 商品级卖法预填（仅新建时用；编辑存量商品不套模板，商品页字段是权威值）
function templateFromCat(cat: any) {
  return {
    drink: Number(cat?.sugarIce) === 1 ? 1 : 0,
    stockMode: Number(cat?.madeNow) === 1 ? 1 : 2,
    preorder: Number(cat?.preorder) === 1 ? 1 : 0,
    contactOnly: Number(cat?.contactOnly) === 1 ? 1 : 0,
  };
}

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
    // 商品级卖法（权威值）：drink 1=饮品；stockMode 1=现做不限量 2=记库存；dailyQuota 记库存的每日定额
    drink: 0, stockMode: 2, preorder: 0, contactOnly: 0, dailyQuota: '',
    // 商品级饮品选项：0=不分 1=只有冰 2=冰热都有 3=只有热；cupSize/beanOption 1=开
    tempOption: 2, cupSize: 1, beanOption: 0,
  });
  const [specs, setSpecs] = useState<SpecItem[]>([]);
  // 配方：该商品每做 1 份消耗哪些耗材各多少；scene 1=仅外带(包装，堂食不计)；temp 0=所有温度 1=仅热 2=仅冰
  const [recipe, setRecipe] = useState<{ materialId: number; qtyPerUnit: string; scene: number; temp: number }[]>([]);
  const [materials, setMaterials] = useState<any[]>([]);
  const [catTree, setCatTree] = useState<any[]>([]);
  // 店铺全局饮品配置（大杯加价/豆名）：商品页据此提示本商品的杯型/豆子开关是否真的生效
  const [shopCfg, setShopCfg] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [imgUrl, setImgUrl] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const { flash, node: toast } = useToast();

  useEffect(() => {
    adminApi.listCategories().then((d: any) => {
      const tree = d || [];
      setCatTree(tree);
      // 新建且已预选分类时按分类模板预填卖法（商品页上看得见、可改；编辑存量不套模板）
      if (!isEdit) {
        const cid = Number(sp.get('sub'));
        const cat = tree.flatMap((p: any) => [p, ...(p.children || [])]).find((c: any) => Number(c.id) === cid);
        if (cat) setForm((f: any) => ({ ...f, ...templateFromCat(cat) }));
      }
    }).catch(() => {});
    adminApi.getShop().then((d: any) => setShopCfg(d || null)).catch(() => {});
    // 停用的耗材也要带上：否则老配方行会显示成空白下拉框，看着像配方丢了。
    // 例外：咖啡豆不进耗材配方，存量豆耗材不进下拉（后端列表/配方回显/扣料同口径拦截）
    adminApi.listMaterials().then((d: any) => setMaterials((d || []).filter((m: any) => !isCoffeeBeanMaterialName(m?.name)))).catch(() => {});
    if (isEdit) {
      adminApi.getProduct(Number(id)).then((p: any) => {
        setForm({
          name: p.name, categoryId: p.categoryId ?? '',
          description: p.description || '', mainImages: p.mainImages || [],
          basePrice: p.basePrice / 100,
          sortOrder: p.sortOrder,
          freeCupEligible: Number(p.freeCupEligible) === 1 ? 1 : 0,
          drink: Number(p.sugarIce) === 1 ? 1 : 0,
          stockMode: p.stockMode != null ? (Number(p.stockMode) === 1 ? 1 : 2) : p.stock == null ? 1 : 2,
          preorder: Number(p.preorder) === 1 ? 1 : 0,
          contactOnly: Number(p.contactOnly) === 1 ? 1 : 0,
          dailyQuota: p.dailyQuota ?? '',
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
          setRecipe((r || []).filter((x: any) => !isCoffeeBeanMaterialName(x?.name)).map((x: any) => ({ materialId: x.materialId, qtyPerUnit: String(x.qtyPerUnit), scene: Number(x.scene) === 1 ? 1 : 0, temp: Number(x.temp) === 1 || Number(x.temp) === 2 ? Number(x.temp) : 0 })));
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
    const counted = Number(form.stockMode) !== 1;
    if (counted && (form.dailyQuota === '' || form.dailyQuota == null)) {
      flash('记库存要填每日定额（或改选现做不限量）');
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
      drink: isDrink ? 1 : 0,
      stockMode: Number(form.stockMode) === 1 ? 1 : 2,
      preorder: Number(form.preorder) === 1 ? 1 : 0,
      contactOnly: Number(form.contactOnly) === 1 ? 1 : 0,
      dailyQuota: counted ? Math.max(0, Math.floor(Number(form.dailyQuota)) || 0) : undefined,
      tempOption: isDrink ? Number(form.tempOption) || 0 : 0,
      cupSize: useCup ? 1 : 0,
      beanOption: isDrink && Number(form.beanOption) === 1 ? 1 : 0,
    };
    // 库存不在此维护：商品库存统一在「库存管理」页调整
    // 配方行只保留有效行：选了耗材且数量 > 0；咖啡豆耗材一律剔除（不进配方）
    const cleanRecipe = recipe
      .filter((r) => r.materialId > 0 && Number(r.qtyPerUnit) > 0 && !isCoffeeBeanMaterialName(materials.find((m: any) => Number(m.id) === Number(r.materialId))?.name))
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

  const findCatById = (cid: number) => {
    if (!cid) return null;
    for (const parent of catTree) {
      if (Number(parent.id) === cid) return parent;
      const child = (parent.children || []).find((c: any) => Number(c.id) === cid);
      if (child) return child;
    }
    return null;
  };
  // 所选分类只决定菜单归属与星期供应；是不是饮品由商品自己的 drink 字段决定
  const selectedCat = findCatById(Number(form.categoryId));
  const isDrink = Number(form.drink) === 1;

  // 顶部摘要条用：本商品实际卖法（商品级字段）+ 店铺全局依赖是否就绪；星期仍来自所属分类
  const beanGlobalReady = !!String(shopCfg?.bean1Name || '').trim() && !!String(shopCfg?.bean2Name || '').trim();
  const cupGlobalReady = Number(shopCfg?.largeCupExtra) > 0;
  const beanWarn = isDrink && Number(form.beanOption) === 1 && shopCfg && !beanGlobalReady;
  const cupWarn = isDrink && Number(form.cupSize) === 1 && shopCfg && !cupGlobalReady;
  const weekdayLabel = selectedCat?.weekday == null ? null : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][Number(selectedCat.weekday)];

  // 换分类：新建时按新分类模板预填卖法（看得见、可改）；编辑存量只换归属，卖法保持商品自己的设置
  const onCategoryChange = (v: string) => {
    const nextCat = findCatById(Number(v));
    if (!isEdit && nextCat) {
      setForm({ ...form, categoryId: v, ...templateFromCat(nextCat) });
      setDirty(true);
    } else {
      update('categoryId', v);
    }
  };

  // 商品类型开关：跨类型会连带清饮品项/规格（后端保存时归一），切换前说清并确认
  const onKindChange = (checked: boolean) => {
    if (!checked && (Number(form.tempOption) !== 0 || Number(form.cupSize) === 1 || Number(form.beanOption) === 1)) {
      if (!confirm('改成普通商品后，冰热/杯型/豆子的已有设置保存时会清零。确定吗？')) return;
    }
    if (checked && specs.length > 0) {
      if (!confirm('改成饮品后，自定义规格不再在本页编辑；若开启统一杯型，保存时规格会被清掉。确定吗？')) return;
    }
    update('drink', checked ? 1 : 0);
  };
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
        <button type="submit" form="product-form" className="btn" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
      </div>
      <form id="product-form" className="card form-card card-flush product-form" onSubmit={submit}>
        {/* 卖法摘要：商品级卖法字段 + 所属分类星期 + 全局依赖状态，本页一眼看全 */}
        <div className="sell-summary">
          <span className="sell-summary-t">当前卖法</span>
          <span className="row gap-1 flex-wrap">
            <span className={'tag ' + (isDrink ? '' : 'tag-gray')}>{isDrink ? '饮品' : '普通商品'}</span>
            <span className={'tag ' + (Number(form.stockMode) === 1 ? 'tag-warning' : 'tag-gray')}>
              {Number(form.stockMode) === 1 ? '现做（不记件数）' : form.dailyQuota !== '' && form.dailyQuota != null ? `记库存（定额 ${form.dailyQuota} 件）` : '记库存（定额去库存管理页）'}
            </span>
            {Number(form.preorder) === 1 && <span className="tag">需提前预约</span>}
            {Number(form.contactOnly) === 1 && <span className="tag tag-gray">仅联系定制</span>}
            {weekdayLabel && <span className="tag tag-warning">只在{weekdayLabel}取货</span>}
            <span className={'tag ' + (recipe.filter((r) => r.materialId > 0).length ? 'tag-success' : 'tag-warning')} title={recipe.length ? '' : '没配配方卖出去不会自动扣耗材'}>
              {recipe.filter((r) => r.materialId > 0).length ? `配方 ${recipe.filter((r) => r.materialId > 0).length} 项` : '未配配方'}
            </span>
            {!selectedCat && <span className="text-3">还没选分类（商品必须挂小分类）</span>}
          </span>
          {beanWarn && (
            <div className="sell-warn">
              豆子选项开着，但店铺设置里两个豆名还没填齐，顾客端不会出现选豆——<Link to="/shop#beans" className="underline">去填豆子品种</Link>
            </div>
          )}
          {cupWarn && (
            <div className="sell-warn">
              杯型开着，但店铺设置的大杯加价还是 0，顾客端不会出现大杯——<Link to="/shop#cup" className="underline">去填大杯加价</Link>
            </div>
          )}
        </div>
        <div className="card-head"><h3>产品信息</h3></div>
        <div className="p-5">
          <div className="form-grid">
          <div className="form-row"><label>名称 *</label><input value={form.name} onChange={(e) => update('name', e.target.value)} required /></div>
          <div className="form-row"><label>分类 *</label>
            <Select
              value={form.categoryId}
              onChange={onCategoryChange}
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
        </div>

        {/* 商品级卖法：类型/销售方式/预约/仅联系都在商品页定；新建时已按所选分类模板预填，可逐个改 */}
        <div className="card-head"><h3>销售方式</h3></div>
        <div className="p-5">
          <div className="option-grid">
            <div className="form-row">
              <label>商品类型</label>
              <label className="check-row check-card">
                <input type="checkbox" checked={isDrink} onChange={(e) => onKindChange(e.target.checked)} />
                <span className="check-copy">
                  <span className="check-title">这是饮品</span>
                  <span className="check-desc">勾选后可设冰热/杯型/豆子，顾客可选糖度</span>
                </span>
              </label>
            </div>
            <div className="form-row">
              <label>销售方式</label>
              <Select
                value={String(Number(form.stockMode) === 1 ? 1 : 2)}
                onChange={(v) => update('stockMode', Number(v))}
                options={[
                  { value: '1', label: '现做（不限量，不记件数）' },
                  { value: '2', label: '记库存（设每日定额，卖完售罄）' },
                ]}
                aria-label="销售方式"
              />
            </div>
            <div className="form-row">
              <label>下单方式</label>
              <label className="check-row check-card">
                <input type="checkbox" checked={Number(form.preorder) === 1} onChange={(e) => update('preorder', e.target.checked ? 1 : 0)} />
                <span className="check-copy">
                  <span className="check-title">需提前预约</span>
                  <span className="check-desc">顾客要选日期，适合备料/定制类</span>
                </span>
              </label>
            </div>
            <div className="form-row">
              <label>&nbsp;</label>
              <label className="check-row check-card">
                <input type="checkbox" checked={Number(form.contactOnly) === 1} onChange={(e) => update('contactOnly', e.target.checked ? 1 : 0)} />
                <span className="check-copy">
                  <span className="check-title">仅联系定制</span>
                  <span className="check-desc">顾客不能在线下单，只能联系店主</span>
                </span>
              </label>
            </div>
          </div>
          {Number(form.stockMode) !== 1 && (
            <div className="form-row mt-3">
              <label>每日定额（件） *</label>
              <input type="number" min={0} value={form.dailyQuota} onChange={(e) => update('dailyQuota', e.target.value)} placeholder="如：20（开门时按此补回当日余量）" />
              <p className="text-3 mt-1">当天卖剩多少、临时售罄/上架在「库存管理」页改；这里填的是每天的定额。</p>
            </div>
          )}
        </div>

        {isDrink ? (
          <>
            <div className="card-head"><h3>饮品选项</h3></div>
            <div className="p-5">
              <div className="option-grid">
                <div className="form-row">
                  <label>冰热</label>
                  <Select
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
                </div>
                <div className="form-row">
                  <label>杯型</label>
                  <label className="check-row check-card">
                    <input type="checkbox" checked={Number(form.cupSize) === 1} onChange={(e) => update('cupSize', e.target.checked ? 1 : 0)} />
                    <span className="check-copy">
                      <span className="check-title">可选「标准杯 / 大杯」</span>
                      <span className="check-desc">大杯按「店铺设置」里的统一加价</span>
                    </span>
                  </label>
                </div>
                <div className="form-row">
                  <label>豆子</label>
                  <label className="check-row check-card">
                    <input type="checkbox" checked={Number(form.beanOption) === 1} onChange={(e) => update('beanOption', e.target.checked ? 1 : 0)} />
                    <span className="check-copy">
                      <span className="check-title">顾客可选豆子</span>
                      <span className="check-desc">两个豆名都填齐后才会出现选择</span>
                    </span>
                  </label>
                  <p className="text-3 mt-1"><Link to="/shop#beans" className="underline">去填豆子品种</Link></p>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="p-5">
            <div className="form-row"><label>规格（尺寸/大小，选填）</label>
              {specs.length > 0 ? (
                <div>
                  {specs.map((s, idx) => (
                    <div key={idx} className="row mt-1 items-center gap-2 flex-wrap">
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
                </div>
              )}
            </div>
          </div>
        )}

        <div className="card-head"><h3>会员权益</h3></div>
        <div className="p-5">
          <div className="form-row">
            <label className="check-row check-card">
              <input
                type="checkbox"
                checked={Number(form.freeCupEligible) === 1}
                onChange={(e) => update('freeCupEligible', e.target.checked ? 1 : 0)}
              />
              <span className="check-copy">
                <span className="check-title">会员免费杯可抵扣这一件</span>
                <span className="check-desc">勾选后，会员的免费杯可以抵扣这一件商品（每杯按设置封顶，超出补差）</span>
              </span>
            </label>
          </div>
        </div>

        <div className="card-head"><h3>详情与图片</h3></div>
        <div className="p-5">
          <div className="form-row"><label>详情</label><textarea value={form.description} onChange={(e) => update('description', e.target.value)} rows={4} /></div>
          <div className="form-row"><label>图片</label>
            <div className="row gap-2 flex-wrap">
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
        <div className="card-head"><h3>配方（耗材消耗）</h3></div>
        <div className="p-5">
          <p className="text-3 mt-0">
            做 1 份这个商品，要用掉多少耗材；顾客付款后系统按「数量 × 每份用量」自动扣。
            没有配方也能卖，只是不会自动扣料。
          </p>
          {recipe.length > 0 && (
            <div className="recipe-head">
              <span>耗材</span>
              <span>每份用量</span>
              <span>适用温度</span>
              <span>场景</span>
              <span />
            </div>
          )}
          {recipe.map((r, idx) => {
            const mat = materials.find((m: any) => Number(m.id) === Number(r.materialId));
            return (
              <div className="recipe-row" key={idx}>
                <Select
                  className="w-full"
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
                <div className="recipe-qty">
                  <input
                    className="input"
                    value={r.qtyPerUnit}
                    onChange={(e) => {
                      const next = recipe.slice();
                      next[idx] = { ...next[idx], qtyPerUnit: e.target.value };
                      setRecipe(next);
                      setDirty(true);
                    }}
                    placeholder="如 0.25"
                    aria-label="每份用量"
                  />
                  <span className="recipe-unit">{mat?.unit || ''}</span>
                </div>
                {isDrink && Number(form.tempOption) !== 0 ? (
                  <Select
                    className="w-full"
                    value={String(r.temp || 0)}
                    onChange={(v) => {
                      const next = recipe.slice();
                      next[idx] = { ...next[idx], temp: Number(v) };
                      setRecipe(next);
                      setDirty(true);
                    }}
                    options={recipeTempOptionsFor(Number(r.temp) || 0)}
                    aria-label="适用温度"
                  />
                ) : (
                  <span className="recipe-fixed">不区分温度</span>
                )}
                <label className="recipe-scene" title="纸杯、杯盖、打包袋这类包装才勾；牛奶等原料不勾">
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
                  仅外带（纸杯/包装）
                </label>
                <button type="button" className="btn btn-sm btn-ghost is-danger" onClick={() => applyRecipe(recipe.filter((_, i) => i !== idx))}>删除</button>
              </div>
            );
          })}
          {recipe.length === 0 && (
            <p className="text-3">还没有配方。点下面「添加一行配方」，选耗材和用量（例如：牛奶，0.25L）。咖啡豆不进配方——豆子只在「店铺设置」选品种/加价。</p>
          )}
          <button type="button" className="btn btn-sm btn-ghost mt-2" onClick={() => applyRecipe([...recipe, { materialId: 0, qtyPerUnit: '', scene: 0, temp: 0 }])}>
            + 添加一行配方
          </button>
          <p className="text-3 text-xs mt-2">
            温度：只有「冰款和热款用量不同」时才需要分开配，否则保持「全部温度」。
            场景：牛奶等原料不勾；纸杯/杯盖/打包袋才勾「仅外带」。
          </p>
          {materials.length === 0 && <p className="text-3 text-xs mt-1">还没有耗材，先到「耗材管理」新建（如：牛奶 / L）。</p>}
        </div>
        <div className="form-actions-footer">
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
