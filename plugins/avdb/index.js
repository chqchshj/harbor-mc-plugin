const PAGE_SIZE = 20;
const DEFAULT_OFFSET_DAYS = 180;
const VIEWS = ["poster", "list"];
const SITE_GROUPS = [
  { id: "sehuatang", label: "色花堂", website: "sehuatang" },
  { id: "ltx", label: "LTX", website: "ltx" },
  { id: "ltxjav", label: "LTXJAV", website: "ltxjav" },
];
const LTX_SECTION_NAMES = new Set(["LTXJAV", "LTX破解"]);
const FALLBACK_GROUPS = SITE_GROUPS.map((site) => ({
  id: site.id,
  label: site.label,
  filters: [{ id: site.id + "-all", label: "全部", value: { website: site.website } }],
}));

let origin = "";
let token = "";
let username = "";
let downloader = "";
let savePath = "";
let index = {};
let configReady = null;

let groups = FALLBACK_GROUPS;
let categoriesReady = false;
let categoriesLoading = null;
let filterId = "sehuatang-all";
let groupId = "sehuatang";
let query = "";
let page = 1;
let total = 0;
let hasMore = false;
let rows = [];
let status = "loading";
let errorText = "";
let errorAction = "";
let requestGen = 0;

const itemCache = new Map();
const imageCache = new Map();
let imageHeadersReady = null;
let imageHeadersKey = "";
let imageHeadersSupported = false;

