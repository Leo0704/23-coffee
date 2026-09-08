import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../components/Toast';
import ShopMap from '../components/ShopMap';

const Shop = () => {
  const [shop, setShop] = useState<any>({});
  const { flash, node: toast } = useToast();
  useEffect(() => { adminApi.getShop().then(setShop).catch(() => {}); }, []);

  const update = (field: string, value: any) => setShop({ ...shop, [field]: value });

  const numOrUndefined = (v: any) => {
    if (v === '' || v == null) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };

  const submit = async (e: any) => {
    e.preventDefault();
    const open = String(shop.pickupStart || '10:00').slice(0, 5);
    const close = String(shop.pickupEnd || '20:00').slice(0, 5);
    const toMin = (s: string) => {
      const [h, m] = s.split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    // 支持跨天营业：打烊早于开门 = 次日打烊（如开 06:00 打烊 02:00 → 次日凌晨2点）
    const dur = (toMin(close) - toMin(open) + 1440) % 1440;
    if (dur === 0) { flash('开门与打烊不能是同一时刻'); return; }
    if (dur > 23 * 60) { flash('营业时长不能超过 23 小时'); return; }
    await adminApi.updateShop({
      address: shop.address,
      longitude: numOrUndefined(shop.longitude) ?? null,
      latitude: numOrUndefined(shop.latitude) ?? null,
      contactPhone: shop.contactPhone,
      wechat: shop.wechat || undefined,
      pickupStart: open,
      pickupEnd: close,
      deliveryRadiusKm: numOrUndefined(shop.deliveryRadiusKm) ?? null,
      deliveryFeeWithin1: numOrUndefined(shop.deliveryFeeWithin1) ?? null,
      deliveryFee1to3: numOrUndefined(shop.deliveryFee1to3) ?? null,
      deliveryFeeFrom3: numOrUndefined(shop.deliveryFeeFrom3) ?? null,
      minDeliveryAmount: numOrUndefined(shop.minDeliveryAmount) ?? null,
    });
    flash('已保存');
  };

  return (
    <div>
      <div className="page-title"><h2>店铺设置</h2></div>
      <form className="card form-card card-flush" onSubmit={submit}>
        <div className="card-head"><h3>联系与自提</h3></div>
        <div className="p-5">
          <div className="form-grid">
          <div className="form-row"><label>联系电话</label><input value={shop.contactPhone || ''} onChange={(e) => update('contactPhone', e.target.value)} /></div>
          <div className="form-row"><label>微信号</label><input value={shop.wechat || ''} onChange={(e) => update('wechat', e.target.value)} placeholder="来图定制时顾客可一键复制去加好友（不填则只显示电话）" /></div>
          <div className="form-row"><label>地址</label><input value={shop.address || ''} onChange={(e) => update('address', e.target.value)} placeholder="给顾客看的文字地址" /></div>
          <div className="form-row" style={{ gridColumn: '1 / -1' }}>
            <label>店铺位置</label>
            <ShopMap
              mapKey={shop.qqMapKey}
              referer={shop.qqMapReferer}
              latitude={shop.latitude}
              longitude={shop.longitude}
              onPick={(p) => setShop((s: any) => ({
                ...s,
                latitude: p.lat,
                longitude: p.lng,
                address: p.address || s.address,
              }))}
            />
          </div>
          </div>
        </div>
        <div className="card-head"><h3>营业时间（自取 / 外卖按此时段排整点）</h3></div>
        <div className="p-5">
          <div className="form-grid">
          <div className="form-row"><label>开门</label><input type="time" value={String(shop.pickupStart || '10:00').slice(0, 5)} onChange={(e) => update('pickupStart', e.target.value)} /></div>
          <div className="form-row"><label>打烊</label><input type="time" value={String(shop.pickupEnd || '20:00').slice(0, 5)} onChange={(e) => update('pickupEnd', e.target.value)} />
            <p className="text-3 mt-1">跨天营业：打烊填早于开门的时刻 = 次日打烊。例：开门 06:00 + 打烊 02:00 = 营业到次日凌晨 2 点。</p>
          </div>
          </div>
          <p className="text-3 mt-0">顾客自取、外卖只能选这个窗口里的整点。堂食不选时间。没填过就按 10:00–20:00。</p>
        </div>
        <div className="card-head"><h3>配送设置（范围留空 = 不启用外卖）</h3></div>
        <div className="p-5">
          <div className="form-grid">
          <div className="form-row"><label>最远送多远（公里）</label><input type="number" step="0.1" value={shop.deliveryRadiusKm ?? ''} onChange={(e) => update('deliveryRadiusKm', e.target.value)} placeholder="超出不送，如：5" /></div>
          <div className="form-row"><label>1公里以内（含1公里）</label><input type="number" step="0.01" value={shop.deliveryFeeWithin1 != null ? shop.deliveryFeeWithin1 / 100 : ''} onChange={(e) => update('deliveryFeeWithin1', e.target.value === '' ? null : Math.round(Number(e.target.value) * 100))} placeholder="元" /></div>
          <div className="form-row"><label>1公里以上、不到3公里</label><input type="number" step="0.01" value={shop.deliveryFee1to3 != null ? shop.deliveryFee1to3 / 100 : ''} onChange={(e) => update('deliveryFee1to3', e.target.value === '' ? null : Math.round(Number(e.target.value) * 100))} placeholder="元" /></div>
          <div className="form-row"><label>3公里及以上</label><input type="number" step="0.01" value={shop.deliveryFeeFrom3 != null ? shop.deliveryFeeFrom3 / 100 : ''} onChange={(e) => update('deliveryFeeFrom3', e.target.value === '' ? null : Math.round(Number(e.target.value) * 100))} placeholder="元" /></div>
          <div className="form-row"><label>起送价（元）</label><input type="number" step="0.01" value={shop.minDeliveryAmount != null ? shop.minDeliveryAmount / 100 : ''} onChange={(e) => update('minDeliveryAmount', e.target.value === '' ? null : Math.round(Number(e.target.value) * 100))} placeholder="满此金额才配送" /></div>
          </div>
          <p className="text-3 mt-0">按下单地址到店的直线距离套档。1公里整走第一档，3公里整走第三档。</p>
        </div>
        <div className="p-5">
          <div className="form-actions">
            <button className="btn" type="submit">保存</button>
          </div>
        </div>
      </form>
      {toast}
    </div>
  );
};

export default Shop;
