const PAGE_SIZE = 30;
const MEDIA_SOURCE = "douban";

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
let mpUsername = "";
let mpUserToken = "";
let mpUserName = "";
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

function activeUserToken() {
  return String(mpUserToken || "").trim();
}

function hasAuth() {
  return Boolean(originBase() && (activeUserToken() || activeToken()));
}

async function saveConfig() {
  await harbor.call("storageSet", {
    value: { mpOrigin, mpToken, mpUsername, mpUserToken, mpUserName },
  });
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
      mpUsername = typeof stored.mpUsername === "string" ? stored.mpUsername.trim() : "";
      mpUserToken = typeof stored.mpUserToken === "string" ? stored.mpUserToken.trim() : "";
      mpUserName = typeof stored.mpUserName === "string" ? stored.mpUserName.trim() : "";
    });
  }
  await configReady;
}

function publishSettings() {
  let notice = "";
  if (!originBase()) notice = "还没有 MoviePilot 地址";
  else if (activeUserToken()) notice = "当前登录用户：" + (mpUserName || mpUsername) + "（订阅记到该用户名下）";
  else if (activeToken()) notice = "当前用 API 令牌（超级管理员身份，订阅记到管理员名下）";
  else notice = "还没有配置登录方式：填 API 令牌，或用用户名 + 密码登录";
  harbor.setSettings({
    description: "通过 MoviePilot 浏览并订阅。登录方式二选一：API 令牌是全局管理员身份；用户名 + 密码登录后以该用户身份请求，订阅记到该用户名下。",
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
        label: "API 令牌（管理员）",
        placeholder: "API_TOKEN",
        value: mpToken,
        description: "MoviePilot 的全局 API 令牌，按超级管理员身份；填了下面的用户名密码时以用户登录为准",
      },
      {
        id: "mpUsername",
        type: "text",
        label: "用户名（区分用户）",
        placeholder: "MoviePilot 登录名",
        value: mpUsername,
        description: "填 MoviePilot 里的用户账号，订阅会记到该用户名下",
      },
      {
        id: "mpPassword",
        type: "text",
        label: "密码（仅登录时用）",
        placeholder: "首次登录或令牌过期时填写",
        value: "",
        description: "不会保存；登录后只保存该用户的登录令牌（默认约 8 天有效）",
      },
    ],
  });
}

async function userLogin(password) {
  const origin = originBase();
  if (!origin) throw new Error("先填写 MoviePilot 地址");
  if (!mpUsername) throw new Error("先填写 MoviePilot 用户名");
  if (!password) throw new Error("填写 MoviePilot 密码");
  const body = "username=" + encodeURIComponent(mpUsername) + "&password=" + encodeURIComponent(password);
  const res = await harbor.call("httpPost", {
    url: origin + "/api/v1/login/access-token",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    includeHeaders: true,
  });
  let parsed = null;
  if (res && typeof res.body === "string" && res.body) {
    try { parsed = JSON.parse(res.body); } catch {}
  }
  if (!res || res.status < 200 || res.status >= 300 || !parsed || !parsed.access_token) {
    const detail = parsed && (parsed.message || parsed.detail)
      ? String(parsed.message || parsed.detail)
      : "登录失败（" + (res && res.status) + "）";
    throw new Error(detail);
  }
  mpUserToken = String(parsed.access_token);
  mpUserName = String(parsed.user_name || mpUsername);
  return parsed;
}

