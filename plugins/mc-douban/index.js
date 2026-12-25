const PAGE_SIZE = 30;
const MC_IMAGE_PROXY = "/api/v1/images/proxy";
const FULL_LIST_LIMITS = {
  "douban:movie:movie_top250": 250,
  "douban:movie:movie_high_score": 500,
};

const FALLBACK_GROUPS = [
  {
    id: "movie",
    label: "电影",
    filters: [
      { id: "douban-movie-hot", label: "实时热门", section: "榜单", ref: "douban:movie:movie_real_time_hotest" },
      { id: "douban-movie-showing", label: "影院热映", section: "榜单", ref: "douban:movie:movie_showing" },
      { id: "douban-movie-soon", label: "即将上映", section: "榜单", ref: "douban:movie:movie_soon" },
      { id: "douban-movie-weekly", label: "一周口碑", section: "榜单", ref: "douban:movie:movie_weekly_best" },
      { id: "douban-movie-top250", label: "Top 250", section: "榜单", ref: "douban:movie:movie_top250" },
    ],
  },
  {
    id: "tv",
    label: "剧集",
    filters: [
      { id: "douban-tv-hot", label: "实时热门", section: "榜单", ref: "douban:tv:tv_real_time_hotest" },
      { id: "douban-tv-popular", label: "近期热门", section: "榜单", ref: "douban:tv:tv_hot" },
      { id: "douban-tv-cn", label: "华语口碑", section: "榜单", ref: "douban:tv:tv_chinese_best_weekly" },
      { id: "douban-tv-global", label: "全球口碑", section: "榜单", ref: "douban:tv:tv_global_best_weekly" },
      { id: "douban-tv-domestic", label: "热门国产剧", section: "榜单", ref: "douban:tv:tv_domestic" },
    ],
  },
];

let GROUPS = FALLBACK_GROUPS;

const SORTS = [{ id: "default", label: "默认" }];
const VIEWS = ["poster", "thumb", "list"];

let mcOrigin = "";
let mcToken = "";
let mcUsername = "";
let mcMemberToken = "";
let mcInstallId = "";
let filterId = "douban-movie-hot";
let groupId = "movie";
let query = "";
let page = 1;
let total = 0;
let hasMore = false;
let fullListing = { ref: "", titles: [] };
let rows = [];
let status = "loading";
let errorText = "";
let errorAction = "";
let requestGen = 0;
let configReady = null;
let collectionsReady = false;
let collectionsLoading = null;

function clip(value, max) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function originBase() {
  return String(mcOrigin || "").trim().replace(/\/$/, "");
}

function activeToken() {
  return String(mcToken || "").trim() || String(mcMemberToken || "").trim();
}

async function saveConfig() {
  await harbor.call("storageSet", {
    value: { mcOrigin, mcToken, mcUsername, mcMemberToken, mcInstallId },
  });
}

function ratingOf(value) {
  const rating = Number(value);
  if (!Number.isFinite(rating) || rating <= 0) return "";
  return (Math.round(rating * 10) / 10).toFixed(1);
}

