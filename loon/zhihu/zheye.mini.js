/**
 * 哲野同学 - Loon 精简版脚本（兼容现有 $persistentStore 数据与 BoxJS 本地开关）
 * 仅保留依赖用户参数、黑名单/关键词本地存储或内容标签插入的逻辑；
 * 固定 JSON 改写（本地会员标识、third_business、回答列表字段修复等）已移至插件 [Rewrite]。
 */
const SCRIPT_NAME = "哲也同学";
const K_BLOCKED_USERS = "zhihu_blocked_users";
const K_USER_INFO = "zhihu_current_userinfo";
const K_KEYWORDS = "zhihu_keyword_block";
const K_BLACK_ANSWERS = "zhihu_black_answers";
const DEFAULT_BLOCKED_NAMES = ["会员推荐", "盐选推荐"];
const BLOCK_AVATAR = "https://picx.zhimg.com/v2-abed1a8c04700ba7d72b45195223e0ff_xll.jpg";
const VIP_ICON_URL = "https://picx.zhimg.com/v2-aa8a1823abfc46f14136f01d55224925.jpg?source=88ceefae";
const AD_TYPE_RE = /(zvideo|Video|BIG_IMAGE|drama|StyleVideo|app_ad|ad_card|FeedVideo)/i;
const PAID_MARKERS = ["paid", "vip", "km_paid_answer"];
const PROMOTION_WORDS = ["浏览", "购买", "咨询", "进店", "感兴趣"];

const arg = (typeof $argument !== "undefined" && $argument && typeof $argument === "object") ? $argument : {};
const LEVELS = { ERROR: 1, WARN: 2, INFO: 4, DEBUG: 5 };
const curLevel = LEVELS[String(arg.LogLevel || readStore("zhihu_settings_loglevel", "INFO")).toUpperCase()] || LEVELS.INFO;

function logAt(lv, msg) {
  if (LEVELS[lv] <= curLevel) console.log(`[${lv}] [${SCRIPT_NAME}] ${msg}`);
}
const logDebug = (m) => logAt("DEBUG", m);
const logWarn = (m) => logAt("WARN", m);
const logErr = (m) => logAt("ERROR", m);

function notifyMsg(msg) {
  try { $notification.post(SCRIPT_NAME, "", msg); } catch (e) {}
}

// ---- $persistentStore 兼容读写（兼容 MagicData 的 magic_session 按用户隔离格式与普通值格式）----
function readStore(key, def) {
  let raw = null;
  try { raw = $persistentStore.read(key); } catch (e) {}
  if (raw === null || raw === undefined || raw === "") return def;
  if (typeof raw !== "string") return raw;
  if (raw === "true") return true;
  if (raw === "false") return false;
  try { return JSON.parse(raw); } catch (e) { return raw; }
}

function writeStore(key, val) {
  try {
    let s = val;
    if (typeof val === "boolean" || typeof val === "number") s = String(val);
    else if (typeof val !== "string") s = JSON.stringify(val);
    $persistentStore.write(s, key);
  } catch (e) { logErr(`写存储失败 ${key}: ${e}`); }
}

function readSession(key, userId, def) {
  const obj = readStore(key, null);
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || obj.magic_session !== true) return def;
  let v = obj[userId];
  if (v === undefined || v === null) return def;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch (e) {}
  }
  return v === undefined ? def : v;
}

function writeSession(key, userId, val) {
  let obj = readStore(key, null);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) obj = {};
  obj.magic_session = true;
  obj[userId] = val;
  writeStore(key, obj);
}

function isPlainObj(o) {
  return !!o && typeof o === "object" && !Array.isArray(o);
}

function cfgSource() {
  return arg.Config === "PersistentStore" ? "PersistentStore" : "Argument";
}

function getUserId() {
  const info = readStore(K_USER_INFO, {});
  return (isPlainObj(info) && info.id) ? String(info.id) : "default";
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch (e) { return String(s || ""); }
}

function parseKeywordArg(raw) {
  const t = typeof raw === "string" ? safeDecode(raw.trim()).trim() : "";
  if (!t) return [];
  if (t.startsWith("[") && t.endsWith("]")) {
    try {
      const arr = JSON.parse(t);
      if (Array.isArray(arr)) return arr.map((x) => typeof x === "string" ? x.trim() : "").filter(Boolean);
    } catch (e) {}
  }
  return t.split(/[;,]/).map((x) => x.trim()).filter(Boolean);
}