async function mpRequest(method, path, body) {
  const origin = originBase();
  const userToken = activeUserToken();
  const apiToken = activeToken();
  if (!origin || (!userToken && !apiToken)) throw new Error("先在设置里填写 MoviePilot 地址和登录方式");
  const sep = path.includes("?") ? "&" : "?";
  const url = userToken ? origin + path : origin + path + sep + "apikey=" + encodeURIComponent(apiToken);
  const args = {
    url,
    headers: { Accept: "application/json", "Accept-Language": "zh-CN,zh;q=0.9" },
    includeHeaders: true,
  };
  if (userToken) args.headers["Authorization"] = "Bearer " + userToken;
  if (body !== undefined) {
    args.headers["Content-Type"] = "application/json";
    args.body = JSON.stringify(body);
  }
  const res = await harbor.call(method, args);
  let parsed = null;
  if (res && typeof res.body === "string" && res.body) {
    try { parsed = JSON.parse(res.body); } catch {}
  }
  if (res && res.status === 401 && userToken) {
    mpUserToken = "";
    await saveConfig();
    publishSettings();
    throw new Error("登录已过期，请在插件设置里重新填写密码");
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
  if (!hasAuth()) {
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
    if (!hasAuth()) return;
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

const detailCache = new Map();
let tmdbKeyCache = "";

function tmdbImageUrl(path, size) {
  const s = String(path || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("/")) return "https://image.tmdb.org/t/p/" + (size || "w185") + s;
  return "";
}

function genreNames(item) {
  const out = [];
  for (const g of (Array.isArray(item.genres) ? item.genres : [])) {
    const name = typeof g === "string" ? g : (g && g.name) || "";
    const s = clip(name, 24);
    if (s && !out.includes(s) && out.length < 8) out.push(s);
  }
  return out;
}

function regionNames(item) {
  const out = [];
  const codes = { CN: "中国大陆", US: "美国", JP: "日本", KR: "韩国", HK: "中国香港", TW: "中国台湾", GB: "英国", FR: "法国", DE: "德国", IT: "意大利", ES: "西班牙", IN: "印度", TH: "泰国", RU: "俄罗斯", AU: "澳大利亚", CA: "加拿大", NZ: "新西兰", SG: "新加坡", MY: "马来西亚" };
  const add = (v) => { const s = clip(v, 24); if (s && !out.includes(s) && out.length < 6) out.push(s); };
  const origin = Array.isArray(item.origin_country) ? item.origin_country : [];
  for (const c of origin) add(codes[c] || c);
  for (const c of (Array.isArray(item.production_countries) ? item.production_countries : [])) {
    if (c && typeof c === "object") {
      const code = c.iso_3166_1;
      if (code && origin.includes(code)) continue;
      add(c.name || codes[code] || code);
    } else add(c);
  }
  return out;
}

function languageNames(item) {
  const out = [];
  const add = (v) => { const s = clip(v, 24); if (s && !out.includes(s) && out.length < 6) out.push(s); };
  for (const l of (Array.isArray(item.spoken_languages) ? item.spoken_languages : [])) {
    if (typeof l === "string") add(l); else if (l) add(l.name || l.english_name);
  }
  for (const l of (Array.isArray(item.languages) ? item.languages : [])) {
    if (typeof l === "string") add(l); else if (l) add(l.name || l.english_name);
  }
  return out;
}

function akaNames(item, title, originalTitle) {
  const out = [];
  for (const n of (Array.isArray(item.names) ? item.names : [])) {
    const s = clip(n, 80);
    if (!s || s === title || s === originalTitle) continue;
    if (!out.includes(s) && out.length < 6) out.push(s);
  }
  return out;
}

function creditsFrom(item) {
  const out = [];
  const seen = new Set();
  const push = (p, role) => {
    if (!p || out.length >= 20) return;
    const name = clip(p.name || p.original_name || "", 80);
    if (!name) return;
    const r = clip(role || "", 80) || "演职员";
    const key = name + "\0" + r;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, role: r, poster: tmdbImageUrl(p.profile_path, "w185") });
  };
  for (const d of (Array.isArray(item.directors) ? item.directors : []).slice(0, 4)) push(d, "导演");
  for (const a of (Array.isArray(item.actors) ? item.actors : []).slice(0, 20)) push(a, a && a.character ? a.character : "演员");
  return out;
}

async function seasonEpisodes(item, card) {
  const out = [];
  const seen = new Set();
  const tv = item.type === "电视剧" || item.type === "tv";
  if (!tv) return out;
  const pushEp = (seasonNumber, seasonName, epNumber, title, overview, poster) => {
    if (out.length >= 400) return;
    const epId = card + "-s" + seasonNumber + "e" + epNumber;
    if (seen.has(epId)) return;
    seen.add(epId);
    out.push({
      id: epId,
      title: clip(title || ("第" + epNumber + "集"), 80),
      overview: clip(overview || "", 280),
      poster: poster || "",
      index: epNumber,
      season: clip(seasonName || ("第" + seasonNumber + "季"), 16),
      playable: false,
    });
  };
  const tmdbId = String(item.tmdb_id || (item.media_source === "themoviedb" ? item.media_id : "") || "");
  if (item.media_source === "themoviedb" && /^\d+$/.test(tmdbId)) {
    try {
      const seasons = await mpRequest("httpGet", "/api/v1/tmdb/seasons/" + tmdbId);
      const list = (Array.isArray(seasons) ? seasons : []).slice(0, 10);
      const results = await Promise.all(list.map(async (s) => {
        const num = Number(s && s.season_number);
        if (!Number.isInteger(num) || num < 0) return [];
        try {
          const eps = await mpRequest("httpGet", "/api/v1/tmdb/" + tmdbId + "/" + num);
          return (Array.isArray(eps) ? eps : []).map((e) => ({ s, num, e }));
        } catch { return []; }
      }));
      for (const group of results) {
        for (const row of group) {
          const epNum = Number(row.e && row.e.episode_number);
          if (!Number.isInteger(epNum)) continue;
          pushEp(row.num, row.s && row.s.name, epNum, row.e.name, row.e.overview, tmdbImageUrl(row.e.still_path, "w300"));
        }
      }
      if (out.length) return out;
    } catch {
      // fall through to seasons dict
    }
  }
  const seasons = item.seasons && typeof item.seasons === "object" ? item.seasons : {};
  const infos = Array.isArray(item.season_info) ? item.season_info : [];
  const nameByNum = {};
  for (const s of infos) { if (s && s.season_number != null) nameByNum[String(s.season_number)] = s.name; }
  if (!Object.keys(nameByNum).length) {
    try {
      const list = await mpRequest("httpGet", "/api/v1/media/seasons?media_source=" + MEDIA_SOURCE + "&media_id=" + encodeURIComponent(item.media_id || ""));
      for (const s of (Array.isArray(list) ? list : [])) {
        if (s && s.season_number != null) nameByNum[String(s.season_number)] = s.name;
      }
    } catch {
      // ignore
    }
  }
  for (const [sn, eps] of Object.entries(seasons)) {
    const num = Number(sn);
    if (!Number.isInteger(num)) continue;
    for (const ep of (Array.isArray(eps) ? eps : [])) {
      const epNum = Number(ep);
      if (!Number.isInteger(epNum)) continue;
      pushEp(num, nameByNum[String(num)], epNum, "第" + epNum + "集", "", "");
    }
  }
  return out;
}

async function tmdbApiKey() {
  if (tmdbKeyCache) return tmdbKeyCache;
  try {
    const data = await mpRequest("httpGet", "/api/v1/system/setting/TMDB_API_KEY");
    const value = data && typeof data === "object" ? data.value : "";
    tmdbKeyCache = typeof value === "string" ? value.trim() : "";
  } catch {
    tmdbKeyCache = "";
  }
  if (!tmdbKeyCache && mpToken) {
    try {
      const res = await harbor.call("httpGet", {
        url: originBase() + "/api/v1/system/setting/TMDB_API_KEY?apikey=" + encodeURIComponent(mpToken),
        headers: { Accept: "application/json" },
        includeHeaders: true,
        timeoutMs: 8000,
      });
      if (res && res.status >= 200 && res.status < 300 && typeof res.body === "string") {
        const parsed = JSON.parse(res.body);
        const value = parsed && parsed.data ? parsed.data.value : "";
        tmdbKeyCache = typeof value === "string" ? value.trim() : "";
      }
    } catch {
      // ignore
    }
  }
  return tmdbKeyCache;
}

async function photosFrom(item) {
  if (MEDIA_SOURCE !== "themoviedb") return [];
  const tmdbId = String(item.tmdb_id || item.media_id || "");
  if (!/^\d+$/.test(tmdbId)) return [];
  const key = await tmdbApiKey();
  if (!key) return [];
  const kind = item.type === "电视剧" || item.type === "tv" ? "tv" : "movie";
  try {
    const res = await harbor.call("httpGet", {
      url: "https://api.themoviedb.org/3/" + kind + "/" + tmdbId +
        "/images?api_key=" + encodeURIComponent(key) + "&include_image_language=zh,en,null",
      headers: { Accept: "application/json" },
      includeHeaders: true,
      timeoutMs: 8000,
    });
    if (!res || res.status < 200 || res.status >= 300 || typeof res.body !== "string") return [];
    const parsed = JSON.parse(res.body);
    const list = Array.isArray(parsed.backdrops) ? parsed.backdrops : [];
    const out = [];
    for (const b of list.slice(0, 12)) {
      const path = b && b.file_path;
      if (path && typeof path === "string") out.push({ url: "https://image.tmdb.org/t/p/w780" + path, caption: "" });
    }
    return out;
  } catch {
    return [];
  }
}

async function detailFrom(item) {
  const card = cardId(item);
  const tv = item.type === "电视剧" || item.type === "tv";
  const title = clip(item.title, 120);
  const original = clip(item.original_title || item.original_name, 120);
  const seasons = item.seasons && typeof item.seasons === "object" ? item.seasons : {};
  let totalEpisodes = Number(item.number_of_episodes) || 0;
  if (!totalEpisodes) {
    for (const eps of Object.values(seasons)) if (Array.isArray(eps)) totalEpisodes += eps.length;
  }
  const [episodeList, photos] = await Promise.all([
    tv && card ? seasonEpisodes(item, card) : Promise.resolve([]),
    photosFrom(item),
  ]);
  return {
    title,
    originalTitle: original && original !== title ? original : "",
    year: yearOf(item.year),
    overview: clip(item.overview, 2000),
    poster: item.poster_path || "",
    backdrop: item.backdrop_path || "",
    rating: ratingOf(item.vote_average),
    genres: genreNames(item),
    runtime: !tv && item.runtime ? clip(String(item.runtime) + " 分钟", 24) : "",
    episodes: tv && totalEpisodes ? clip(String(totalEpisodes) + " 集", 24) : "",
    episodeList,
    photos,
    regions: regionNames(item),
    languages: languageNames(item),
    releaseDate: clip(item.release_date || item.first_air_date, 40),
    aka: akaNames(item, title, original),
    credits: creditsFrom(item),
    playable: false,
  };
}

async function fetchDetailItem(id) {
  const info = itemInfoFromId(id);
  if (!info) return null;
  const typeName = info.kind === "tv" ? "电视剧" : "电影";
  const data = await mpRequest(
    "httpGet",
    "/api/v1/media/" + encodeURIComponent(info.media_id) +
      "?media_source=" + MEDIA_SOURCE + "&type_name=" + encodeURIComponent(typeName),
  );
  return data && typeof data === "object" ? data : null;
}

harbor.handle("getDetail", async (args) => {
  await ensureConfig();
  const id = args && args.id ? String(args.id) : "";
  const cached = detailCache.get(id);
  if (cached && Date.now() - cached.at < 300000) return cached.data;
  let item = null;
  try {
    item = await fetchDetailItem(id);
  } catch {
    item = null;
  }
  if (!item) item = itemCache[id] || null;
  if (!item) throw new Error("没有这条详情");
  itemCache[id] = item;
  const data = await detailFrom(item);
  detailCache.set(id, { at: Date.now(), data });
  return data;
});

harbor.handle("search", async (payload) => {
  await ensureConfig();
  const keyword = payload && typeof payload.query === "string" ? payload.query.trim().slice(0, 80) : "";
  if (!hasAuth() || keyword.length < 2) return { items: [] };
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
    let seasonOptions = [];
    try {
      await ensureConfig();
      if (hasAuth()) {
        const list = await mpRequest(
          "httpGet",
          "/api/v1/media/seasons?media_source=" + MEDIA_SOURCE + "&media_id=" + encodeURIComponent(info.media_id),
        );
        seasonOptions = (Array.isArray(list) ? list : [])
          .filter((s) => s && Number.isInteger(Number(s.season_number)) && Number(s.season_number) >= 0)
          .slice(0, 200)
          .map((s) => ({
            id: String(s.season_number),
            label: clip("第" + s.season_number + "季" + (s.episode_count ? "（" + s.episode_count + "集）" : ""), 24),
          }));
      }
    } catch {
      seasonOptions = [];
    }
    if (seasonOptions.length) {
      const first = seasonOptions.find((o) => o.id === "1") ? "1" : seasonOptions[0].id;
      fields.push({
        id: "season",
        type: "checks",
        label: "季",
        value: [first],
        options: seasonOptions,
        description: "至少选一季",
      });
    } else {
      fields.push({
        id: "season",
        type: "text",
        label: "季",
        value: "1",
        placeholder: "1 或 1,2",
        description: "用逗号分隔季号，每季提交一条订阅",
      });
    }
  }
  fields.push({
    id: "keyword",
    type: "text",
    label: "搜索词（可选）",
    value: "",
    description: "留空按片名搜索",
  });
  return {
    description: tv ? "提交剧集订阅到 MoviePilot。" : "提交电影订阅到 MoviePilot。",
    notice: "",
    fields,
  };
});

