const PAGE_SIZE = 30;

const GROUPS = [
  {
    id: "movie",
    label: "电影",
    filters: [
      { id: "douban-movie-showing", label: "正在热映", section: "榜单", endpoint: "douban_showing" },
      { id: "douban-movie-hot", label: "热门", section: "榜单", endpoint: "douban_movie_hot" },
      { id: "douban-movie-top250", label: "Top 250", section: "榜单", endpoint: "douban_movie_top250" },
      { id: "douban-movie-movies", label: "豆瓣电影", section: "榜单", endpoint: "douban_movies", sort: "R" },
    ],
  },
  {
    id: "tv",
    label: "剧集",
    filters: [
      { id: "douban-tv-hot", label: "热门", section: "榜单", endpoint: "douban_tv_hot" },
      { id: "douban-tv-chinese", label: "国产周榜", section: "榜单", endpoint: "douban_tv_weekly_chinese" },
      { id: "douban-tv-global", label: "全球周榜", section: "榜单", endpoint: "douban_tv_weekly_global" },
      { id: "douban-tv-animation", label: "动画", section: "榜单", endpoint: "douban_tv_animation" },
      { id: "douban-tv-tvs", label: "豆瓣剧集", section: "榜单", endpoint: "douban_tvs", sort: "R" },
    ],
  },
];

const SORTS = [{ id: "default", label: "默认" }];
const VIEWS = ["poster", "thumb", "list"];

let mpOrigin = "";
let mpToken = "";
let filterId = "douban-movie-hot";
let groupId = "movie";
let query = "";
let page = 1;
let total = 0;
let hasMore = false;
let rows = [];
let itemCache = {};
let status = "loading";
let errorText = "";
let errorAction = "";
let requestGen = 0;
let configReady = null;

