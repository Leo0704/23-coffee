import { useEffect, useState } from 'react';
import { adminApi } from '../api';

const Shop = () => {
  const [shop, setShop] = useState<any>({});
  const [saved, setSaved] = useState(false);
  useEffect(() => { adminApi.getShop().then(setShop).catch(() => {}); }, []);

  const update = (field: string, value: any) => setShop({ ...shop, [field]: value });

  const numOrUndefined = (v: any) => {
    if (v === '' || v == null) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };

  const submit = async (e: any) => {
    e.preventDefault();
    await adminApi.updateShop({
      name: shop.name,
      cover: shop.cover,
      logo: shop.logo || undefined,
      bio: shop.bio,
      story: shop.story || undefined,
      city: shop.city || undefined,
      address: shop.address,
      contactPhone: shop.contactPhone,
      minBookHours: Number(shop.minBookHours || 24),
      deliveryRadiusKm: numOrUndefined(shop.deliveryRadiusKm),
      deliveryFeePerKm: numOrUndefined(shop.deliveryFeePerKm),
      minDeliveryAmount: numOrUndefined(shop.minDeliveryAmount),
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div>
      <div className="page-title"><h2>店铺设置</h2></div>
      <form className="card form-card" onSubmit={submit}>
        <div className="card-head"><h3>店铺信息</h3></div>
        <div className="p-5">
          <div className="form-row"><label>店名</label><input value={shop.name || ''} onChange={(e) => update('name', e.target.value)} /></div>
          <div className="form-row"><label>封面图 URL</label><input value={shop.cover || ''} onChange={(e) => update('cover', e.target.value)} /></div>
          <div className="form-row"><label>Logo URL</label><input value={shop.logo || ''} onChange={(e) => update('logo', e.target.value)} /></div>
          <div className="form-row"><label>城市</label><input value={shop.city || ''} onChange={(e) => update('city', e.target.value)} /></div>
          <div className="form-row"><label>简介</label><textarea value={shop.bio || ''} onChange={(e) => update('bio', e.target.value)} rows={3} /></div>
          <div className="form-row"><label>开店故事</label><textarea value={shop.story || ''} onChange={(e) => update('story', e.target.value)} rows={3} /></div>
          <div className="form-row"><label>联系电话</label><input value={shop.contactPhone || ''} onChange={(e) => update('contactPhone', e.target.value)} /></div>
          <div className="form-row"><label>地址</label><input value={shop.address || ''} onChange={(e) => update('address', e.target.value)} /></div>
          <div className="form-row"><label>最少提前几小时预订</label><input type="number" value={shop.minBookHours || 24} onChange={(e) => update('minBookHours', e.target.value)} /></div>
        </div>
        <div className="card-head"><h3>配送设置（留空 = 不启用配送/按距离计费）</h3></div>
        <div className="p-5">
          <div className="form-row"><label>配送范围（公里）</label><input type="number" step="0.1" value={shop.deliveryRadiusKm ?? ''} onChange={(e) => update('deliveryRadiusKm', e.target.value)} placeholder="如：10" /></div>
          <div className="form-row"><label>配送费（元/公里）</label><input type="number" step="0.01" value={shop.deliveryFeePerKm ? shop.deliveryFeePerKm / 100 : ''} onChange={(e) => update('deliveryFeePerKm', e.target.value === '' ? '' : Math.round(Number(e.target.value) * 100))} placeholder="如：1.5（按距离取整公里计费）" /></div>
          <div className="form-row"><label>起送价（元）</label><input type="number" step="0.01" value={shop.minDeliveryAmount ? shop.minDeliveryAmount / 100 : ''} onChange={(e) => update('minDeliveryAmount', e.target.value === '' ? '' : Math.round(Number(e.target.value) * 100))} placeholder="如：68（满此金额才配送）" /></div>
          <p className="text-3 mt-0">配送范围/配送费/起送价会显示在小程序首页，且下单时按实际距离计算运费。</p>
        </div>
        <div className="p-5">
          <div className="form-actions">
            <button className="btn" type="submit">保存</button>
            {saved && <span className="tag tag-success self-center">已保存</span>}
          </div>
        </div>
      </form>
    </div>
  );
};

export default Shop;
