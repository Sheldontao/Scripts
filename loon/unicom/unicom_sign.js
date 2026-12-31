/*
 * 中国联通自动签到脚本 (Surge / Loon)
 * Loon 适配：$argument 同时支持插件对象形式；$httpClient timeout 由 Surge 秒改为 Loon 毫秒（20000）
 * 功能：
 *  - 支持多账号自动抓取与去重，通知仅展示「账号 1 / 账号 2」保护隐私
 *  - 支持抓取 loginxx.10010.com/mobileService/onLine.htm 自动续期登录态（长期免重抓）
 *  - 自动执行新版 28 天话费红包每日签到（sixPalaceGridTurntableLottery/signin/daySign）
 *  - 自动检查并领取「月签有礼」（连续 3 个月额外红包奖励）
 *  - 每日任务（官方 SigininApp H5 参数，开关均在 App 内「净化设置」面板）：
 *      浏览类任务（taskType=5、showStyle=0）按官方方式 completeTask（orderId 传空串，不伪造随机 orderId）；
 *      所有已达领奖状态（showStyle=2）的任务自动 getTaskReward 领奖（含在 App 手动做完未领的）；
 *      视频类（taskType 1/9）与跳转/第三方类（3/8 等）不做伪完成；遇风控码 0321/0026/0021 立即停止该账号后续任务。
 *  - 月签抽奖（默认关闭，App 面板开启）：monthSign/getMsInfo → msLottery → msLotteryResult 轮询，不消耗话费红包。
 *  - 签到翻倍：官方需看激励视频广告取得广告 SDK orderId，不做伪提交；签到响应出现 doubleBtn 时提示去 App 手动翻倍。
 *  - 账号级启用/停用（账号对象 enabled 字段，面板可切换）：停用账号跳过签到/任务/抽奖/到期提醒，凭证保留。
 *  - 「EnableSign」只控制「每日签到 + 月签有礼」这一步，不再作为全局门；任务/抽奖由各自开关决定。
 *  - 自动查询最新连签进度、话费红包余额与当前积分
 *  - 到期提醒（Loon「脚本 → 本地脚本」每日 12:00 Cron 任务，参数 RemindOnly=true）：
 *      窗口：到期日前 2 天（x-2）、前 1 天（x-1）、当天（x）中午 12:00 各提醒一次，其余日期静默不推送；
 *      门槛：红包当前余额 ≥ 1 元（兑换起始线）才提醒，积分本月到期 ≥ 100 分才提醒；
 *      去重：同一天同一台设备最多推送一次到期提醒通知；
 *      手动测试（参数加 ForceNotify=true）：忽略窗口与去重，始终推送当前余额/到期明细通知，方便在脚本页点运行验证。
 *  - 支持与「中国联通 · 净化与签到」App 内「净化设置」面板联动开关与清空账号
 */

const ACCOUNTS_KEY = "UNICOM_SIGN_ACCOUNTS_V1";
const PURE_SETTINGS_KEY = "UNICOM_PURE_SETTINGS";
const SIGNIN_REFERER = "https://img.client.10010.com/SigininApp/index.html";
const SIGNIN_ORIGIN = "https://img.client.10010.com";
const DEFAULT_WEB_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 unicom{version:iphone_c@13.0300}";
const DEFAULT_APP_UA =
  "ChinaUnicom4.x/13.3 (com.chinaunicom.mobilebusiness; build:77; iOS 18.7) Alamofire/4.7.3 unicom{version:iphone_c@13.0300}";

const NOTIFY_TITLE = "中国联通签到";

function safeParse(str) {
  try {
    return JSON.parse(str);
  } catch (e) {
    return null;
  }
}

function isPlainObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function toBool(v) {
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes") return true;
  if (s === "false" || s === "0" || s === "no") return false;
  return null;
}

function parseArgs(raw) {
  const opts = {
    enable: true,
    capture: true,
    remind: true,
    remindOnly: false,
    forceNotify: false,
    task: true,
    taskBrowse: true,
    taskClaim: true,
    monthLottery: false,
  };
  if (typeof raw !== "string" || !raw.trim()) return opts;
  raw.split("&").forEach((pair) => {
    const idx = pair.indexOf("=");
    if (idx <= 0) return;
    const k = decodeURIComponent(pair.slice(0, idx).trim()).toLowerCase();
    const v = toBool(decodeURIComponent(pair.slice(idx + 1).trim()));
    if (v === null) return;
    if (k === "enable" || k === "enablesign") opts.enable = v;
    else if (k === "capture" || k === "signcapture") opts.capture = v;
    else if (k === "remindonly") opts.remindOnly = v;
    else if (k === "remind" || k === "enableremind") opts.remind = v;
    else if (k === "forcenotify" || k === "force") opts.forceNotify = v;
    else if (k === "task" || k === "enabletask" || k === "autotask") opts.task = v;
    else if (k === "taskbrowse") opts.taskBrowse = v;
    else if (k === "taskclaim") opts.taskClaim = v;
    else if (k === "monthlottery" || k === "enablemonthlottery") opts.monthLottery = v;
  });
  return opts;
}

// Loon 以插件对象传入 $argument（{EnableSign: true, SignCapture: true}），Surge 以字符串传入；
// 统一归一化为 "Key=value&..." 字符串，parseArgs 逻辑不变。
function normalizeArgString(arg) {
  if (typeof arg === "string") return arg;
  if (isPlainObj(arg)) {
    return Object.keys(arg)
      .map(function (k) {
        const v = arg[k];
        return encodeURIComponent(k) + "=" + encodeURIComponent(v === undefined || v === null ? "" : String(v));
      })
      .join("&");
  }
  return "";
}

function loadConfig() {
  const cfg = parseArgs(normalizeArgString(typeof $argument === "undefined" ? null : $argument));
  try {
    const raw = $persistentStore.read(PURE_SETTINGS_KEY);
    if (raw) {
      const saved = safeParse(raw);
      if (isPlainObj(saved)) {
        const en = toBool(saved.EnableSign);
        const cap = toBool(saved.SignCapture);
        const rem = toBool(saved.EnableRemind);
        const tk = toBool(saved.EnableTask);
        const tb = toBool(saved.TaskBrowse);
        const tc = toBool(saved.TaskClaim);
        const ml = toBool(saved.EnableMonthLottery);
        if (en !== null) cfg.enable = en;
        if (cap !== null) cfg.capture = cap;
        if (rem !== null) cfg.remind = rem;
        if (tk !== null) cfg.task = tk;
        if (tb !== null) cfg.taskBrowse = tb;
        if (tc !== null) cfg.taskClaim = tc;
        if (ml !== null) cfg.monthLottery = ml;
      }
    }
  } catch (e) {}
  return cfg;
}