function clip(value, max) {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function originBase() {
  return String(origin || "").trim().replace(/\/+$/, "");
}

function imageHost() {
  try {
    return new URL(originBase()).hostname;
  } catch {
    return "";
  }
}

function proxyImageUrl(path, width, quality) {
  const raw = typeof path === "string" ? path.trim() : "";
  if (!raw) return "";
  const base = originBase();
  if (!base) return "";
  let url = raw;
  if (raw.startsWith("/")) url = base + raw;
  else if (!/^https?:\/\//i.test(raw)) return "";
  if (!url.startsWith(base + "/")) {
    const w = Number(width) || 320;
    const q = Number(quality) || 60;
    url = base + "/api/v1/img-proxy/?url=" + encodeURIComponent(raw)
      + "&mode=cover&w=" + w + "&q=" + q + "&fmt=webp&cover_all=1";
  }
  return url.length <= 2000 ? url : "";
}

async function ensureImageHeaders() {
  const base = originBase();
  const host = imageHost();
  if (!base || !host || !token) {
    imageHeadersSupported = false;
    imageHeadersKey = "";
    imageHeadersReady = null;
    return;
  }
  const key = base + "\n" + token;
  if (imageHeadersKey === key && imageHeadersReady) return imageHeadersReady;
  imageHeadersKey = key;
  imageHeadersReady = (async () => {
    try {
      await harbor.call("setImageHeaders", {
        rules: [{ hosts: [host], headers: { Authorization: "Bearer " + token } }],
      });
      imageHeadersSupported = true;
    } catch {
      imageHeadersSupported = false;
    }
  })();
  return imageHeadersReady;
}

async function ensureConfig() {
  if (!configReady) {
    configReady = harbor.call("storageGet").then((saved) => {
      const stored = saved && typeof saved === "object" ? saved : {};
      origin = typeof stored.avdbOrigin === "string" ? stored.avdbOrigin.trim() : "";
      token = typeof stored.avdbToken === "string" ? stored.avdbToken.trim() : "";
      username = typeof stored.avdbUsername === "string" ? stored.avdbUsername.trim() : "";
      downloader = typeof stored.avdbDownloader === "string" ? stored.avdbDownloader.trim() : "";
      savePath = typeof stored.avdbSavePath === "string" ? stored.avdbSavePath.trim() : "";
      index = stored.avdbIndex && typeof stored.avdbIndex === "object" ? stored.avdbIndex : {};
    });
  }
  await configReady;
}

async function saveConfig() {
  await harbor.call("storageSet", {
    value: { avdbOrigin: origin, avdbToken: token, avdbUsername: username, avdbDownloader: downloader, avdbSavePath: savePath, avdbIndex: index },
  });
}

function publishSettings() {
  let notice = "";
  if (!originBase()) notice = "还没有 AVDB 地址";
  else if (!token) notice = "填写账号和密码后保存，插件会登录并记住令牌";
  else notice = "已登录：" + (username || "AVDB 账号");
  harbor.setSettings({
    description: "插件只连接你自己的 AVDB。填写地址、账号和密码后保存；密码只在登录时使用，不会保存，之后只保存登录令牌。",
    notice,
    fields: [
      {
        id: "avdbOrigin",
        type: "origin",
        label: "AVDB 地址",
        placeholder: "http://192.168.2.3:8000",
        value: originBase(),
        description: "只写协议、主机和端口",
      },
      {
        id: "avdbUsername",
        type: "text",
        label: "AVDB 账号",
        placeholder: "用户名",
        value: username,
        description: "AVDB 的登录用户名",
      },
      {
        id: "avdbPassword",
        type: "text",
        label: "AVDB 密码（仅登录时用）",
        placeholder: "首次登录或令牌失效时填写",
        value: "",
        description: "不会保存；登录成功后只保存令牌",
      },
      {
        id: "avdbDownloader",
        type: "text",
        label: "下载器（可选）",
        placeholder: "clouddrive",
        value: downloader,
        description: "留空自动用 AVDB 第一个可用下载器",
      },
      {
        id: "avdbSavePath",
        type: "text",
        label: "保存目录（可选）",
        placeholder: "/115open/newbm",
        value: savePath,
        description: "留空自动用下载器的第一个目录",
      },
    ],
  });
}

async function login(password) {
  const base = originBase();
  if (!base) throw new Error("先填写 AVDB 地址");
  if (!username) throw new Error("先填写 AVDB 账号");
  if (!password) throw new Error("填写 AVDB 密码");
  const res = await harbor.call("httpPost", {
    url: base + "/api/v1/users/login",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: "username=" + encodeURIComponent(username) + "&password=" + encodeURIComponent(password),
    includeHeaders: true,
  });
  let parsed = null;
  try { parsed = JSON.parse(res.body); } catch {}
  if (!res || res.status < 200 || res.status >= 300) {
    throw new Error(parsed && (parsed.message || parsed.detail) ? String(parsed.message || parsed.detail) : "AVDB 登录失败（" + (res && res.status) + "）");
  }
  if (!parsed || parsed.code !== 0) {
    throw new Error(parsed && parsed.message ? String(parsed.message) : "AVDB 登录失败");
  }
  const data = parsed.data || {};
  if (data.requires_2fa) throw new Error("账号开启了两步验证，请先在 AVDB 网页完成验证");
  const next = typeof data.access_token === "string" ? data.access_token.trim() : "";
  if (!next) throw new Error("AVDB 没有返回登录令牌");
  token = next;
  await saveConfig();
  await ensureImageHeaders();
}

async function avdb(method, path, body) {
  const base = originBase();
  if (!base || !token) throw new Error("先在设置里填写 AVDB 地址和账号");
  const headers = { Authorization: "Bearer " + token, Accept: "application/json" };
  const args = { url: base + path, headers, includeHeaders: true };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    args.body = JSON.stringify(body);
  }
  const res = await harbor.call(method, args);
  let parsed = null;
  if (res && typeof res.body === "string" && res.body) {
    try { parsed = JSON.parse(res.body); } catch {}
  }
  if (!res || res.status < 200 || res.status >= 300) {
    const message = parsed && (parsed.message || parsed.detail)
      ? String(parsed.message || parsed.detail)
      : "AVDB 返回 " + (res && res.status);
    if (res && res.status === 401) {
      token = "";
      imageHeadersKey = "";
      imageHeadersReady = null;
      imageHeadersSupported = false;
      await saveConfig();
      publishSettings();
      throw new Error("登录已过期，请在设置里重新填写密码");
    }
    throw new Error(message);
  }
  if (parsed && parsed.code !== undefined && parsed.code !== 0) {
    throw new Error(parsed.message ? String(parsed.message) : "AVDB 请求失败");
  }
  return parsed && parsed.data !== undefined ? parsed.data : parsed;
}

function cacheImage(key, value) {
  if (imageCache.size >= 80) {
    const first = imageCache.keys().next().value;
    imageCache.delete(first);
  }
  imageCache.set(key, value);
}

async function imageData(path) {
  const raw = typeof path === "string" ? path.trim() : "";
  if (!raw) return "";
  const base = originBase();
  if (!base || !token) return "";
  // 外链图片经 AVDB 的图片代理取，避免把登录令牌发给第三方图床。
  const url = proxyImageUrl(raw, 320, 60);
  if (!url) return "";
  if (imageCache.has(url)) return imageCache.get(url);
  const pending = (async () => {
    try {
      const res = await harbor.call("httpGet", {
        url,
        headers: { Authorization: "Bearer " + token, Accept: "image/*,*/*;q=0.8" },
        responseType: "base64",
        includeHeaders: true,
        timeoutMs: 15000,
      });
      if (!res || res.status < 200 || res.status >= 300 || typeof res.body !== "string" || !res.body) return "";
      if (res.body.length > 380000) return "";
      const rawType = res.headers && (res.headers["content-type"] || res.headers["Content-Type"]);
      const type = typeof rawType === "string" && rawType ? rawType.split(";")[0].trim() : "image/jpeg";
      return "data:" + type + ";base64," + res.body;
    } catch {
      return "";
    }
  })();
  cacheImage(url, pending);
  return pending;
}

async function posterOf(item, width, quality) {
  if (!item) return "";
  if (imageHeadersSupported) return proxyImageUrl(item.img_list, width, quality);
  return imageData(item.img_list);
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  }
  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return out;
}

function formatSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return Math.round(n / 1024) + " KB";
}

function yearOf(date) {
  const m = /^(\d{4})/.exec(String(date || ""));
  const y = m ? Number(m[1]) : 0;
  return y >= 1888 && y <= 2100 ? y : 0;
}

function remember(items) {
  let changed = false;
  for (const item of items) {
    if (!item || item.tid == null) continue;
    const tid = String(item.tid);
    itemCache.set(tid, item);
    if (item.number && index[tid] !== item.number) {
      index[tid] = String(item.number);
      changed = true;
    }
  }
  const keys = Object.keys(index);
  if (keys.length > 60) {
    for (const k of keys.slice(0, keys.length - 60)) delete index[k];
    changed = true;
  }
  if (changed) void saveConfig();
}

function badgesOf(item) {
  const badges = [];
  const site = clip(item.website, 8);
  if (site) badges.push(site);
  if (item.emby_in_library) badges.push("在库");
  return badges;
}

async function cardFrom(item) {
  if (!item || item.tid == null) return null;
  const poster = await posterOf(item, 320, 60);
  return {
    id: String(item.tid),
    title: clip((item.number ? item.number + " " : "") + (item.title || ""), 80),
    subtitle: clip([item.section, item.category, item.publish_date].filter(Boolean).join(" · "), 80),
    poster,
    backdrop: "",
    open: "plugin",
    year: yearOf(item.publish_date),
    badge: badgesOf(item),
    playable: false,
  };
}

async function cardsFrom(items, limit) {
  const list = (Array.isArray(items) ? items : []).slice(0, limit || 999);
  const cards = await mapPool(list, 4, async (item) => cardFrom(item));
  return cards.filter(Boolean);
}

function filterInfo(id) {
  for (const g of groups) {
    const found = g.filters.find((f) => f.id === id);
    if (found) return { group: g, filter: found };
  }
  return null;
}

function buildGroups(categories) {
  const sectionFilters = [];
  (Array.isArray(categories) ? categories : []).forEach((section, si) => {
    if (!section || !section.name) return;
    const name = String(section.name).trim();
    if (!name || LTX_SECTION_NAMES.has(name)) return;
    if (sectionFilters.length >= 23) return;
    sectionFilters.push({
      id: "sehuatang-sec-" + si,
      label: clip(name, 24),
      value: { website: "sehuatang", section: name },
    });
  });
  return SITE_GROUPS.map((site) => ({
    id: site.id,
    label: site.label,
    filters: site.website === "sehuatang"
      ? [{ id: "sehuatang-all", label: "全部", value: { website: "sehuatang" } }, ...sectionFilters]
      : [{ id: site.id + "-all", label: "全部", value: { website: site.website } }],
  }));
}

