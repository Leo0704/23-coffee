import { api } from '../../services/api';
import { logWarn } from '../../utils/log';

// 会员玩法（独立介绍页）：只讲权益细则，不掺账户/充值操作（那是会员中心的事）。
Page({
  data: {
    rules: [] as any[],
    loadErr: false,
    isMember: false,
  },

  onLoad() {
    this.loadRules();
    this.loadMemberState();
  },

  async loadMemberState() {
    if (!wx.getStorageSync('token')) return;
    try {
      const m: any = await api.getMember();
      this.setData({ isMember: !!m?.isMember });
    } catch {
      // 状态查不到不挡看玩法，按钮按非会员显示（进会员中心会再确认登录）
    }
  },

  async loadRules() {
    try {
      const pub: any = await api.getMemberGameplay();
      this.setData({ rules: Array.isArray(pub?.gameplay) ? pub.gameplay : [], loadErr: false });
    } catch (e) {
      logWarn('member-intro', '玩法加载失败', e);
      this.setData({ loadErr: true });
    }
  },

  onCta() {
    if (this.data.isMember) {
      wx.navigateBack({
        fail: () => wx.redirectTo({ url: '/pages/member/member' }),
      });
    } else {
      wx.setStorageSync('member:pendingRecharge', '1'); wx.switchTab({ url: '/pages/member/member' });
    }
  },
});