function syncKeywordFromArg(list) {
  if (cfgSource() === "PersistentStore") return list;
  const fromArg = parseKeywordArg(arg.KeywordBlock || "");
  return fromArg.length > 0 ? fromArg : list;
}

function parseCustomTags(raw) {
  if (typeof raw !== "string" || !raw) return {};
  const out = {};
  for (const pair of raw.split(";")) {
    if (!pair.trim()) continue;
    const parts = pair.split(":");
    if (parts.length === 2) out[parts[0]] = parts[1];
  }
  return out;
}

function getAllTagConfigs() {
  const custom = cfgSource() === "PersistentStore"
    ? parseCustomTags(String(readStore("zhihu_settings_custom_tags", "") || ""))
    : parseCustomTags(arg.CustomTags || "");
  return {
    "付费内容": "查看完整内容|查看全部章节",
    "营销推广": "ad-link-card|xg.zhihu.com|营销平台",
    "购物推广": "mcn-link-card",
    ...custom,
  };
}

// ---- 广告嗅探与过滤（与上游规则保持一致）----
function sniffAd(e, r) {
  if (!e || typeof e !== "object") return true;
  if (e.ad || e.ad_info || e.adjson || e.common_card?.feed_content?.video?.ad_info) return true;
  if (e.type === "market_card" || e.type === "feed_advert") return true;
  if (e.extra?.type === "SvipActivity") return true;

  const types = [
    e.common_card?.style, e.target?.type, e.target?.content_type,
    e.extra?.type, e.extra?.content_type, e.common_card?.feed_content?.video?.type,
    e.common_card?.feed_content?.content?.type, e.target?.style?.type,
  ];
  if (r.recommend_stream) {
    if (types.some((p) => p && AD_TYPE_RE.test(p))) return true;
    if (e.children?.some((c) => c.type === "Video" || c.video_data)) return true;
  }
  if (e.extra?.business_ext_map?.images?.length > 0) return true;
  if (e.children?.some((c) => (c.type === "Images" || c.id === "Images_pin_id") && !c.id?.includes("Avatar"))) return true;
  if (r.recommend_pin && (e.target?.type === "pin" || e.extra?.content_type === "pin")) return true;
  if (r.remove_article && (e.target?.type === "article" || e.extra?.content_type === "article")) return true;
  if (r.check_paid_content !== false) {
    const paid = [e.target?.answer_type, e.target?.business_type, e.target?.tag_spec];
    if (paid.some((p) => p && PAID_MARKERS.includes(p))) return true;
  }
  return false;
}

function isFiltered(e, r, keywords, blacklist) {
  if (sniffAd(e, r)) return true;
  if (r.remove_advertorial && (e.promotion_extra || e.common_card?.footline?.elements?.[0]?.text?.includes("商品介绍"))) return true;
  if (r.blocked_keywords && keywords.length > 0) {
    const s = JSON.stringify(e);
    if (keywords.some((k) => s.includes(k))) return true;
  }
  if (r.blocked_users && Object.keys(blacklist).length > 0) {
    const author = e.common_card?.feed_content?.author?.name || e.target?.author?.name;
    if (author && blacklist[author]) return true;
  }
  const th = r.thresholds || { Vote: 50, Collect: 0, Comment: 0 };
  if (Array.isArray(e.children)) {
    for (const child of e.children) {
      if (!child.elements) continue;
      for (const el of child.elements) {
        if (el.reaction && el.count !== undefined && el.count < (th[el.reaction] || 0)) return true;
        if (el.text) {
          if (PROMOTION_WORDS.some((w) => el.text.includes(w))) return true;
          if (/^\d+小时前$/.test(el.text)) return true;
          const m = el.text.match(/(\d+)\s*赞同/);
          if (m && parseInt(m[1]) < th.Vote) return true;
        }
      }
    }
  }
  return false;
}

function cloneAsPlaceholder(templateCard) {
  try {
    if (!templateCard || typeof templateCard !== "object") return null;
    const clone = JSON.parse(JSON.stringify(templateCard));
    const pid = "zheye_placeholder_" + Date.now();
    const ptoken = "zheye_token_" + Date.now();
    const promptText = "💡 哲野：当前批次推荐内容均不符合阅读设置，请继续下拉加载";
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { for (const item of node) walk(item); return; }
      if (typeof node.text === "string") node.text = promptText;
      if (node.reaction && typeof node.count === "number") node.count = 0;
      if (node.contentId) node.contentId = ptoken;
      if (node.content_id) node.content_id = ptoken;
      if (node.contentToken) node.contentToken = ptoken;
      if (node.content_token) node.content_token = ptoken;
      for (const k of Object.keys(node)) walk(node[k]);
    };
    walk(clone);
    clone.id = pid;
    return clone;
  } catch (e) {
    return null;
  }
}