async function ensureCategories() {
  if (categoriesReady) return;
  if (categoriesLoading) return categoriesLoading;
  categoriesLoading = (async () => {
    try {
      const data = await avdb("httpGet", "/api/v1/articles/categories");
      const next = buildGroups(data);
      if (next.length) {
        groups = next;
        if (!filterInfo(filterId)) {
          filterId = groups[0].filters[0].id;
          groupId = groups[0].id;
        }
      }
    } catch {
      // 拉不到分类时保留静态筛选，不影响浏览。
    } finally {
      categoriesReady = true;
      categoriesLoading = null;
    }
  })();
  return categoriesLoading;
}

function publishGroups() {
  return groups.map((g) => ({
    id: g.id,
    label: g.label,
    filters: g.filters.map((f) => ({ id: f.id, label: f.label })),
  }));
}

function publish() {
  const current = filterInfo(filterId);
  harbor.setLibrary({
    groups: publishGroups(),
    activeGroupId: current ? current.group.id : groups[0].id,
    activeFilterId: current ? current.filter.id : groups[0].filters[0].id,
    items: rows,
    status,
    error: errorText,
    ...(errorAction ? { action: errorAction } : {}),
    searchable: true,
    query,
    views: VIEWS,
    page,
    pageSize: PAGE_SIZE,
    total,
    hasMore,
  });
}

function showError(message, openSettings) {
  rows = [];
  total = 0;
  hasMore = false;
  status = "error";
  errorText = clip(message, 200) || "没有取到 AVDB 数据";
  errorAction = openSettings ? "settings" : "";
  publish();
}

function searchBody(keyword) {
  const kw = String(keyword || "").trim();
  if (!kw) return {};
  if (/^[a-z]{1,12}-\d{2,8}$/i.test(kw)) {
    return { keyword: "", search_mode: "number", number: kw.toLowerCase() };
  }
  return { keyword: kw, search_mode: "keyword" };
}

async function loadList() {
  const gen = ++requestGen;
  await ensureConfig();
  if (gen !== requestGen) return;
  if (!originBase() || !token) {
    showError("先在设置里填写 AVDB 地址和账号", true);
    return;
  }
  await ensureCategories();
  if (gen !== requestGen) return;
  await ensureImageHeaders();
  if (gen !== requestGen) return;
  const current = filterInfo(filterId);
  if (!current) {
    filterId = groups[0].filters[0].id;
    groupId = groups[0].id;
  }
  const paging = page > 1;
  if (!paging) {
    rows = [];
    total = 0;
    hasMore = false;
  }
  status = "loading";
  errorText = "";
  errorAction = "";
  publish();
  try {
    const active = filterInfo(filterId);
    const body = {
      ...searchBody(query),
      page,
      page_size: PAGE_SIZE,
      include_resource_groups: false,
      defer_emby_library_names: true,
    };
    if (!query.trim() && active && active.filter.value) {
      Object.assign(body, active.filter.value);
    }
    const data = await avdb("httpPost", "/api/v1/articles/search", body);
    if (gen !== requestGen) return;
    const items = data && Array.isArray(data.items) ? data.items : [];
    remember(items);
    rows = await cardsFrom(items, PAGE_SIZE);
    if (gen !== requestGen) return;
    const t = Number(data && data.total);
    total = Number.isFinite(t) && t >= 0 ? Math.floor(t) : items.length;
    hasMore = data && typeof data.hasMore === "boolean"
      ? data.hasMore
      : page * PAGE_SIZE < total;
    status = "ready";
    errorText = "";
    errorAction = "";
  } catch (error) {
    if (gen !== requestGen) return;
    showError(error instanceof Error && error.message ? error.message : "没有取到 AVDB 数据", false);
    return;
  }
  if (gen !== requestGen) return;
  publish();
}

