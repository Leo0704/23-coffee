import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { adminApi } from '../api';
import ImagePicker from '../components/ImagePicker';
import { useShopId } from '../store/useShopId';

const WorkForm = () => {
  const { id } = useParams();
  const nav = useNavigate();
  const isEdit = Boolean(id);
  const shopId = useShopId();
  const [form, setForm] = useState<any>({
    title: '', subtitle: '', cover: '', images: [], story: '', tags: '',
    workDate: '', sortOrder: 0, priceYuan: '', productId: '',
  });
  const [products, setProducts] = useState<any[]>([]);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [imagesPickerOpen, setImagesPickerOpen] = useState(false);

  useEffect(() => {
    adminApi.listProducts().then((d: any) => setProducts(d || [])).catch(() => {});
  }, []);

  useEffect(() => {
    if (isEdit) {
      adminApi.listWorks().then((list: any) => {
        const w = (list || []).find((x: any) => x.id === Number(id));
        if (w) setForm({
          title: w.title, subtitle: w.subtitle || '', cover: w.cover || '',
          images: w.images || [], story: w.story || '', tags: (w.tags || []).join(','),
          workDate: w.workDate?.slice(0, 10) || '', sortOrder: w.sortOrder,
          priceYuan: w.priceCents ? (w.priceCents / 100).toString() : '',
          productId: w.productId ? String(w.productId) : '',
        });
      }).catch(() => {});
    }
  }, [id, isEdit, shopId]);

  const update = (field: string, value: any) => setForm({ ...form, [field]: value });

  const addImage = (url: string) => {
    setForm({ ...form, images: [...(form.images || []), url] });
  };
  const removeImage = (idx: number) => {
    setForm({ ...form, images: (form.images || []).filter((_: any, i: number) => i !== idx) });
  };

  const submit = async (e: any) => {
    e.preventDefault();
    const payload: any = {
      title: form.title,
      subtitle: form.subtitle || undefined,
      cover: form.cover || undefined,
      images: (form.images || []).length > 0 ? form.images : undefined,
      story: form.story || undefined,
      tags: form.tags ? String(form.tags).split(',').map((s: string) => s.trim()).filter(Boolean) : [],
      workDate: form.workDate || undefined,
      sortOrder: Number(form.sortOrder) || 0,
    };
    if (form.priceYuan !== '') payload.priceCents = Math.round(Number(form.priceYuan) * 100);
    if (form.productId !== '') payload.productId = Number(form.productId);
    else if (isEdit) payload.productId = null;
    if (isEdit) await adminApi.updateWork(Number(id), payload);
    else await adminApi.createWork(shopId, payload);
    nav('/works');
  };

  return (
    <div>
      <div className="page-title"><h2>{isEdit ? '编辑作品' : '新增作品'}</h2></div>
      <form className="card form-card" onSubmit={submit}>
        <div className="card-head"><h3>作品信息</h3></div>
        <div className="p-5">
          <div className="form-row"><label>作品名 *</label><input value={form.title} onChange={(e) => update('title', e.target.value)} required /></div>
          <div className="form-row"><label>副标题</label><input value={form.subtitle} onChange={(e) => update('subtitle', e.target.value)} placeholder="一句话介绍" /></div>
          <div className="form-row"><label>价格（元，可选）</label><input type="number" step="0.01" value={form.priceYuan} onChange={(e) => update('priceYuan', e.target.value)} placeholder="显示在小程序作品页" /></div>
          <div className="form-row"><label>关联商品（「可同款定制」跳转目标）</label>
            <select value={form.productId} onChange={(e) => update('productId', e.target.value)}>
              <option value="">不关联（仅展示）</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isActive ? '' : '（已下架）'}</option>)}
            </select>
          </div>
          <div className="form-row"><label>封面图 URL</label>
            <div className="row gap-2">
              <input value={form.cover} onChange={(e) => update('cover', e.target.value)} />
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCoverPickerOpen(true)}>从已上传选择</button>
            </div>
            {form.cover && <img src={form.cover} alt="" className="w-20 h-20 object-cover rounded-md mt-2 border border-brand-border" />}
          </div>
          <div className="form-row"><label>作品多图（多角度）</label>
            <div className="row mb-2 gap-2">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setImagesPickerOpen(true)}>+ 从已上传选择</button>
              <span className="text-3 text-xs">已选 {form.images?.length || 0} 张</span>
            </div>
            <div className="row flex-wrap gap-2">
              {(form.images || []).map((url: string, idx: number) => (
                <div key={idx} className="relative">
                  <img src={url} alt="" className="w-24 h-24 object-cover rounded-md border border-brand-border" />
                  <button
                    type="button"
                    onClick={() => removeImage(idx)}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-brand-error text-white border-none cursor-pointer text-xs leading-none flex items-center justify-center"
                  >×</button>
                </div>
              ))}
            </div>
          </div>
          <div className="form-row"><label>作品日期</label><input type="date" value={form.workDate} onChange={(e) => update('workDate', e.target.value)} /></div>
          <div className="form-row"><label>标签（逗号分隔）</label><input value={form.tags} onChange={(e) => update('tags', e.target.value)} placeholder="春日,慕斯,樱花" /></div>
          <div className="form-row"><label>排序（越小越靠前，0 = 主视觉）</label><input type="number" value={form.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
          <div className="form-row"><label>创作故事</label><textarea value={form.story} onChange={(e) => update('story', e.target.value)} rows={6} placeholder="这只蛋糕背后的故事：客人的需求、试过的配方、最后的结果。" /></div>
          <div className="form-actions">
            <button className="btn" type="submit">保存</button>
            <button className="btn btn-ghost" type="button" onClick={() => nav('/works')}>取消</button>
          </div>
        </div>
      </form>
      <ImagePicker
        open={coverPickerOpen}
        onClose={() => setCoverPickerOpen(false)}
        onPick={(u) => update('cover', u)}
        sub="works"
        title="从已上传作品图选择（封面）"
      />
      <ImagePicker
        open={imagesPickerOpen}
        onClose={() => setImagesPickerOpen(false)}
        onPick={addImage}
        sub="works"
        title="从已上传作品图选择（多角度）"
      />
    </div>
  );
};

export default WorkForm;
