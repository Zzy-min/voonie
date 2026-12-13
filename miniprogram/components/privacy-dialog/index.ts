import { registerPrivacyPresenter, resolvePrivacyDecision, unregisterPrivacyPresenter, PrivacyPresenter } from "../../utils/privacy";

Component({
  data: {
    visible: false,
    referrer: "",
  },

  lifetimes: {
    attached() {
      const presenter: PrivacyPresenter = {
        show: (referrer = "") => this.setData({ visible: true, referrer }),
        hide: () => this.setData({ visible: false }),
      };
      (this as any)._privacyPresenter = presenter;
      registerPrivacyPresenter(presenter);
    },
    detached() {
      const presenter = (this as any)._privacyPresenter as PrivacyPresenter | undefined;
      if (presenter) unregisterPrivacyPresenter(presenter);
    },
  },

  pageLifetimes: {
    show() {
      const presenter = (this as any)._privacyPresenter as PrivacyPresenter | undefined;
      if (presenter) registerPrivacyPresenter(presenter);
    },
    hide() {
      const presenter = (this as any)._privacyPresenter as PrivacyPresenter | undefined;
      if (presenter) unregisterPrivacyPresenter(presenter);
    },
  },

  methods: {
    noop() {},
    onOpenContract() {
      if (typeof wx !== "undefined" && typeof wx.openPrivacyContract === "function") {
        wx.openPrivacyContract({
          fail: () => wx.navigateTo({ url: "/pages/legal/index?type=privacy" }),
        });
      } else {
        wx.navigateTo({ url: "/pages/legal/index?type=privacy" });
      }
    },
    onDisagree() {
      resolvePrivacyDecision(false);
    },
    onAgree() {
      resolvePrivacyDecision(true, "voling-privacy-agree-btn");
    },
  },
});
