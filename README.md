# Harbor · MovieClaw TMDB

Harbor 的第三方插件市场仓库。插件把 TMDB 浏览接到自己的 MovieClaw 服务器上：分类、搜索、详情、海报全部走 MovieClaw，手机只连 MovieClaw；在卡片右键或详情页点「订阅到 MC」，直接向 MovieClaw 提交订阅。

## 安装

1. 打开 Harbor → 插件 → 管理市场 → 添加仓库：`chqchshj/harbor-mc-plugin`（或 `https://github.com/chqchshj/harbor-mc-plugin`）。
2. 在「插件市场」里找到 **MovieClaw TMDB**，安装并启用。
3. 打开插件设置，填写：
   - **MovieClaw 地址**：手机能访问到的地址，例如 `http://192.168.2.3:3000`（只写协议、主机和端口）。
   - 两种认证方式二选一：
     - **MovieClaw 令牌**：在 MovieClaw 网页「设置 → 设备 → 手工创建令牌」创建一枚（管理员级）。
     - **成员账号 + 成员密码**：填 MovieClaw 家庭成员的用户名和密码。插件会调用 `/api/v1/auth/device/login` 换一枚成员级设备令牌，密码不保存；之后只保存成员设备令牌。适合把插件分享给家人。

## 使用

- 侧栏进入 **TMDB · MC** 或 **豆瓣 · MC**，电影/剧集按片单浏览，支持搜索和翻页。
- 首页会显示 **TMDB 热门** / **豆瓣热门**（需要在 Harbor 插件设置里打开「显示在首页」）。
- 卡片右键 → **订阅到 MC**；或打开插件详情 → **订阅到 MC**。Harbor 插件接口只提供卡片右键菜单和详情页按钮，不能在卡片收藏红心旁直接加自定义按钮。
- 剧集在弹窗里选季（默认按 MovieClaw 建议），可打开「自动续订未来新集」；电影只有媒体库选项。
- 媒体库留空选「默认」，按 MovieClaw 的默认路由入库。

## 两个插件

- **MovieClaw TMDB**：TMDB 电影/剧集片单。
- **MovieClaw 豆瓣**：豆瓣电影/剧集榜单（实时热门、影院热映、Top 250、口碑榜等）。

两个插件共用同一套设置方式：MovieClaw 地址 + 管理员令牌，或成员账号密码。豆瓣条目订阅时由 MovieClaw 负责把豆瓣条目解析成 TMDB 条目。

## 说明

- 浏览和订阅只请求 MovieClaw：`/api/v1/discover/...`、`/api/v1/search/titles`、`/api/v1/subscriptions`。
- 成员账号需要 MovieClaw 里开启「订阅」能力（默认开启），并且不需要 PT 站点搜索能力；成员的库可见范围、内容分级仍由 MovieClaw 成员设置控制。
- 海报和剧照由 MovieClaw 的 `/api/v1/images/proxy` 代取（该接口需要令牌，所以插件在脚本里带令牌取图，再以 data URL 交给 Harbor），手机不需要直连 TMDB。
- 需要 Harbor Pro 的插件功能。

## 第三个插件：AVDB

- **AVDB**：连接自建 AVDB 的资源库（帖子），按站点和分区筛选、搜索番号/关键词、看详情和图集。
- 设置里填 AVDB 地址（如 `http://192.168.2.3:8000`）和 AVDB 账号密码；密码只在登录时用，之后只保存令牌。
- 卡片右键/详情可「下载到 AVDB」，也可按分区、站点或标题关键词创建订阅规则，由 AVDB 的 `download_by_route` 定时任务自动下载。
- 资源本身是 magnet / ed2k 链接，Harbor 里不提供播放，只做浏览。

## 插件列表与图标

按 Harbor 插件市场最新规范（2026-12-27），每个插件目录都带 `icon-192.png` 与 `icon-512.png`，并在 `manifest.json` 里声明：

```json
"icons": [
  { "src": "icon-192.png", "sizes": "192x192", "type": "image/png" },
  { "src": "icon-512.png", "sizes": "512x512", "type": "image/png" }
]
```

| 插件 id | 名称 | 版本 | 说明 |
| --- | --- | --- | --- |
| `mc-tmdb` | MovieClaw TMDB | 1.1.5 | 通过 MovieClaw 浏览 TMDB，订阅到 MovieClaw |
| `mc-douban` | MovieClaw 豆瓣 | 1.0.5 | 通过 MovieClaw 浏览豆瓣榜单，订阅到 MovieClaw |
| `mp-tmdb` | MoviePilot TMDB | 1.3.1 | 通过 MoviePilot 浏览 TMDB，订阅到 MoviePilot |
| `mp-douban` | MoviePilot 豆瓣 | 1.3.1 | 通过 MoviePilot 浏览豆瓣榜单，订阅到 MoviePilot |
| `avdb` | AVDB | 1.1.4 | 浏览自建 AVDB 资源库并创建下载/订阅规则 |

更新插件时请同时升高 `manifest.json` 和根目录 `catalog.json` 里的 `version`。
