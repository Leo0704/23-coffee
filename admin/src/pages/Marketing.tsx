import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Gift, ShoppingBag, Trash2, UserPlus, Users as UsersIcon, BellRing, Dices } from 'lucide-react';
import { adminApi } from '../api';
import ImagePicker from '../components/ImagePicker';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

// 营销中心：首页活动位 / 拉新钩子 / 分享设置 / 召回提醒（一个保存按钮），下面是营销数据漏斗。

const MAX_BANNERS = 5;
const PRODUCT_PATH = '/pages/product/product';

// 小程序页面 → 店主看得懂的名字
const PAGE_LABELS: Record<string, string> = {
  '/pages/index/index': '首页',
  '/pages/shop/shop': '点单入口',
  '/pages/menu/menu': '菜单',
  '/pages/member/member': '会员中心（充值）',
  '/pages/member-intro/member-intro': '会员玩法',
  '/pages/lottery/lottery': '抽奖',
  '/pages/order/list': '我的订单',
  '/pages/profile/profile': '我的',
};

// 常用快捷跳转（带参数）
const PRESETS: { value: string; label: string }[] = [
  { value: '/pages/menu/menu?mode=pickup', label: '点单 · 自取' },
  { value: '/pages/menu/menu?mode=delivery', label: '点单 · 外卖' },
  { value: '/pages/menu/menu?mode=dine', label: '堂食点单' },
];

const KIND_NONE = '__none';
const KIND_PRODUCT = '__product';
const KIND_CUSTOM = '__custom';

type Banner = { image: string; title?: string; subtitle?: string; link?: string; enabled?: number };
type BannerRow = { _key: number; image: string; title: string; subtitle: string; enabled: number; kind: string; extra: string };

const EVENT_LABELS: Record<string, string> = {
  home_view: '首页曝光',
  home_banner_click: '点活动位',
  home_cta_click: '首页去点单',
  benefit_card_click: '点权益卡',
  newcomer_banner_view: '新人礼曝光',
  invite_landing_view: '邀请落地曝光',
  invite_accept_click: '邀请落地-去点单',
  menu_view: '菜单曝光',
  product_view: '商品详情曝光',
  checkout_view: '确认页曝光',
  member_cta_view: '入会引导曝光',
  member_cta_click: '入会引导点击',
  recharge_view: '充值页曝光',
  recharge_click: '点充值档',
  recharge_success: '充值成功',
  pay_success: '付款成功',
  lottery_view: '抽奖页曝光',
  lottery_draw: '抽奖',
  lottery_cta_click: '下单后点去抽奖',
  share: '分享',
};

const FACT_CARDS: { key: string; label: string; icon: any }[] = [
  { key: 'newUsers', label: '新注册', icon: UserPlus },
  { key: 'invitedUsers', label: '好友邀请注册', icon: UsersIcon },
  { key: 'newMembers', label: '新入会会员', icon: Gift },
  { key: 'referralRewards', label: '邀请奖励发放（邀请人）', icon: Gift },
  { key: 'inviteeRewards', label: '被邀请人奖励', icon: Gift },
  { key: 'paidOrders', label: '付款订单', icon: ShoppingBag },
  { key: 'firstOrders', label: '首单顾客', icon: ShoppingBag },
  { key: 'newcomerDraws', label: '新人抽奖次数', icon: Dices },
  { key: 'remindSent', label: '召回提醒发送', icon: BellRing },
];

let keySeed = 1;

// 已保存的 link → 下拉里选哪项 + 附加输入
function parseLink(link: string | undefined, linkable: string[]): { kind: string; extra: string } {
  const l = String(link || '').trim();
  if (!l) return { kind: KIND_NONE, extra: '' };
  if (PRESETS.some((p) => p.value === l)) return { kind: l, extra: '' };
  if (l.startsWith(PRODUCT_PATH + '?id=')) return { kind: KIND_PRODUCT, extra: l.slice((PRODUCT_PATH + '?id=').length) };
  if (linkable.includes(l) && l !== PRODUCT_PATH) return { kind: l, extra: '' };
  return { kind: KIND_CUSTOM, extra: l };
}

function buildLink(row: BannerRow): string {
  if (row.kind === KIND_NONE) return '';
  if (row.kind === KIND_PRODUCT) return `${PRODUCT_PATH}?id=${row.extra.trim()}`;
  if (row.kind === KIND_CUSTOM) return row.extra.trim();
  return row.kind;
}

