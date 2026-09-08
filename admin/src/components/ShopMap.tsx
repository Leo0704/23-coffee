import { useEffect } from 'react';

type Pick = { lat: number; lng: number; address?: string; name?: string };

type Props = {
  mapKey?: string;
  referer?: string;
  latitude?: number | null;
  longitude?: number | null;
  onPick: (p: Pick) => void;
};

/** 腾讯位置选点：和小程序 wx.chooseLocation 同一套图，带搜索 */
const ShopMap = ({ mapKey, referer = '23coffee', latitude, longitude, onPick }: Props) => {
  useEffect(() => {
    const onMsg = (event: MessageEvent) => {
      const origin = String(event.origin || '');
      if (!origin.includes('qq.com')) return;
      const loc: any = event.data;
      if (!loc || loc.module !== 'locationPicker' || !loc.latlng) return;
      onPick({
        lat: Number(loc.latlng.lat),
        lng: Number(loc.latlng.lng),
        address: loc.poiaddress || '',
        name: loc.poiname || '',
      });
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onPick]);

  if (!mapKey) {
    return (
      <div className="text-3" style={{ lineHeight: 1.7 }}>
        小程序收货地址用的是腾讯地图。后台选店门口也要用同一张图，需要一把免费钥匙：
        <br />1. 打开 <a href="https://lbs.qq.com" target="_blank" rel="noreferrer">lbs.qq.com</a>，微信扫码登录
        <br />2. 创建应用，类型选 Web（JS API）
        <br />3. 授权域名填你打开后台的那个网址（例如 admin.okaycake.com）
        <br />4. 把 Key 写进服务器 <code>.env</code> 的 <code>QQ_MAP_KEY=</code> 后面，重启接口
      </div>
    );
  }

  const coord =
    Number(latitude) && Number(longitude)
      ? `&coord=${Number(latitude)},${Number(longitude)}`
      : '';
  const src = `https://apis.map.qq.com/tools/locpicker?search=1&type=1&key=${encodeURIComponent(mapKey)}&referer=${encodeURIComponent(referer)}${coord}`;

  return (
    <div>
      <iframe
        title="腾讯地图选点"
        src={src}
        style={{ width: '100%', height: 380, border: '1px solid #E6E0D4', borderRadius: 12 }}
      />
      <p className="text-3 mt-2 mb-0">上面就是小程序同款腾讯地图：可搜索店名，再点门口确认。</p>
    </div>
  );
};

export default ShopMap;