function getHeaderValuesCI(headers, name) {
  const target = name.toLowerCase();
  const values = [];
  if (Array.isArray(headers)) {
    for (let i = 0; i < headers.length; i++) {
      const item = headers[i];
      if (!isPlainObj(item)) continue;
      const k = item.field !== undefined ? item.field : item.name !== undefined ? item.name : item.key;
      if (k && String(k).toLowerCase() === target && item.value !== undefined && item.value !== null) {
        values.push(String(item.value));
      }
    }
    return values;
  }
  if (isPlainObj(headers)) {
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === target) {
        const val = headers[keys[i]];
        if (Array.isArray(val)) {
          val.forEach((v) => {
            if (v !== undefined && v !== null) values.push(String(v));
          });
        } else if (val !== undefined && val !== null) {
          values.push(String(val));
        }
      }
    }
  }
  return values;
}

function getHeaderCI(headers, name, sep) {
  const vals = getHeaderValuesCI(headers, name);
  if (vals.length === 0) return "";
  return sep !== undefined ? vals.join(sep) : vals[0];
}

function parseCookieToMap(cookieStr) {
  const map = {};
  if (typeof cookieStr !== "string" || !cookieStr.trim()) return map;
  cookieStr.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx <= 0) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = v;
  });
  return map;
}

function mapToCookieString(map) {
  return Object.keys(map)
    .filter((k) => k && map[k] !== undefined && map[k] !== null)
    .map((k) => `${k}=${map[k]}`)
    .join("; ");
}

function parseSetCookieHeader(setCookieVal) {
  const updates = {};
  if (!setCookieVal) return updates;
  const rawList = Array.isArray(setCookieVal) ? setCookieVal : [String(setCookieVal)];
  const list = [];
  rawList.forEach((item) => {
    String(item)
      .split(/,(?=\s*[A-Za-z0-9_.-]+=)/)
      .forEach((seg) => list.push(seg));
  });
  const skipAttrs = {
    path: 1,
    domain: 1,
    expires: 1,
    "max-age": 1,
    samesite: 1,
    httponly: 1,
    secure: 1,
    version: 1,
    comment: 1,
    priority: 1,
  };
  list.forEach((entry) => {
    const firstPart = String(entry).split(";")[0].trim();
    const idx = firstPart.indexOf("=");
    if (idx <= 0) return;
    const k = firstPart.slice(0, idx).trim();
    const v = firstPart.slice(idx + 1).trim();
    if (!k || skipAttrs[k.toLowerCase()]) return;
    updates[k] = v;
  });
  return updates;
}

function mergeCookies(baseStr, patchMapOrStr) {
  const base = parseCookieToMap(baseStr);
  const patch = typeof patchMapOrStr === "string" ? parseCookieToMap(patchMapOrStr) : patchMapOrStr || {};
  Object.keys(patch).forEach((k) => {
    if (patch[k] !== undefined && patch[k] !== null && patch[k] !== "") {
      base[k] = patch[k];
    }
  });
  return mapToCookieString(base);
}

function parseFormBody(bodyStr) {
  const params = {};
  if (typeof bodyStr !== "string" || !bodyStr) return params;
  bodyStr.split("&").forEach((pair) => {
    const idx = pair.indexOf("=");
    if (idx <= 0) return;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1);
    if (k) params[k] = v;
  });
  return params;
}

function cleanId(val) {
  const s = String(val || "").trim();
  return s && s !== "null" && s !== "undefined" ? s : "";
}

function extractIdentity(cookieStr, formParams) {
  const ck = parseCookieToMap(cookieStr);
  const mobile = cleanId(ck.c_mobile) || cleanId(ck.u_account);
  const tokenUid = cleanId(ck.TOKEN_UID);
  const deviceCode =
    cleanId(formParams && formParams.deviceCode ? decodeURIComponent(formParams.deviceCode) : "") ||
    cleanId(ck.d_deviceCode) ||
    cleanId(ck.devicedId);
  return { mobile, tokenUid, deviceCode };
}

function loadAccounts() {
  try {
    const raw = $persistentStore.read(ACCOUNTS_KEY);
    if (!raw) return [];
    const arr = safeParse(raw);
    if (!Array.isArray(arr)) return [];
    // 自动过滤旧版（v < 3）记录，避免冷启动拆分成两个账号的残留
    return arr.filter((x) => isPlainObj(x) && x.v === 3 && (x.cookie || x.onlineBody));
  } catch (e) {
    return [];
  }
}

function saveAccounts(list) {
  try {
    return $persistentStore.write(JSON.stringify(list), ACCOUNTS_KEY);
  } catch (e) {
    return false;
  }
}

function formatBeijingTime() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

