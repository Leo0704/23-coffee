import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../components/Toast';
import ShopMap from '../components/ShopMap';
import { buildShopPayload } from '../utils/shopPayload';
import { useUnsavedGuard } from '../utils/useUnsavedGuard';

const Shop = () => {
  const [shop, setShop] = useState<any>({});
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const { flash, node: toast } = useToast();
  const load = () => {
    adminApi.getShop()
      .then((s: any) => { setShop(s || {}); setLoadErr(false); })
      .catch(() => setLoadErr(true));
  };
  useEffect(load, []);

  // 商品页「去填豆子品种」(#beans) / 大杯加价 (#cup) 链接进来：定位到对应区。
  // SPA 导航不会自动滚到锚点，且已在本页时只是 hash 变化、不会重新挂载，所以挂载时和 hashchange 时都滚一次。
  useEffect(() => {
    const scrollToHash = () => {
      const id = window.location.hash.slice(1);
      if (id) document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    scrollToHash();
    window.addEventListener('hashchange', scrollToHash);
    return () => window.removeEventListener('hashchange', scrollToHash);
  }, []);

  const update = (field: string, value: any) => { setShop({ ...shop, [field]: value }); setDirty(true); };

  // 页面很长、保存按钮在底部：改完直接刷新/关页或点侧边栏都会丢改动，统一拦一下
  useUnsavedGuard(dirty);

  const submit = async (e: any) => {
    e.preventDefault();
    if (busy) return;
    // 「关闭」是停业级别：别让一次误点 + 保存直接把店关掉
    if (Number(shop.status) === 3 && !confirm('「关闭」后顾客将无法下单。确认保存这个状态？')) return;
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
    await adminApi.updateShop(buildShopPayload(shop, open, close));
    setDirty(false);
    flash('已保存');
    } catch (e: any) {
      flash(e?.message || '保存失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  // 加载失败必须说清楚：否则空表单看起来像「店铺还没配置」，店主一保存就把空值写进库
  if (loadErr && !shop.id) {
    return (
      <div className="card">
        <div className="empty-state">
          店铺设置加载失败：网络或服务异常。
          <button className="btn btn-sm btn-ghost ml-2" onClick={load}>重试</button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-title">
        <h2>店铺设置</h2>
        <button type="submit" form="shop-form" className="btn" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
      </div>
      <form id="shop-form" className="card form-card card-flush shop-form" onSubmit={submit}>
        <div className="card-head"><h3>营业状态</h3></div>
        <div className="p-5">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {[{ v: 1, t: '营业中' }, { v: 2, t: '休息中（暂停接单）' }, { v: 3, t: '关闭' }].map((x) => (
              <button
                key={x.v}
                type="button"
                className={'btn btn-sm ' + (Number(shop.status ?? 1) === x.v ? '' : 'btn-ghost')}
                onClick={() => update('status', x.v)}
              >{x.t}</button>
            ))}
          </div>
        </div>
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
        <div className="card-head" id="beans"><h3>豆子品种（全店统一）</h3></div>
        <div className="p-5">
          <div className="form-grid">
            <div className="form-row">
              <label>豆子① 名字（默认豆）</label>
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
        </div>
        <div className="card-head" id="cup"><h3>杯型选项（全店统一）</h3></div>
        <div className="p-5">
          <div className="form-grid">
            <div className="form-row">
              <label>大杯加价（元）</label>
              <input type="number" step="0.01" min="0" value={shop.largeCupExtra != null ? shop.largeCupExtra / 100 : ''} onChange={(e) => update('largeCupExtra', e.target.value === '' ? 0 : Math.round(Number(e.target.value) * 100))} placeholder="如 3；填 0 就不卖大杯" />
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
        </div>
        <div className="card-head"><h3>堂食桌码</h3></div>
        <div className="p-5">
          <div className="form-grid">
          <div className="form-row"><label>堂食桌数</label><input type="number" min="0" value={shop.tableCount ?? 0} onChange={(e) => update('tableCount', e.target.value)} placeholder="0 = 不启用；填 10 表示 1~10 号桌" /></div>
          </div>
        </div>
        <div className="form-actions-footer">
          {dirty && <span className="dirty-hint">有未保存的修改</span>}
          <button className="btn" type="submit" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
      {toast}
    </div>
  );
};

export default Shop;
