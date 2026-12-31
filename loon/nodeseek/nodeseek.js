// 2026.4.8 (上游 ZenmoFeiShi/Nodeseek_NsCheckin.js 的 Loon 适配增强版)
/*
 * NS论坛签到 (Loon 版)
 * 1. 打开 NodeSeek 网站，点击个人头像进入个人主页（触发 /api/account/getInfo/<id>?readme=1）自动保存请求头
 * 2. 每天 00:01 自动 POST https://www.nodeseek.com/api/attendance?random=true 签到
 *
 * 相比上游的两处必要适配（针对 NodeSeek 当前的 Cloudflare + refract 防护实测得出）：
 * - 使用 alpn: "h2"（HTTP/2）发送请求：cf_clearance 与浏览器 HTTP/2 指纹绑定，默认 h1 会被 Cloudflare 返回 403 挑战页
 * - refract-sign 按请求现算：SHA1(method + "\n\n" + url + "\n\n" + UA + "\n\n" + body + "\n\n" + refractKey)，
 *   上游直接重放 getInfo 的签名会因 method/url 不一致被后端拒绝（403）
 */

const NS_HEADER_KEY = "NS_NodeseekHeaders";
const ICON_URL = "https://raw.githubusercontent.com/fmz200/wool_scripts/main/icons/author/ZenMoFeiShi.png";

const NEED_KEYS = [
  "Accept-Encoding",
  "Priority",
  "Content-Type",
  "Origin",
  "refract-sign",
  "refract-version",
  "User-Agent",
  "refract-key",
  "Sec-Fetch-Mode",
  "Cookie",
  "Referer",
  "Accept-Language",
  "Accept",
];