function updateFormParam(bodyStr, key, newVal, encode) {
  if (typeof bodyStr !== "string" || !bodyStr || !key) return bodyStr;
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|&)${escapedKey}=[^&]*`);
  if (!re.test(bodyStr)) return bodyStr;
  const val = encode ? encodeURIComponent(String(newVal)) : String(newVal);
  return bodyStr.replace(re, `$1${key}=${val}`);
}

function refreshOnlineBodyReqtime(bodyStr) {
  if (typeof bodyStr !== "string" || !bodyStr) return bodyStr;
  const nowStr = formatBeijingTime();
  const shouldEncode = /reqtime=[^&]*%/.test(bodyStr);
  return updateFormParam(bodyStr, "reqtime", nowStr, shouldEncode);
}

function httpRequest(method, options) {
  return new Promise((resolve) => {
    // Loon 的 $httpClient timeout 单位为毫秒（Surge 为秒）；full-header-mode 为 Surge 专有项，Loon 不需要
    const req = Object.assign({ timeout: 20000, "auto-cookie": false }, options);
    const fn = method.toUpperCase() === "POST" ? $httpClient.post : $httpClient.get;
    fn(req, (err, resp, body) => {
      if (err) return resolve({ err: String(err), status: 0, headers: {}, body: "" });
      resolve({
        err: null,
        status: (resp && resp.status) || 0,
        headers: (resp && resp.headers) || {},
        body: body || "",
      });
    });
  });
}

function findMatchingAccountIndex(accounts, id) {
  // 1. 优先按手机号/登录账号精确匹配
  if (id.mobile) {
    const byMobile = accounts.findIndex((a) => a.mobile && a.mobile === id.mobile);
    if (byMobile !== -1) return byMobile;
  }
  // 2. 按 TOKEN_UID 匹配（若双方都有不同的 mobile，说明同机切换了账号，不合并）
  if (id.tokenUid) {
    const byTokenUid = accounts.findIndex((a) => {
      if (!a.tokenUid || a.tokenUid !== id.tokenUid) return false;
      if (id.mobile && a.mobile && a.mobile !== id.mobile) return false;
      return true;
    });
    if (byTokenUid !== -1) return byTokenUid;
  }
  // 3. 当某一方尚未拿到 mobile（如冷启动 onLine.htm）时，按 deviceCode 合并
  if (id.deviceCode) {
    const byDev = accounts.findIndex((a) => {
      if (!a.deviceCode || a.deviceCode !== id.deviceCode) return false;
      return !id.mobile || !a.mobile;
    });
    if (byDev !== -1) return byDev;
  }
  return -1;
}

function handleCapture(cfg) {
  if (!cfg.capture) return $done({});
  const url = ($request && $request.url) || "";
  const headers = ($request && $request.headers) || {};
  const cookie = getHeaderCI(headers, "Cookie", "; ");
  const ua = getHeaderCI(headers, "User-Agent");
  const body = ($request && $request.body) || "";
  const isOnline = /\/mobileService\/onLine\.htm(\?|$)/.test(url);

  if (isOnline && !/token_online=/.test(body)) {
    return $done({});
  }
  if (!isOnline && !cookie) {
    return $done({});
  }

  const formParams = isOnline ? parseFormBody(body) : {};
  const id = extractIdentity(cookie, formParams);
  if (!id.mobile && !id.tokenUid && !id.deviceCode) return $done({});

  const accounts = loadAccounts();
  let idx = findMatchingAccountIndex(accounts, id);
  let isNew = false;
  let upgradedOnline = false;

  if (idx === -1) {
    isNew = true;
    accounts.push({
      v: 3,
      enabled: true,
      uid: "",
      mobile: "",
      tokenUid: "",
      deviceCode: "",
      cookie: "",
      webUA: DEFAULT_WEB_UA,
      appUA: DEFAULT_APP_UA,
      onlineBody: "",
      updatedAt: Date.now(),
    });
    idx = accounts.length - 1;
  }

  const acc = accounts[idx];
  acc.v = 3;
  const prevHasOnline = Boolean(acc.onlineBody);
  const prevCookie = acc.cookie || "";
  if (id.mobile) acc.mobile = id.mobile;
  if (id.tokenUid) acc.tokenUid = id.tokenUid;
  if (id.deviceCode) acc.deviceCode = id.deviceCode;
  acc.uid = acc.mobile || acc.tokenUid || (acc.deviceCode ? "dev:" + acc.deviceCode : "");
  if (cookie) acc.cookie = mergeCookies(acc.cookie, cookie);
  if (isOnline) {
    acc.onlineBody = body;
    if (ua) acc.appUA = ua;
    if (!prevHasOnline) upgradedOnline = true;
  } else if (ua) {
    acc.webUA = ua;
  }
  acc.updatedAt = Date.now();

  const shouldNotify =
    isNew ||
    upgradedOnline ||
    (!isOnline && !prevCookie && Boolean(acc.cookie));

  saveAccounts(accounts);

  if (shouldNotify) {
    const label = `账号 ${idx + 1}`;
    const modeTip = acc.onlineBody ? "（已获取自动续期凭证）" : "（建议重启一次联通以补充自动续期凭证）";
    $notification.post(
      NOTIFY_TITLE,
      `${label}凭证${isNew ? "已保存" : "已升级"}`,
      `共 ${accounts.length} 个账号${modeTip}`
    );
  }
  return $done({});
}

function buildSignHeaders(acc, isPost) {
  const h = {
    Cookie: acc.cookie || "",
    "User-Agent": acc.webUA || DEFAULT_WEB_UA,
    Origin: SIGNIN_ORIGIN,
    Referer: SIGNIN_REFERER,
    Accept: "application/json, text/plain, */*",
  };
  if (isPost) {
    h["Content-Type"] = "application/x-www-form-urlencoded";
  }
  return h;
}

async function refreshSession(acc) {
  if (!acc.onlineBody) return { ok: false, skipped: true };
  const body = refreshOnlineBodyReqtime(acc.onlineBody);
  const res = await httpRequest("POST", {
    url: "https://loginxx.10010.com/mobileService/onLine.htm",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": acc.appUA || DEFAULT_APP_UA,
      Cookie: acc.cookie || "",
    },
    body,
  });
  if (res.err) return { ok: false, reason: res.err };

  const setCookieHeader = getHeaderValuesCI(res.headers, "Set-Cookie");
  const updates = parseSetCookieHeader(setCookieHeader);
  const json = safeParse(res.body);
  if (isPlainObj(json)) {
    if (json.ecs_token) updates.ecs_token = String(json.ecs_token);
    if (json.t3_token) updates.t3_token = String(json.t3_token);
    if (String(json.code) === "0" && json.token_online) {
      const shouldEncode = /token_online=[^&]*%/.test(acc.onlineBody);
      acc.onlineBody = updateFormParam(acc.onlineBody, "token_online", json.token_online, shouldEncode);
    }
  }
  if (Object.keys(updates).length > 0) {
    acc.cookie = mergeCookies(acc.cookie, updates);
    acc.updatedAt = Date.now();
    return { ok: true, refreshedKeys: Object.keys(updates).length };
  }
  if (isPlainObj(json) && String(json.code) !== "0") {
    return { ok: false, reason: json.dsc || json.msg || `code=${json.code}` };
  }
  return { ok: false, reason: "未返回新 Cookie" };
}

// ---------- 到期提醒（每天 12:00 RemindOnly 模式） ----------
const REMIND_SENT_KEY = "UNICOM_SIGN_REMIND_SENT_V1";
const RED_PACKET_MIN_CENTS = 100; // 话费红包兑换起始线：1.00 元（兑换 1 元话费充值抵扣券）
const INTEGRAL_MIN_SCORE = 100;   // 积分提醒起始线：100 分（约 1 元）
const REMIND_DAYS_BEFORE = [2, 1, 0]; // x-2、x-1、x 当天

function beijingTodayDayStr() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function dayStrToMs(dayStr) {
  const parts = String(dayStr).split("-").map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return NaN;
  return Date.UTC(parts[0], parts[1] - 1, parts[2]);
}

function lastDayOfMonthDayStr(y, m) {
  // m 为 1-12
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

// 计算从今天到到期日的天数差：0 = 今天到期，1 = 明天到期，2 = 后天到期
function daysUntilDay(expDay, todayDay) {
  return (dayStrToMs(expDay) - dayStrToMs(todayDay)) / 86400000;
}

function relativeDayText(diffDays) {
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "明天";
  if (diffDays === 2) return "后天";
  return `${diffDays} 天后`;
}

function formatDayShort(dayStr) {
  const parts = String(dayStr).split("-");
  return `${Number(parts[1])}月${Number(parts[2])}日`;
}

// 话费红包明细（phoneDetails）按 FIFO 计算最早到期批次与当日剩余到期金额（分）
function computeEarliestRedPacketBatch(records, todayStartMs) {
  if (!Array.isArray(records) || !records.length) return null;
  const chrono = records.slice().reverse(); // 接口返回最新在前，翻转为时间正序
  const queue = [];
  for (const r of chrono) {
    if (!isPlainObj(r)) continue;
    const cents = Math.round((parseFloat(r.booksNumber) || 0) * 100);
    if (cents <= 0) continue;
    if (String(r.books_oper_type) === "0") {
      const day = String(r.end_time || "").slice(0, 10);
      const ms = Date.parse(`${day}T23:59:59+08:00`);
      if (!day || isNaN(ms)) continue;
      queue.push({ day, ts: ms, cents });
    } else if (String(r.books_oper_type) === "1") {
      let spend = cents;
      queue.sort((a, b) => a.ts - b.ts); // 先到期先消耗
      for (let i = 0; i < queue.length && spend > 0; i++) {
        if (queue[i].cents <= 0) continue;
        const take = Math.min(queue[i].cents, spend);
        queue[i].cents -= take;
        spend -= take;
      }
    }
  }
  const byDay = {};
  for (const q of queue) {
    if (q.cents <= 0 || q.ts < todayStartMs) continue;
    byDay[q.day] = (byDay[q.day] || 0) + q.cents;
  }
  const days = Object.keys(byDay).sort();
  if (!days.length) return null;
  return { day: days[0], cents: byDay[days[0]] };
}

async function fetchRedPacketExpiry(acc, telData, balCents, todayDay) {
  // 1. 优先明细接口精确失效时间（官方规则：当月红包次月月底 23:59:59 失效）
  try {
    const all = [];
    for (let page = 1; page <= 4; page++) {
      const res = await httpRequest("POST", {
        url: "https://act.10010.com/SigninApp/convert/phoneDetails",
        headers: buildSignHeaders(acc, true),
        body: `log_type=&number=${page}&list_num=50`,
        timeout: 12000,
      });
      const j = safeParse(res.body);
      const list = j && isPlainObj(j.data) && Array.isArray(j.data.detailedBO) ? j.data.detailedBO : [];
      all.push(...list);
      if (list.length < 50) break;
    }
    const batch = computeEarliestRedPacketBatch(all, dayStrToMs(todayDay));
    if (batch) {
      const cents = Math.min(batch.cents, balCents > 0 ? balCents : batch.cents);
      return { day: batch.day, expYuan: (cents / 100).toFixed(2) };
    }
  } catch (e) {
    console.log(`[红包明细] 解析异常: ${e}`);
  }

  // 2. 兜底：getTelephone 的 needexpNumber / month（本月末到期金额）
  if (isPlainObj(telData)) {
    const needNum = parseFloat(telData.needexpNumber);
    const m = parseInt(telData.month, 10);
    if (!isNaN(needNum) && needNum > 0 && m >= 1 && m <= 12) {
      const [ty, tm] = todayDay.split("-").map(Number);
      let year = ty;
      if (m < tm) year += 1;
      let lastDay = lastDayOfMonthDayStr(year, m);
      if (daysUntilDay(lastDay, todayDay) < 0) {
        lastDay = lastDayOfMonthDayStr(year + 1, m);
      }
      return { day: lastDay, expYuan: needNum.toFixed(2) };
    }
  }
  return null;
}

// 积分到期：积分明细官方接口 bj2205/v2/1（type 5 = 本月到期积分，type 10 = 本月到期日，type 1 = 总可用积分）
async function fetchPointsExpiry(acc, todayDay) {
  const h = Object.assign({}, buildSignHeaders(acc, true), {
    Referer: "https://img.client.10010.com/adnew/find/index.html",
  });
  const res = await httpRequest("POST", {
    url: "https://activity.10010.com/welfare-mall-front/mobile/show/bj2205/v2/1",
    headers: h,
    body: "position=123&isTermShow=1",
    timeout: 12000,
  });
  const j = safeParse(res.body);
  const list = j && j.resdata && Array.isArray(j.resdata.data) ? j.resdata.data : null;
  if (!list) return null;
  const byType = {};
  for (const item of list) {
    if (isPlainObj(item) && item.type !== undefined) byType[item.type] = item.number;
  }
  const [y, m] = todayDay.split("-").map(Number);
  const lastDayStr = lastDayOfMonthDayStr(y, m);
  const lastDayNum = Number(lastDayStr.slice(8, 10));
  let dayNum = parseInt(byType[10], 10);
  if (isNaN(dayNum) || dayNum < 1) dayNum = lastDayNum;
  dayNum = Math.min(dayNum, lastDayNum);
  const expDay = new Date(Date.UTC(y, m - 1, dayNum)).toISOString().slice(0, 10);
  return {
    day: expDay,
    expScore: parseInt(byType[5], 10) || 0,
    totalScore: byType[1] !== undefined && byType[1] !== null ? String(byType[1]) : "--",
  };
}

async function runExpiryReminder(forceNotify) {
  forceNotify = forceNotify === true;
  const todayDay = beijingTodayDayStr();
  let lastSent = "";
  try { lastSent = $persistentStore.read(REMIND_SENT_KEY) || ""; } catch (e) {}

  const accounts = loadAccounts();
  if (!accounts.length) {
    const tip = "尚无账号凭证：请先在「抓取签到凭证」开启状态下进入联通 App 签到页一次";
    console.log(`[中国联通签到] 到期提醒：${tip}`);
    if (forceNotify) {
      $notification.post(NOTIFY_TITLE, "手动检查结果", tip);
    }
    return $done();
  }

  const out = [];
  const statusLines = [];
  let ranCount = 0;
  let skippedDisabled = 0;
  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    if (acc.enabled === false) {
      skippedDisabled++;
      console.log(`[到期提醒] 账号 ${i + 1} 已停用，跳过`);
      continue;
    }
    ranCount++;
    const label = accounts.length > 1 ? `账号 ${i + 1}：` : "";
    try {
      const [telRes, pts] = await Promise.all([
        httpRequest("POST", {
          url: "https://act.10010.com/SigninApp/convert/getTelephone",
          headers: buildSignHeaders(acc, true),
          body: "",
          timeout: 12000,
        }),
        fetchPointsExpiry(acc, todayDay),
      ]);
      const telJson = safeParse(telRes.body);
      const telData = isPlainObj(telJson) && telJson.status === "0000" && isPlainObj(telJson.data) ? telJson.data : null;
      const bal = telData ? parseFloat(telData.telephone) : NaN;
      const balCents = isNaN(bal) ? 0 : Math.round(bal * 100);

      // 红包提醒：窗口 x-2/x-1/x 且当前余额 ≥ 1 元（未达起兑线提醒也无法兑换，不打扰）
      const rp = telData ? await fetchRedPacketExpiry(acc, telData, balCents, todayDay) : null;
      const statusText =
        `${label || ""}红包 ${telData ? telData.telephone : "--"} 元（最早到期 ${rp ? `${rp.day} ${rp.expYuan}元` : "无/查询失败"}）` +
        `｜本月到期积分 ${pts ? `${pts.expScore} 分（${pts.day}清零，可用 ${pts.totalScore}）` : "查询失败"}`;
      statusLines.push(statusText);
      console.log(`[到期提醒] ${statusText}`);
      if (rp && balCents >= RED_PACKET_MIN_CENTS) {
        const diff = daysUntilDay(rp.day, todayDay);
        if (REMIND_DAYS_BEFORE.indexOf(diff) !== -1) {
          out.push(
            `${label}红包：${formatDayShort(rp.day)}（${relativeDayText(diff)}）有 ${rp.expYuan} 元到期，当前余额 ${telData.telephone} 元` +
            `｜满1元可兑话费券（10-14点/18-22点限量，兑换后需在“我的礼包”激活）`
          );
        }
      }

      // 积分提醒：窗口 x-2/x-1/x 且本月到期积分 ≥ 100 分
      if (pts && pts.expScore >= INTEGRAL_MIN_SCORE) {
        const diff = daysUntilDay(pts.day, todayDay);
        if (REMIND_DAYS_BEFORE.indexOf(diff) !== -1) {
          out.push(
            `${label}积分：${formatDayShort(pts.day)}（${relativeDayText(diff)}）本月到期自动清零 ${pts.expScore} 分（当前可用 ${pts.totalScore} 分）` +
            `｜积分商城或交话费抵扣（100分≈1元，各省起兑门槛以App为准）`
          );
        }
      }
    } catch (e) {
      const errMsg = `账号查询异常：${e && e.message ? e.message : String(e)}`;
      statusLines.push(`${label}${errMsg}`);
      console.log(`[到期提醒] ${label || ""}${errMsg}`);
    }
  }

  if (ranCount === 0) {
    const tip = skippedDisabled > 0 ? "全部账号已停用，本次未查询" : "无可用账号";
    console.log(`[中国联通签到] 到期提醒：${tip}`);
    if (forceNotify) $notification.post(NOTIFY_TITLE, "手动检查结果", tip);
    return $done();
  }

  if (!out.length) {
    const why = "今日无需提醒（不在到期前2/1/0天窗口内，或余额未达起兑线）";
    console.log(`[中国联通签到] 12点到期提醒：${why}`);
    if (forceNotify) {
      $notification.post(NOTIFY_TITLE, "手动检查结果", statusLines.concat(why).join("\n"));
    }
    return $done();
  }

  // 同一天内已推送过则去重（手动测试 ForceNotify 不受此限制）
  if (lastSent === todayDay && !forceNotify) {
    console.log(`[中国联通签到] 12点到期提醒：今日（${todayDay}）已推送过，去重跳过\n` + out.join("\n"));
    return $done();
  }
  if (!forceNotify) {
    try { $persistentStore.write(todayDay, REMIND_SENT_KEY); } catch (e) {}
  }
  $notification.post(NOTIFY_TITLE, forceNotify ? "余额到期提醒（手动测试）" : "余额到期提醒", out.join("\n"));
  return $done();
}

// ---------- 每日任务与月签抽奖（参数与状态机核对自官方 SigininApp H5 前端，代码为本仓实现） ----------
const GAME_HOST = "https://activity.10010.com/sixPalaceGridTurntableLottery";
const SIGN_LAST_RUN_KEY = "UNICOM_SIGN_LAST_RUN";
const RISK_CODES = { "0321": true, "0026": true, "0021": true };
const TASK_LIST_TYPES = ["0", "1", "2", "3", "4"];
const TASK_TIME_BUDGET_MS = 35000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function queryString(params) {
  return Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null)
    .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(String(params[k])))
    .join("&");
}

function rewardInnerCode(j) {
  if (isPlainObj(j) && isPlainObj(j.data) && j.data.code !== undefined && j.data.code !== null && j.data.code !== "") {
    return String(j.data.code);
  }
  return "";
}

function taskErrorInfo(j, fallback) {
  if (isPlainObj(j)) {
    const d = isPlainObj(j.data) ? j.data : {};
    const outerCode = j.code !== undefined ? String(j.code) : "";
    const innerCode = rewardInnerCode(j);
    const msg = d.desc || j.desc || j.msg || "";
    if (RISK_CODES[outerCode] || RISK_CODES[innerCode]) {
      return { risk: true, msg: msg || outerCode || innerCode };
    }
    if (msg) return { risk: false, msg };
    if (outerCode) return { risk: false, msg: "code=" + outerCode };
    if (innerCode) return { risk: false, msg: "code=" + innerCode };
  }
  return { risk: false, msg: fallback || "请求失败" };
}

// 官方 taskList 来源：type 0 主任务、1 气泡、2 页签（data.tagList[].taskDTOList）、3 弹窗、4 推荐；按 id 合并去重
async function fetchAllTasks(acc) {
  const byId = new Map();
  let okSources = 0;
  for (let i = 0; i < TASK_LIST_TYPES.length; i++) {
    const res = await httpRequest("GET", {
      url: GAME_HOST + "/task/taskList?type=" + encodeURIComponent(TASK_LIST_TYPES[i]),
      headers: buildSignHeaders(acc, false),
      timeout: 10000,
    });
    const j = safeParse(res.body);
    if (!res.err && isPlainObj(j) && String(j.code) === "0000" && isPlainObj(j.data)) {
      okSources++;
      const items = [];
      if (Array.isArray(j.data.taskList)) items.push.apply(items, j.data.taskList);
      if (Array.isArray(j.data.tagList)) {
        j.data.tagList.forEach((g) => {
          if (isPlainObj(g) && Array.isArray(g.taskDTOList)) items.push.apply(items, g.taskDTOList);
        });
      }
      items.forEach((it) => {
        if (!isPlainObj(it) || it.id === undefined || it.id === null || String(it.id) === "") return;
        const key = String(it.id);
        const prev = byId.get(key);
        if (!prev) {
          byId.set(key, it);
        } else if (String(it.showStyle) === "2" || String(prev.showStyle) !== "2") {
          byId.set(key, Object.assign({}, prev, it));
        }
      });
    }
    if (i < TASK_LIST_TYPES.length - 1) await sleep(150);
  }
  if (okSources === 0) return null;
  return Array.from(byId.values());
}

async function runDailyTasks(acc, cfg, notes) {
  const deadline = Date.now() + TASK_TIME_BUDGET_MS;
  let tasks = await fetchAllTasks(acc);
  if (!tasks) {
    notes.push("每日任务：列表获取失败");
    return;
  }

  const summaries = [];
  let doneOk = 0;
  let riskHit = null;

  // 1. 浏览类任务（taskType=5、showStyle=0）：官方客户端直接 completeTask，orderId 传空串
  if (cfg.taskBrowse) {
    const browseTargets = tasks.filter((t) => String(t.showStyle) === "0" && String(t.taskType) === "5" && t.id);
    for (let i = 0; i < browseTargets.length && i < 15; i++) {
      if (Date.now() > deadline) break;
      const t = browseTargets[i];
      const res = await httpRequest("GET", {
        url: GAME_HOST + "/task/completeTask?" + queryString({ taskId: t.id, orderId: "", systemCode: "QDQD" }),
        headers: buildSignHeaders(acc, false),
        timeout: 10000,
      });
      const j = safeParse(res.body);
      if (!res.err && isPlainObj(j) && String(j.code) === "0000") {
        doneOk++;
      } else {
        const info = res.err ? { risk: false, msg: res.err } : taskErrorInfo(j, "HTTP " + res.status);
        if (info.risk) {
          riskHit = info.msg;
          break;
        }
        console.log(`[每日任务] 浏览任务提交未成功：${info.msg}`);
      }
      await sleep(400);
    }
    if (doneOk > 0) summaries.push(`完成浏览 ${doneOk} 项`);
  }

  // 2. 提交后等待后端入账并刷新列表，让新变为可领奖状态的任务进入领取
  if (doneOk > 0 && cfg.taskClaim && !riskHit && Date.now() <= deadline) {
    await sleep(1500);
    const refreshed = await fetchAllTasks(acc);
    if (refreshed) tasks = refreshed;
  }

  // 3. 领取已达领奖状态（showStyle=2）的奖励（官方 getTaskReward 只传 taskId=item.id）
  const claimTargets = tasks.filter((t) => String(t.showStyle) === "2" && t.id);
  const prizes = [];
  let claimFail = "";
  if (cfg.taskClaim) {
    for (let i = 0; i < claimTargets.length && i < 30; i++) {
      if (Date.now() > deadline || riskHit) break;
      const t = claimTargets[i];
      const res = await httpRequest("GET", {
        url: GAME_HOST + "/task/getTaskReward?" + queryString({ taskId: t.id }),
        headers: buildSignHeaders(acc, false),
        timeout: 10000,
      });
      const j = safeParse(res.body);
      const innerCode = rewardInnerCode(j);
      const innerOk = innerCode === "" || innerCode === "0000";
      if (!res.err && isPlainObj(j) && String(j.code) === "0000" && innerOk) {
        const d = isPlainObj(j.data) ? j.data : {};
        const prize = [d.prizeCount, d.prizeName]
          .filter((x) => x !== undefined && x !== null && String(x) !== "")
          .join("");
        prizes.push(prize || t.taskName || "奖励");
      } else {
        const info = res.err ? { risk: false, msg: res.err } : taskErrorInfo(j, "HTTP " + res.status);
        if (info.risk) {
          riskHit = info.msg;
          break;
        }
        if (!claimFail) claimFail = info.msg;
      }
      await sleep(250);
    }
  }

  if (prizes.length) {
    const freq = {};
    const order = [];
    prizes.forEach((p) => {
      const k = String(p);
      if (!(k in freq)) order.push(k);
      freq[k] = (freq[k] || 0) + 1;
    });
    const parts = order.slice(0, 2).map((k) => (freq[k] > 1 ? `${k}×${freq[k]}` : k));
    summaries.push(`领奖 ${prizes.length} 项（${parts.join("、")}${order.length > 2 ? "等" : ""}）`);
  } else if (claimTargets.length && cfg.taskClaim && claimFail) {
    summaries.push(`领奖失败（${claimFail}）`);
  }

  const manualCount = tasks.filter((t) => String(t.showStyle) === "0" && String(t.taskType) !== "5").length;
  if (manualCount) console.log(`[每日任务] ${manualCount} 个视频/跳转/第三方任务需手动完成，已跳过伪提交`);

  if (riskHit) {
    summaries.push(`触发风控提示（${riskHit}），已停止后续任务，建议进 App 手动查看`);
  }
  if (!summaries.length) summaries.push("无待办");
  notes.push("每日任务：" + summaries.join("，"));
}

// 官方月签抽奖：只消耗完成连签周期赠送的抽奖机会，不扣话费红包
async function runMonthLottery(acc) {
  const infoRes = await httpRequest("GET", {
    url: GAME_HOST + "/monthSign/getMsInfo",
    headers: buildSignHeaders(acc, false),
    timeout: 10000,
  });
  const info = safeParse(infoRes.body);
  if (infoRes.err || !isPlainObj(info)) return "月签抽奖：状态查询失败";
  if (String(info.code) === "1005") return "月签抽奖：活动未开始";
  if (String(info.code) !== "0000" || !isPlainObj(info.data)) {
    return `月签抽奖：状态异常（${info.desc || info.code || "未知"}）`;
  }
  if (String(info.data.isLottery) !== "0") return "月签抽奖：无剩余次数";

  const drawRes = await httpRequest("GET", {
    url: GAME_HOST + "/monthSign/msLottery",
    headers: buildSignHeaders(acc, false),
    timeout: 10000,
  });
  const draw = safeParse(drawRes.body);
  if (drawRes.err || !isPlainObj(draw)) return "月签抽奖：提交失败";
  if (String(draw.code) === "1001") return "月签抽奖：次数不足";
  if (String(draw.code) === "1002") return "月签抽奖：活动未开始";
  if (String(draw.code) !== "0000" || !isPlainObj(draw.data) || !draw.data.uuid) {
    return `月签抽奖：未抽成（${draw.desc || draw.code || "未知"}）`;
  }

  const uuid = String(draw.data.uuid);
  await sleep(1000);
  for (let i = 0; i < 5; i++) {
    const rRes = await httpRequest("GET", {
      url: GAME_HOST + "/monthSign/msLotteryResult?uuid=" + encodeURIComponent(uuid),
      headers: buildSignHeaders(acc, false),
      timeout: 10000,
    });
    const r = safeParse(rRes.body);
    if (isPlainObj(r) && String(r.code) === "0000" && isPlainObj(r.data)) {
      if (String(r.data.isWin) === "0") {
        const body = isPlainObj(r.data.body) ? r.data.body : {};
        return `月签抽奖：中奖 ${body.prizeName || "奖品已发放"}`;
      }
      if (String(r.data.isWin) === "1") return "月签抽奖：未中奖";
    }
    if (!isPlainObj(r) || String(r.code) !== "0004") {
      const info2 = isPlainObj(r) ? taskErrorInfo(r, "结果查询失败") : { risk: false, msg: rRes.err || "HTTP " + rRes.status };
      return `月签抽奖：结果异常（${info2.msg}）`;
    }
    if (i < 4) await sleep(1000);
  }
  return "月签抽奖：结果确认超时（请去 App 我的礼包查看）";
}

async function runAccount(acc, index, cfg) {
  cfg = cfg || loadConfig();
  const label = `账号 ${index + 1}`;
  const notes = [];

  // 1. 优先用 onLine.htm 自动续期
  const ref = await refreshSession(acc);
  if (!ref.ok && !ref.skipped) {
    console.log(`[${label}] 续期提示: ${ref.reason}`);
  }

  // 2. 查询连续签到状态（纯任务模式下尽力而为，查询失败不阻断每日任务）
  const imei = encodeURIComponent(acc.deviceCode || "");
  const contUrl = `https://activity.10010.com/sixPalaceGridTurntableLottery/signin/getContinuous?taskId=&channel=shouye&imei=${imei}`;
  let contRes = await httpRequest("GET", { url: contUrl, headers: buildSignHeaders(acc, false) });
  let contJson = safeParse(contRes.body);
  let contData = isPlainObj(contJson) && contJson.code === "0000" && isPlainObj(contJson.data) ? contJson.data : null;
  if (!contData && cfg.enable) {
    if (contRes.err) {
      return `${label}：查询失败（${contRes.err}）`;
    }
    const desc = (contJson && (contJson.desc || contJson.msg || contJson.code)) || `HTTP ${contRes.status}`;
    return `${label}：登录态可能失效（${desc}），请开启抓包并重进一次联通`;
  }

  // 3. 签到与月签有礼（只受「启用自动签到与月签有礼」控制）
  if (cfg.enable) {
    const todaySigned = contData ? String(contData.todayIsSignIn || "").toLowerCase() === "y" : false;

    // 若未签到，执行每日签到（官方前端 channelFlag 为 undefined 会被 qs.stringify 省略，传空值会触发后端正则校验）
    if (!todaySigned && contData) {
      let signRes = await httpRequest("POST", {
        url: "https://activity.10010.com/sixPalaceGridTurntableLottery/signin/daySign",
        headers: buildSignHeaders(acc, true),
        body: "shareCl=&shareCode=",
      });
      let signJson = safeParse(signRes.body);
      if (
        !signRes.err &&
        isPlainObj(signJson) &&
        signJson.code !== "0000" &&
        /必须包含字母/.test(String(signJson.desc || signJson.msg || ""))
      ) {
        signRes = await httpRequest("POST", {
          url: "https://activity.10010.com/sixPalaceGridTurntableLottery/signin/daySign",
          headers: buildSignHeaders(acc, true),
          body: "",
        });
        signJson = safeParse(signRes.body);
      }
      if (!signRes.err && isPlainObj(signJson) && signJson.code === "0000") {
        const sd = signJson.data || {};
        const prizeText = [sd.prizeCount, sd.prizeName].filter(Boolean).join("") || "奖励已到账";
        const doubleTip = isPlainObj(sd.doubleBtn) && sd.doubleBtn.taskId ? "（App内有签到翻倍，需手动看激励视频）" : "";
        notes.push(`签到成功（+${prizeText}）${doubleTip}`);
        // 重新拉取最新连续天数
        const contRes2 = await httpRequest("GET", { url: contUrl, headers: buildSignHeaders(acc, false) });
        const contJson2 = safeParse(contRes2.body);
        if (isPlainObj(contJson2) && contJson2.code === "0000" && isPlainObj(contJson2.data)) {
          contData = contJson2.data;
        }
      } else {
        const msg = (signJson && (signJson.desc || signJson.msg || signJson.code)) || signRes.err || `HTTP ${signRes.status}`;
        notes.push(`签到失败（${msg}）`);
      }
    } else if (contData) {
      notes.push("今日已签");
    }

    // 4. 自动检查并领取「月签有礼」（连续 3 个月额外话费红包）
    const monthRes = await httpRequest("GET", {
      url: "https://activity.10010.com/sixPalaceGridTurntableLottery/floor/getMonthSign",
      headers: buildSignHeaders(acc, false),
    });
    const monthJson = safeParse(monthRes.body);
    if (
      !monthRes.err &&
      isPlainObj(monthJson) &&
      monthJson.code === "0000" &&
      isPlainObj(monthJson.data) &&
      Array.isArray(monthJson.data.taskList)
    ) {
      const pending = monthJson.data.taskList.filter(
        (t) => isPlainObj(t) && String(t.taskStatus) === "1" && t.taskId && t.id
      );
      for (let i = 0; i < pending.length; i++) {
        const item = pending[i];
        const rewardUrl =
          `https://activity.10010.com/sixPalaceGridTurntableLottery/task/getTaskReward` +
          `?taskId=${encodeURIComponent(item.taskId)}&taskType=30&id=${encodeURIComponent(item.id)}`;
        const rwRes = await httpRequest("GET", { url: rewardUrl, headers: buildSignHeaders(acc, false) });
        const rwJson = safeParse(rwRes.body);
        const innerCode = rwJson && rwJson.data && rwJson.data.code;
        if (!rwRes.err && isPlainObj(rwJson) && rwJson.code === "0000" && (!innerCode || innerCode === "0000")) {
          notes.push(`月签${item.taskName || ""}已领`);
        }
      }
    }
  }

  // 5. 每日任务（独立开关，受 EnableTask 总开关控制）
  if (cfg.task) {
    try {
      await runDailyTasks(acc, cfg, notes);
    } catch (e) {
      notes.push(`每日任务异常（${e && e.message ? e.message : String(e)}）`);
    }
  }

  // 6. 月签抽奖（默认关闭）
  if (cfg.monthLottery) {
    try {
      notes.push(await runMonthLottery(acc));
    } catch (e) {
      notes.push(`月签抽奖异常（${e && e.message ? e.message : String(e)}）`);
    }
  }

  // 7. 查询话费红包余额与积分（放在任务/抽奖之后，余额含本次新领）
  const [telRes, intRes] = await Promise.all([
    httpRequest("POST", {
      url: "https://act.10010.com/SigninApp/convert/getTelephone",
      headers: buildSignHeaders(acc, true),
      body: "",
    }),
    httpRequest("GET", {
      url: "https://activity.10010.com/sixPalaceGridTurntableLottery/signin/getIntegral",
      headers: buildSignHeaders(acc, false),
    }),
  ]);

  const telJson = safeParse(telRes.body);
  const intJson = safeParse(intRes.body);
  const days = contData ? contData.continueCountCur || contData.continueCount || "" : "";
  if (days) {
    notes.push(`连签 ${days} 天`);
  }
  if (isPlainObj(telJson) && telJson.status === "0000" && isPlainObj(telJson.data) && telJson.data.telephone !== undefined) {
    notes.push(`红包 ${telJson.data.telephone} 元`);
  }
  if (isPlainObj(intJson) && intJson.code === "0000" && isPlainObj(intJson.data) && intJson.data.integralTotal !== undefined) {
    notes.push(`积分 ${intJson.data.integralTotal}`);
  }

  return `${label}：${notes.join("｜")}`;
}

