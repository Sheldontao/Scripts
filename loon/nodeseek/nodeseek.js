// 2026.4.8 (上游 ZenmoFeiShi/Nodeseek_NsCheckin.js 的 Loon 适配版)
/*
 * NS论坛签到 (Loon 版)
 * 1. 打开 NodeSeek 网站，点击个人头像进入个人主页（触发 /api/account/getInfo/<id>?readme=1）自动保存请求头
 * 2. 每天 00:01 自动 POST https://www.nodeseek.com/api/attendance?random=true 签到
 */

const NS_HEADER_KEY = "NS_NodeseekHeaders";
const ICON_URL = "https://raw.githubusercontent.com/fmz200/wool_scripts/main/icons/author/ZenMoFeiShi.png";

const NEED_KEYS = [
  "Connection",
  "Accept-Encoding",
  "Priority",
  "Content-Type",
  "Origin",
  "refract-sign",
  "User-Agent",
  "refract-key",
  "Sec-Fetch-Mode",
  "Cookie",
  "Host",
  "Referer",
  "Accept-Language",
  "Accept",
];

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

  const headers = {
    Connection: savedHeaders["Connection"] || "keep-alive",
    "Accept-Encoding": savedHeaders["Accept-Encoding"] || "gzip, deflate, br",
    Priority: savedHeaders["Priority"] || "u=3, i",
    "Content-Type": savedHeaders["Content-Type"] || "text/plain;charset=UTF-8",
    Origin: savedHeaders["Origin"] || "https://www.nodeseek.com",
    "refract-sign": savedHeaders["refract-sign"] || "",
    "User-Agent": savedHeaders["User-Agent"] || "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7.2 Mobile/15E148 Safari/604.1",
    "refract-key": savedHeaders["refract-key"] || "",
    "Sec-Fetch-Mode": savedHeaders["Sec-Fetch-Mode"] || "cors",
    Cookie: savedHeaders["Cookie"] || "",
    Host: savedHeaders["Host"] || "www.nodeseek.com",
    Referer: savedHeaders["Referer"] || "https://www.nodeseek.com/sw.js?v=0.3.33",
    "Accept-Language": savedHeaders["Accept-Language"] || "zh-CN,zh-Hans;q=0.9",
    Accept: savedHeaders["Accept"] || "*/*",
  };

  const reqOpts = {
    url: "https://www.nodeseek.com/api/attendance?random=true",
    method: "POST",
    headers: headers,
    body: "",
    timeout: 15000,
    "auto-cookie": false,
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
    const body = typeof bodyStr === "string" ? bodyStr : (bodyStr == null ? "" : JSON.stringify(bodyStr));

    let msg = "";
    try {
      const obj = JSON.parse(body);
      msg = obj && obj.message ? String(obj.message) : "";
      console.log(`[NS签到] parsed message: ${msg || "(empty)"}`);
    } catch (e) {
      console.log(`[NS签到] JSON parse failed: ${e}`);
    }

    if (status === 403) {
      const content = `暂时被风控，稍后再试\n${msg ? `内容：${msg}` : `响应体：${body}`}`;
      console.log(`[NS签到] notify(403): ${content}`);
      notifyNS("NS签到结果", "403 风控", content);
    } else if (status === 500) {
      const content = msg || body || "服务器错误(500)，无返回内容";
      console.log(`[NS签到] notify(500): ${content}`);
      notifyNS("NS签到结果", "500 服务器错误", content);
    } else if (status >= 200 && status < 300) {
      const content = msg || "NS签到成功，但未返回 message";
      console.log(`[NS签到] notify(success): ${content}`);
      notifyNS("NS签到结果", "签到成功", content);
    } else {
      const content = msg || body || `请求失败，status=${status}`;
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

  const ok = $persistentStore.write(JSON.stringify(picked), NS_HEADER_KEY);
  console.log(`[NS] saved headers keys: ${Object.keys(picked).length}, hasCookie=${!!picked["Cookie"]}`);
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
