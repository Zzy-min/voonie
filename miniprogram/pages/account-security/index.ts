import { bindPhoneIdentity, bindWeChatIdentity, deleteAccountData, getIdentityStatus, getCurrentUser, IdentityStatus } from "../../utils/api";
import { getNavInfo } from "../../utils/nav";
import { enableHomeShareMenu, homeShareHandlers } from "../../utils/homeShare";

const { parseHandoff } = require("../../utils/agent-handoff");

Page({
  ...homeShareHandlers,
  data: {
    statusBarHeight: 20,
    navBarHeight: 44,
    navRightPadding: 96,
    loading: true,
    failed: false,
    action: "",
    identities: null as IdentityStatus | null,
    required: false,
  },

  agentReturnUrl: "",
  onLoad(options: Record<string, string>) {
    let raw = options.agentReturn || "";
    try { raw = decodeURIComponent(raw); } catch (_) { raw = ""; }
    const match = raw.match(/^\/pages\/(?:calendar|bookshelf)\/index\?(.+)$/);
    const target = match && parseHandoff({path: raw.split("?")[0], query: match[1]});
    if (target?.fromAgent) this.agentReturnUrl = target.url;
    enableHomeShareMenu();
    const nav = getNavInfo();
    this.setData({
      statusBarHeight: nav.statusBarHeight,
      navBarHeight: nav.navBarHeight,
      navRightPadding: nav.navRightPadding,
      required: options.required === "1",
    });
    this.loadStatus();
  },

  async loadStatus() {
    this.setData({ loading: true, failed: false });
    try {
      const identities = await getIdentityStatus();
      this.setData({ identities, loading: false });
      if (this.data.required && identities.wechat_bound) await this.finishRequiredLogin();
    } catch (_) {
      this.setData({ loading: false, failed: true });
    }
  },

  async finishRequiredLogin() {
    const user = await getCurrentUser();
    if (!user) throw new Error("登录状态已失效，请重新登录");
    getApp<any>().globalData.currentUser = user;
    setTimeout(() => {
      if (this.agentReturnUrl) wx.redirectTo({url: this.agentReturnUrl});
      else wx.switchTab({url: "/pages/index/index"});
    }, 500);
  },

  async onBindWeChat() {
    if (this.data.action || this.data.identities?.wechat_bound) return;
    this.setData({ action: "wechat" });
    try {
      const result: any = await new Promise((resolve, reject) => {
        wx.login({
          success: (res) => res.code ? resolve(res) : reject(new Error("微信凭证获取失败")),
          fail: reject,
        });
      });
      const identities = await bindWeChatIdentity(result.code);
      this.setData({ identities, action: "" });
      wx.showToast({ title: "微信已绑定", icon: "success" });
      if (this.data.required) await this.finishRequiredLogin();
    } catch (error: any) {
      this.setData({ action: "", failed: !!(this.data.required && this.data.identities?.wechat_bound) });
      wx.showToast({ title: error?.message || "绑定失败，请重试", icon: "none" });
    }
  },

  async onBindPhone(e: WechatMiniprogram.CustomEvent) {
    if (this.data.action || this.data.identities?.phone_bound) return;
    if (!this.data.identities?.wechat_bound) {
      wx.showToast({ title: "请先绑定微信", icon: "none" });
      return;
    }
    const detail: any = e.detail || {};
    if (!detail.code) {
      if (!/deny|cancel/i.test(detail.errMsg || "")) wx.showToast({ title: "未能获取手机号", icon: "none" });
      return;
    }
    this.setData({ action: "phone" });
    try {
      const identities = await bindPhoneIdentity(detail.code);
      this.setData({ identities, action: "" });
      wx.showToast({ title: "手机号已绑定", icon: "success" });
    } catch (error: any) {
      this.setData({ action: "" });
      wx.showToast({ title: error?.message || "绑定失败，请重试", icon: "none" });
    }
  },

  onBack() {
    if (this.data.required) wx.reLaunch({ url: "/pages/auth/index" });
    else wx.navigateBack();
  },
  onRetry() { this.loadStatus(); },
  onDeleteAccount() {
    if (this.data.action) return;
    wx.showModal({
      title: "永久注销账号？",
      content: "将删除全部日记、图片、录音、AI 生成记录、角色与账号设置，且无法恢复。",
      confirmText: "永久注销",
      confirmColor: "#C4513A",
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ action: "delete" });
        try {
          await deleteAccountData();
          const app = getApp<any>();
          if (app?.globalData) {
            app.globalData.currentUser = null;
            app.globalData.token = null;
            app.globalData.hasDraft = false;
          }
          wx.showToast({ title: "账号已注销", icon: "success" });
          setTimeout(() => wx.reLaunch({ url: "/pages/auth/index" }), 500);
        } catch (error: any) {
          this.setData({ action: "" });
          wx.showToast({ title: error?.message || "注销失败，请重试", icon: "none" });
        }
      },
    });
  },
});