function clip(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function originBase() {
  return String(mpOrigin || "").trim().replace(/\/$/, "");
}

function activeToken() {
  return String(mpToken || "").trim();
}

function ratingOf(value) {
  const r = Number(value);
  if (!Number.isFinite(r) || r <= 0) return "";
  return (Math.round(r * 10) / 10).toFixed(1);
}

function yearOf(value) {
  const m = /\d{4}/.exec(String(value || ""));
  return m ? m[0] : "";
}

function filterInfo(id) {
  for (const group of GROUPS) {
    for (const filter of group.filters) {
      if (filter.id === id) return { group, filter };
    }
  }
  return null;
}

function currentFilter() {
  const found = filterInfo(filterId);
  return found || { group: GROUPS[0], filter: GROUPS[0].filters[0] };
}

async function ensureConfig() {
  if (!configReady) {
    configReady = harbor.call("storageGet").then((saved) => {
      const stored = saved && typeof saved === "object" ? saved : {};
      mpOrigin = typeof stored.mpOrigin === "string" ? stored.mpOrigin.trim() : "";
      mpToken = typeof stored.mpToken === "string" ? stored.mpToken.trim() : "";
    });
  }
  await configReady;
}

function publishSettings() {
  let notice = "";
  if (!originBase()) notice = "还没有 MoviePilot 地址";
  else if (!activeToken()) notice = "还没有 MoviePilot API 令牌";
  harbor.setSettings({
    description: "通过 MoviePilot 浏览豆瓣电影和剧集榜单：列表、搜索、详情走 MoviePilot 的发现接口，海报直接取豆瓣图片；在卡片或详情里点「订阅到 MP」，订阅请求提交给 MoviePilot。需要 MoviePilot 地址和 API 令牌。",
    notice,
    fields: [
      {
        id: "mpOrigin",
        type: "origin",
        label: "MoviePilot 地址",
        placeholder: "http://192.168.2.3:3003",
        value: mpOrigin,
        description: "只写协议、主机和端口；手机能访问到的地址",
      },
      {
        id: "mpToken",
        type: "text",
        label: "MoviePilot API 令牌",
        placeholder: "API_TOKEN",
        value: mpToken,
        description: "MoviePilot 的 API 令牌",
      },
    ],
  });
}

async function mpRequest(method, path, body) {
  const origin = originBase();
  const token = activeToken();
  if (!origin || !token) throw new Error("先在设置里填写 MoviePilot 地址和 API 令牌");
  const sep = path.includes("?") ? "&" : "?";
  const args = {
    url: origin + path + sep + "apikey=" + encodeURIComponent(token),
    headers: { Accept: "application/json", "Accept-Language": "zh-CN,zh;q=0.9" },
    includeHeaders: true,
  };
  if (body !== undefined) {
    args.headers["Content-Type"] = "application/json";
    args.body = JSON.stringify(body);
  }
  const res = await harbor.call(method, args);
  let parsed = null;
  if (res && typeof res.body === "string" && res.body) {
    try { parsed = JSON.parse(res.body); } catch {}
  }
  if (!res || res.status < 200 || res.status >= 300 || (parsed && parsed.success === false)) {
    const message = parsed && (parsed.message || parsed.detail)
      ? String(parsed.message || parsed.detail)
      : "MoviePilot 返回 " + (res && res.status);
    throw new Error(message);
  }
  return parsed && parsed.data !== undefined ? parsed.data : parsed;
}

function cardId(item) {
  const kind = item.type === "电视剧" ? "tv" : "movie";
  const id = String(item.media_id || item.douban_id || "");
  if (!/^\d{1,12}$/.test(id)) return "";
  return (kind === "tv" ? "dt" : "dm") + id;
}

function itemInfoFromId(id) {
  const value = String(id || "");
  const movie = /^dm(\d{1,12})$/.exec(value);
  if (movie) return { kind: "movie", media_id: movie[1] };
  const show = /^dt(\d{1,12})$/.exec(value);
  if (show) return { kind: "tv", media_id: show[1] };
  return null;
}

async function cardFrom(item) {
  if (!item) return null;
  const id = cardId(item);
  if (!id) return null;
  itemCache[id] = item;
  return {
    id,
    title: clip(item.title, 80),
    subtitle: clip(item.overview, 80),
    poster: item.poster_path || "",
    backdrop: "",
    open: "plugin",
    rating: ratingOf(item.vote_average),
    year: yearOf(item.year),
    badge: [item.type === "电视剧" ? "剧集" : "电影"],
    playable: false,
  };
}

async function cardsFrom(items) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  for (const item of list) {
    const card = await cardFrom(item);
    if (card) out.push(card);
  }
  return out;
}

function publishGroups() {
  return GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    filters: group.filters.map((filter) => ({
      id: filter.id,
      label: filter.label,
      section: filter.section || "",
    })),
  }));
}

