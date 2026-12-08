/* Recovered H5 module map. See README.md for source limitations. */
export default {
  "0fa0": function (n, i, t) {
    "use strict";
    (t.d(i, "b", function () {
      return e;
    }),
      t.d(i, "c", function () {
        return o;
      }),
      t.d(i, "a", function () {
        return a;
      }));
    var a = {
        uniIcons: t("2ba4").default,
        shoproLoginModal: t("4935").default,
      },
      e = function () {
        var n = this,
          i = n.$createElement,
          t = n._self._c || i;
        return t(
          "v-uni-view",
          { staticClass: "personal-info" },
          [
            t(
              "v-uni-view",
              { staticClass: "info-group" },
              [
                t(
                  "v-uni-view",
                  {
                    staticClass: "info-row",
                    on: {
                      click: function (i) {
                        ((arguments[0] = i = n.$handleEvent(i)),
                          n.uploadload.apply(void 0, arguments));
                      },
                    },
                  },
                  [
                    t("v-uni-view", { staticClass: "info-left" }, [
                      n._v("头像"),
                    ]),
                    t(
                      "v-uni-view",
                      { staticClass: "info-right" },
                      [
                        t("v-uni-image", {
                          staticClass: "avatar",
                          attrs: {
                            src: n.userinfo.headimg,
                            mode: "aspectFill",
                          },
                        }),
                        t("uni-icons", {
                          staticClass: "arrow",
                          attrs: {
                            color: "#666",
                            type: "arrowright",
                            size: "18",
                          },
                        }),
                      ],
                      1,
                    ),
                  ],
                  1,
                ),
                t(
                  "v-uni-view",
                  {
                    staticClass: "info-row",
                    on: {
                      click: function (i) {
                        ((arguments[0] = i = n.$handleEvent(i)),
                          n.toPage("changename"));
                      },
                    },
                  },
                  [
                    t("v-uni-view", { staticClass: "info-left" }, [
                      n._v("昵称"),
                    ]),
                    t(
                      "v-uni-view",
                      { staticClass: "info-right" },
                      [
                        t("v-uni-text", { staticClass: "info-value" }, [
                          n._v(n._s(n.userinfo.nickName)),
                        ]),
                        t("uni-icons", {
                          staticClass: "arrow",
                          attrs: {
                            color: "#666",
                            type: "arrowright",
                            size: "18",
                          },
                        }),
                      ],
                      1,
                    ),
                  ],
                  1,
                ),
                t(
                  "v-uni-view",
                  {
                    staticClass: "info-row",
                    on: {
                      click: function (i) {
                        ((arguments[0] = i = n.$handleEvent(i)),
                          n.toPage("passwordone"));
                      },
                    },
                  },
                  [
                    t("v-uni-view", { staticClass: "info-left" }, [
                      n._v("密码修改"),
                    ]),
                    t(
                      "v-uni-view",
                      { staticClass: "info-right" },
                      [
                        t("uni-icons", {
                          staticClass: "arrow",
                          attrs: {
                            color: "#666",
                            type: "arrowright",
                            size: "18",
                          },
                        }),
                      ],
                      1,
                    ),
                  ],
                  1,
                ),
                t(
                  "v-uni-view",
                  {
                    staticClass: "info-row no-border",
                    on: {
                      click: function (i) {
                        ((arguments[0] = i = n.$handleEvent(i)),
                          n.toPage("AddressList"));
                      },
                    },
                  },
                  [
                    t("v-uni-view", { staticClass: "info-left" }, [
                      n._v("收货地址"),
                    ]),
                    t(
                      "v-uni-view",
                      { staticClass: "info-right" },
                      [
                        t("uni-icons", {
                          staticClass: "arrow",
                          attrs: {
                            color: "#666",
                            type: "arrowright",
                            size: "18",
                          },
                        }),
                      ],
                      1,
                    ),
                  ],
                  1,
                ),
              ],
              1,
            ),
            t("shopro-login-modal", {
              attrs: { showLogin: n.showLogin },
              on: {
                loginhidden: function (i) {
                  ((arguments[0] = i = n.$handleEvent(i)),
                    n.loginhidden.apply(void 0, arguments));
                },
              },
            }),
          ],
          1,
        );
      },
      o = [];
  },
  "3dd5": function (n, i, t) {
    var a = t("f859");
    ("string" === typeof a && (a = [[n.i, a, ""]]),
      a.locals && (n.exports = a.locals));
    var e = t("4f06").default;
    e("5696c64d", a, !0, { sourceMap: !1, shadowMode: !1 });
  },
  "85e9": function (n, i, t) {
    "use strict";
    t.r(i);
    var a = t("b236"),
      e = t.n(a);
    for (var o in a)
      ["default"].indexOf(o) < 0 &&
        (function (n) {
          t.d(i, n, function () {
            return a[n];
          });
        })(o);
    i["default"] = e.a;
  },
  b236: function (n, i, t) {
    "use strict";
    var a = t("4ea4");
    (Object.defineProperty(i, "__esModule", { value: !0 }),
      (i.default = void 0));
    var e = a(t("2ba4"));
    i.default = {
      components: { uniIcons: e.default },
      data: function () {
        return { userinfo: {}, showLogin: !1, avatarUploading: !1 };
      },
      onShow: function () {
        this.getinit();
      },
      methods: {
        getinit: function () {
          var n = this;
          return this.request("/member/getMemberDetails").then(function (i) {
            (-500 == i.data.code && (n.showLogin = !0),
              1 == i.data.code && (n.userinfo = i.data.data));
          });
        },
        loginhidden: function (n) {
          this.showLogin = n;
        },
        uploadload: function () {
          var n = this;
          if (n.avatarUploading) return;
          uni.chooseImage({
            count: 1,
            sourceType: ["album"],
            success: function (i) {
              if (i.tempFiles && i.tempFiles[0] && i.tempFiles[0].size > 1024 * 1024) { n.$tip('头像不能超过1MB，请选择较小的图片'); return; }
              n.avatarUploading = !0;
              uni.showLoading({ title: '正在保存头像', mask: !0 });
              var finish = function () { n.avatarUploading = !1; uni.hideLoading(); };
              uni.uploadFile({
                url: "/upload/image",
                filePath: i.tempFilePaths[0],
                name: "iFile",
                header: { token: uni.getStorageSync("TOKEN"), Version: "102" },
                success: function (i) {
                  var uploaded;
                  try { uploaded = JSON.parse(i.data); } catch (_) { finish(); n.$tip('图片上传失败，请重试'); return; }
                  if (uploaded.code !== 1 || !uploaded.data || !uploaded.data.file_path) { finish(); n.$tip(uploaded.msg || '图片上传失败，原头像已保留'); return; }
                  n.request("/member/editMember", {
                    avatarUrl: uploaded.data.file_path,
                  }).then(function (i) {
                    if (i.data.code !== 1) { finish(); n.$tip(i.data.msg || '头像保存失败'); return; }
                    n.getinit().then(function () { finish(); n.$tip(n.userinfo.headimg === uploaded.data.file_path ? '头像已更新' : '头像未更新，请刷新后重试'); }, function () { finish(); n.$tip('头像已保存，请重新进入个人中心查看'); });
                  }, function () { finish(); n.$tip('头像保存失败，请重试'); });
                },
                fail: function () { finish(); n.$tip('图片上传失败，请重试'); },
              });
            },
          });
        },
        toPage: function (n) {
          uni.navigateTo({ url: n });
        },
      },
    };
  },
  ee63: function (n, i, t) {
    "use strict";
    var a = t("3dd5"),
      e = t.n(a);
    e.a;
  },
  f857: function (n, i, t) {
    "use strict";
    t.r(i);
    var a = t("0fa0"),
      e = t("85e9");
    for (var o in e)
      ["default"].indexOf(o) < 0 &&
        (function (n) {
          t.d(i, n, function () {
            return e[n];
          });
        })(o);
    t("ee63");
    var s,
      r = t("f0c5"),
      c = Object(r["a"])(
        e["default"],
        a["b"],
        a["c"],
        !1,
        null,
        "0879da34",
        null,
        !1,
        a["a"],
        s,
      );
    i["default"] = c.exports;
  },
  f859: function (n, i, t) {
    var a = t("24fb");
    ((i = a(!1)),
      i.push([
        n.i,
        '@charset "UTF-8";\n/**\n * 这里是uni-app内置的常用样式变量\n *\n * uni-app 官方扩展插件及插件市场（https://ext.dcloud.net.cn）上很多三方插件均使用了这些样式变量\n * 如果你是插件开发者，建议你使用scss预处理，并在插件代码中直接使用这些变量（无需 import 这个文件），方便用户通过搭积木的方式开发整体风格一致的App\n *\n */\n/**\n * 如果你是App开发者（插件使用者），你可以通过修改这些变量来定制自己的插件主题，实现自定义主题功能\n *\n * 如果你的项目同样使用了scss预处理，你也可以直接在你的 scss 代码中使用如下变量，同时无需 import 这个文件\n */\n/* 颜色变量 */\n/* 行为相关颜色 */\n/* 文字基本颜色 */\n/* 背景颜色 */\n/* 边框颜色 */\n/* 尺寸变量 */\n/* 文字尺寸 */\n/* 图片尺寸 */\n/* Border Radius */\n/* 水平间距 */\n/* 垂直间距 */\n/* 透明度 */\n/* 文章场景相关 */.personal-info[data-v-0879da34]{min-height:100%;background:#f5f5f5}.personal-info .info-group[data-v-0879da34]{margin-top:%?20?%;background:#fff}.personal-info .info-row[data-v-0879da34]{display:-webkit-box;display:-webkit-flex;display:flex;-webkit-box-pack:justify;-webkit-justify-content:space-between;justify-content:space-between;-webkit-box-align:center;-webkit-align-items:center;align-items:center;margin:0 %?30?%;height:%?109?%;border-bottom:%?2?% solid #eee}.personal-info .info-row.no-border[data-v-0879da34]{border-bottom:none}.personal-info .info-left[data-v-0879da34]{font-size:%?30?%;color:#333}.personal-info .info-right[data-v-0879da34]{display:-webkit-box;display:-webkit-flex;display:flex;-webkit-box-align:center;-webkit-align-items:center;align-items:center}.personal-info .info-right .info-value[data-v-0879da34]{color:#999;font-size:%?28?%;margin-right:%?8?%}.personal-info .info-right .avatar[data-v-0879da34]{width:%?80?%;height:%?80?%;border-radius:50%;margin-right:%?8?%}.personal-info .info-right .arrow[data-v-0879da34]{position:relative;top:%?2?%}',
        "",
      ]),
      (n.exports = i));
  },
};