async function publishHome() {
  await ensureConfig();
  if (!originBase() || !token) {
    harbor.setHome([]);
    return;
  }
  await ensureImageHeaders();
  try {
    const data = await avdb("httpPost", "/api/v1/articles/search", {
      page: 1,
      page_size: 8,
      include_resource_groups: false,
      defer_emby_library_names: true,
    });
    const items = data && Array.isArray(data.items) ? data.items : [];
    remember(items);
    const cards = await cardsFrom(items, 8);
    harbor.setHome({ title: "AVDB 最新", items: cards });
  } catch {
    // 首页这一行失败时保留上一次内容。
  }
}

async function resolveItem(id, fresh) {
  const tid = String(id || "");
  if (!tid) return null;
  const cached = itemCache.get(tid);
  if (!fresh && cached) return cached;
  if (cached && Array.isArray(cached.resource_links)) return cached;
  const number = index[tid];
  if (!number) return cached || null;
  try {
    const data = await avdb("httpPost", "/api/v1/articles/search", {
      page: 1,
      page_size: 5,
      search_mode: "number",
      number,
      keyword: "",
      include_resource_groups: true,
      defer_emby_library_names: true,
    });
    const items = data && Array.isArray(data.items) ? data.items : [];
    remember(items);
    const found = items.find((it) => String(it.tid) === tid);
    return found || cached || null;
  } catch {
    return cached || null;
  }
}

harbor.handle("getDetail", async (args) => {
  await ensureConfig();
  await ensureImageHeaders();
  const item = await resolveItem(args && args.id, true);
  if (!item) throw new Error("没有这条详情，请返回列表重新打开");
  const poster = await posterOf(item, 780, 80);
  const photos = [];
  try {
    const gallery = await avdb("httpGet", "/api/v1/articles/" + encodeURIComponent(String(item.tid)) + "/images");
    const list = gallery && Array.isArray(gallery.images) ? gallery.images.slice(0, 4) : [];
    for (const url of list) {
      if (imageHeadersSupported) {
        const proxied = proxyImageUrl(url, 780, 80);
        if (proxied) photos.push({ url: proxied, caption: "" });
      } else {
        const data = await imageData(url);
        if (data) photos.push({ url: data, caption: "" });
      }
    }
  } catch {}
  const tags = Array.isArray(item.tags) ? item.tags : [];
  const lines = [];
  if (item.section || item.category) lines.push("分区：" + [item.section, item.category].filter(Boolean).join(" / "));
  if (item.website) lines.push("站点：" + item.website);
  if (item.publish_date) lines.push("发布日期：" + item.publish_date);
  const size = formatSize(item.size_bytes);
  if (size) lines.push("大小：" + size);
  if (tags.length) lines.push("标签：" + tags.join("、"));
  const links = Array.isArray(item.resource_links) ? item.resource_links : [];
  if (links.length) lines.push("资源链接：" + links.length + " 条");
  const detailUrl = typeof item.detail_url === "string" && /^https:\/\//i.test(item.detail_url) ? item.detail_url : "";
  return {
    title: clip((item.number ? item.number + " " : "") + (item.title || ""), 120),
    originalTitle: clip(item.title, 120),
    year: yearOf(item.publish_date),
    overview: clip(lines.join("\n"), 2000),
    poster,
    backdrop: "",
    genres: tags.slice(0, 8).map((t) => clip(t, 24)).filter(Boolean),
    runtime: size,
    releaseDate: clip(item.publish_date, 40),
    photos,
    playable: false,
    ...(detailUrl ? { url: detailUrl } : {}),
  };
});

harbor.handle("search", async (payload) => {
  await ensureConfig();
  const keyword = payload && typeof payload.query === "string" ? payload.query.trim().slice(0, 80) : "";
  if (!originBase() || !token || keyword.length < 2) return { items: [] };
  await ensureImageHeaders();
  try {
    const data = await avdb("httpPost", "/api/v1/articles/search", {
      ...searchBody(keyword),
      page: 1,
      page_size: 8,
      include_resource_groups: false,
      defer_emby_library_names: true,
    });
    const items = data && Array.isArray(data.items) ? data.items : [];
    remember(items);
    return { items: await cardsFrom(items, 8) };
  } catch {
    return { items: [] };
  }
});