const toRow = (b: Banner, linkable: string[]): BannerRow => ({
  _key: keySeed++,
  image: b.image || '',
  title: b.title || '',
  subtitle: b.subtitle || '',
  enabled: b.enabled === 0 ? 0 : 1,
  ...parseLink(b.link, linkable),
});

const num = (v: any) => Number(v) || 0;
const pct = (cur: number, prev: number) => (prev > 0 ? `${((cur / prev) * 100).toFixed(1)}%` : '—');

type Step = { label: string; value: number; hint?: string };

const Funnel = ({ title, steps, note }: { title: string; steps: Step[]; note?: string }) => {
  const max = Math.max(1, ...steps.map((s) => s.value));
  return (
    <div className="mb-6 last:mb-0">
      <div className="row mb-2"><b className="text-[14px]">{title}</b>{note && <span className="text-3 text-xs">{note}</span>}</div>
      {steps.map((s, i) => (
        <div key={s.label} className="flex items-center gap-3 mb-1.5">
          <div className="w-36 shrink-0 text-[13px] text-brand-text-2 truncate" title={s.hint || s.label}>{s.label}</div>
          <div className="flex-1 min-w-0 h-6 bg-brand-bg rounded-md overflow-hidden">
            <div
              className="h-full bg-brand-main/80 rounded-md"
              style={{ width: `${s.value > 0 ? Math.max(2, (s.value / max) * 100) : 0}%` }}
            />
          </div>
          <div className="w-16 shrink-0 text-right text-[13px] font-semibold">{s.value}</div>
          <div className="w-28 shrink-0 text-right text-xs text-brand-text-3">
            {i === 0 ? '起点' : `上一步转化 ${pct(s.value, steps[i - 1].value)}`}
          </div>
        </div>
      ))}
      {steps.length > 1 && (
        <div className="text-3 text-xs mt-1">整体转化：{pct(steps[steps.length - 1].value, steps[0].value)}</div>
      )}
    </div>
  );
};

