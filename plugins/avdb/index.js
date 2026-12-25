const PAGE_SIZE = 12;
const VIEWS = ["poster", "list"];
const FALLBACK_GROUPS = [
  { id: "site", label: "站点", filters: [{ id: "all", label: "全部" }] },
];

let origin = "";
let token = "";
let username = "";
let index = {};
let configReady = null;

let groups = FALLBACK_GROUPS;
let categoriesReady = false;
let categoriesLoading = null;
let filterId = "all";
let groupId = "site";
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

function clip(value, max) {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function originBase() {
  return String(origin || "").trim().replace(/\/+$/, "");
}

async function ensureConfig() {
  if (!configReady) {
    configReady = harbor.call("storageGet").then((saved) => {
      const stored = saved && typeof saved === "object" ? saved : {};
      origin = typeof stored.avdbOrigin === "string" ? stored.avdbOrigin.trim() : "";
      token = typeof stored.avdbToken === "string" ? stored.avdbToken.trim() : "";
      username = typeof stored.avdbUsername === "string" ? stored.avdbUsername.trim() : "";
      index = stored.avdbIndex && typeof stored.avdbIndex === "object" ? stored.avdbIndex : {};
    });
  }
  await configReady;
}

async function saveConfig() {
  await harbor.call("storageSet", {
    value: { avdbOrigin: origin, avdbToken: token, avdbUsername: username, avdbIndex: index },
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
  let url = raw;
  if (raw.startsWith("/")) url = base + raw;
  else if (!/^https?:\/\//i.test(raw)) return "";
  // 外链图片经 AVDB 的图片代理取，避免把登录令牌发给第三方图床。
  if (!url.startsWith(base + "/")) {
    url = base + "/api/v1/img-proxy/?url=" + encodeURIComponent(raw)
      + "&mode=cover&w=320&q=60&fmt=webp&cover_all=1";
  }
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
  const poster = await imageData(item.img_list);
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

function filterIdFor(group, indexValue) {
  return (group === "site" ? "sec-" : "sub-") + indexValue;
}

function buildGroups(categories) {
  const siteFilters = [{ id: "all", label: "全部" }];
  const subFilters = [];
  (Array.isArray(categories) ? categories : []).forEach((section, si) => {
    if (!section || !section.name) return;
    if (siteFilters.length < 24) {
      siteFilters.push({
        id: filterIdFor("site", si),
        label: clip(section.name, 24),
        section: "",
        value: { section: String(section.name) },
      });
    }
    const cats = Array.isArray(section.categories) ? section.categories : [];
    cats.forEach((cat) => {
      if (!cat || !cat.name || subFilters.length >= 24) return;
      subFilters.push({
        id: filterIdFor("sub", subFilters.length),
        label: clip(section.name + " · " + cat.name, 24),
        section: clip(section.name, 8),
        value: { section: String(section.name), category: String(cat.name) },
      });
    });
  });
  const next = [{ id: "site", label: "站点", filters: siteFilters }];
  if (subFilters.length) next.push({ id: "sub", label: "分区", filters: subFilters });
  return next;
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
    filters: g.filters.map((f) => ({ id: f.id, label: f.label, section: f.section || "" })),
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
  const current = filterInfo(filterId);
  if (!current) {
    filterId = groups[0].filters[0].id;
    groupId = groups[0].id;
  }
  rows = [];
  total = 0;
  hasMore = false;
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
      include_resource_groups: true,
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
  try {
    const data = await avdb("httpPost", "/api/v1/articles/search", {
      page: 1,
      page_size: 8,
      include_resource_groups: true,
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

async function resolveItem(id) {
  const tid = String(id || "");
  if (!tid) return null;
  if (itemCache.has(tid)) return itemCache.get(tid);
  const number = index[tid];
  if (!number) return null;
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
    return found || null;
  } catch {
    return null;
  }
}

harbor.handle("getDetail", async (args) => {
  await ensureConfig();
  const item = await resolveItem(args && args.id);
  if (!item) throw new Error("没有这条详情，请返回列表重新打开");
  const poster = await imageData(item.img_list);
  const photos = [];
  try {
    const gallery = await avdb("httpGet", "/api/v1/articles/" + encodeURIComponent(String(item.tid)) + "/images");
    const list = gallery && Array.isArray(gallery.images) ? gallery.images.slice(0, 4) : [];
    for (const url of list) {
      const data = await imageData(url);
      if (data) photos.push({ url: data, caption: "" });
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
  try {
    const data = await avdb("httpPost", "/api/v1/articles/search", {
      ...searchBody(keyword),
      page: 1,
      page_size: 8,
      include_resource_groups: true,
      defer_emby_library_names: true,
    });
    const items = data && Array.isArray(data.items) ? data.items : [];
    remember(items);
    return { items: await cardsFrom(items, 8) };
  } catch {
    return { items: [] };
  }
});

harbor.register({
  sidebar: { label: "AVDB", icon: "film" },
  page: { title: "AVDB" },
  settings: { title: "AVDB 设置" },
  search: { title: "AVDB" },
});

harbor.on("settings", async (payload) => {
  const values = payload && payload.values ? payload.values : {};
  const nextOrigin = typeof values.avdbOrigin === "string" ? values.avdbOrigin.trim() : "";
  const nextUsername = typeof values.avdbUsername === "string" ? values.avdbUsername.trim() : "";
  const nextPassword = typeof values.avdbPassword === "string" ? values.avdbPassword : "";
  const changed = nextOrigin !== origin || nextUsername !== username;
  origin = nextOrigin;
  username = nextUsername;
  if (changed) {
    token = "";
    index = {};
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
  const found = filterInfo(id);
  if (!found) return;
  const nextGroup = found.group.id;
  const nextQuery = payload && typeof payload.query === "string" ? payload.query.trim().slice(0, 80) : "";
  const nextPage = payload && typeof payload.page === "number"
    ? Math.max(1, Math.min(100000, Math.floor(payload.page)))
    : 1;
  if (id === filterId && nextGroup === groupId && nextQuery === query && nextPage === page && status !== "error") return;
  filterId = id;
  groupId = nextGroup;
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
