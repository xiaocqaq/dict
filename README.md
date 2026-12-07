# 词根单词 · 网页学习空间

从用户提供的 `com.xfs.rootwords` 3.0.4 APK 的接口协议适配而来。独立网页版，非官方发布。原账号、词典和词书数据继续由 `https://cigendanci.cn` 提供，不创建另一套账号。

在线使用：**https://dict.mxiao.top**。源码：https://github.com/xiaocqaq/dict 。

## 运行

需要 Node.js 22 或更高版本，无第三方运行依赖。解压后进入项目目录：

```sh
npm start
```

在运行程序的电脑上打开 **http://127.0.0.1:3210**。也可直接运行 `node server.mjs`。不要双击 HTML；API 适配及登录会话需要 Node 服务。

## 功能与当前边界

- 使用原应用手机号密码或验证码登录；短信只在点击“获取验证码”后发送。
- 搜索单词、派生词根、词源；查阅音标、释义、词形、构词和例句，播放原服务发音。
- 浏览原词书分类，登录后读取原账号书架。
- 收藏词条和翻卡复习：按账号分别保存在此浏览器，游客单独保存。
- 词书页面用于浏览及选择查词上下文；尚未迁移原应用加密 SQLite 全词库、整书背词计划和 ZIP 云进度同步。网页版收藏与复习不会回写原应用。清除浏览器数据会清除这些本地记录。
- 原服务仍决定内容可见性和会员权限。没有创建虚构数据，也不绕过原服务权限。

## 认证与部署

原应用 token 只存在本站 Node 进程内存。浏览器只有 HttpOnly / SameSite=Strict 会话 cookie；密码不落盘，后端不记录请求体。登录会话最长闲置12小时，游客会话15分钟；重启服务需要重新登录。不要把登录接口置于明文公网 HTTP。

公网使用自己的 HTTPS 域名和反向代理：

```sh
PUBLIC_ORIGIN=https://words.example.com HOST=127.0.0.1 PORT=3210 npm start
```

上面的域名是示例，替换为自己的实际域名。反向代理将该域名根路径转发到 `http://127.0.0.1:3210`，保留 Host。当前资源路径以根路径部署为前提。公网域名需与 PUBLIC_ORIGIN 完全一致；HTTP(S) 外部访问未配置时会被拒绝。HTTPS 配置会给 cookie 加 Secure。

当前实例已部署至 `https://dict.mxiao.top`，安装路径 `/opt/rootwords-web`，systemd 服务 `rootwords-web.service`，监听 `127.0.0.1:3210`，启用开机启动及失败重启。`deploy/` 提供当前服务和 OpenResty 配置模板，迁移时需调整域名与证书路径。当前复用服务器的 `*.mxiao.top` 证书，证书续期由现有服务器维护。

当前 OpenResty 模板在本站点覆盖了 1Panel 对未登记域名的门禁，认证及限流由 Node 应用负责；其他站点不受影响。纯 Nginx 不支持 Lua，需删除模板中的 `access_by_lua_block` 行。

更新已部署代码（在源码目录执行）：

```sh
sudo install -m 644 server.mjs api.mjs package.json /opt/rootwords-web/
sudo install -m 644 public/index.html public/styles.css public/app.js /opt/rootwords-web/public/
sudo systemctl restart rootwords-web.service
sudo systemctl status rootwords-web.service
```

如只想私下运行，也可以通过 SSH 转发：

```sh
ssh -L 3210:127.0.0.1:3210 用户名@服务器地址
```

私下运行时不要设置 PUBLIC_ORIGIN，随后在本机浏览器打开 `http://127.0.0.1:3210`。默认不信任代理IP；只有显式 `TRUST_LOOPBACK_PROXY=1` 时，才信任本机代理设置的合法 `X-Real-IP`。部署模板覆盖该头并保持应用仅监听回环地址，按访客地址独立限流。

同一浏览器的多个标签页共享登录 cookie；在其他标签页切换账号后请刷新当前页面，确保本地收藏归属与当前登录一致。

## 验证

```sh
npm test
```

内置测试使用模拟上游验证认证成功、会话旋转、认证失效、退出、短信限流、跨站请求拦截、参数白名单和 APK AES 响应协议，不发送真实短信。14 项离线测试通过；短信路由按 APK 实际登录调用链使用 `/app/sms/send` 并传入 `action=login`，避免调用残留旧接口。正式 HTTPS 域名另经桌面/手机浏览器验证真实查词、详情、例句、词根/词源、词书，以及本机收藏持久化和翻卡复习；浏览器登录/刷新保持/退出以模拟上游验证。真实账号登录、会员资源、个人书架仍需账号本人在页面验证；不要把密码或验证码发到聊天中。

## 文件

- `server.mjs`：同源 API 代理、会话、输入校验、静态资源。
- `api.mjs`：原服务路由、请求格式、响应解密。
- `public/`：响应式中文界面，无构建步骤。
- `test/server.test.mjs`：离线自动化测试。

后端只允许已核实的业务路由，不能代理任意 URL。原服务未来版本若改变协议，需更新 `api.mjs`。