async function resolveDownloadTarget() {
  const list = await avdb("httpGet", "/api/v1/config/downloaders");
  const downloaders = Array.isArray(list) ? list : [];
  if (downloader) {
    const found = downloaders.find((d) => d && d.id === downloader);
    if (!found) throw new Error("找不到下载器：" + downloader);
    if (savePath) return { downloader, savePath };
    const first = found.save_paths && found.save_paths[0] && found.save_paths[0].path;
    if (first) return { downloader, savePath: first };
  }
  if (savePath) {
    const found = downloaders.find((d) => d && Array.isArray(d.save_paths) && d.save_paths.some((p) => p && p.path === savePath));
    if (found) return { downloader: found.id, savePath };
  }
  for (const d of downloaders) {
    const first = d && d.save_paths && d.save_paths[0] && d.save_paths[0].path;
    if (d && d.id && first) return { downloader: d.id, savePath: first };
  }
  throw new Error("AVDB 没有配置可用的下载器");
}

async function notify(message, level) {
  await harbor.call("notify", { message: String(message).slice(0, 80), level: level || "success" });
}

async function downloadItem(payload) {
  try {
    await ensureConfig();
    const id = payload && payload.item && payload.item.id ? String(payload.item.id) : "";
    const item = await resolveItem(id);
    if (!item) throw new Error("没有这条资源");
    const target = await resolveDownloadTarget();
    await avdb(
      "httpGet",
      "/api/v1/articles/download/manul?tid=" + encodeURIComponent(String(item.tid))
        + "&downloader=" + encodeURIComponent(target.downloader)
        + "&save_path=" + encodeURIComponent(target.savePath),
    );
    await notify("已提交下载：" + (item.number || item.title || item.tid));
  } catch (error) {
    await notify(error instanceof Error && error.message ? error.message : "下载没有提交成功", "error");
  }
}

function normalizeOffsetDays(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : DEFAULT_OFFSET_DAYS;
}

async function ensureSubscribeTask(ruleId, offsetDays) {
  const tasks = await avdb("httpGet", "/api/v1/tasks/");
  const list = Array.isArray(tasks) ? tasks : [];
  const task = list.find((t) => t && t.task_func === "download_by_route" && t.task_name === "Harbor 订阅入库");
  const offset = normalizeOffsetDays(offsetDays);
  if (!task) {
    return avdb("httpPost", "/api/v1/tasks/", {
      id: 0,
      task_name: "Harbor 订阅入库",
      task_func: "download_by_route",
      task_args: JSON.stringify({ rule_id_list: [ruleId], offset_days: offset }),
      task_cron: "0 * * * *",
      thread_count: 5,
      send_notification: false,
      enable: true,
    });
  }
  let args = {};
  try { args = JSON.parse(task.task_args || "{}"); } catch { args = {}; }
  const ids = Array.isArray(args.rule_id_list)
    ? args.rule_id_list.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0)
    : [];
  if (!ids.includes(ruleId)) ids.push(ruleId);
  const prevIdsLen = Array.isArray(args.rule_id_list) ? args.rule_id_list.length : 0;
  const prevOffset = Number(args.offset_days);
  if (ids.length === prevIdsLen && task.enable && prevOffset === offset) return task;
  return avdb("httpPut", "/api/v1/tasks/", {
    id: task.id,
    task_name: task.task_name,
    task_func: task.task_func,
    task_args: JSON.stringify({ ...args, rule_id_list: ids, offset_days: offset }),
    task_cron: task.task_cron || "0 * * * *",
    thread_count: task.thread_count || 5,
    send_notification: Boolean(task.send_notification),
    enable: true,
  });
}