// ---- 各接口处理函数 ----
// 用户信息（vip_info 假会员由 [Rewrite] 处理，这里负责记录当前账号 ID 供黑名单/关键词按用户隔离）
function processUserInfo(obj) {
  if (readStore("zhihu_settings_blocked_keywords", null) === null) writeStore("zhihu_settings_blocked_keywords", true);
  writeStore(K_BLACK_ANSWERS, []);
  if (!obj?.id || obj?.vip_info?.is_vip === undefined) {
    logWarn("未获取到完整用户信息");
    return null;
  }
  const fakeVip = arg.FakeVip === undefined || arg.FakeVip === null ? true : (arg.FakeVip === true || arg.FakeVip === "true");
  if (fakeVip && obj.vip_info && obj.vip_info.is_vip === false) {
    obj.vip_info.is_vip = true;
    obj.vip_info.vip_type = 2;
    obj.vip_info.vip_icon = {
      url: "https://picx.zhimg.com/v2-aa8a1823abfc46f14136f01d55224925.jpg?source=88ceefae",
      night_mode_url: "https://picx.zhimg.com/v2-aa8a1823abfc46f14136f01d55224925.jpg?source=88ceefae",
    };
  }
  writeStore(K_USER_INFO, { id: obj.id, is_vip: obj.vip_info.is_vip ?? false });
  const cs = readStore("zhihu_credit_score", "0");
  if (cs && cs !== "0") {
    const score = parseInt(cs);
    if (!isNaN(score)) obj.infinity_data = { ...(obj.infinity_data || {}), infinity_value: score };
  }
  return obj;
}

// 推荐页 Tab 按名称隐藏（上游此功能因正则笔误从未生效；默认留空时原样透传保持界面不变）
function modifyAppTab(obj) {
  const removeRaw = (typeof arg.RemoveFeedTabs === "string" && arg.RemoveFeedTabs.trim())
    ? arg.RemoveFeedTabs
    : String(readStore("zheye_remove_feed_tabs", "") || "");
  if (!removeRaw.trim()) return null;
  const removeTabs = removeRaw.split(/[;；,，]/).map((s) => s.trim()).filter(Boolean);
  if (!removeTabs.length || !Array.isArray(obj.tab_list)) return null;
  obj.tab_list = obj.tab_list.filter((t) => !removeTabs.includes(t.tab_name));
  return obj;
}

// 本地关键词屏蔽接口（模拟 VIP 关键词 CRUD，需读写本地列表，保留 JS）
const KW_HEADERS = {
  "Cache-Control": "no-cache, no-store, must-revalidate, private, max-age=0",
  Connection: "keep-alive",
  "Content-Type": "application/json;charset=utf-8",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer-when-downgrade",
  Server: "CLOUD ELB 1.0.0",
  Vary: "Accept-Encoding",
  "X-Cache-Lookup": "Cache Miss",
  "x-cdn-provider": "tencent",
};

function wrapKwResponse(obj, statusCode) {
  return { response: { body: JSON.stringify(obj), headers: KW_HEADERS, status: statusCode } };
}

function handleKeywordBlock(req) {
  if (readStore("zhihu_settings_blocked_keywords", null) === null) writeStore("zhihu_settings_blocked_keywords", true);
  if (readStore("zhihu_settings_blocked_keywords", true) === false) return null;

  const userId = getUserId();
  let list = readSession(K_KEYWORDS, userId, []);
  if (!Array.isArray(list)) list = [];
  list = syncKeywordFromArg(list);

  const bodyStr = safeDecode(req.body || "");
  const m = bodyStr.match(/keyword=(.*)/);
  const kw = m ? m[1] : "";
  const method = req.method || "GET";

  if (method === "GET") {
    return wrapKwResponse({ success: true, is_vip: true, kw_min_length: 2, kw_max_length: 100, kw_max_count: 1000, data: list }, 200);
  }
  if (method === "POST") {
    if (list.includes(kw)) return wrapKwResponse({ error: { message: "关键词已存在", code: 100002 } }, 400);
    list.push(kw);
    writeSession(K_KEYWORDS, userId, list);
    return wrapKwResponse({ success: true }, 200);
  }
  if (method === "DELETE") {
    const uMatch = safeDecode(req.url || "").match(/keyword=(.*)/);
    const target = uMatch ? uMatch[1] : "";
    writeSession(K_KEYWORDS, userId, list.filter((x) => x !== target));
    return wrapKwResponse({ success: true }, 200);
  }
  return null;
}

