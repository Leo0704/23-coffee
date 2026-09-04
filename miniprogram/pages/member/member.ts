import { api } from '../../services/api';

const app = getApp<IAppOption>();

Page({
  data: {
    isLogin: false,
    member: null as any,
    couponTip: '',
    rules: [
      {
        title: '攒积分换咖啡',
        desc: '实付 1 元 = 1 分，注册送 50 分。满 300 分可换任意咖啡一杯（到店自提）。',
      },
      {
        title: '满额送券 · 老带新',
        desc: '累计实付每满 100 元，自动发 3 元无门槛券。邀请好友完成首单，你得 6 元无门槛券。',
      },
      {
        title: '生日全场 88 折',
        desc: '填写生日后，生日前 3 天自动发券，生日前后共 7 天全场可用（一年一张）。',
      },
    ],
  },

  onShow() {
    const token = wx.getStorageSync('token');
    this.setData({ isLogin: !!token });
    if (token) this.loadMember();
    else this.setData({ member: null });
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
      this.setData({ member: { ...member, _birthText } });
      this.loadCouponTip();
    } catch {}
  },

  // 卡包里最快过期的可用券，制造回访紧迫感知
  async loadCouponTip() {
    try {
      const raw: any[] = (await api.getMyCoupons()) || [];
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
        } catch {
          wx.showToast({ title: '登录失败', icon: 'none' });
        }
      },
    });
  },

  onPoints() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/points/points' });
  },

  onCoupons() {
    if (!this.data.isLogin) return this.onLogin();
    wx.navigateTo({ url: '/pages/coupons/coupons' });
  },

  onBirthday() {
    if (!this.data.isLogin) return this.onLogin();
    const member = this.data.member;
    if (member?.birthday && (member.birthdayModifyCount ?? 0) >= 1) {
      wx.showToast({ title: '生日已设置且不可再改', icon: 'none' });
      return;
    }
    wx.showModal({
      title: member?.birthday ? '修改生日（仅一次）' : '填写生日',
      editable: true,
      placeholderText: '格式 1990-01-15',
      content: member?.birthday || '',
      success: async (res) => {
        if (!res.confirm || !res.content) return;
        try {
          const m: any = await api.setBirthday(res.content.trim());
          this.setData({ member: m });
          wx.showToast({ title: '已保存' });
        } catch {}
      },
    });
  },

  onGoShop() {
    wx.switchTab({ url: '/pages/shop/shop' });
  },

  onShareAppMessage() {
    const code = this.data.member?.invitationCode || '';
    return {
      title: '23COFFEE会员权益 · 攒分换咖啡',
      path: code ? `/pages/index/index?invite=${code}` : '/pages/member/member',
    };
  },
});
