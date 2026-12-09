import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Minus, Plus, ShoppingCart, Trash2 } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';
import { useToast } from '../components/Toast';
import { useIdempotentSubmit } from '../utils/idempotency';

// 收银台：替到店顾客下单（顾客已扫码/现金支付，这里只建单留记录）。
// 商品按“大分类 → 小分类”分组展示，和小程序菜单一致；甜品按星期，今天不卖的不显示。
interface Line {
  productId: number;
  name: string;
  specName?: string;
  sugarNote?: string; // 糖度：标准 / 少糖 / 多糖（饮品可选）
  temp?: number; // 冰热：0=不分 1=热 2=冰（与订单 order_items.temp 同一个值，耗材按它扣）
  bean?: number; // 豆子：0=未选 1=豆① 2=豆②（豆名/加价见店铺设置）
  beanName?: string;
  unitPrice: number; // 分
  qty: number;
  isPreorder: boolean; // 预约类（蛋糕）：可选未来取货日期；现做锁今天
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const tomorrowStr = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// 今天起未来 7 天，用于“取货日期”选择（蛋糕可约明后天，咖啡只今天）
// 预约类商品最早只能明天取：含蛋糕时从明天排起（不含今天），纯现做锁今天
const dateOptions = (startFromTomorrow = false) => {
  const opts: { date: string; label: string }[] = [];
  const today = new Date();
  const start = startFromTomorrow ? 1 : 0;
  for (let i = start; i < 7; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const m = d.getMonth() + 1, day = d.getDate();
    opts.push({ date, label: i === 0 ? `今天 ${m}/${day}` : i === 1 ? `明天 ${m}/${day}` : `${m}/${day} ${WEEKDAYS[d.getDay()]}` });
  }
  return opts;
};
const specChoices = (p: any) => (Array.isArray(p.specConfig) ? p.specConfig : []);
const hasSpec = (p: any) => p.specType === 2 && specChoices(p).length > 0;
// 糖度：三档，默认不选（=标准）。跟小程序饮品页同一套文案。
const SUGAR_NOTES = ['标准', '少糖', '多糖'];
// 杯型：全店统一两档，大杯加价在「店铺设置」里配
const CUP_OPTIONS = ['标准杯', '大杯'];
// 是否饮品：商品级 drink 标志（后端落库为 sugarIce 列，1=饮品）
const isDrink = (p: any) => p.sugarIce === 1;
// 固定库存卖完：与小程序同一口径（stock=null = 现做不限量，不判售罄）
// 预约商品不占到店现货：stock=0 仍可预约，不能标“售罄”
const isSoldOut = (p: any) => p.preorder !== 1 && p.stock !== null && p.stock !== undefined && Number(p.stock) <= 0;
// 冰热能力：0=不分 1=只有冰 2=冰热都有（分类继承）
const tempOptionOf = (p: any) => Number(p?.tempOption) || 0;
// 杯型：商品开了杯型、并且店里真配了大杯加价，才显示选择器
const cupChoices = (p: any, shop: any): string[] => {
  const extra = Number(shop?.largeCupExtra) || 0;
  return Number(p?.cupSize) === 1 && extra > 0 ? CUP_OPTIONS : [];
};
// 豆子：商品开了豆子、并且两个豆名都填了，才让选（只配一个就不该给客人一个选项）
const beanChoices = (p: any, shop: any): { v: number; label: string; extra: number }[] => {
  const b1 = String(shop?.bean1Name || '').trim();
  const b2 = String(shop?.bean2Name || '').trim();
  if (Number(p?.beanOption) !== 1 || !b1 || !b2) return [];
  return [
    { v: 1, label: b1, extra: Number(shop?.bean1Extra) || 0 },
    { v: 2, label: b2, extra: Number(shop?.bean2Extra) || 0 },
  ];
};
// 行备注：跟以前一样是给人看的文案（糖度在前、冰量在后），热饮多一个“热”字。
// 结构化的 temp/bean 另存订单字段，扣料与算价不再解析这串文字。
const lineRemark = (sugar?: string, temp?: number, beanName?: string) => {
  const parts: string[] = [];
  if (temp === 1) parts.push('热');
  if (sugar) parts.push(sugar);
  if (beanName) parts.push(beanName);
  return parts.join('、');
};
// 商品是否预约类（蛋糕）：分类 preorder=1，需提前订、可选未来日期
const isPreorderProd = (p: any) => (p?.categoryRel?.preorder === 1) || (p?.preorder === 1);
const prodWeekday = (p: any) => p.categoryRel?.weekday ?? null;

const Cashier = () => {
  const [prods, setProds] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]); // 大分类（含 children 小分类）
  const [prodErr, setProdErr] = useState(false); // 商品加载失败：不能渲染成「今天没有可售商品」
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState('');
  const [pickupDate, setPickupDate] = useState(todayStr()); // 默认今天
  const [serveType, setServeType] = useState(1); // 消费方式：1堂食 2打包 3外卖(配送) — 到店顾客默认堂食，3 禁用
  // 堂食桌号：店主在店铺设置填了桌数才显示选桌；没启用（0）时整个选择器不出现
  const [tableCount, setTableCount] = useState(0);
  const [tableNo, setTableNo] = useState(0); // 0 = 未选（不阻断开单，只不带桌号）
  const [busy, setBusy] = useState(false);
  // 顾客代点单：不选=散客（挂店主、只记账）；选了顾客=现金单挂该顾客名下
  const [member, setMember] = useState<any>(null);
  const [memberKw, setMemberKw] = useState('');
  const [memberResults, setMemberResults] = useState<any[]>([]);
  const [memberSearching, setMemberSearching] = useState(false);
  const { flash, node: toast } = useToast();
  const [activeCat, setActiveCat] = useState<number | null>(null); // null = 全部
  const [prodKw, setProdKw] = useState('');
  const [pick, setPick] = useState<any>(null);
  const [pickSpec, setPickSpec] = useState<string>('');
  const [pickSugar, setPickSugar] = useState<string>('');
  const [pickTemp, setPickTemp] = useState<number>(0);
  const [pickBean, setPickBean] = useState<number>(1);
  const [shop, setShop] = useState<any>(null);
  // 后端试算出来的「实际应收」：会员立减/免费杯都算进去，按钮上的金额必须和它一致
  const [due, setDue] = useState<number | null>(null);
  // 重新试算期间禁用收款：否则 250ms 内按钮还挂着上一版的金额
  const [dueBusy, setDueBusy] = useState(false);
  const nav = useNavigate();

  const load = () => {
    adminApi.listCategories().then((d: any) => setCats(d || [])).catch(() => {});
    // 桌数决定要不要显示选桌；取不到就当未启用（0），不能因此挡住收银
    adminApi.getShop().then((s: any) => { setShop(s || null); setTableCount(Number(s?.tableCount) || 0); }).catch(() => {});
    adminApi.listProducts()
      .then((d: any) => {
        setProds((d || []).filter((p: any) => p.isActive && p.contactOnly !== 1)); // 收银台不显示“仅联系定制”商品
        setProdErr(false);
      })
      .catch((e: any) => {
        // 失败不能渲染成「今天没有可售商品，先去上架」：店主会真的去重复上架或以为后台坏了
        if (e?.code === undefined) setProdErr(true);
      });
  };
  useEffect(() => { load(); }, []);

  const addLine = (p: any, specName?: string, sugarNote?: string, temp?: number, bean?: number) => {
    const isPre = isPreorderProd(p);
    // 现做与预约不能混单：日期规则冲突（现做只能今天取，预约最早明天）。提示分开下单
    if (lines.length > 0) {
      const hasPre = lines.some((l) => l.isPreorder);
      if (isPre !== hasPre) {
        flash(isPre ? '蛋糕需提前预订，不能和现做的咖啡/甜品同一单，请先提交本单再另开一单' : '现做的咖啡/甜品只能当天取，不能和需预订的蛋糕同一单，请先提交本单再另开一单');
        return;
      }
    }
    // 单价：统一杯型（大杯加价）+ 自定义规格价 + 豆子加价，与后端 calcUnitPrice 完全同口径
    let unitPrice = p.basePrice;
    if (Number(p.cupSize) === 1 && specName === '大杯') unitPrice += Number(shop?.largeCupExtra) || 0;
    else if (Number(p.cupSize) !== 1 && specName) {
      unitPrice = specChoices(p).find((s: any) => s.name === specName)?.price ?? p.basePrice;
    }
    // 防御：商品没开豆子（或店里没配齐两个豆名）时永远存 0，避免 UI 状态残留 1 被当成「选了豆子」发给后端
    const beanVal = beanChoices(p, shop).length ? (bean || 0) : 0;
    const beanOpt = beanChoices(p, shop).find((b) => b.v === beanVal);
    unitPrice += beanOpt?.extra || 0;
    const beanName = beanOpt?.label;
    setLines((prev) => {
      const idx = prev.findIndex((l) =>
        l.productId === p.id
        && (l.specName || '') === (specName || '')
        && (l.sugarNote || '') === (sugarNote || '')
        && (l.temp || 0) === (temp || 0)
        && (l.bean || 0) === beanVal);
      if (idx >= 0) {
        const next = prev.slice();
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
        return next;
      }
      return [...prev, { productId: p.id, name: p.name, specName, sugarNote, temp: temp || 0, bean: beanVal, beanName, unitPrice, qty: 1, isPreorder: isPre }];
    });
  };

  const tapProduct = (p: any) => {
    if (isSoldOut(p)) { flash('这款今日已售罄'); return; }
    if (hasSpec(p) || isDrink(p) || tempOptionOf(p) > 0) {
      // 有多规格、可调糖冰、或可选冰热的饮品：弹窗选完再加单
      setPick(p);
      setPickSpec(specChoices(p)[0]?.name || '');
      setPickSugar('');
      // 可选冰热的先默认冰（大多数到店单是冰的，少一步点击；收银员可改热）
      setPickTemp(tempOptionOf(p) >= 3 ? 1 : tempOptionOf(p) >= 1 ? 2 : 0);
      // 默认第一个可选豆子；商品不能选豆子时给 0（不加豆子），不能无条件给 1
      setPickBean(beanChoices(p, shop)[0]?.v ?? 0);
      // 杯型：只有一档可选时直接定死，不给无意义的选择
      setPickSpec(cupChoices(p, shop)[0] || specChoices(p)[0]?.name || '');
    } else {
      addLine(p);
    }
  };

  const changeQty = (i: number, delta: number) => {
    setLines((prev) => prev.map((l, idx) => idx === i ? { ...l, qty: Math.max(1, l.qty + delta) } : l));
  };
  const removeLine = (i: number) => setLines((prev) => prev.filter((_, idx) => idx !== i));

  // 本单不再含预约商品时，取货日期回到今天（避免残留明天导致现做单被拒）
  const hasPreorder = lines.some((l) => l.isPreorder);
  useEffect(() => {
    if (!hasPreorder && pickupDate !== todayStr()) setPickupDate(todayStr());
    else if (hasPreorder && pickupDate === todayStr()) setPickupDate(tomorrowStr()); // 加入蛋糕：今天不可取，跳到明天
  }, [hasPreorder]);

  const total = useMemo(() => lines.reduce((s, l) => s + l.unitPrice * l.qty, 0), [lines]);
  const payable = due == null ? total : due;

  // —— 按分类组织商品 ——
  const todayIdx = new Date().getDay();
  // 可售商品：今天卖（甜品按 weekday 过滤）
  const sellable = prods.filter((p) => prodWeekday(p) == null || prodWeekday(p) === todayIdx);
  const todayCats = useMemo(() => {
    return cats
      .filter((c: any) => c.isActive)
      .map((c: any) => ({
        ...c,
        // 该大分类下今天能卖的小分类
        subs: (c.children || []).filter((s: any) => s.isActive && (s.weekday == null || s.weekday === todayIdx)),
      }))
      .filter((c: any) => c.subs.length > 0); // 今天没有可售小分类的大分类不显示
  }, [cats, sellable]);
  const catIdOf = (p: any) => p.categoryRel?.parentId ?? p.categoryRel?.id; // 所属大分类
  const visibleProds = (activeCat == null ? sellable : sellable.filter((p) => catIdOf(p) === activeCat))
    .filter((p) => !prodKw.trim() || String(p.name || '').toLowerCase().includes(prodKw.trim().toLowerCase()));
  // 按大分类分组（组内按小分类+商品 sort 排）
  const groups = todayCats
    .filter((c: any) => activeCat == null || c.id === activeCat)
    .map((c: any) => ({
      cat: c,
      items: c.subs.map((s: any) => ({
        sub: s,
        prods: visibleProds
          .filter((p) => (p.categoryRel?.id) === s.id)
          .sort((a: any, b: any) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)),
      })).filter((g: any) => g.prods.length > 0),
    }))
    .filter((g: any) => g.items.length > 0);

  // 搜顾客：按昵称/手机尾号找已有注册用户，供“顾客代点单”选择
  const searchMember = async () => {
    const kw = memberKw.trim();
    if (!kw) { setMemberResults([]); return; }
    setMemberSearching(true);
    try {
      const d: any = await adminApi.listUsers({ keyword: kw, pageSize: 8 });
      setMemberResults((d?.list || []).filter((u: any) => u.role !== 2));
    } catch { setMemberResults([]); }
    finally { setMemberSearching(false); }
  };
  // 输入即搜（300ms 防抖）：尾号打满/昵称敲完自动出结果，不用点“搜索”
  useEffect(() => {
    const kw = memberKw.trim();
    if (!kw || member) { setMemberResults([]); return; }
    const t = setTimeout(() => { searchMember(); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberKw, member]);
  const pickMember = (u: any) => {
    setMember(u);
    setMemberResults([]);
    setMemberKw('');
  };

  const buildPayload = (holdUnpaid: boolean) => ({
    items: lines.map((l) => {
      const remark = lineRemark(l.sugarNote, l.temp, l.beanName);
      return {
        productId: l.productId,
        specName: l.specName,
        qty: l.qty,
        // 冰热/豆子走结构化字段（耗材按 temp 分组扣、豆子影响单价），备注文案只给人看
        temp: l.temp || 0,
        bean: l.bean || 0,
        customOptions: remark ? { message: remark } : undefined,
      };
    }),
    pickupDate,
    deliveryType: 1,
    serveType,
    // 只有堂食才带桌号；打包单不带（后端也会忽略）
    tableNo: serveType === 1 && tableNo ? tableNo : undefined,
    customerId: member?.id,
    notes: notes.trim() || undefined,
    holdUnpaid: holdUnpaid ? 1 : undefined,
  });

  // 本单/顾客一变就重新试算，按钮和「合计」显示实际应收；
  // 备注/桌号不影响价格，不放进依赖，避免打字时反复请求。
  useEffect(() => {
    if (!lines.length) { setDue(null); setDueBusy(false); return; }
    // 先清掉旧金额并关闸，等新试算回来再放开收款按钮
    setDue(null);
    setDueBusy(true);
    let alive = true;
    const timer = setTimeout(() => {
      adminApi.previewCashOrder(buildPayload(false))
        .then((pv: any) => {
          if (!alive) return;
          const n = Number(pv?.finalAmount);
          setDue(Number.isFinite(n) ? n : null);
        })
        .catch(() => { if (alive) setDue(null); })
        .finally(() => { if (alive) setDueBusy(false); });
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, member, serveType, pickupDate]);

  const resetForm = () => {
    setLines([]);
    setNotes('');
    setMember(null);
    setTableNo(0); // 桌号不跨单残留：下一单很可能是另一桌，留着比空着更危险
  };

  // 幂等 key：每次提交意图一把 —— **成功后才轮换**。失败必须保留原 key：
  // 后端只在成功时缓存响应，所以「失败后重试」用新 key 会被当成另一笔请求，重复建单。
  const submitIdem = useIdempotentSubmit();
  const holdIdem = useIdempotentSubmit();

  const submit = async () => {
    if (!lines.length) { flash('请先选商品'); return; }
    if (dueBusy) { flash('正在计算金额，请稍候'); return; }
    setBusy(true);
    try {
      // 先试算「实际应收」（散客不算会员权益）：弹窗金额必须与后端建单的 finalAmount 一致，
      // 否则会按原价收钱、账面却记成折后价。试算不动幂等 key，只有 create 成功才轮换。
      const pv: any = await adminApi.previewCashOrder(buildPayload(false));
      const amount = Number(pv?.finalAmount) || 0;
      if (!confirm(`确认收款 ¥${(amount / 100).toFixed(2)}？顾客已扫码/现金支付后点确定。`)) return;
      const res: any = await adminApi.createCashOrder(buildPayload(false), submitIdem.getKey());
      submitIdem.rotate(); // 只有成功才换 key（失败保留 → 重试才能命中后端幂等）
      flash(`下单成功，订单号 ${res.orderNo}`);
      resetForm();
      setTimeout(() => nav(`/orders/${res.orderId}`), 800);
    } catch (e: any) {
      flash(e?.message || '下单失败');
    } finally {
      setBusy(false);
    }
  };

  // 挂单：先建单占住库存（暂不打印小票），顾客吃完付钱后再到订单里点「确认收款」
  const holdOrder = async () => {
    if (!lines.length) { flash('请先选商品'); return; }
    if (dueBusy) { flash('正在计算金额，请稍候'); return; }
    setBusy(true);
    try {
      // 与 submit 同理：先试算再弹金额；试算失败直接抛错 → 不提交、不换 key
      const pv: any = await adminApi.previewCashOrder(buildPayload(true));
      const amount = Number(pv?.finalAmount) || 0;
      if (!confirm(`挂单 ¥${(amount / 100).toFixed(2)}？顾客结账后请在订单详情点「确认收款」。`)) return;
      const res: any = await adminApi.createCashOrder(buildPayload(true), holdIdem.getKey());
      holdIdem.rotate(); // 同上：只有成功才换 key
      flash(`挂单成功，订单号 ${res.orderNo}，待收款`);
      resetForm();
      setTimeout(() => nav(`/orders/${res.orderId}`), 800);
    } catch (e: any) {
      flash(e?.message || '挂单失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>收银台（替顾客下单）</h2>
        </div>
      </div>

      {/* 分类标签：全部 + 各大分类 */}
      <div className="filter-tabs">
        <button type="button" className={'btn btn-sm ' + (activeCat == null ? '' : 'btn-ghost')} onClick={() => setActiveCat(null)}>全部</button>
        {todayCats.map((c: any) => (
          <button key={c.id} type="button" className={'btn btn-sm ' + (activeCat === c.id ? '' : 'btn-ghost')} onClick={() => setActiveCat(c.id)}>
            {c.name}
          </button>
        ))}
      </div>

      <div className="cashier-grid">
        {/* 左：商品（按大分类分组 → 小分类小组） */}
        <div className="card table-card cashier-products">
          <div className="card-head">
            <h3>商品</h3>
            <input
              className="input"
              style={{ width: 220 }}
              placeholder="搜商品名…"
              value={prodKw}
              onChange={(e) => setProdKw(e.target.value)}
            />
          </div>
          {prodErr ? (
            <div className="empty-state">
              商品加载失败：网络或服务异常，<button className="btn btn-sm btn-ghost" onClick={() => load()}>重试</button>
            </div>
          ) : groups.length === 0 ? (
            <div className="empty-state">{prodKw.trim() ? '没有匹配的商品，换个关键词试试。' : '今天没有可售商品，先去“商品管理”上架。'}</div>
          ) : (
            <div className="cashier-groups">
              {groups.map((g) => (
                <div key={g.cat.id} className="cashier-group">
                  {activeCat == null && <div className="cashier-group-title">{g.cat.name}</div>}
                  {g.items.map((gi) => (
                    <div key={gi.sub.id} className="cashier-sub">
                      {gi.sub.name && gi.sub.name !== g.cat.name && (
                        <div className="cashier-sub-title">
                          {gi.sub.name}
                          {gi.sub.weekday != null && <span className="text-xs opacity-60 ml-1">· {WEEKDAYS[gi.sub.weekday]}特供</span>}
                        </div>
                      )}
                      <div className="cashier-prod-list">
                        {gi.prods.map((p) => (
                          <button key={p.id} type="button" className={'cashier-prod' + (isSoldOut(p) ? ' is-sold-out' : '')} onClick={() => tapProduct(p)}>
                            <div className="cashier-prod-name">{p.name}</div>
                            <div className="cashier-prod-price">
                              {money(p.basePrice)}{hasSpec(p) ? ' 起' : ''}
                              {hasSpec(p) && <span className="cashier-prod-spec">选规格</span>}
                              {isSoldOut(p) && <span className="cashier-prod-spec">售罄</span>}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 右：本单清单（不变） */}
        <div className="card table-card cashier-cart">
          <div className="card-head"><h3><ShoppingCart size={15} /> 本单</h3><span className="text-3">{lines.length} 项</span></div>
          {lines.length === 0 ? (
            <div className="empty-state">左边点商品，加入本单</div>
          ) : (
            <div className="cashier-lines">
              {lines.map((l, i) => {
                const remark = lineRemark(l.sugarNote, l.temp, l.beanName);
                return (
                <div key={i} className="cashier-line">
                  <div className="cashier-line-main">
                    <div className="cashier-line-name">{l.name}{l.specName ? ` · ${l.specName}` : ''}{remark ? ` · ${remark}` : ''}</div>
                    <div className="cashier-line-price">{money(l.unitPrice)} × {l.qty} = {money(l.unitPrice * l.qty)}</div>
                  </div>
                  <div className="row gap-1">
                    <button className="btn btn-sm btn-ghost" onClick={() => changeQty(i, -1)}><Minus size={13} /></button>
                    <span className="cashier-line-qty">{l.qty}</span>
                    <button className="btn btn-sm btn-ghost" onClick={() => changeQty(i, 1)}><Plus size={13} /></button>
                    <button className="btn btn-sm btn-ghost is-danger" onClick={() => removeLine(i)}><Trash2 size={13} /></button>
                  </div>
                </div>
                );
              })}
            </div>
          )}
          <div className="cashier-foot">
            <div className="form-row">
              <label>顾客（选填）</label>
              {!member ? (
                <>
                  <input
                    className="input w-full"
                    placeholder="手机尾号 4 位或昵称，不填当散客"
                    value={memberKw}
                    onChange={(e) => { setMemberKw(e.target.value); if (!e.target.value) setMemberResults([]); }}
                    onKeyDown={(e) => e.key === 'Enter' && searchMember()}
                  />
                  {memberSearching && <p className="text-3 text-xs mt-1">搜索中…</p>}
                  {memberResults.length > 0 && (
                    <div className="cashier-member-results">
                      {memberResults.map((u: any) => (
                        <button key={u.id} type="button" className="cashier-member-hit" onClick={() => pickMember(u)}>
                          {u.nickname || '顾客'}{u.phone ? ` · ${u.phone}` : ''}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div className="row gap-1.5 items-center">
                  <span className="tag tag-success">#{member.id} {member.nickname || '顾客'}</span>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setMember(null)}>改散客</button>
                </div>
              )}
            </div>
            <div className="form-row">
              <label>消费方式</label>
              <div className="row gap-1.5">
                {[{ v: 1, t: '堂食' }, { v: 2, t: '打包' }].map((s) => (
                  <button
                    key={s.v}
                    type="button"
                    className={'btn btn-sm ' + (serveType === s.v ? '' : 'btn-ghost')}
                    onClick={() => setServeType(s.v)}
                  >
                    {s.t}
                  </button>
                ))}
              </div>
            </div>
            {hasPreorder && (
              <div className="form-row">
                <label>取货日期</label>
                <div className="row gap-1.5 flex-wrap">
                  {dateOptions(true).map((o) => (
                    <button
                      key={o.date}
                      type="button"
                      className={'btn btn-sm ' + (pickupDate === o.date ? '' : 'btn-ghost')}
                      onClick={() => setPickupDate(o.date)}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {serveType === 1 && tableCount > 0 && (
              <div className="form-row">
                <label>桌号</label>
                <div className="row gap-1.5 flex-wrap">
                  <button
                    type="button"
                    className={'btn btn-sm ' + (tableNo === 0 ? '' : 'btn-ghost')}
                    onClick={() => setTableNo(0)}
                  >
                    不选
                  </button>
                  {Array.from({ length: tableCount }, (_, i) => i + 1).map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={'btn btn-sm ' + (tableNo === n ? '' : 'btn-ghost')}
                      onClick={() => setTableNo(n)}
                    >
                      {n} 号桌
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="form-row">
              <label>备注</label>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="少冰、少糖等，可不填" />
            </div>
            <div className="cashier-pay">
              <div className="cashier-total">
                合计 <b>{money(payable)}</b>
                {dueBusy
                  ? <span className="text-3 text-xs ml-2">试算中…</span>
                  : due != null && due !== total && <span className="text-3 text-xs ml-2">原价 {money(total)}</span>}
              </div>
              <div className="row gap-1.5">
                <button className="btn btn-ghost" onClick={holdOrder} disabled={busy || dueBusy || !lines.length}>
                  {busy ? '提交中…' : dueBusy ? '试算中…' : '挂单'}
                </button>
                <button className="btn" onClick={submit} disabled={busy || dueBusy || !lines.length}>
                  {busy ? '提交中…' : dueBusy ? '试算中…' : `确认收款 ${money(payable)}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {toast}

      <Modal
        open={!!pick}
        title={pick?.name}
        onClose={() => setPick(null)}
        width={380}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setPick(null)}>取消</button>
          <button className="btn btn-sm" onClick={() => { addLine(pick, pickSpec, pickSugar, pickTemp, pickBean); setPick(null); }}>加入本单</button>
        </>}
      >
        {pick && (
          <div>
            {cupChoices(pick, shop).length > 0 && (
              <div className="form-row">
                <label>杯型</label>
                <div className="row gap-2 flex-wrap">
                  {cupChoices(pick, shop).map((name) => (
                    <button
                      key={name}
                      type="button"
                      className={'btn btn-sm ' + (pickSpec === name ? '' : 'btn-ghost')}
                      onClick={() => setPickSpec(name)}
                    >
                      {name}{name === '大杯' ? ` +${money(Number(shop?.largeCupExtra) || 0)}` : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {cupChoices(pick, shop).length === 0 && hasSpec(pick) && (
              <div className="form-row">
                <label>规格</label>
                <div className="row gap-2 flex-wrap">
                  {specChoices(pick).map((s: any) => (
                    <button
                      key={s.name}
                      type="button"
                      className={'btn btn-sm ' + (pickSpec === s.name ? '' : 'btn-ghost')}
                      onClick={() => setPickSpec(s.name)}
                    >
                      {s.name} · {money(s.price)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {isDrink(pick) && (
              <>
                <div className="form-row">
                  <label>糖度<small className="text-3 ml-1">再点一次取消</small></label>
                  <div className="row gap-2 flex-wrap">
                    {SUGAR_NOTES.map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={'btn btn-sm ' + (pickSugar === n ? '' : 'btn-ghost')}
                        onClick={() => setPickSugar((s) => (s === n ? '' : n))}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>
                {/* 温度：只有「冰热都有」才要选；只有冰/只有热固定出品，明示一行免得店员以为漏了选项 */}
                {tempOptionOf(pick) === 2 && (
                <div className="form-row">
                  <label>温度<small className="text-3 ml-1">选后按冰/热扣料</small></label>
                  <div className="row gap-2 flex-wrap">
                    {[{ v: 2, label: '冰' }, { v: 1, label: '热' }].map((o) => (
                      <button
                        key={o.v}
                        type="button"
                        className={'btn btn-sm ' + (pickTemp === o.v ? '' : 'btn-ghost')}
                        onClick={() => setPickTemp(o.v)}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
                )}
                {(tempOptionOf(pick) === 1 || tempOptionOf(pick) === 3) && (
                <div className="form-row">
                  <label>温度</label>
                  <div className="text-3">这款只有{tempOptionOf(pick) === 3 ? '热的' : '冰的'}，固定出品（无需选）</div>
                </div>
                )}
                {beanChoices(pick, shop).length > 0 && (
                  <div className="form-row">
                    <label>豆子</label>
                    <div className="row gap-2 flex-wrap">
                      {beanChoices(pick, shop).map((b) => (
                        <button
                          key={b.v}
                          type="button"
                          className={'btn btn-sm ' + (pickBean === b.v ? '' : 'btn-ghost')}
                          onClick={() => setPickBean(b.v)}
                        >
                          {b.label}{b.extra > 0 ? ` +${money(b.extra)}` : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default Cashier;