// 推荐流过滤（关键词、阈值、黑名单、广告/软文、占位卡片、fresh_text 文案）
function handleRecommend(obj) {
  if (!Array.isArray(obj.data)) return obj;
  const s = {
    recommend_stream: readStore("zhihu_settings_recommend_stream", false),
    remove_article: readStore("zhihu_settings_remove_article", false),
    remove_advertorial: readStore("zhihu_settings_remove_advertorial", false),
    recommend_pin: readStore("zhihu_settings_recommend_pin", true),
    check_paid_content: readStore("zhihu_settings_check_paid_content", false),
    blocked_users: readStore("zhihu_settings_blocked_users", true),
    blocked_keywords: readStore("zhihu_settings_blocked_keywords", true),
  };
  const userId = getUserId();
  let keywords = (s.blocked_keywords && readSession(K_KEYWORDS, userId, [])) || [];
  if (!Array.isArray(keywords)) keywords = [];
  keywords = syncKeywordFromArg(keywords);
  let blacklist = (s.blocked_users && readSession(K_BLOCKED_USERS, userId, {})) || {};
  if (!isPlainObj(blacklist)) blacklist = {};

  const thRaw = cfgSource() === "PersistentStore"
    ? String(readStore("zhihu_settings_threshold", "50,0,0") || "50,0,0")
    : String(arg.Threshold || "50,0,0");
  const parts = thRaw.split(",");
  const th = parts.length === 3
    ? { Vote: parseInt(parts[0]) || 0, Collect: parseInt(parts[1]) || 0, Comment: parseInt(parts[2]) || 0 }
    : { Vote: 50, Collect: 0, Comment: 0 };
  s.thresholds = th;

  const template = obj.data.length > 0 ? obj.data[0] : null;
  obj.data = obj.data.filter((item) => !isFiltered(item, s, keywords, blacklist));
  if (obj.data.length === 0 && template) {
    const ph = cloneAsPlaceholder(template);
    if (ph) obj.data.push(ph);
  }
  if (obj.fresh_text) {
    const n = parseInt((String(obj.fresh_text).match(/\d+/) || ["0"])[0]);
    obj.fresh_text = n > 0 ? `刷新 ${n} 条内容，过滤后剩余 ${obj.data.length} 条` : `过滤后剩余 ${obj.data.length} 条`;
  }
  return obj;
}

// 回答列表黑名单过滤（ad_info 清理与可见性字段修复在 [Rewrite] 处理）
function handleQuestions(obj) {
  delete obj.ad_info;
  if (Array.isArray(obj.data)) {
    for (const it of obj.data) {
      if (it && it.target) {
        it.target.visible_only_to_author = false;
        it.target.is_visible = true;
        it.target.is_copyable = true;
      }
    }
  }
  const userId = getUserId();
  const enabled = !!readStore("zhihu_settings_blocked_users", false);
  let map = readSession(K_BLOCKED_USERS, userId, {});
  if (!isPlainObj(map)) map = {};
  let blackIds = readStore(K_BLACK_ANSWERS, []);
  if (!Array.isArray(blackIds)) blackIds = [];
  if (Array.isArray(obj.data)) {
    obj.data = obj.data.filter((item) => {
      const id = item?.target?.id ?? "";
      const name = item?.target?.author?.name || "";
      const hit = enabled && Object.prototype.hasOwnProperty.call(map, name);
      if (hit && id !== "") {
        const sid = String(id);
        if (!blackIds.includes(sid)) blackIds.push(sid);
      }
      return !hit;
    });
    writeStore(K_BLACK_ANSWERS, blackIds);
  }
  return obj;
}

// 回答信息流 next-render 广告与黑名单过滤
function handleNextRender(obj) {
  if (!Array.isArray(obj.data)) return obj;
  const enabled = !!readStore("zhihu_settings_blocked_users", false);
  const userId = getUserId();
  let map = readSession(K_BLOCKED_USERS, userId, {});
  if (!isPlainObj(map)) map = {};
  obj.data = obj.data.filter((item) => {
    if (!item || typeof item !== "object") return false;
    const adData = item.ad_info?.data;
    const biz = item.biz_type_list || [];
    const badAd = adData || biz.length !== 1 || biz[0] !== "answer" || item.type === "ad" || item.adjson;
    const author = item.author?.fullname || "";
    const hitBlack = enabled && (isPlainObj(map) && Object.prototype.hasOwnProperty.call(map, author));
    return !(badAd || hitBlack);
  });
  return obj;
}