function yearOf(value) {
  const year = Number(value);
  return Number.isInteger(year) && year >= 1888 && year <= 2100 ? year : 0;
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
function filterIdFromRef(ref) {
  const clean = String(ref || "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!clean) return "";
  if (clean.length <= 32) return clean;
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i += 1) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(36);
  return (clean.slice(0, 32 - suffix.length - 1) + "-" + suffix).slice(0, 32);
}

async function ensureCollections() {
  if (collectionsReady) return;
  if (collectionsLoading) return collectionsLoading;
  collectionsLoading = (async () => {
    try {
      const [movies, shows] = await Promise.all([
        mcRequest("httpGet", "/api/v1/discover/collections?media_type=movie&provider=douban"),
        mcRequest("httpGet", "/api/v1/discover/collections?media_type=tv&provider=douban"),
      ]);
      const groups = [];
      for (const [mediaType, label, data] of [["movie", "电影", movies], ["tv", "剧集", shows]]) {
        const list = data && Array.isArray(data.collections) ? data.collections : [];
        const filters = list.map((c) => ({
          id: filterIdFromRef(c && c.collection_ref),
          label: clip(c && c.name ? c.name : c && c.collection_ref, 24),
          section: c && c.is_ranked ? "榜单" : "精选",
          ref: c && c.collection_ref,
        })).filter((f) => f.id && f.ref).slice(0, 24);
        if (filters.length) groups.push({ id: mediaType, label, filters });
      }
      if (groups.length) GROUPS = groups;
    } catch {
      // 拉不到分类时保留静态列表，不影响已有浏览。
    } finally {
      collectionsReady = true;
      collectionsLoading = null;
    }
  })();
  return collectionsLoading;
}


function titleRefFromId(id) {
  const value = String(id || "");
  const movie = /^dm(\d{1,12})$/.exec(value);
  if (movie) return { ref: "douban:" + movie[1], kind: "movie", externalId: movie[1] };
  const show = /^dt(\d{1,12})$/.exec(value);
  if (show) return { ref: "douban:" + show[1], kind: "tv", externalId: show[1] };
  const unknown = /^d(\d{1,12})$/.exec(value);
  if (unknown) return { ref: "douban:" + unknown[1], kind: "", externalId: unknown[1] };
  return null;
}

function cardId(title) {
  const media = title && title.media_type;
  const id = String(title && title.external_id || "");
  if (!/^\d{1,12}$/.test(id)) return "";
  if (media === "movie") return "dm" + id;
  if (media === "tv") return "dt" + id;
  return "d" + id;
}

function badgesOf(title) {
  const badges = [title.media_type === "tv" ? "剧集" : title.media_type === "movie" ? "电影" : "豆瓣"];
  if (title.library_status) badges.push("在库");
  return badges.slice(0, 4);
}

async function ensureConfig() {
  if (!configReady) {
    configReady = harbor.call("storageGet").then((saved) => {
      const stored = saved && typeof saved === "object" ? saved : {};
      mcOrigin = typeof stored.mcOrigin === "string" ? stored.mcOrigin.trim() : "";
      mcToken = typeof stored.mcToken === "string" ? stored.mcToken.trim() : "";
      mcUsername = typeof stored.mcUsername === "string" ? stored.mcUsername.trim() : "";
      mcMemberToken = typeof stored.mcMemberToken === "string" ? stored.mcMemberToken.trim() : "";
      mcInstallId = typeof stored.mcInstallId === "string" ? stored.mcInstallId.trim() : "";
    });
  }
  await configReady;
}

function publishSettings() {
  let notice = "";
  if (!originBase()) notice = "还没有 MovieClaw 地址";
  else if (!activeToken()) notice = mcUsername ? "请填写成员密码登录" : "还没有 MovieClaw 令牌";
  harbor.setSettings({
    description: "MovieClaw 负责访问豆瓣和图片：榜单、搜索、详情、海报都走 MovieClaw 服务器，手机只连 MovieClaw。可以填管理员令牌；也可以填家庭成员账号密码，登录后拿到成员级设备令牌，权限只限该成员。",
    notice,
    fields: [
      {
        id: "mcOrigin",
        type: "origin",
        label: "MovieClaw 地址",
        placeholder: "http://192.168.2.3:3000",
        value: mcOrigin,
        description: "只写协议、主机和端口；手机能访问到的地址",
      },
      {
        id: "mcToken",
        type: "text",
        label: "MovieClaw 令牌（可选）",
        placeholder: "管理员令牌或成员设备令牌",
        value: mcToken,
        description: "留空则用下面的成员账号登录",
      },
      {
        id: "mcUsername",
        type: "text",
        label: "成员账号（可选）",
        placeholder: "MovieClaw 家庭成员用户名",
        value: mcUsername,
        description: "用成员账号登录会拿到成员级设备令牌",
      },
      {
        id: "mcPassword",
        type: "text",
        label: "成员密码（仅登录时用）",
        placeholder: "首次登录或令牌失效时填写",
        value: "",
        description: "不会保存；登录成功后只保存成员设备令牌",
      },
    ],
  });
}

async function mcRequest(method, path, body) {
  const origin = originBase();
  const token = activeToken();
  if (!origin || !token) throw new Error("先在设置里填写 MovieClaw 令牌，或用成员账号登录");
  const args = {
    url: origin + path,
    headers: { Authorization: "Bearer " + token, Accept: "application/json", "Accept-Language": "zh-CN,zh;q=0.9" },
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
      : "MovieClaw 返回 " + (res && res.status);
    throw new Error(message);
  }
  return parsed && parsed.data !== undefined ? parsed.data : parsed;
}

async function memberLogin(password) {
  const origin = originBase();
  if (!origin) throw new Error("先填写 MovieClaw 地址");
  if (!mcUsername) throw new Error("先填写成员账号");
  if (!password) throw new Error("填写成员密码");
  if (!mcInstallId) {
    mcInstallId = "harbor-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
  const body = {
    username: mcUsername,
    password,
    client: {
      kind: "android",
      installation_id: mcInstallId,
      name: "Harbor",
      platform: "Harbor 插件",
    },
  };
  const res = await harbor.call("httpPost", {
    url: origin + "/api/v1/auth/device/login",
    headers: { "Content-Type": "application/json", Accept: "application/json", "Accept-Language": "zh-CN,zh;q=0.9" },
    body: JSON.stringify(body),
    includeHeaders: true,
  });
  let parsed = null;
  if (res && typeof res.body === "string" && res.body) {
    try { parsed = JSON.parse(res.body); } catch {}
  }
  if (!res || res.status < 200 || res.status >= 300 || (parsed && parsed.success === false)) {
    const message = parsed && (parsed.message || parsed.detail)
      ? String(parsed.message || parsed.detail)
      : "MovieClaw 登录失败（" + (res && res.status) + "）";
    throw new Error(message);
  }
  const token = parsed && parsed.data && parsed.data.token ? String(parsed.data.token) : "";
  if (!token) throw new Error("MovieClaw 没有返回成员令牌");
  mcMemberToken = token;
  await saveConfig();
  return token;
}

const imageCache = new Map();

async function imageData(url, width) {
  const source = typeof url === "string" ? url.trim() : "";
  if (!source) return "";
  const origin = originBase();
  const token = activeToken();
  if (!origin || !token) return "";
  const key = width + "|" + source;
  if (imageCache.has(key)) return imageCache.get(key);
  const pending = (async () => {
    try {
      const res = await harbor.call("httpGet", {
        url: origin + MC_IMAGE_PROXY + "?url=" + encodeURIComponent(source) + "&w=" + width,
        headers: { Authorization: "Bearer " + token, "Accept-Language": "zh-CN,zh;q=0.9" },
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
  imageCache.set(key, pending);
  return pending;
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index], index);
    }
  }
  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return out;
}

async function cardFrom(title) {
  if (!title) return null;
  const id = cardId(title);
  if (!id) return null;
  const poster = await imageData(title.poster_url, 200);
  return {
    id,
    title: clip(title.title, 80),
    subtitle: clip(title.overview, 80),
    poster,
    backdrop: "",
    open: "plugin",
    rating: ratingOf(title.provider_rating),
    year: yearOf(title.release_year),
    badge: badgesOf(title),
    playable: false,
  };
}

async function cardsFrom(titles) {
  const cards = await mapPool(Array.isArray(titles) ? titles : [], 4, async (title) => cardFrom(title));
  return cards.filter(Boolean);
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
  errorText = clip(message, 200) || "没有取到 MovieClaw 数据";
  errorAction = openSettings ? "settings" : "";
  publish();
}

async function loadList() {
  const gen = ++requestGen;
  await ensureConfig();
  if (gen !== requestGen) return;
  if (!originBase() || !activeToken()) {
    showError("先在设置里填写 MovieClaw 令牌，或用成员账号登录", true);
    return;
  }
  await ensureCollections();
  if (gen !== requestGen) return;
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
    let titles = [];
    if (keyword) {
      const data = await mcRequest("httpPost", "/api/v1/search/titles", {
        query: keyword,
        provider: "douban",
        save_history: false,
      });
      titles = data && Array.isArray(data.titles) ? data.titles : [];
      total = titles.length;
      hasMore = false;
    } else {
      const filter = currentFilter().filter;
      const fullLimit = FULL_LIST_LIMITS[filter.ref] || 0;
      if (fullLimit) {
        // 豆瓣只有 Top 250 / 高分榜支持完整榜单；一次取全后按本地分页切片，
        // 这样 Harbor 上拉到底时还能继续加载，而不是停在第一页 30 条。
        if (page === 1 || fullListing.ref !== filter.ref || !fullListing.titles.length) {
          const data = await mcRequest(
            "httpGet",
            "/api/v1/discover/collections/" + encodeURIComponent(filter.ref) + "/titles?limit=" + fullLimit + "&page=1",
          );
          fullListing = {
            ref: filter.ref,
            titles: data && Array.isArray(data.titles) ? data.titles : [],
          };
        }
        const all = fullListing.titles;
        const start = Math.max(0, (page - 1) * PAGE_SIZE);
        titles = all.slice(start, start + PAGE_SIZE);
        total = all.length;
        hasMore = page * PAGE_SIZE < all.length;
      } else {
        fullListing = { ref: "", titles: [] };
        const data = await mcRequest(
          "httpGet",
          "/api/v1/discover/collections/" + encodeURIComponent(filter.ref) + "/titles?limit=" + PAGE_SIZE + "&page=" + page,
        );
        titles = data && Array.isArray(data.titles) ? data.titles : [];
        const count = Number(data && data.total_results);
        total = Number.isFinite(count) && count > 0 ? Math.floor(count) : titles.length;
        hasMore = Boolean(data && data.has_more);
      }
    }
    if (gen !== requestGen) return;
    rows = await cardsFrom(titles);
    if (gen !== requestGen) return;
    status = "ready";
    errorText = "";
    errorAction = "";
  } catch (error) {
    if (gen !== requestGen) return;
    showError(error instanceof Error && error.message ? error.message : "没有取到 MovieClaw 数据", false);
    return;
  }
  if (gen !== requestGen) return;
  publish();
}

async function publishHome() {
  await ensureConfig();
  if (!originBase() || !activeToken()) {
    harbor.setHome([]);
    return;
  }
  try {
    const [movies, shows] = await Promise.all([
      mcRequest("httpGet", "/api/v1/discover/collections/" + encodeURIComponent("douban:movie:movie_hot_gaia") + "/titles?limit=8&page=1"),
      mcRequest("httpGet", "/api/v1/discover/collections/" + encodeURIComponent("douban:tv:tv_hot") + "/titles?limit=8&page=1"),
    ]);
    const titles = []
      .concat(movies && Array.isArray(movies.titles) ? movies.titles : [])
      .concat(shows && Array.isArray(shows.titles) ? shows.titles : [])
      .slice(0, 16);
    const items = await cardsFrom(titles);
    harbor.setHome({ title: "豆瓣热门", items: items.slice(0, 16) });
  } catch {
    // 首页这一行失败时保留上一次的内容。
  }
}

function creditList(meta) {
  const people = [];
  const seen = new Set();
  function push(name, role, poster) {
    const text = clip(name, 80);
    if (!text) return;
    const key = text + "\0" + clip(role, 80);
    if (seen.has(key)) return;
    seen.add(key);
    people.push({ name: text, role: clip(role, 80) || "演职员", poster: poster || "" });
  }
  for (const name of Array.isArray(meta && meta.directors) ? meta.directors : []) push(name, "导演", "");
  for (const person of Array.isArray(meta && meta.cast) ? meta.cast : []) {
    push(person && person.name, person && person.role ? person.role : "演员", person && person.avatar_url ? person.avatar_url : "");
  }
  return people.slice(0, 20);
}

async function detailFrom(data) {
  const title = data && data.title ? data.title : {};
  const meta = data && data.metadata ? data.metadata : {};
  const name = clip(title.title, 120);
  if (!name) throw new Error("MovieClaw 没有返回标题");
  const kind = title.media_type === "tv" ? "tv" : "movie";
  const original = clip(title.original_title, 120);
  const credits = await mapPool(creditList(meta), 4, async (person) => ({
    ...person,
    poster: person.poster ? await imageData(person.poster, 185) : "",
  }));
  const photos = await mapPool((Array.isArray(data.backdrops) ? data.backdrops : []).slice(0, 12), 4, async (image) => {
    const url = image && (image.preview_url || image.full_url) ? (image.preview_url || image.full_url) : "";
    const dataUrl = url ? await imageData(url, 500) : "";
    return dataUrl ? { url: dataUrl, caption: "" } : null;
  });
  const [poster, backdrop] = await Promise.all([
    imageData(title.poster_url, 500),
    imageData(title.backdrop_url, 780),
  ]);
  const regions = [];
  if (meta.country) regions.push(clip(meta.country, 24));
  const languages = [];
  if (meta.language) languages.push(clip(meta.language, 24));
  return {
    title: name,
    originalTitle: original && original !== name ? original : "",
    year: yearOf(title.release_year),
    overview: clip(title.overview, 2000),
    poster,
    backdrop,
    rating: ratingOf(title.provider_rating),
    genres: Array.isArray(title.genres) ? title.genres.slice(0, 8).map((g) => clip(g, 24)).filter(Boolean) : [],
    runtime: kind === "movie" ? clip(title.extent_label, 24) : "",
    episodes: kind === "tv" ? clip(title.extent_label, 24) : "",
    episodeList: [],
    photos: photos.filter(Boolean),
    regions,
    languages,
    releaseDate: clip(meta.released, 40),
    credits,
    playable: false,
  };
}

harbor.handle("getDetail", async (args) => {
  await ensureConfig();
  const id = args && args.id ? String(args.id) : "";
  const target = titleRefFromId(id);
  if (!target) throw new Error("没有这条详情");
  const data = await mcRequest("httpGet", "/api/v1/discover/titles/" + encodeURIComponent(target.ref));
  return detailFrom(data);
});

harbor.handle("search", async (payload) => {
  await ensureConfig();
  const keyword = payload && typeof payload.query === "string" ? payload.query.trim().slice(0, 80) : "";
  if (!originBase() || !activeToken() || keyword.length < 2) return { items: [] };
  try {
    const data = await mcRequest("httpPost", "/api/v1/search/titles", {
      query: keyword,
      provider: "douban",
      save_history: false,
    });
    const titles = data && Array.isArray(data.titles) ? data.titles.slice(0, 16) : [];
    return { items: await cardsFrom(titles) };
  } catch {
    return { items: [] };
  }
});

function formText(values, id) {
  const value = values && values[id];
  return typeof value === "string" ? value.trim() : "";
}

function parseSeasons(values, tv) {
  if (!tv) return { seasons: [], error: "" };
  const raw = values ? values.seasons : "";
  let parts = [];
  if (Array.isArray(raw)) parts = raw.map((item) => String(item));
  else if (typeof raw === "string") parts = raw.split(/[,，\s]+/).filter(Boolean);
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

harbor.handle("getActionForm", async (args) => {
  if (!args || args.actionId !== "subscribe") return { fields: [] };
  const item = args.item && typeof args.item === "object" ? args.item : {};
  const target = titleRefFromId(item.id);
  let tv = Boolean(target && target.kind === "tv");
  let kind = target && target.kind ? target.kind : "";
  await ensureConfig();
  let preview = null;
  let libraries = [];
  let notice = "";
  if (target && originBase() && activeToken()) {
    try {
      preview = await mcRequest("httpPost", "/api/v1/subscriptions/title-preview", { title_ref: target.ref });
      if (preview && preview.media && preview.media.kind) {
        kind = preview.media.kind;
        tv = kind === "tv";
      }
    } catch (error) {
      notice = "读取订阅预览失败：" + (error instanceof Error ? error.message : "未知错误");
    }
    try {
      const list = await mcRequest("httpGet", "/api/v1/libraries");
      libraries = Array.isArray(list) ? list : [];
    } catch {}
  }
  if (preview && preview.existing_subscription_id) {
    notice = "该条目已有订阅 #" + preview.existing_subscription_id + "，再提交会加入现有订阅。";
  }
  if (preview && preview.status === "ambiguous") {
    notice = "豆瓣条目对应多个 TMDB 候选，请先在 MovieClaw 里确认后再订阅。";
  } else if (preview && preview.status === "not_found") {
    notice = "MovieClaw 没有找到这个豆瓣条目对应的 TMDB 资料。";
  }
  const options = [{ id: "default", label: "默认（按类型自动）" }];
  for (const lib of libraries) {
    if (!lib || lib.id == null || !lib.name) continue;
    if (kind && lib.kind && lib.kind !== kind) continue;
    options.push({ id: String(lib.id), label: clip(lib.name, 24) });
    if (options.length >= 200) break;
  }
  const fields = [
    {
      id: "library",
      type: "select",
      label: "媒体库",
      value: "default",
      options,
      description: "成员令牌会忽略这个选择，按系统默认路由",
    },
  ];
  if (tv) {
    const seasonRows = preview && Array.isArray(preview.seasons) ? preview.seasons : [];
    const seasonOptions = seasonRows
      .filter((s) => s && Number.isInteger(Number(s.season_number)) && Number(s.season_number) >= 0)
      .map((s) => ({
        id: String(s.season_number),
        label: clip(
          (s.name || "第" + s.season_number + "季") +
            "（" + (Number(s.aired_count) || 0) + "/" + (Number(s.episode_count) || 0) + "）",
          24,
        ),
      }));
    if (seasonOptions.length) {
      const suggested = preview && Array.isArray(preview.suggested_seasons) && preview.suggested_seasons.length
        ? preview.suggested_seasons
        : [1];
      const value = suggested.map(String).filter((id) => seasonOptions.some((option) => option.id === id));
      fields.push({
        id: "seasons",
        type: "checks",
        label: "季",
        value: value.length ? value : [seasonOptions[0].id],
        options: seasonOptions,
        description: "至少选一季",
      });
    } else {
      fields.push({
        id: "seasons",
        type: "text",
        label: "季",
        placeholder: "1 或 1,2",
        value: "1",
        description: "用逗号分隔季号",
      });
    }
    fields.push({
      id: "follow_future",
      type: "toggle",
      label: "自动续订未来新集",
      value: false,
    });
  }
  return {
    description: (tv ? "提交剧集订阅到 MovieClaw。" : "提交电影订阅到 MovieClaw。") +
      "使用 MovieClaw 默认规则组；留空媒体库按类型自动选库。",
    notice,
    fields,
  };
});

async function subscribe(payload) {
  try {
    if (!payload || !payload.item) return;
    const item = payload.item;
    const target = titleRefFromId(item.id);
    if (!target) {
      await harbor.call("notify", { message: "没有可订阅的条目", level: "error" });
      return;
    }
    await ensureConfig();
    if (!originBase() || !activeToken()) {
      await harbor.call("notify", { message: "先在设置里填写 MovieClaw 令牌，或用成员账号登录", level: "error" });
      return;
    }
    const values = payload.values && typeof payload.values === "object" ? payload.values : {};
    let tv = target.kind === "tv";
    if (!target.kind || target.kind === "tv") {
      try {
        const preview = await mcRequest("httpPost", "/api/v1/subscriptions/title-preview", { title_ref: target.ref });
        if (preview && preview.media && preview.media.kind) tv = preview.media.kind === "tv";
      } catch {}
    }
    const parsed = parseSeasons(values, tv);
    if (parsed.error) {
      await harbor.call("notify", { message: parsed.error.slice(0, 80), level: "error" });
      return;
    }
    const follow = tv && values.follow_future === true;
    if (tv && !parsed.seasons.length && !follow) {
      await harbor.call("notify", { message: "剧集至少选一季，或打开自动续订", level: "error" });
      return;
    }
    const body = { title_ref: target.ref };
    if (tv) {
      body.selected_seasons = parsed.seasons;
      body.follow_future = follow;
    }
    const library = values.library;
    if (library && String(library) !== "default" && /^\d{1,9}$/.test(String(library))) {
      body.library_id = Number(library);
    }
    const data = await mcRequest("httpPost", "/api/v1/subscriptions", body);
    const subscription = data && data.subscription ? data.subscription : null;
    const title = subscription && subscription.media && subscription.media.title
      ? subscription.media.title
      : (item.name || "");
    const suffix = subscription && subscription.id ? " #" + subscription.id : "";
    await harbor.call("notify", {
      message: ("已提交订阅" + suffix + (title ? "：" + title : "")).slice(0, 80),
      level: "success",
    });
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : "订阅没有成功";
    await harbor.call("notify", { message: String(message).slice(0, 80), level: "error" });
  }
}

harbor.register({
  sidebar: { label: "豆瓣 · MC", icon: "book-open" },
  page: { title: "豆瓣 · MC" },
  settings: { title: "MovieClaw 豆瓣" },
  search: { title: "豆瓣 · MC" },
  detailActions: [
    { id: "subscribe", label: "订阅到 MC", scope: "plugin", dynamic: true },
  ],
  cardMenu: [
    { id: "subscribe", label: "订阅到 MC", scope: "plugin", dynamic: true },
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
  const nextOrigin = typeof values.mcOrigin === "string" ? values.mcOrigin.trim() : "";
  const nextToken = typeof values.mcToken === "string" ? values.mcToken.trim() : "";
  const nextUsername = typeof values.mcUsername === "string" ? values.mcUsername.trim() : "";
  const nextPassword = typeof values.mcPassword === "string" ? values.mcPassword.trim() : "";
  const usernameChanged = nextUsername !== mcUsername;
  const changed = nextOrigin !== mcOrigin || nextToken !== mcToken || usernameChanged;
  mcOrigin = nextOrigin;
  mcToken = nextToken;
  mcUsername = nextUsername;
  if (usernameChanged) mcMemberToken = "";
  if (nextPassword && nextUsername) mcToken = "";
  await saveConfig();
  configReady = Promise.resolve();
  if (nextPassword && nextUsername) {
    try {
      await memberLogin(nextPassword);
      await harbor.call("notify", { message: "成员账号登录成功", level: "success" });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "成员登录失败";
      await harbor.call("notify", { message: String(message).slice(0, 80), level: "error" });
    }
  }
  publishSettings();
  if (changed || nextPassword) {
    collectionsReady = false;
    collectionsLoading = null;
    page = 1;
    void loadList();
    void publishHome();
  }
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
  void loadList();
});

publishSettings();
void (async () => {
  await ensureConfig();
  publishSettings();
  if (!originBase() || !activeToken()) {
    showError("先在设置里填写 MovieClaw 令牌，或用成员账号登录", true);
    harbor.setHome([]);
  } else {
    void loadList();
    void publishHome();
  }
})();
