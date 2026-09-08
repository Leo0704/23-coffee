import { api } from '../../services/api';
import { isLocalDev } from '../../config';

const app = getApp<IAppOption>();

Page({
  data: {
    isLogin: false,
    member: null as any,
    memberError: false,
    couponTip: '',
    // 充值
    rechargeOpen: false,
    tiers: [] as any[],
    tiersLoading: true,
    rechargeBusy: false,
    showLottery: false,
    couponCount: 0,
    rulesOpen: false,
    benefitsOpen: false,
    rules: [
      {
        title: '攒积分换好喝',
        desc: '实付 1 元 = 1 分，注册送 50 分。积分能在「积分商城」兑换指定饮品（进入会员中心→积分商城 查看可兑品）。',
      },
      {
        title: '满额送券',
        desc: '累计实付每满 100 元，自动发 3 元无门槛券。',
        _feat: 'milestone',
      },
      {
        title: '老带新返券',
        desc: '邀请好友完成首单，你得 6 元无门槛券（每月有上限）。',
        _feat: 'referral',
      },
      {
        title: '生日全场 88 折',
        desc: '填生日后，生日前 3 天自动发券，生日前后共 7 天全场可用（一年一张）。',
        _feat: 'birthday',
      },
      {
        title: '余额储值',
        desc: '在线充值到余额，点单可用余额支付；储值活动期间充值还有赠券（见上方活动卡）。',
      },
    ],
  },

  onLoad(options: any) {
    // 确认订单点「去充值」带 ?recharge=1，进来直接打开充值档位
    if (options && options.recharge === '1') this._pendingRecharge = true;
  },

  onShow() {
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.loadMember();
    else this.setData({ member: null });
    this.applyRules(token ? (this.data.member || null) : null);
    // 充值档位公开：登录与否都拉；失败置 []（显示“暂未开启”而非一直空白）
    api.rechargeTiers().then((tiers: any) => {
      this.setData({ tiers: Array.isArray(tiers) ? tiers : [], tiersLoading: false });
    }).catch(() => this.setData({ tiers: [], tiersLoading: false }));
    this.loadLotteryStatus();
    this.maybeOpenRecharge();
  },

  // 会员玩法卡：后端返回各玩法开关（跟券模板启用状态走），停用的活动不再展示。
  // 未登录拉不到 member → 兜底调公开会员概况接口；再失败就展示全部（宁可多列不误导缺失）。
  async applyRules(member: any) {
    const f = member?.features;
    if (f) { this.setData({ rules: this.data.rules.filter((r: any) => r._feat !== 'milestone' || f.milestone).filter((r: any) => r._feat !== 'referral' || f.referral).filter((r: any) => r._feat !== 'birthday' || f.birthday) }); return; }
    try {
      const pub: any = await api.getMemberFeatures();
      if (pub?.features) {
        const pf = pub.features;
        this.setData({ rules: this.data.rules.filter((r: any) => r._feat !== 'milestone' || pf.milestone).filter((r: any) => r._feat !== 'referral' || pf.referral).filter((r: any) => r._feat !== 'birthday' || pf.birthday) });
      }
    } catch {}
  },

  // 抽奖活动开着才显示入口
  async loadLotteryStatus() {
    try {
      const st: any = await api.getLotteryStatus();
      this.setData({ showLottery: !!(st && st.enabled && st.poolCount > 0) });
    } catch {
      this.setData({ showLottery: false });
    }
  },

  async loadMember() {
    try {
      const member: any = await api.getMember();
      // 生日显示简短化：1990-01-15 → 生日 1月15日；未填则短句引导
      const b = member?.birthday;
      let _birthText = '领生日礼';
      if (b) {
        const parts = String(b).split('-');
        _birthText = parts.length === 3 ? `生日 ${Number(parts[1])}月${Number(parts[2])}日` : String(b);
      }
      this.setData({ member: { ...member, _birthText }, memberError: false });
      this.loadCouponTip();
    } catch {
      // 已登录但拉取失败：顶部给重试条，不再静默显示“0 分/空”
      this.setData({ memberError: true });
    }
  },

  // 卡包里最快过期的可用券，制造回访紧迫感知
  async loadCouponTip() {
    try {
      const raw: any[] = (await api.getMyCoupons()) || [];
      // 优惠券瓷砖：未使用的张数
      const usableAll = raw.filter((c) => c.status === 1);
      this.setData({ couponCount: usableAll.length || 0 });
      const usable = raw.filter((c) => c.status === 1 && c.validTo);
      if (!usable.length) return this.setData({ couponTip: '' });
      usable.sort((a, b) => new Date(a.validTo).getTime() - new Date(b.validTo).getTime());
      const soon = usable[0];
      const days = Math.max(0, Math.ceil((new Date(soon.validTo).getTime() - Date.now()) / 86400000));
      const face =
        soon.type === 4 ? '免单券' : soon.type === 5 ? `${Math.round(Number(soon.discountRate || 1) * 100)}折券` : `${soon.discountCents / 100}元券`;
      this.setData({ couponTip: days <= 0 ? `${face}今天到期` : `${face}还剩 ${days} 天到期` });
    } catch {}
  },

  onLogin() {
    wx.login({
      success: async (res: any) => {
        if (!res.code) return;
        try {
          const invite = wx.getStorageSync('pendingInvite') || undefined;
          const data: any = await api.wxLogin(res.code, invite);
          if (invite) wx.removeStorageSync('pendingInvite');
          app.setLogin(data.token, data.userInfo);
          this.setData({ isLogin: true });
          this.loadMember();
          wx.showToast({ title: data.isNewUser ? '欢迎加入' : '欢迎回来' });
          this.maybeOpenRecharge();
        } catch {
          wx.showToast({ title: '登录失败', icon: 'none' });
          if (isLocalDev) {
            wx.showModal({
              title: '微信登录不可用',
              content: '本地调试未配置微信密钥，是否用“调试账号”进入？',
              confirmText: '调试登录',
              success: (r: any) => { if (r.confirm) this.onDevLogin(); },
            });
          }
        }
      },
      fail: () => {
        if (isLocalDev) {
          wx.showModal({
            title: '微信登录不可用',
            content: '本地调试未配置微信密钥，是否用“调试账号”进入？',
            confirmText: '调试登录',
            success: (r: any) => { if (r.confirm) this.onDevLogin(); },
          });
        } else {
          wx.showToast({ title: '登录失败，请重试', icon: 'none' });
        }
      },
    });
  },

  // 本地调试登录（仅本地环境：后端生产会拒绝）
  async onDevLogin() {
    try {
      const data: any = await api.devLogin();
      app.setLogin(data.token, data.userInfo);
      this.setData({ isLogin: true });
      this.loadMember();
      wx.showToast({ title: '已用调试账号登录' });
      this.maybeOpenRecharge();
    } catch {
      wx.showToast({ title: '调试登录失败', icon: 'none' });
    }
  },

  onLottery() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/lottery/lottery' });
  },

  onPoints() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/points/points' });
  },

  onCoupons() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/coupons/coupons' });
  },

  // 生日用日期选择器（picker mode=date），不再手写；一年只能设/改一次
  onBirthdayPick(e: any) {
    if (!this.data.isLogin) return this.onLogin();
    const date = e.detail?.value;
    if (!date) return;
    const member = this.data.member;
    if (member?.birthday && (member.birthdayModifyCount ?? 0) >= 1) {
      wx.showToast({ title: '生日已设置且不可再改', icon: 'none' });
      return;
    }
    api.setBirthday(date)
      .then((m: any) => {
        const b = m?.birthday || date;
        const parts = String(b).split('-');
        const _birthText = parts.length === 3 ? `生日 ${Number(parts[1])}月${Number(parts[2])}日` : String(b);
        this.setData({ member: { ...(this.data.member || {}), ...(m || {}), birthday: b, _birthText } });
        wx.showToast({ title: '生日已保存，券会自动发', icon: 'success' });
      })
      .catch(() => wx.showToast({ title: '保存失败', icon: 'none' }));
  },

  // “会员玩法”折叠展开
  toggleRules() {
    this.setData({ rulesOpen: !this.data.rulesOpen });
  },

  // “我的权益”折叠展开
  toggleBenefits() {
    this.setData({ benefitsOpen: !this.data.benefitsOpen });
  },

  // —— 在线充值 ——
  // 积分商城入口
  onRedeemMall() {
    wx.navigateTo({ url: '/pages/redeem/redeem' });
  },

  // 充值入口：未登录也能看活动（档位公开），但实际支付需登录+绑号
  async onRecharge() {
    if (!this.data.isLogin) {
      // 先看活动，再引导登录（登录成功后自动重开充值弹层）
      this._pendingRecharge = true;
      const ok = await new Promise<boolean>((resolve) => {
        wx.showModal({
          title: '登录后即可充值',
          content: '储值活动面向会员：登录后充值，余额+赠券到账。现在去登录？',
          confirmText: '去登录',
          cancelText: '先看看',
          success: (r) => resolve(!!r.confirm),
          fail: () => resolve(false),
        });
      });
      if (ok) {
        this.onLogin();
        return;
      }
      this._pendingRecharge = false;
      this.openRechargeSheet(); // 未登录也允许先看档位
      return;
    }
    this.openRechargeSheet();
  },

  // 打开充值档位弹层（档位公开接口，未登录也能拉）
  async openRechargeSheet() {
    try {
      const tiers = (await api.rechargeTiers()) || [];
      if (!tiers.length) {
        wx.showToast({ title: '充值活动暂未开启', icon: 'none' });
        return;
      }
      this.setData({ tiers, rechargeOpen: true });
    } catch {
      wx.showToast({ title: '获取充值档失败', icon: 'none' });
    }
  },

  // 登录/调试登录成功后：若用户是奔着充值来的，自动重开充值弹层
  maybeOpenRecharge() {
    if (this._pendingRecharge) {
      this._pendingRecharge = false;
      this.openRechargeSheet();
    }
  },

  closeRecharge() {
    this.setData({ rechargeOpen: false });
  },
  noop() {},

  async doRecharge(e: any) {
    const tierId = Number(e.currentTarget.dataset.id);
    if (this.data.rechargeBusy) return;
    // 支付前必须已绑手机号（钱要落到真实会员头上）；未绑则引导去“我的”绑号
    if (!this.data.isLogin) { this.closeRecharge(); this.onRecharge(); return; }
    const me: any = await api.getMe().catch(() => null);
    if (me && !me.phone) {
      wx.showModal({
        title: '需先绑定手机号',
        content: '充值需实名到你的会员账户，请先在“我的”页一键绑定手机号。',
        showCancel: false,
        success: () => wx.switchTab({ url: '/pages/profile/profile' }),
      });
      return;
    }
    this.setData({ rechargeBusy: true });
    try {
      const rc: any = await api.createRecharge(tierId);
      const pay: any = await api.payRecharge(rc.rechargeId);
      const p = pay.payParams;
      if (!p || !p.package) throw new Error('pay params empty');
      this.setData({ rechargeOpen: false });
      const donePay = () => {
        wx.showToast({ title: '充值成功！赠券已到卡包', icon: 'success' });
        this.loadMember();
      };
      // 支付结果以服务端入账为准：成功/不确定都轮询几秒，防「已扣款却提示未完成」再点重复付
      const pollPaid = () => {
        let n = 0;
        const tick = () => {
          n += 1;
          api.myRecharges().then((d: any) => {
            const hit = (d?.list || []).find((x: any) => x.id === rc.rechargeId);
            if (hit && Number(hit.status) === 2) { donePay(); return; }
            if (n < 8) setTimeout(tick, 1000);
            else { wx.showToast({ title: '支付结果确认中，可稍后在充值记录查看', icon: 'none' }); this.loadMember(); }
          }).catch(() => { if (n < 8) setTimeout(tick, 1000); });
        };
        tick();
      };
      wx.requestPayment({
        timeStamp: p.timeStamp,
        nonceStr: p.nonceStr,
        package: p.package,
        signType: p.signType || 'MD5',
        paySign: p.paySign,
        success: () => { pollPaid(); },
        fail: () => { pollPaid(); }, // 可能已支付（响应丢失/超时）：轮询确认后再决定
      });
    } catch (err: any) {
      wx.showToast({ title: (err?.code === 20002 ? '请先绑定手机号' : '充值失败，请重试'), icon: 'none' });
    } finally {
      this.setData({ rechargeBusy: false });
    }
  },

  onShareAppMessage() {
    const code = this.data.member?.invitationCode || '';
    return {
      title: '23COFFEE会员权益 · 攒分换咖啡',
      path: code ? `/pages/index/index?invite=${code}` : '/pages/member/member',
    };
  },
});