async function createSubscribeRule(spec) {
  const target = await resolveDownloadTarget();
  const website = spec.website || "ALL";
  const section = spec.section || "ALL";
  const category = spec.category || "ALL";
  const regex = String(spec.regex || "").trim();
  if (regex) {
    try { new RegExp(regex); } catch { throw new Error("正则写法无效"); }
  }
  const rules = await avdb("httpGet", "/api/v1/rules/");
  const list = Array.isArray(rules) ? rules : [];
  const same = list.find((r) => r
    && String(r.website || "").toUpperCase() === String(website).toUpperCase()
    && String(r.section || "") === String(section)
    && String(r.category || "") === String(category)
    && String(r.regex || "").trim() === regex
    && r.downloader === target.downloader
    && r.save_path === target.savePath);
  let ruleId = same ? same.id : 0;
  if (!ruleId) {
    const created = await avdb("httpPost", "/api/v1/rules/", {
      id: 0,
      website,
      section,
      category,
      regex,
      downloader: target.downloader,
      save_path: target.savePath,
    });
    ruleId = created && created.id ? created.id : 0;
    if (!ruleId) throw new Error("AVDB 没有返回规则 ID");
  }
  const offsetDays = normalizeOffsetDays(spec.offsetDays);
  await ensureSubscribeTask(ruleId, offsetDays);
  return { ruleId, created: !same, offsetDays };
}

async function subscribeItem(payload, mode) {
  try {
    await ensureConfig();
    const id = payload && payload.item && payload.item.id ? String(payload.item.id) : "";
    const item = await resolveItem(id);
    if (!item) throw new Error("没有这条资源");
    let spec;
    if (mode === "keyword") {
      const values = payload.values && typeof payload.values === "object" ? payload.values : {};
      const regex = typeof values.regex === "string" ? values.regex.trim() : "";
      if (!regex) throw new Error("填写标题匹配正则");
      const scope = values.scope === "all" ? "all" : "site";
      spec = { website: scope === "all" ? "ALL" : (item.website || "ALL"), section: "ALL", category: "ALL", regex, offsetDays: normalizeOffsetDays(values.offsetDays) };
    } else if (mode === "site") {
      spec = { website: item.website || "ALL", section: "ALL", category: "ALL", regex: "", offsetDays: DEFAULT_OFFSET_DAYS };
    } else {
      spec = { website: item.website || "ALL", section: item.section || "ALL", category: item.category || "ALL", regex: "", offsetDays: DEFAULT_OFFSET_DAYS };
    }
    const result = await createSubscribeRule(spec);
    await notify("已存规则 #" + result.ruleId + "，并入「Harbor 订阅入库」任务（回溯" + result.offsetDays + "天，整点跑）；正则看 设置→规则");
  } catch (error) {
    await notify(error instanceof Error && error.message ? error.message : "订阅没有创建成功", "error");
  }
}

const SUBSCRIBE_KEYWORD_FORM = {
  description: "建 AVDB 规则并并入「Harbor 订阅入库」定时任务，每整点自动下载；回溯天数按影片发布日期算",
  fields: [
    { id: "regex", type: "text", label: "匹配正则（标题）", value: "", placeholder: "例如 深田咏美|三上悠亚" },
    {
      id: "scope",
      type: "select",
      label: "范围",
      value: "site",
      options: [
        { id: "site", label: "当前站点" },
        { id: "all", label: "全部站点" },
      ],
    },
    {
      id: "offsetDays",
      type: "select",
      label: "回溯天数（按发布日期）",
      value: "180",
      options: [
        { id: "180", label: "180 天（默认，含存量）" },
        { id: "1", label: "1 天（只收新发布）" },
        { id: "7", label: "7 天" },
        { id: "30", label: "30 天" },
        { id: "90", label: "90 天" },
      ],
    },
  ],
};

async function handleItemAction(payload) {
  if (!payload || !payload.item) return;
  if (payload.actionId === "download") return downloadItem(payload);
  if (payload.actionId === "subscribe") return subscribeItem(payload, "section");
  if (payload.actionId === "subscribeSite") return subscribeItem(payload, "site");
  if (payload.actionId === "subscribeKeyword") return subscribeItem(payload, "keyword");
}