function parseSeasons(raw) {
  const parts = Array.isArray(raw)
    ? raw.map((v) => String(v))
    : String(raw || "1").split(/[,，\s]+/).filter(Boolean);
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
      name: cached.title || item.name || item.title || "",
      year: yearOf(cached.year || item.year),
      type: tv ? "电视剧" : "电影",
      media_source: MEDIA_SOURCE,
      media_id: info.media_id,
    };
    const kw = values.keyword && String(values.keyword).trim();
    if (kw) body.keyword = kw.slice(0, 200);
    const parsed = tv ? parseSeasons(values.season) : { seasons: [], error: "" };
    if (parsed.error) {
      await harbor.call("notify", { message: parsed.error.slice(0, 80), level: "error" });
      return;
    }
    if (tv && !parsed.seasons.length) {
      await harbor.call("notify", { message: "至少选一季", level: "error" });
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
  const nextUsername = typeof values.mpUsername === "string" ? values.mpUsername.trim() : mpUsername;
  const nextPassword = typeof values.mpPassword === "string" ? values.mpPassword.trim() : "";
  if (nextUsername !== mpUsername) {
    mpUsername = nextUsername;
    mpUserToken = "";
    mpUserName = "";
  }
  if (!mpUsername) {
    mpUserToken = "";
    mpUserName = "";
  }
  if (nextPassword && mpUsername) {
    try {
      await userLogin(nextPassword);
      await harbor.call("notify", { message: "登录成功：" + (mpUserName || mpUsername), level: "success" });
    } catch (error) {
      await harbor.call("notify", { message: String(error instanceof Error ? error.message : error).slice(0, 80), level: "error" });
    }
  }
  await saveConfig();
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