function publish() {
  const current = currentFilter();
  harbor.setLibrary({
    groups: publishGroups(),
    activeGroupId: current.group.id,
    activeFilterId: current.filter.id,
    items: rows,
    status,
    error: errorText,
    ...(errorAction ? { action: errorAction } : {}),
    searchable: true,
    query,
    sorts: SORTS,
    activeSortId: "default",
    sortOrder: "desc",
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
  errorText = clip(message, 200) || "没有取到 MoviePilot 数据";
  errorAction = openSettings ? "settings" : "";
  publish();
}

async function loadList() {
  const gen = ++requestGen;
  await ensureConfig();
  if (gen !== requestGen) return;
  if (!originBase() || !activeToken()) {
    showError("先在设置里填写 MoviePilot 地址和 API 令牌", true);
    return;
  }
  const current = currentFilter();
  if (current.filter.id !== filterId) {
    filterId = current.filter.id;
    groupId = current.group.id;
  }
  if (page <= 1) {
    rows = [];
    total = 0;
    hasMore = false;
  }
  status = "loading";
  errorText = "";
  errorAction = "";
  publish();
  try {
    const keyword = query.trim();
    let items = [];
    if (keyword) {
      items = await mpRequest(
        "httpGet",
        "/api/v1/media/search?title=" + encodeURIComponent(keyword) +
          "&type=media&media_source=douban&count=" + PAGE_SIZE + "&page=" + page,
      );
      items = Array.isArray(items) ? items : [];
      total = items.length;
      hasMore = false;
    } else {
      const filter = current.filter;
      let path = "/api/v1/recommend/" + filter.endpoint + "?page=" + page + "&count=" + PAGE_SIZE;
      if (filter.sort) path += "&sort=" + encodeURIComponent(filter.sort);
      if (filter.tags) path += "&tags=" + encodeURIComponent(filter.tags);
      items = await mpRequest("httpGet", path);
      items = Array.isArray(items) ? items : [];
      total = items.length;
      hasMore = items.length >= PAGE_SIZE;
    }
    if (gen !== requestGen) return;
    rows = await cardsFrom(items);
    if (gen !== requestGen) return;
    status = "ready";
    errorText = "";
    errorAction = "";
  } catch (error) {
    if (gen !== requestGen) return;
    showError(error instanceof Error ? error.message : "加载失败", false);
  }
  publish();
}

async function publishHome() {
  try {
    await ensureConfig();
    if (!originBase() || !activeToken()) return;
    const items = await mpRequest(
      "httpGet",
      "/api/v1/recommend/douban_movie_hot?page=1&count=16",
    );
    const cards = await cardsFrom((Array.isArray(items) ? items : []).slice(0, 16));
    if (cards.length) harbor.setHome({ title: "豆瓣热门", items: cards });
  } catch {
    // 首页拿不到数据时不打扰页面加载
  }
}

function detailFrom(item) {
  return {
    title: clip(item.title, 120),
    originalTitle: item.original_title && item.original_title !== item.title ? clip(item.original_title, 120) : "",
    year: yearOf(item.year),
    overview: clip(item.overview, 2000),
    poster: item.poster_path || "",
    backdrop: item.backdrop_path || "",
    rating: ratingOf(item.vote_average),
    genres: Array.isArray(item.genres) ? item.genres.slice(0, 8).map((g) => clip(g, 24)).filter(Boolean) : [],
    runtime: item.runtime ? clip(String(item.runtime) + " 分钟", 24) : "",
    episodes: item.number_of_episodes ? clip(String(item.number_of_episodes) + " 集", 24) : "",
    episodeList: [],
    photos: [],
    regions: [],
    languages: [],
    releaseDate: clip(item.release_date || item.first_air_date, 40),
    credits: [],
    playable: false,
  };
}

harbor.handle("getDetail", async (args) => {
  await ensureConfig();
  const id = args && args.id ? String(args.id) : "";
  const item = itemCache[id];
  if (!item) throw new Error("没有这条详情");
  return detailFrom(item);
});

harbor.handle("search", async (payload) => {
  await ensureConfig();
  const keyword = payload && typeof payload.query === "string" ? payload.query.trim().slice(0, 80) : "";
  if (!originBase() || !activeToken() || keyword.length < 2) return { items: [] };
  try {
    const items = await mpRequest(
      "httpGet",
      "/api/v1/media/search?title=" + encodeURIComponent(keyword) +
        "&type=media&media_source=douban&count=16&page=1",
    );
    return { items: await cardsFrom(items) };
  } catch {
    return { items: [] };
  }
});

harbor.handle("getActionForm", async (args) => {
  if (!args || args.actionId !== "subscribe") return { fields: [] };
  const item = args.item && typeof args.item === "object" ? args.item : {};
  const info = itemInfoFromId(item.id);
  const tv = Boolean(info && info.kind === "tv");
  const fields = [];
  if (tv) {
    fields.push({
      id: "season",
      type: "text",
      label: "季",
      value: "1",
      placeholder: "1 或 1,2",
      description: "用逗号分隔季号，每季提交一条订阅",
    });
  }
  return {
    description: tv ? "提交剧集订阅到 MoviePilot。" : "提交电影订阅到 MoviePilot。",
    notice: "",
    fields,
  };
});

function parseSeasons(raw) {
  const parts = String(raw || "1").split(/[,，\s]+/).filter(Boolean);
  const seasons = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return { seasons: [], error: "季号要填数字，例如 1 或 1,2" };
    const number = Number(part);
    if (number < 0 || number > 100) return { seasons: [], error: "季号要在 0 到 100 之间" };
    if (!seasons.includes(number)) seasons.push(number);
  }
  seasons.sort((a, b) => a - b);
  return { seasons, error: "" };
}

async function subscribe(payload) {
  try {
    if (!payload || !payload.item) return;
    const item = payload.item;
    const info = itemInfoFromId(item.id);
    if (!info) {
      await harbor.call("notify", { message: "没有可订阅的条目", level: "error" });
      return;
    }
    const cached = itemCache[item.id] || {};
    const values = payload.values && typeof payload.values === "object" ? payload.values : {};
    const tv = info.kind === "tv";
    const body = {
      name: cached.title || item.title || "",
      year: yearOf(cached.year || item.year),
      type: tv ? "电视剧" : "电影",
      media_source: "douban",
      media_id: info.media_id,
    };
    const parsed = tv ? parseSeasons(values.season) : { seasons: [], error: "" };
    if (parsed.error) {
      await harbor.call("notify", { message: parsed.error.slice(0, 80), level: "error" });
      return;
    }
    if (tv) {
      for (const season of parsed.seasons) {
        await mpRequest("httpPost", "/api/v1/subscribe/", { ...body, season });
      }
    } else {
      await mpRequest("httpPost", "/api/v1/subscribe/", body);
    }
    await harbor.call("notify", {
      message: ("已订阅到 MoviePilot" + (body.name ? "：" + body.name : "")).slice(0, 80),
      level: "success",
    });
  } catch (error) {
    await harbor.call("notify", {
      message: String(error instanceof Error ? error.message : error).slice(0, 80),
      level: "error",
    });
  }
}

harbor.register({
  sidebar: { label: "豆瓣 · MP", icon: "film" },
  page: { title: "豆瓣 · MP" },
  settings: { title: "MoviePilot 豆瓣" },
  search: { title: "豆瓣 · MP" },
  detailActions: [
    { id: "subscribe", label: "订阅到 MP", scope: "plugin", dynamic: true },
  ],
  cardMenu: [
    { id: "subscribe", label: "订阅到 MP", scope: "plugin", dynamic: true },
  ],
});

harbor.on("cardMenu", (payload) => {
  if (payload && payload.actionId === "subscribe") void subscribe(payload);
});

harbor.on("detailAction", (payload) => {
  if (payload && payload.actionId === "subscribe") void subscribe(payload);
});

harbor.on("settings", async (payload) => {
  const values = payload && payload.values ? payload.values : {};
  if (typeof values.mpOrigin === "string") mpOrigin = values.mpOrigin.trim().replace(/\/$/, "");
  if (typeof values.mpToken === "string") mpToken = values.mpToken.trim();
  await harbor.call("storageSet", { value: { mpOrigin, mpToken } });
  configReady = Promise.resolve();
  publishSettings();
  page = 1;
  void loadList();
  void publishHome();
});

harbor.on("home", () => {
  void publishHome();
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
    filterId = GROUPS[0].filters[0].id;
    groupId = GROUPS[0].id;
  }
  const nextQuery = payload && typeof payload.query === "string" ? payload.query.trim().slice(0, 80) : "";
  const nextPage = payload && typeof payload.page === "number"
    ? Math.max(1, Math.min(500, Math.floor(payload.page)))
    : 1;
  if (
    filterId === prevFilterId &&
    groupId === prevGroupId &&
    nextQuery === query &&
    nextPage === page &&
    status !== "error"
  ) return;
  query = nextQuery;
  page = nextPage;
  void loadList();
});

harbor.on("show", (payload) => {
  if (!payload || payload.slot !== "page") return;
  void ensureConfig().then(() => {
    publishSettings();
    if (rows.length === 0) void loadList();
  });
});
