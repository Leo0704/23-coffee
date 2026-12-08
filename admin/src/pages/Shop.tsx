import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../components/Toast';
import ShopMap from '../components/ShopMap';

const Shop = () => {
  const [shop, setShop] = useState<any>({});
  const [busy, setBusy] = useState(false);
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
    if (busy) return;
    const open = String(shop.pickupStart || '10:00').slice(0, 5);
    const close = String(shop.pickupEnd || '20:00').slice(0, 5);
    const toMin = (s: string) => {
      const [h, m] = s.split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    // 不跨天营业：打烊必须晚于开门（如 10:00~20:00）
    if (toMin(close) <= toMin(open)) { flash('打烊时间必须晚于开门时间'); return; }
    setBusy(true);
    try {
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
      tableCount: numOrUndefined(shop.tableCount) ?? 0,
    });
    flash('已保存');
    } catch (e: any) {
      flash(e?.message || '保存失败，请重试');
    } finally {
      setBusy(false);
    }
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
          <div className="form-row span-all">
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
        <div className="card-head"><h3>堂食桌码</h3></div>
        <div className="p-5">
          <div className="form-grid">
          <div className="form-row"><label>堂食桌数</label><input type="number" min="0" value={shop.tableCount ?? 0} onChange={(e) => update('tableCount', e.target.value)} placeholder="0 = 不启用；填 10 表示 1~10 号桌" /></div>
          </div>
          <p className="text-3 mt-0">
            填了桌数后，到「堂食桌码」页生成 1~N 号桌的小程序码，打印贴到对应桌上。
            顾客扫码进店会自动带上桌号，你在订单里就能看到这单是哪桌的。填 0 则不启用（顾客照旧可以堂食下单，只是不带桌号）。
          </p>
        </div>
        <div className="card-head"><h3>饮品选项（全店统一）</h3></div>
        <div className="p-5">
          <div className="form-grid">
            <div className="form-row">
              <label>大杯加价（元）</label>
              <input type="number" step="0.01" min="0" value={shop.largeCupExtra != null ? shop.largeCupExtra / 100 : ''} onChange={(e) => update('largeCupExtra', e.target.value === '' ? 0 : Math.round(Number(e.target.value) * 100))} placeholder="如 3；填 0 就不卖大杯" />
            </div>
            <div className="form-row">
              <label>豆子① 名字</label>
              <input value={shop.bean1Name || ''} onChange={(e) => update('bean1Name', e.target.value)} placeholder="如：拼配" maxLength={32} />
            </div>
            <div className="form-row">
              <label>豆子① 加价（元）</label>
              <input type="number" step="0.01" min="0" value={shop.bean1Extra != null ? shop.bean1Extra / 100 : ''} onChange={(e) => update('bean1Extra', e.target.value === '' ? 0 : Math.round(Number(e.target.value) * 100))} placeholder="默认豆填 0" />
            </div>
            <div className="form-row">
              <label>豆子② 名字</label>
              <input value={shop.bean2Name || ''} onChange={(e) => update('bean2Name', e.target.value)} placeholder="如：耶加雪菲" maxLength={32} />
            </div>
            <div className="form-row">
              <label>豆子② 加价（元）</label>
              <input type="number" step="0.01" min="0" value={shop.bean2Extra != null ? shop.bean2Extra / 100 : ''} onChange={(e) => update('bean2Extra', e.target.value === '' ? 0 : Math.round(Number(e.target.value) * 100))} placeholder="如 3" />
            </div>
          </div>
          <p className="text-3 mt-0">
            大杯加价对所有开了「杯型」的饮品生效；填 0 则顾客看不到大杯。
            两个豆子的名字都填了，开了「豆子」的咖啡才会让顾客二选一；只填一个则不显示选择。
          </p>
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
