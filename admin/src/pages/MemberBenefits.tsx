import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CakeSlice, Dices, Wallet } from 'lucide-react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import { useToast } from '../components/Toast';

// 会员体系 v3：充值入会 → 每杯立减 / 免费杯 / 老带新 / 抽奖返余额。
// 这一页只放「规则参数」；券、积分商城已下线，不再有可配的自动发券规则。
const FEATURE_CARDS: { to: string; icon: any; title: string; desc: string }[] = [
  { to: '/recharge', icon: Wallet, title: '充值管理', desc: '充值档位（建议设 100 / 200 / 500）。单笔充值达到门槛即成为会员，永久有效。' },
  { to: '/lottery', icon: Dices, title: '抽奖设置', desc: '奖池、每箱张数、活动开关。每箱 100% 有奖，奖品直接返到会员余额。' },
  { to: '/products', icon: CakeSlice, title: '商品管理', desc: '在商品编辑里勾选「会员可免一杯」，会员下单时才能拿它抵扣免费杯。' },
];

const yuan = (cents: any) => (Number(cents) || 0) / 100;

const MemberBenefits = () => {
  const [cfg, setCfg] = useState<any>(null);
  const [loadErr, setLoadErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const { flash, node: toast } = useToast();

  const load = () => {
    adminApi.getMemberConfig()
      .then((d: any) => { setCfg(d || {}); setLoadErr(false); })
      .catch(() => setLoadErr(true));
  };
  useEffect(() => { load(); }, []);

  const update = (field: string, value: any) => setCfg({ ...cfg, [field]: value });

  const save = async () => {
    const thresholdCents = Math.round(Number(cfg.memberThresholdCents) || 0);
    const orderOffCents = Math.round(Number(cfg.orderOffCents) || 0);
    const freeCupCapCents = Math.round(Number(cfg.freeCupCapCents) || 0);
    if (thresholdCents < 0 || orderOffCents < 0 || freeCupCapCents < 0) {
      flash('金额不能是负数');
      return;
    }
    setBusy(true);
    try {
      await adminApi.updateMemberConfig({ memberThresholdCents: thresholdCents, orderOffCents, freeCupCapCents });
      flash('已保存');
      await load();
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-title"><h2>会员设置</h2></div>

      <div className="card card-flush">
        <div className="card-head"><h3>会员规则</h3></div>
        <div className="p-5">
          {!cfg ? (
            loadErr ? (
              <div className="empty-state">
                会员设置加载失败：网络或服务异常。
                <button className="btn btn-sm btn-ghost ml-2" onClick={load}>重试</button>
              </div>
            ) : <div className="text-3">加载中…</div>
          ) : (
            <>
              <div className="form-row">
                <label>入会门槛（元）</label>
                <input
                  className="input w-32" type="number" min="0" step="0.01"
                  value={yuan(cfg.memberThresholdCents)}
                  onChange={(e) => update('memberThresholdCents', Math.round(Number(e.target.value || 0) * 100))}
                />
                <p className="text-3 mt-1">单笔充值满这个金额即成为会员，永久有效（不累计，只看单笔）。</p>
              </div>
              <div className="form-row">
                <label>每杯立减（元）</label>
                <input
                  className="input w-32" type="number" min="0" step="0.01"
                  value={yuan(cfg.orderOffCents)}
                  onChange={(e) => update('orderOffCents', Math.round(Number(e.target.value || 0) * 100))}
                />
                <p className="text-3 mt-1">会员每单固定减这么多（运费不减）。这一单用了免费杯，就不再立减。</p>
              </div>
              <div className="form-row">
                <label>每杯免单封顶（元）</label>
                <input
                  className="input w-32" type="number" min="0" step="0.01"
                  value={yuan(cfg.freeCupCapCents)}
                  onChange={(e) => update('freeCupCapCents', Math.round(Number(e.target.value || 0) * 100))}
                />
                <p className="text-3 mt-1">免费杯最多抵这个价，超出部分顾客补差；填 0 表示不封顶（不推荐）。</p>
              </div>
              <div className="form-actions">
                <button className="btn" onClick={save} disabled={busy}>保存会员规则</button>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="card card-flush">
        <div className="card-head"><h3>现在的规则长这样</h3></div>
        <div className="p-5">
          {cfg && (
            <ul className="text-3" style={{ lineHeight: 1.9, paddingLeft: 18 }}>
              <li>单笔充值满 <b>{yuan(cfg.memberThresholdCents)} 元</b> → 成为会员，永久有效。</li>
              <li>会员每杯立减 <b>{yuan(cfg.orderOffCents)} 元</b>；<b>用免费杯抵掉的那一杯不再减</b>，其余杯照减。</li>
              <li>成为会员送 <b>1 杯</b>；好友充值成为会员，你得 <b>1 杯</b>，不限次数、不限时间。</li>
              <li>免费杯只能在「商品管理」里勾选了<b>「会员可免一杯」</b>的商品上用，每杯最多抵 <b>{yuan(cfg.freeCupCapCents)} 元</b>，运费照付。</li>
              <li>「商品管理 → 管理分类」可把大分类（如甜品、蛋糕）设成<b>不参与会员立减</b>；升级后存量分类默认关闭，需手动开启，新建分类默认参与。</li>
              <li>会员每笔实付订单得 <b>1 张抽奖券</b>；红包与免单返余额，神秘礼品到店领取。</li>
              <li>每箱按奖品配置的张数装签并洗牌，<b>100% 有奖</b>；抽完自动开下一箱，月预算不再拦截中奖。</li>
            </ul>
          )}
        </div>
      </div>

      <div className="card card-flush">
        <div className="card-head"><h3>相关设置</h3></div>
        <div className="p-5">
          <div className="row gap-4 wrap">
            {FEATURE_CARDS.map((c) => {
              const Icon = c.icon;
              return (
                <button
                  key={c.to}
                  type="button"
                  className="card"
                  style={{ textAlign: 'left', maxWidth: 320, cursor: 'pointer' }}
                  onClick={() => nav(c.to)}
                >
                  <div className="row gap-2 items-center"><Icon size={18} /><b>{c.title}</b></div>
                  <p className="text-3 mt-2 mb-0">{c.desc}</p>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      {toast}
    </div>
  );
};

export default MemberBenefits;
