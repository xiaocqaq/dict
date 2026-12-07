# 词根单词 · 网页学习空间

从用户提供的 `com.xfs.rootwords` 3.0.4 APK 的接口协议适配而来。独立网页版，非官方发布。原账号、词典和词书数据继续由 `https://cigendanci.cn` 提供，不创建另一套账号。

在线使用：**https://dict.mxiao.top**。源码：https://github.com/xiaocqaq/dict 。

## 运行

需要 Node.js 22.13 或更高版本（部署使用 Node 24）。前端使用 React 19 + Vite，后端保留 Node 标准库与原账号/API协议。

从源码运行：

```sh
npm ci
npm run build
npm start
```

下载包包含已构建的 `dist/`，可直接 `npm start`。修改 `src/` 后需重新构建；开发界面用 `npm run dev`，它将 API 转发到本机3210端口，需另开后端服务。

在运行程序的电脑上打开 **http://127.0.0.1:3210**。也可直接运行 `node server.mjs`。不要双击 HTML；API 适配及登录会话需要 Node 服务。

## 功能与当前边界

- 使用原应用手机号密码或验证码登录；短信只在点击“获取验证码”后发送。
- 搜索单词、派生词根、词源；查阅音标、释义、词形、构词和例句，播放原服务发音。
- 浏览原词书分类，加入/移出原账号书架；完整书名和学习入口采用响应式卡片布局。
- 每日学习分为任务概览与专注单词卡。回想题揭晓后自动展开完整释义、词形、词根词源、构词、同源词与例句，不再点击详情弹窗；例句和相关词保留分页。切词会隔离旧请求，失败内容可单独重试。
- 桌面搜索与按钮使用紧凑尺寸，词书卡片缩小；手机保留适合触控的操作高度。
- 五个页面全部由React组件渲染；统一账号状态、词书选择、请求错误处理，保留按账号隔离的原本本机收藏键。
- 收藏词条和翻卡复习：按账号分别保存在此浏览器，游客单独保存。
- 书架点击“开始学习”：下载原服务授权的加密词库，按原单词 ID 和顺序学习；每日新词数量可设 1–200，支持到期复习、错题、回想/选择/拼写/听音练习。新建计划默认每天10词、回想练习，云端恢复保留手机的练习配置。
- 每次回答先保存到本站服务器；五分钟、重新联网、回到页面和手动点击时与原云端同步。只在原服务确认后显示同步成功；页面关闭期间不会继续运行浏览器定时器。
- 原生十文件 ZIP 云快照支持上传与恢复；手机和网页同时更新时需选择采用哪一份，另一份在服务器保留备份。原服务仍控制同步资格。首次使用建议手机先同步，再打开网页。
- 每日任务以北京时间午夜切换。手机若设置凌晨4点换日，当前网页版不会读取这个本机设置。独立“我的生词/翻卡复习”仍只保存在浏览器，和词书每日任务分开。
- 原服务仍决定内容可见性和会员权限。没有创建虚构数据，也不绕过原服务权限。

## 认证与部署

原应用 token 只存在本站 Node 进程内存。浏览器只有 HttpOnly / SameSite=Strict 会话 cookie；密码不落盘，后端不记录请求体。登录会话最长闲置12小时，游客会话15分钟；重启服务需要重新登录。不要把登录接口置于明文公网 HTTP。

学习进度存储目录由 `PROGRESS_DIR` 指定，默认 `./data/progress`；按账号/词书哈希隔离，文件权限600，目录700。生产服务通过 systemd StateDirectory 存于 `/var/lib/rootwords-web`，重启不会清空学习进度。该目录及冲突备份应纳入服务器备份，不包含账号 token、密码或 OSS 临时凭据。

公网使用自己的 HTTPS 域名和反向代理：

```sh
PUBLIC_ORIGIN=https://words.example.com HOST=127.0.0.1 PORT=3210 npm start
```

上面的域名是示例，替换为自己的实际域名。反向代理将该域名根路径转发到 `http://127.0.0.1:3210`，保留 Host。当前资源路径以根路径部署为前提。公网域名需与 PUBLIC_ORIGIN 完全一致；HTTP(S) 外部访问未配置时会被拒绝。HTTPS 配置会给 cookie 加 Secure。

当前实例已部署至 `https://dict.mxiao.top`，安装路径 `/opt/rootwords-web`，systemd 服务 `rootwords-web.service`，监听 `127.0.0.1:3210`，启用开机启动及失败重启。`deploy/` 提供当前服务和 OpenResty 配置模板，迁移时需调整域名与证书路径。当前复用服务器的 `*.mxiao.top` 证书，证书续期由现有服务器维护。

当前 OpenResty 模板在本站点覆盖了 1Panel 对未登记域名的门禁，认证及限流由 Node 应用负责；其他站点不受影响。纯 Nginx 不支持 Lua，需删除模板中的 `access_by_lua_block` 行。

更新已部署代码（在源码目录执行）：

```sh
npm ci
npm run build
sudo install -m 644 server.mjs api.mjs book.mjs learning.mjs snapshot.mjs progress.mjs package.json /opt/rootwords-web/
sudo install -d /opt/rootwords-web/dist
sudo cp -a dist/. /opt/rootwords-web/dist/
sudo install -m 644 deploy/rootwords-web.service /etc/systemd/system/rootwords-web.service
sudo systemctl daemon-reload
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
npm run build
npm test
```

54项离线测试通过，覆盖认证、限流、书架参数、每日配额/跨日/复习阶段、服务端评分与重复提交、ZIP校验、OSS签名/恢复/冲突、失败保留和构建资源访问边界。React浏览器流程使用模拟上游验证登录、书架、完整词条自动展示/独立重试/请求去重、答题、刷新续学、自动上传、收藏和翻卡；320/390/768/1024/1440宽度无横向溢出。四级免费词库真实下载解密已验证，4382个词条保留原ID。

个人账号已反馈云同步失败，仍未定位解决；React迁移没有宣称修复该问题。真实账号手机↔网页双向同步及会员词书资格需要另行排查。未发送真实短信、未替用户账号添加词书或上传进度；同步失败会显示错误，网页进度保留在服务器。不要把密码/验证码发到聊天中。原API没有条件写入接口，上传前后会检查云版本；手机和网页不要同时进行学习同步，减少最后时刻并发覆盖的可能。

## 文件

- `server.mjs`：同源 API 代理、会话、输入校验、静态资源。
- `api.mjs`：原服务路由、请求格式、响应解密。
- `book.mjs`：授权词库下载、校验和SQLite读取。
- `learning.mjs`：每日任务与复习状态机。
- `snapshot.mjs` / `progress.mjs`：兼容快照和持久云同步。
- `src/`：React界面组件、共享请求和响应式样式。
- `index.html` / `vite.config.js`：Vite入口与构建配置。
- `dist/`：生产构建输出；只提供首页与允许的哈希JS/CSS资源，不提供源文件。
- `test/`：离线自动化测试。
- `browser-tests/`：Playwright浏览器回归夹具；安装Chromium后运行 `npm run test:browser`。详见[React审计记录](docs/react-audit.md)。

后端只允许已核实的业务路由，不能代理任意 URL。原服务未来版本若改变协议，需更新 `api.mjs`。