// 内容提示标签（付费/营销/购物推广标签插入；third_business 删除在 [Rewrite] 与这里幂等执行）
function insertContentTip(obj, rawBody) {
  if (readStore("zhihu_settings_answer_tip", true) === false) return obj;
  const tags = getAllTagConfigs();
  const findMatch = () => {
    for (const [label, pattern] of Object.entries(tags)) {
      if (typeof pattern !== "string" || !pattern) continue;
      try {
        if (new RegExp(pattern).test(rawBody)) return label;
      } catch (e) {}
    }
    return null;
  };
  const label = findMatch();
  if (!label) return obj;

  if (obj.endorsement && Array.isArray(obj.endorsement)) {
    obj.endorsement.unshift({
      action_url: "https://github.com/blackmatrix7/ios_rule_script/tree/master/script/zheye",
      background_color: { alpha: 0.1, group: "GBL01A" },
      elements: [{
        content: label, font_color: { alpha: 1, group: "GBL07A" },
        font_size: 13, is_bold: true, max_line: 1, type: "TEXT",
      }],
      sub_elements: [],
      sub_elements_type: "DESCRIPTION",
      za: { block_text: "ThanksForInvitingLabel", text: "", type: "text" },
    });
  } else if (Array.isArray(obj.content_card_list)) {
    obj.content_card_list.unshift({
      card_type: "km-paid-answer-header",
      dynamic_id: ":km-sku-card-head",
      extra_info: `{"title_line":\n                          {"scene":"ANSWER_DETAIL",\n                           "copyright":"${label}",\n                           "style":"v2",\n                           "content_type":"ANSWER"\n                         }`,
    });
  }
  return obj;
}

function handleContentDetail(obj, rawBody) {
  const next = insertContentTip(obj, rawBody);
  delete next.third_business;
  return next;
}

// 评论黑名单标记（上游支持作者与被回复者标记）
function handleComment(obj) {
  obj.ad_info = {};
  if (!readStore("zhihu_settings_blocked_users", false)) return obj;
  const map = readSession(K_BLOCKED_USERS, getUserId(), {});
  if (!isPlainObj(map)) return obj;
  const markAuthor = (a) => {
    if (!a) return;
    a.name = "[黑名单用户]";
    a.avatar_url = BLOCK_AVATAR;
    a.exposed_medal = {};
  };
  const markComment = (c) => {
    if (!c) return;
    c.is_delete = true;
    c.can_reply = false;
    c.can_like = false;
    markAuthor(c.author);
  };
  const walk = (arr) => arr.map((c) => {
    if (!c) return c;
    const selfName = c.author?.name;
    const replyName = c.reply_to_author?.name || "";
    if (selfName && map[selfName]) markComment(c);
    if (replyName && map[replyName]) markAuthor(c.reply_to_author);
    if (Array.isArray(c.child_comments)) c.child_comments = walk(c.child_comments);
    return c;
  });
  if (obj.root?.author?.name && map[obj.root.author.name]) markComment(obj.root);
  if (Array.isArray(obj.data)) obj.data = walk(obj.data);
  return obj;
}

// 关注列表过滤
function handleMoments(obj) {
  if (!Array.isArray(obj.data)) return obj;
  const mStream = readStore("zhihu_settings_moments_stream", true);
  const mRecommend = readStore("zhihu_settings_moments_recommend", true);
  const mActivity = readStore("zhihu_settings_moments_activity", true);
  const blackEnabled = readStore("zhihu_settings_blocked_users", false);
  let map = {};
  if (blackEnabled) {
    map = readSession(K_BLOCKED_USERS, getUserId(), {}) || {};
    if (!isPlainObj(map)) map = {};
  }
  obj.data = obj.data.filter((item) => {
    if (mStream && sniffAd(item, { recommend_stream: true })) return false;
    if (mRecommend && item?.target?.type === "moments_recommend") return false;
    if (mActivity && item?.target?.type === "moments_activity") return false;
    const author = item?.target?.author?.name || item?.target?.author;
    if (blackEnabled && author && map[author]) return false;
    return true;
  });
  return obj;
}

