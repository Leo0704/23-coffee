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
      address: shop.address,
      contactPhone: shop.contactPhone,
      wechat: shop.wechat || undefined,
      cutoffTime: shop.cutoffTime || '15:00',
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
        <div className="card-head"><h3>联系与自提</h3></div>
        <div className="p-5">
          <div className="form-row"><label>联系电话</label><input value={shop.contactPhone || ''} onChange={(e) => update('contactPhone', e.target.value)} /></div>
          <div className="form-row"><label>微信号</label><input value={shop.wechat || ''} onChange={(e) => update('wechat', e.target.value)} placeholder="来图定制时顾客可一键复制去加好友（不填则只显示电话）" /></div>
          <div className="form-row"><label>地址</label><input value={shop.address || ''} onChange={(e) => update('address', e.target.value)} /></div>
          <div className="form-row"><label>当日截单时间</label><input type="time" value={shop.cutoffTime || '15:00'} onChange={(e) => update('cutoffTime', e.target.value)} />
            <p className="text-3 mt-1">此项已不再用于下单限制（蛋糕现在只要营业时间内下单，最早次日可取）。仅作展示参考，可留空不填。</p>
          </div>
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
