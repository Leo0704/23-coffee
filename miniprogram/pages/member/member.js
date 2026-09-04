"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const api_1 = require("../../services/api");
const app = getApp();
Page({
    data: {
        isLogin: false,
        member: null,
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
        if (token)
            this.loadMember();
        else
            this.setData({ member: null });
    },
    async loadMember() {
        try {
            const member = await api_1.api.getMember();
            this.setData({ member });
        }
        catch (_a) { }
    },
    onLogin() {
        wx.login({
            success: async (res) => {
                if (!res.code)
                    return;
                try {
                    const invite = wx.getStorageSync('pendingInvite') || undefined;
                    const data = await api_1.api.wxLogin(res.code, invite);
                    if (invite)
                        wx.removeStorageSync('pendingInvite');
                    app.setLogin(data.token, data.userInfo);
                    this.setData({ isLogin: true });
                    this.loadMember();
                    wx.showToast({ title: data.isNewUser ? '欢迎加入' : '欢迎回来' });
                }
                catch (_a) {
                    wx.showToast({ title: '登录失败', icon: 'none' });
                }
            },
        });
    },
    onPoints() {
        if (!this.data.isLogin)
            return this.onLogin();
        wx.navigateTo({ url: '/pages/points/points' });
    },
    onCoupons() {
        if (!this.data.isLogin)
            return this.onLogin();
        wx.navigateTo({ url: '/pages/coupons/coupons' });
    },
    onBirthday() {
        var _a;
        if (!this.data.isLogin)
            return this.onLogin();
        const member = this.data.member;
        if ((member === null || member === void 0 ? void 0 : member.birthday) && ((_a = member.birthdayModifyCount) !== null && _a !== void 0 ? _a : 0) >= 1) {
            wx.showToast({ title: '生日已设置且不可再改', icon: 'none' });
            return;
        }
        wx.showModal({
            title: (member === null || member === void 0 ? void 0 : member.birthday) ? '修改生日（仅一次）' : '填写生日',
            editable: true,
            placeholderText: '格式 1990-01-15',
            content: (member === null || member === void 0 ? void 0 : member.birthday) || '',
            success: async (res) => {
                if (!res.confirm || !res.content)
                    return;
                try {
                    const m = await api_1.api.setBirthday(res.content.trim());
                    this.setData({ member: m });
                    wx.showToast({ title: '已保存' });
                }
                catch (_a) { }
            },
        });
    },
    onGoShop() {
        wx.switchTab({ url: '/pages/shop/shop' });
    },
    onShareAppMessage() {
        var _a;
        const code = ((_a = this.data.member) === null || _a === void 0 ? void 0 : _a.invitationCode) || '';
        return {
            title: '23COFFEE会员权益 · 攒分换咖啡',
            path: code ? `/pages/index/index?invite=${code}` : '/pages/member/member',
        };
    },
});