// 黑名单同步/增删（只读写本地存储，响应体原样透传）
function handleBlockedUsers(req, bodyText) {
  try {
    const userId = getUserId();
    let map = readSession(K_BLOCKED_USERS, userId, {});
    if (!isPlainObj(map)) map = {};
    const baseDefaults = {};
    for (const name of DEFAULT_BLOCKED_NAMES) {
      map[name] = "00000000000000000000000000000000";
      baseDefaults[name] = "00000000000000000000000000000000";
    }

    if (req.method === "GET") {
      if (!String(req.url || "").includes("offset")) {
        map = Object.assign({}, baseDefaults);
        notifyMsg("开始同步黑名单数据，请滑动至黑名单末尾，直至弹出“同步成功”的通知。");
      }
      const data = JSON.parse(bodyText || "{}");
      if (Array.isArray(data?.data)) {
        for (const u of data.data) {
          if (u?.name && u?.id && u.name !== "[已重置]") map[u.name] = u.id;
        }
      }
      writeSession(K_BLOCKED_USERS, userId, map);
      if (data?.paging?.is_end) {
        const count = Math.max(0, Object.keys(map).length - DEFAULT_BLOCKED_NAMES.length);
        notifyMsg(`同步黑名单数据成功！当前黑名单共${count}人。\n脚本内置黑名单${DEFAULT_BLOCKED_NAMES.length}人。`);
      }
    } else if (req.method === "POST") {
      const d = JSON.parse(bodyText || "{}");
      if (d?.name && d?.id) {
        map[d.name] = d.id;
        writeSession(K_BLOCKED_USERS, userId, map);
        notifyMsg(`已将用户“${d.name}”写入脚本黑名单。`);
      }
    } else if (req.method === "DELETE") {
      const d = JSON.parse(bodyText || "{}");
      const m = String(req.url || "").match(/^https:\/\/api\.zhihu\.com\/settings\/blocked_users\/([0-9a-zA-Z]*)/);
      const uid = m ? m[1] : "";
      if (d?.success && uid) {
        for (const k of Object.keys(map)) {
          if (map[k] === uid) {
            delete map[k];
            writeSession(K_BLOCKED_USERS, userId, map);
            notifyMsg(`已将用户“${k}”移出脚本黑名单！`);
            break;
          }
        }
      }
    }
  } catch (e) {
    logErr("操作黑名单失败: " + e);
    notifyMsg("操作黑名单失败，执行异常，请查阅日志。");
  }
  return null;
}

function parseBodyOrNull() {
  if (!$response || typeof $response.body !== "string" || !$response.body) return null;
  try { return JSON.parse($response.body); } catch (e) { logErr("响应 JSON 解析失败: " + e); return null; }
}

try {
  const isResp = typeof $response !== "undefined" && $response;
  if (isResp) {
    const url = String($request?.url || "");
    const method = String($request?.method || "GET").toUpperCase();

    if (url.includes("/settings/blocked_users")) {
      handleBlockedUsers({ url, method }, $response.body || "");
      $done({});
    } else {
      const obj = parseBodyOrNull();
      if (obj === null) {
        $done({});
      } else {
        const rawBody = $response.body;
        let res = obj;
        if (/\/people\/self$/.test(url)) res = processUserInfo(obj);
        else if (/\/root\/tab\/v\d+/.test(url)) res = modifyAppTab(obj);
        else if (/\/topstory\/recommend/.test(url)) res = handleRecommend(obj);
        else if (/\/questions\/\d+\/feeds/.test(url)) res = handleQuestions(obj);
        else if (/\/next-render\?/.test(url)) res = handleNextRender(obj);
        else if (/\/comment_v5\/(answers|pins|comments?|articles)\/\d+\/(root|child)_comment/.test(url)) res = handleComment(obj);
        else if (/^https?:\/\/api\.zhihu\.com\/articles\/v\d\/\d+/.test(url)) res = handleContentDetail(obj, rawBody);
        else if (/\/moments_v\d/.test(url)) res = handleMoments(obj);
        $done(res ? { body: JSON.stringify(res) } : {});
      }
    }
  } else if (typeof $request !== "undefined" && $request) {
    const res = handleKeywordBlock($request);
    $done(res || {});
  } else {
    // 手动在脚本页运行时不清空用户黑名单/关键词数据，避免误删
    console.log(`[${SCRIPT_NAME}] 精简 Loon 版运行正常（手动运行不执行清理）`);
    $done({});
  }
} catch (e) {
  logErr("运行异常，透传原内容: " + e);
  try { $done({}); } catch (e2) {}
}