function sha1Hex(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >>> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(0xf0 | (cp >>> 18), 0x80 | ((cp >>> 12) & 0x3f), 0x80 | ((cp >>> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(0xe0 | (code >>> 12), 0x80 | ((code >>> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  bytes.push(0, 0, 0, 0, (bitLen >>> 24) & 0xff, (bitLen >>> 16) & 0xff, (bitLen >>> 8) & 0xff, bitLen & 0xff);

  const rotl = (x, c) => ((x << c) | (x >>> (32 - c))) >>> 0;
  let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
  const w = new Array(80);

  for (let i = 0; i < bytes.length; i += 64) {
    for (let t = 0; t < 16; t++) {
      const j = i + t * 4;
      w[t] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let t = 16; t < 80; t++) w[t] = rotl(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let t = 0; t < 80; t++) {
      let f, k;
      if (t < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
      else if (t < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
      else if (t < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
      else { f = b ^ c ^ d; k = 0xCA62C1D6; }
      const temp = (rotl(a, 5) + f + e + k + w[t]) >>> 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }

  const hex = [];
  for (const h of [h0, h1, h2, h3, h4]) {
    for (const shift of [24, 16, 8, 0]) hex.push(((h >>> shift) & 0xff).toString(16).padStart(2, "0"));
  }
  return hex.join("");
}

function pickNeedHeaders(src = {}) {
  const lowerMap = {};
  for (const k of Object.keys(src || {})) {
    lowerMap[k.toLowerCase()] = src[k];
  }
  const dst = {};
  for (const k of NEED_KEYS) {
    const v = lowerMap[k.toLowerCase()];
    if (v !== undefined) dst[k] = v;
  }
  return dst;
}

function headerGet(headers, name) {
  if (!headers) return undefined;
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === name.toLowerCase()) return headers[k];
  }
  return undefined;
}

function nsPolicy() {
  const vars = (typeof $argument === "object" && $argument) || (typeof $environment !== "undefined" && $environment && $environment.variables) || {};
  let v = vars.policy;
  if (v === undefined || v === null) return "";
  v = String(v).trim();
  if (!v) return "";
  return /^direct$/i.test(v) ? "DIRECT" : v;
}

function notifyNS(title, sub, content) {
  try {
    $notification.post(title, sub, String(content || ""), { mediaUrl: ICON_URL, openUrl: "https://www.nodeseek.com" });
  } catch (e) {
    $notification.post(title, sub, String(content || ""));
  }
}

function doCheckin() {
  const raw = $persistentStore.read(NS_HEADER_KEY);
  if (!raw) {
    notifyNS("NS签到结果", "无法签到", "本地没有已保存的请求头，请先打开 NodeSeek 点头像进入个人主页一次。");
    return $done();
  }

  let savedHeaders = {};
  try {
    savedHeaders = JSON.parse(raw) || {};
  } catch (e) {
    console.log(`[NS] parse saved headers failed: ${e}`);
    notifyNS("NS签到结果", "无法签到", "本地保存的请求头数据损坏，请重新访问一次个人页面。");
    return $done();
  }

  const url = "https://www.nodeseek.com/api/attendance?random=true";
  const method = "POST";
  const body = "";
  const ua = savedHeaders["User-Agent"] || "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7.2 Mobile/15E148 Safari/604.1";
  const key = savedHeaders["refract-key"] || "";
  let version = savedHeaders["refract-version"] || "";
  if (!version && savedHeaders["Referer"]) {
    const m = String(savedHeaders["Referer"]).match(/[?&]v=([\d.]+)/);
    if (m) version = m[1];
  }
  if (!version) version = "0.3.34";

  const signInput = [method, url, ua, body, key].join("\n\n");
  const sign = sha1Hex(signInput);

  const headers = {
    "Accept-Encoding": savedHeaders["Accept-Encoding"] || "gzip, deflate, br",
    Priority: savedHeaders["Priority"] || "u=3, i",
    "Content-Type": savedHeaders["Content-Type"] || "text/plain;charset=UTF-8",
    Origin: savedHeaders["Origin"] || "https://www.nodeseek.com",
    "refract-sign": sign,
    "refract-version": version,
    "User-Agent": ua,
    "refract-key": key,
    "Sec-Fetch-Mode": savedHeaders["Sec-Fetch-Mode"] || "cors",
    "Sec-Fetch-Site": "same-origin",
    "Sec-Fetch-Dest": "empty",
    Cookie: savedHeaders["Cookie"] || "",
    Referer: "https://www.nodeseek.com/",
    "Accept-Language": savedHeaders["Accept-Language"] || "zh-CN,zh-Hans;q=0.9",
    Accept: savedHeaders["Accept"] || "*/*",
  };

  const reqOpts = {
    url: url,
    method: method,
    headers: headers,
    body: body,
    timeout: 15000,
    "auto-cookie": false,
    alpn: "h2",
  };
  const node = nsPolicy();
  if (node) reqOpts.node = node;

  $httpClient.post(reqOpts, function (err, resp, bodyStr) {
    if (err) {
      const errMsg = err && err.error ? String(err.error) : String(err);
      console.log(`[NS签到] request error: ${errMsg}`);
      notifyNS("NS签到结果", "请求错误", errMsg);
      return $done();
    }

    const status = Number(resp && (resp.status !== undefined ? resp.status : resp.statusCode)) || 0;
    const bodyText = typeof bodyStr === "string" ? bodyStr : (bodyStr == null ? "" : JSON.stringify(bodyStr));

    // NodeSeek 服务端可通过 refract-key-update 轮换签名密钥，检测到则持久化更新
    const newKey = headerGet(resp && resp.headers, "refract-key-update");
    if (newKey) {
      savedHeaders["refract-key"] = String(newKey);
      try { $persistentStore.write(JSON.stringify(savedHeaders), NS_HEADER_KEY); } catch (e) {}
    }

    let msg = "";
    try {
      const obj = JSON.parse(bodyText);
      msg = obj && obj.message ? String(obj.message) : "";
      console.log(`[NS签到] parsed message: ${msg || "(empty)"}`);
    } catch (e) {
      console.log(`[NS签到] response not JSON (status=${status})`);
    }

    if (status === 403) {
      let content;
      if (msg) {
        content = `暂时被风控，稍后再试\n内容：${msg}`;
      } else if (/^\s*</.test(bodyText)) {
        content = "被 Cloudflare 风控拦截（返回验证页），请重新打开 NodeSeek 点头像进入个人主页刷新凭证。";
      } else {
        content = `签名验证未通过（403），请重新打开个人主页刷新 Headers。\n响应体：${bodyText.slice(0, 120)}`;
      }
      console.log(`[NS签到] notify(403): ${content}`);
      notifyNS("NS签到结果", "403 风控", content);
    } else if (status === 500) {
      const content = msg || bodyText || "服务器错误(500)，无返回内容";
      console.log(`[NS签到] notify(500): ${content}`);
      if (/已完成签到|今日已签|重复操作/.test(msg)) {
        notifyNS("NS签到结果", "今日已签到", msg);
      } else {
        notifyNS("NS签到结果", "500 服务器错误", content);
      }
    } else if (status >= 200 && status < 300) {
      const content = msg || "NS签到成功，但未返回 message";
      console.log(`[NS签到] notify(success): ${content}`);
      notifyNS("NS签到结果", "签到成功", content);
    } else {
      const content = msg || (/^\s*</.test(bodyText) ? `请求被重定向/返回网页（status=${status}），登录态可能已失效，请重新打开个人主页刷新 Headers。` : (bodyText || `请求失败，status=${status}`));
      console.log(`[NS签到] notify(other): ${content}`);
      notifyNS("NS签到结果", `请求异常 ${status}`, content);
    }

    $done();
  });
}

function captureHeaders() {
  const allHeaders = $request.headers || {};
  const picked = pickNeedHeaders(allHeaders);
  if (!picked || Object.keys(picked).length === 0) {
    console.log("[NS] picked headers empty:", JSON.stringify(allHeaders));
    notifyNS("NS Headers 获取失败", "", "未获取到指定请求头，请重新再试一次。");
    return $done({});
  }

  // 若本次请求未带 refract-key（如顶部导航），尝试保留已存的 refract-key 与 Cookie，避免覆盖为空
  const prevRaw = $persistentStore.read(NS_HEADER_KEY);
  if (prevRaw) {
    try {
      const prev = JSON.parse(prevRaw) || {};
      for (const k of ["refract-key", "refract-sign", "refract-version"]) {
        if (!picked[k] && prev[k]) picked[k] = prev[k];
      }
      if (picked["Cookie"] && prev["Cookie"]) {
        // 浏览器导航请求常只带 cf_clearance，而 XHR 请求带完整 session/pjwt；合并缺失的 Cookie 键值
        const merged = {};
        for (const src of [prev["Cookie"], picked["Cookie"]]) {
          for (const part of String(src).split(";")) {
            const idx = part.indexOf("=");
            if (idx > 0) merged[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
          }
        }
        const mergedStr = Object.keys(merged).map((k) => `${k}=${merged[k]}`).join("; ");
        if (mergedStr) picked["Cookie"] = mergedStr;
      }
    } catch (e) {}
  }

  const ok = $persistentStore.write(JSON.stringify(picked), NS_HEADER_KEY);
  console.log(`[NS] saved headers keys: ${Object.keys(picked).length}, hasKey=${!!picked["refract-key"]}, hasCookie=${!!picked["Cookie"]}`);
  if (ok) {
    notifyNS("NS Headers 获取成功", "", "指定请求头已持久化保存。");
  } else {
    notifyNS("NS Headers 保存失败", "", "写入持久化存储失败，请检查配置。");
  }
  $done({});
}

if (typeof $request !== "undefined" && $request) {
  try {
    captureHeaders();
  } catch (e) {
    console.log(`[NS] capture error: ${e}`);
    $done({});
  }
} else {
  try {
    doCheckin();
  } catch (e) {
    console.log(`[NS签到] run error: ${e}`);
    notifyNS("NS签到结果", "脚本异常", String(e));
    $done();
  }
}