harbor.register({
  sidebar: { label: "AVDB", icon: "film" },
  page: { title: "AVDB" },
  settings: { title: "AVDB 设置" },
  search: { title: "AVDB" },
  detailActions: [
    { id: "download", label: "下载到 AVDB", scope: "plugin" },
    { id: "subscribe", label: "订阅此分区", scope: "plugin" },
    { id: "subscribeSite", label: "订阅此站点", scope: "plugin" },
    { id: "subscribeKeyword", label: "按关键词订阅", scope: "plugin", form: SUBSCRIBE_KEYWORD_FORM },
  ],
  cardMenu: [
    { id: "download", label: "下载到 AVDB", scope: "plugin" },
    { id: "subscribe", label: "订阅此分区", scope: "plugin" },
    { id: "subscribeSite", label: "订阅此站点", scope: "plugin" },
    { id: "subscribeKeyword", label: "按关键词订阅", scope: "plugin", form: SUBSCRIBE_KEYWORD_FORM },
  ],
});

harbor.on("cardMenu", (payload) => { void handleItemAction(payload); });
harbor.on("detailAction", (payload) => { void handleItemAction(payload); });

harbor.on("settings", async (payload) => {
  const values = payload && payload.values ? payload.values : {};
  const nextOrigin = typeof values.avdbOrigin === "string" ? values.avdbOrigin.trim() : "";
  const nextUsername = typeof values.avdbUsername === "string" ? values.avdbUsername.trim() : "";
  const nextPassword = typeof values.avdbPassword === "string" ? values.avdbPassword : "";
  const nextDownloader = typeof values.avdbDownloader === "string" ? values.avdbDownloader.trim() : "";
  const nextSavePath = typeof values.avdbSavePath === "string" ? values.avdbSavePath.trim() : "";
  const changed = nextOrigin !== origin || nextUsername !== username;
  origin = nextOrigin;
  username = nextUsername;
  downloader = nextDownloader;
  savePath = nextSavePath;
  if (changed) {
    token = "";
    index = {};
    imageHeadersKey = "";
    imageHeadersReady = null;
    imageHeadersSupported = false;
  }
  await saveConfig();
  configReady = Promise.resolve();
  if (nextPassword && username) {
    try {
      await login(nextPassword);
      await harbor.call("notify", { message: "AVDB 登录成功", level: "success" });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "AVDB 登录失败";
      await harbor.call("notify", { message: String(message).slice(0, 80), level: "error" });
    }
  }
  publishSettings();
  if (changed || nextPassword) {
    categoriesReady = false;
    categoriesLoading = null;
    page = 1;
    void loadList();
    void publishHome();
  }
});

harbor.on("filter", (payload) => {
  const id = payload && typeof payload.id === "string" ? payload.id : "";
  const prevFilterId = filterId;
  const prevGroupId = groupId;
  let found = filterInfo(id);
  if (!found && payload && Array.isArray(payload.ids)) {
    for (const candidate of payload.ids) {
      found = filterInfo(candidate);
      if (found) break;
    }
  }
  if (!found) {
    if (!payload || payload.reason !== "page") return;
  } else {
    filterId = found.filter.id;
    groupId = found.group.id;
  }
  if (!filterInfo(filterId)) {
    filterId = groups[0].filters[0].id;
    groupId = groups[0].id;
  }
  const nextQuery = payload && typeof payload.query === "string" ? payload.query.trim().slice(0, 80) : "";
  const nextPage = payload && typeof payload.page === "number"
    ? Math.max(1, Math.min(100000, Math.floor(payload.page)))
    : 1;
  if (filterId === prevFilterId && groupId === prevGroupId && nextQuery === query && nextPage === page && status !== "error") return;
  query = nextQuery;
  page = nextPage;
  void loadList();
});

harbor.on("show", (payload) => {
  if (!payload || payload.slot !== "page") return;
  void loadList();
});

harbor.on("home", () => {
  void publishHome();
});

publishSettings();
void (async () => {
  await ensureConfig();
  publishSettings();
  if (!originBase() || !token) {
    showError("先在设置里填写 AVDB 地址和账号", true);
    harbor.setHome([]);
  } else {
    void loadList();
    void publishHome();
  }
})();