const CAPTURE_URL_RE =
  /^https:\/\/(loginxx\.10010\.com\/mobileService\/onLine\.htm|act\.10010\.com\/SigninApp\/convert\/getTelephone|activity\.10010\.com\/sixPalaceGridTurntableLottery\/signin\/(getIntegral|getContinuous))(\?|$)/;

(async function main() {
  const cfg = loadConfig();

  // 抓包模式（仅命中联通目标抓包接口时进入，避免 Surge 编辑器模拟 https://example.com 请求误判）
  if (
    typeof $request !== "undefined" &&
    $request &&
    typeof $request.url === "string" &&
    CAPTURE_URL_RE.test($request.url)
  ) {
    return handleCapture(cfg);
  }

  // 到期提醒专用模式（插件每日 12:00 Cron 传入 RemindOnly=true，开关由 App 内净化设置 EnableRemind 控制）
  if (cfg.remindOnly) {
    if (!cfg.remind && !cfg.forceNotify) {
      console.log("[到期提醒] App 净化设置中「中午12点到期提醒」已关闭，跳过");
      return $done();
    }
    return await runExpiryReminder(cfg.forceNotify);
  }

  // 定时/手动模式：EnableSign 只控签到步骤，任务/抽奖各自开关决定；三者全关才跳过
  if (!cfg.enable && !cfg.task && !cfg.monthLottery) {
    console.log("[中国联通签到] 自动签到、每日任务与月签抽奖均已关闭，跳过本次运行");
    return $done();
  }

  const accounts = loadAccounts();
  if (accounts.length === 0) {
    const tip = "尚未获取账号凭证：请确认开启「抓取签到凭证」后，打开中国联通 App 并进入一次「签到」页面";
    console.log(`[中国联通签到] ${tip}`);
    $notification.post(NOTIFY_TITLE, "尚未获取账号凭证", "请确认开启「抓取签到凭证」后，打开中国联通 App 并进入一次「签到」页面");
    return $done();
  }

  const activeCount = accounts.filter((a) => a.enabled !== false).length;
  if (activeCount === 0) {
    const tip = "全部账号已在净化设置中停用";
    console.log(`[中国联通签到] ${tip}`);
    $notification.post(NOTIFY_TITLE, "已跳过运行", `${tip}，开启任意账号后恢复`);
    return $done();
  }

  console.log(`[中国联通签到] 开始执行，启用 ${activeCount} / 共 ${accounts.length} 个账号`);
  const lines = [];
  for (let i = 0; i < accounts.length; i++) {
    if (accounts[i].enabled === false) {
      console.log(`[中国联通签到] 账号 ${i + 1} 已停用，跳过`);
      continue;
    }
    try {
      const line = await runAccount(accounts[i], i, cfg);
      lines.push(line);
      console.log(line);
    } catch (e) {
      const errLine = `账号 ${i + 1}：执行异常（${e && e.message ? e.message : String(e)}）`;
      lines.push(errLine);
      console.log(errLine);
    }
  }
  if (activeCount < accounts.length) {
    lines.push(`（已跳过停用账号 ${accounts.length - activeCount} 个）`);
  }

  // 回写续期后的新 Cookie（保留各账号 enabled 字段）
  saveAccounts(accounts);
  try {
    $persistentStore.write(JSON.stringify({ ts: Date.now(), lines: lines.slice(0, 20) }), SIGN_LAST_RUN_KEY);
  } catch (e) {}

  $notification.post(NOTIFY_TITLE, "", lines.join("\n"));
  return $done();
})();