const Marketing = () => {
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [linkable, setLinkable] = useState<string[]>([]);
  const [banners, setBanners] = useState<BannerRow[]>([]);
  const [newcomerMode, setNewcomerMode] = useState(0);
  const [inviteeBonus, setInviteeBonus] = useState<string>('0');
  const [shareTitle, setShareTitle] = useState('');
  const [shareImage, setShareImage] = useState('');
  const [remindEnabled, setRemindEnabled] = useState(0);
  const [remindDays, setRemindDays] = useState<string>('7');
  const [picker, setPicker] = useState<null | { type: 'banner'; key: number } | { type: 'share' }>(null);

  const [days, setDays] = useState(7);
  const [funnel, setFunnel] = useState<any>(null);
  const [funnelErr, setFunnelErr] = useState(false);
  const funnelReq = useRef(0);
  const { flash, node: toast } = useToast();

  const load = async () => {
    try {
      const c: any = await adminApi.getMarketingConfig();
      const pages: string[] = Array.isArray(c?.linkablePages) ? c.linkablePages : [];
      setLinkable(pages);
      setBanners((Array.isArray(c?.banners) ? c.banners : []).map((b: Banner) => toRow(b, pages)));
      setNewcomerMode(num(c?.newcomerLotteryMode));
      setInviteeBonus(String(num(c?.inviteeBonusCups)));
      setShareTitle(c?.shareTitle || '');
      setShareImage(c?.shareImage || '');
      setRemindEnabled(num(c?.remindEnabled) ? 1 : 0);
      setRemindDays(String(num(c?.remindIdleDays) || 7));
      setLoaded(true);
      setLoadErr(false);
    } catch {
      setLoadErr(true);
    }
  };

  const loadFunnel = async (d: number) => {
    const req = ++funnelReq.current;
    try {
      const f: any = await adminApi.getMarketingFunnel(d);
      if (req !== funnelReq.current) return;
      setFunnel(f || null);
      setFunnelErr(false);
    } catch {
      if (req !== funnelReq.current) return;
      setFunnelErr(true);
    }
  };

  useEffect(() => { load(); }, []);
  useEffect(() => { loadFunnel(days); }, [days]);

  // —— 活动位编辑 ——
  const patchBanner = (key: number, patch: Partial<BannerRow>) =>
    setBanners((list) => list.map((b) => (b._key === key ? { ...b, ...patch } : b)));
  const addBanner = () => {
    if (banners.length >= MAX_BANNERS) { flash(`最多 ${MAX_BANNERS} 个活动位`); return; }
    setBanners((list) => [...list, { _key: keySeed++, image: '', title: '', subtitle: '', enabled: 1, kind: KIND_NONE, extra: '' }]);
  };
  const removeBanner = (key: number) => {
    if (!confirm('删除这个活动位？保存后生效。')) return;
    setBanners((list) => list.filter((b) => b._key !== key));
  };
  const moveBanner = (idx: number, dir: -1 | 1) => {
    const to = idx + dir;
    if (to < 0 || to >= banners.length) return;
    const next = banners.slice();
    [next[idx], next[to]] = [next[to], next[idx]];
    setBanners(next);
  };

  const onPick = (url: string) => {
    if (!picker) return;
    if (picker.type === 'share') setShareImage(url);
    else patchBanner(picker.key, { image: url });
  };

  // 跳转下拉：不跳转 + 常用快捷 + 页面 + 商品详情 + 自定义
  const pageOptions = linkable
    .filter((p) => p !== PRODUCT_PATH && !p.startsWith(PRODUCT_PATH + '?'))
    .map((p) => ({ value: p, label: PAGE_LABELS[p] || p }));
  const hasProduct = linkable.some((p) => p === PRODUCT_PATH || p.startsWith(PRODUCT_PATH + '?'));
  const linkGroups = [
    { label: '常用', options: [{ value: KIND_NONE, label: '不跳转' }, ...PRESETS] },
    { label: '小程序页面', options: pageOptions },
    {
      label: '其他',
      options: [
        ...(hasProduct ? [{ value: KIND_PRODUCT, label: '商品详情（填商品 ID）' }] : []),
        { value: KIND_CUSTOM, label: '自定义路径' },
      ],
    },
  ].filter((g) => g.options.length > 0);

  const save = async () => {
    if (loadErr || !loaded) { flash('配置还没加载出来，请先点重试'); return; }
    const outBanners: Banner[] = [];
    for (let i = 0; i < banners.length; i++) {
      const b = banners[i];
      const name = `第 ${i + 1} 个活动位`;
      if (!b.image.trim()) { flash(`${name}还没选图片`); return; }
      if (b.title.length > 20) { flash(`${name}标题最多 20 个字`); return; }
      if (b.subtitle.length > 40) { flash(`${name}副标题最多 40 个字`); return; }
      if (b.kind === KIND_PRODUCT && !/^\d+$/.test(b.extra.trim())) { flash(`${name}要填商品 ID（数字）`); return; }
      if (b.kind === KIND_CUSTOM && b.extra.trim() && !b.extra.trim().startsWith('/pages/')) {
        flash(`${name}的自定义路径要以 /pages/ 开头`); return;
      }
      outBanners.push({
        image: b.image.trim(),
        title: b.title.trim(),
        subtitle: b.subtitle.trim(),
        link: buildLink(b),
        enabled: b.enabled ? 1 : 0,
      });
    }
    const bonus = Number(inviteeBonus);
    if (!Number.isInteger(bonus) || bonus < 0 || bonus > 3) { flash('被邀请人多送杯数填 0～3 的整数'); return; }
    const idle = Number(remindDays);
    if (!Number.isInteger(idle) || idle < 1 || idle > 30) { flash('提醒间隔天数填 1～30 的整数'); return; }
    if (shareTitle.trim().length > 64) { flash('分享标题最多 64 个字'); return; }

    setBusy(true);
    try {
      await adminApi.updateMarketingConfig({
        banners: outBanners,
        newcomerLotteryMode: newcomerMode,
        inviteeBonusCups: bonus,
        shareTitle: shareTitle.trim() || null,
        shareImage: shareImage.trim() || null,
        remindEnabled: remindEnabled ? 1 : 0,
        remindIdleDays: idle,
      });
      flash('已保存');
      await load();
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  // —— 营销数据 ——
  const ev = (name: string, field: 'pv' | 'uv' = 'uv') => num(funnel?.events?.[name]?.[field]);
  const fact = (k: string) => num(funnel?.facts?.[k]);
  const homeSteps: Step[] = [
    { label: '首页曝光', value: ev('home_view') },
    { label: '点活动位 / 去点单', value: ev('home_banner_click') + ev('home_cta_click'), hint: '点活动位 + 首页去点单（人数相加）' },
    { label: '菜单曝光', value: ev('menu_view') },
    { label: '确认页曝光', value: ev('checkout_view') },
    { label: '付款成功', value: ev('pay_success') },
  ];
  const memberSteps: Step[] = [
    { label: '入会引导曝光', value: ev('member_cta_view') },
    { label: '入会引导点击', value: ev('member_cta_click') },
    { label: '充值页曝光', value: ev('recharge_view') },
    { label: '充值成功', value: ev('recharge_success') },
  ];
  const inviteSteps: Step[] = [
    { label: '分享次数', value: ev('share', 'pv'), hint: '按次数（PV）' },
    { label: '邀请落地曝光', value: ev('invite_landing_view') },
    { label: '邀请注册', value: fact('invitedUsers') },
    { label: '被邀请人入会', value: fact('inviteeRewards') },
  ];
  const eventRows = Object.entries((funnel?.events || {}) as Record<string, { pv: number; uv: number }>)
    .map(([name, v]) => ({ name, pv: num(v?.pv), uv: num(v?.uv) }))
    .sort((a, b) => b.pv - a.pv || b.uv - a.uv);

  const imgThumb = (url: string, ratio: string) => (
    url
      ? <img src={url} alt="" className="h-16 object-cover rounded-md border border-brand-border bg-brand-bg" style={{ aspectRatio: ratio }} />
      : <div className="h-16 rounded-md border border-dashed border-brand-border bg-brand-bg flex items-center justify-center text-xs text-brand-text-3" style={{ aspectRatio: ratio }}>未选图片</div>
  );

  return (
    <div>
      <div className="page-title"><h2>营销中心</h2></div>

      {loadErr && (
        <div className="alert-card">
          <div className="row gap-1.5 items-start">
            <b className="text-brand-error">营销配置加载失败：</b>
            <span className="min-w-0">网络或服务异常，当前显示的不是线上配置，请勿保存。</span>
            <button className="btn btn-sm btn-ghost ml-2" onClick={load}>重试</button>
          </div>
        </div>
      )}

      {!loaded && !loadErr && <div className="card"><div className="text-3">加载中…</div></div>}

      {loaded && (
        <>
          {/* A. 首页活动位 */}
          <div className="card card-flush">
            <div className="card-head">
              <h3>首页活动位（{banners.length}/{MAX_BANNERS}）</h3>
              <button className="btn btn-sm" onClick={addBanner} disabled={banners.length >= MAX_BANNERS}>+ 添加活动位</button>
            </div>
            <div className="p-5">
              <p className="text-3 mt-0">
                显示在小程序首页顶部轮播，按顺序展示，只展示「展示中」的。图片建议 2:1（如 1200×600）。
              </p>
              {banners.length === 0 && (
                <div className="empty-state">还没有活动位，首页会显示默认内容。点右上角添加。</div>
              )}
              {banners.map((b, idx) => (
                <div key={b._key} className="border border-brand-border rounded-[10px] p-4 mb-3 bg-white">
                  <div className="row justify-between mb-3 flex-wrap">
                    <div className="row">
                      <b className="text-[14px]">第 {idx + 1} 个</b>
                      {b.enabled ? <span className="tag tag-success">展示中</span> : <span className="tag tag-gray">已隐藏</span>}
                    </div>
                    <div className="row">
                      <button type="button" className="btn btn-sm btn-ghost" title="上移" onClick={() => moveBanner(idx, -1)} disabled={idx === 0}><ArrowUp size={14} /></button>
                      <button type="button" className="btn btn-sm btn-ghost" title="下移" onClick={() => moveBanner(idx, 1)} disabled={idx === banners.length - 1}><ArrowDown size={14} /></button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => patchBanner(b._key, { enabled: b.enabled ? 0 : 1 })}>{b.enabled ? '隐藏' : '展示'}</button>
                      <button type="button" className="btn btn-sm btn-ghost is-danger" title="删除" onClick={() => removeBanner(b._key)}><Trash2 size={14} /></button>
                    </div>
                  </div>
                  <div className="flex gap-4 flex-wrap items-start">
                    <div className="shrink-0">
                      {imgThumb(b.image, '2 / 1')}
                      <button type="button" className="btn btn-sm btn-ghost mt-2 w-full" onClick={() => setPicker({ type: 'banner', key: b._key })}>
                        {b.image ? '换图片' : '选图片'}
                      </button>
                    </div>
                    <div className="flex-1 min-w-[260px] grid gap-x-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
                      <div className="form-row">
                        <label>标题（选填，≤20 字）</label>
                        <input value={b.title} maxLength={20} onChange={(e) => patchBanner(b._key, { title: e.target.value })} placeholder="如：新人首单抽免单" />
                      </div>
                      <div className="form-row">
                        <label>副标题（选填，≤40 字）</label>
                        <input value={b.subtitle} maxLength={40} onChange={(e) => patchBanner(b._key, { subtitle: e.target.value })} placeholder="如：第一笔付款就送一次抽奖" />
                      </div>
                      <div className="form-row">
                        <label>点了跳到</label>
                        <Select
                          value={b.kind}
                          onChange={(v) => patchBanner(b._key, { kind: v, extra: v === KIND_CUSTOM ? buildLink(b) : '' })}
                          groups={linkGroups}
                          aria-label="点了跳到"
                        />
                      </div>
                      {b.kind === KIND_PRODUCT && (
                        <div className="form-row">
                          <label>商品 ID</label>
                          <input value={b.extra} inputMode="numeric" onChange={(e) => patchBanner(b._key, { extra: e.target.value.replace(/\D/g, '') })} placeholder="商品管理列表里的 ID，如 12" />
                        </div>
                      )}
                      {b.kind === KIND_CUSTOM && (
                        <div className="form-row">
                          <label>自定义路径</label>
                          <input value={b.extra} onChange={(e) => patchBanner(b._key, { extra: e.target.value })} placeholder="/pages/menu/menu?mode=pickup" />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* B. 拉新钩子 */}
          <div className="card card-flush">
            <div className="card-head"><h3>拉新钩子</h3></div>
            <div className="p-5">
              <div className="form-row">
                <label>新人首单抽奖</label>
                <p className="text-3 mt-0 mb-2">顾客第一笔付款订单送 1 次抽奖（需抽奖活动开启）。</p>
                <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
                  {[
                    { v: 0, t: '关闭', d: '新人首单不额外送抽奖' },
                    { v: 1, t: '仅好友邀请来的新人', d: '通过好友分享进来的新人才送' },
                    { v: 2, t: '所有新人', d: '所有新顾客的第一笔付款订单都送' },
                  ].map((o) => (
                    <label key={o.v} className="check-row check-card">
                      <input type="radio" name="newcomerLotteryMode" checked={newcomerMode === o.v} onChange={() => setNewcomerMode(o.v)} />
                      <span className="check-copy">
                        <span className="check-title">{o.t}</span>
                        <span className="check-desc">{o.d}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="form-row">
                <label>被邀请人多送几杯（0～3）</label>
                <input className="input w-32" type="number" min="0" max="3" step="1" value={inviteeBonus} onChange={(e) => setInviteeBonus(e.target.value)} />
                <p className="text-3 mt-2 mb-0">
                  好友通过分享充值入会时：邀请人得 1 杯免费（原规则），被邀请人除入会首杯外再多得 N 杯；填 0 = 只奖励邀请人。
                </p>
              </div>
            </div>
          </div>

          {/* C. 分享设置 */}
          <div className="card card-flush">
            <div className="card-head"><h3>分享设置</h3></div>
            <div className="p-5">
              <p className="text-3 mt-0">顾客转发小程序首页给好友时用的标题和图片；不填就用默认文案和截图。</p>
              <div className="flex gap-4 flex-wrap items-start">
                <div className="shrink-0">
                  {imgThumb(shareImage, '5 / 4')}
                  <div className="row mt-2">
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPicker({ type: 'share' })}>{shareImage ? '换图片' : '选图片'}</button>
                    {shareImage && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShareImage('')}>清除</button>}
                  </div>
                  <div className="text-3 text-xs mt-1">建议 5:4（如 500×400）</div>
                </div>
                <div className="flex-1 min-w-[260px]">
                  <div className="form-row">
                    <label>分享标题（选填，≤64 字）</label>
                    <input value={shareTitle} maxLength={64} onChange={(e) => setShareTitle(e.target.value)} placeholder="如：23COFFEE 请你喝咖啡，新人首单抽免单" />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* D. 召回提醒 */}
          <div className="card card-flush">
            <div className="card-head"><h3>召回提醒</h3></div>
            <div className="p-5">
              <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
                <div className="form-row">
                  <label>提醒开关</label>
                  <label className="check-row check-card">
                    <input type="checkbox" checked={!!remindEnabled} onChange={(e) => setRemindEnabled(e.target.checked ? 1 : 0)} />
                    <span className="check-copy">
                      <span className="check-title">开启召回提醒</span>
                      <span className="check-desc">提醒顾客回来用掉手里的权益</span>
                    </span>
                  </label>
                </div>
                <div className="form-row">
                  <label>多少天没下单就提醒（1～30）</label>
                  <input className="input w-32" type="number" min="1" max="30" step="1" value={remindDays} onChange={(e) => setRemindDays(e.target.value)} />
                </div>
              </div>
              <p className="text-3 mt-0 mb-0">
                顾客手里有未用的免费杯或抽奖次数、且 {Number(remindDays) || 'N'} 天没下单时，每 {Number(remindDays) || 'N'} 天最多提醒一次（站内消息；配置了订阅消息模板 WX_TPL_BENEFIT_REMIND 且顾客授权过时，同时发微信通知）。
              </p>
            </div>
          </div>

          <div className="form-actions mb-6 mt-0">
            <button className="btn" onClick={save} disabled={busy || loadErr}>{busy ? '保存中…' : '保存营销设置'}</button>
            <span className="text-3 self-center">活动位、拉新、分享、召回一起保存</span>
          </div>
        </>
      )}

      {/* E. 营销数据 */}
      <div className="card card-flush">
        <div className="card-head">
          <h3>营销数据{funnel?.since ? <span className="text-3 font-normal ml-2">（{String(funnel.since).slice(0, 10)} 起）</span> : null}</h3>
          <div className="row gap-2">
            {[7, 14, 30].map((d) => (
              <button key={d} type="button" className={'btn btn-sm ' + (days === d ? '' : 'btn-ghost')} onClick={() => setDays(d)}>近 {d} 天</button>
            ))}
          </div>
        </div>
        <div className="p-5">
          {funnelErr && !funnel && (
            <div className="empty-state">
              营销数据加载失败。
              <button className="btn btn-sm btn-ghost ml-2" onClick={() => loadFunnel(days)}>重试</button>
            </div>
          )}
          {!funnel && !funnelErr && <div className="text-3">加载中…</div>}
          {funnel && (
            <>
              <div className="stat-row">
                {FACT_CARDS.map((c) => {
                  const Icon = c.icon;
                  return (
                    <div key={c.key} className="stat">
                      <div className="stat-icon"><Icon size={20} /></div>
                      <div>
                        <div className="stat-label">{c.label}</div>
                        <div className="stat-value">{fact(c.key)}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="text-3 mt-0 mb-4">下面的漏斗按「人数」（同一个人多次只算一次）统计，分享次数按次数算。</p>
              <Funnel title="首页转化" steps={homeSteps} />
              <Funnel title="入会转化" steps={memberSteps} />
              <Funnel title="邀请拉新" steps={inviteSteps} />
            </>
          )}
        </div>
      </div>

      {funnel && (
        <div className="card table-card">
          <div className="card-head">
            <h3>全部埋点明细</h3>
            <span className="text-3">PV = 次数，UV = 人数</span>
          </div>
          <table>
            <thead><tr><th>事件</th><th>PV（次数）</th><th>UV（人数）</th></tr></thead>
            <tbody>
              {eventRows.map((r) => (
                <tr key={r.name}>
                  <td>{EVENT_LABELS[r.name] || r.name}{EVENT_LABELS[r.name] && <span className="text-3 text-xs ml-2">{r.name}</span>}</td>
                  <td>{r.pv}</td>
                  <td>{r.uv}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {eventRows.length === 0 && <div className="empty-state">这段时间还没有埋点数据。</div>}
        </div>
      )}

      <ImagePicker
        open={!!picker}
        onClose={() => setPicker(null)}
        onPick={onPick}
        sub="products"
        title={picker?.type === 'share' ? '选择分享图' : '选择活动位图片'}
      />
      {toast}
    </div>
  );
};

export default Marketing;
