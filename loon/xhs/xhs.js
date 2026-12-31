/**
 * 小红书 Plus - Loon 精简版响应脚本
 * 仅保留需要参数正则/阈值、跨请求缓存、画质增强或本地状态联动的逻辑；
 * 固定字段解锁（下载/水印/复制/投票标签）、AI 总结卡删除等已移至插件 [Rewrite]。
 */
const LOG_LEVELS = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40 };
const arg = (typeof $argument !== "undefined" && $argument && typeof $argument === "object") ? $argument : {};
const rawLog = typeof arg.xhs_loglevel === "string" ? arg.xhs_loglevel.trim().toUpperCase() : "WARNING";
const LOG_LEVEL = LOG_LEVELS[rawLog] || LOG_LEVELS.WARNING;

function logAt(level, ...msgs) {
  if (LOG_LEVELS[level] < LOG_LEVEL) return;
  if (level === "ERROR") console.error(...msgs);
  else console.log(...msgs);
}
const logDebug = (...m) => logAt("DEBUG", ...m);
const logInfo = (...m) => logAt("INFO", ...m);
const logError = (...m) => logAt("ERROR", ...m);

function toBool(v, def = false) {
  if (v === undefined || v === null) return def;
  if (typeof v === "boolean") return v;
  return String(v).trim().toLowerCase() === "true";
}

function parseRegexList(raw) {
  if (!raw || typeof raw !== "string") return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const s of arr) {
      if (typeof s !== "string" || !s) continue;
      try { out.push(new RegExp(s)); } catch (e) { logError("无效正则:", s, e); }
    }
    return out;
  } catch (e) {
    logError("正则列表解析失败:", e);
    return [];
  }
}

function parseCommentRegex(raw) {
  const res = { author: [], general: [] };
  if (!raw || typeof raw !== "string") return res;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object") return res;
    for (const [key, dest] of [["author_comment_regex", res.author], ["general_comment_regex", res.general]]) {
      if (!Array.isArray(obj[key])) continue;
      for (const s of obj[key]) {
        if (typeof s !== "string" || !s) continue;
        try { dest.push(new RegExp(s)); } catch (e) { logError("评论正则无效:", s); }
      }
    }
  } catch (e) {
    logError("评论正则解析失败:", e);
  }
  return res;
}

function parseCounts(raw) {
  try {
    const arr = JSON.parse(typeof raw === "string" ? raw : "[]");
    if (Array.isArray(arr) && arr.length === 5 && arr.every((n) => typeof n === "number")) return arr;
  } catch (e) {}
  return [];
}

function parseRatio(raw) {
  const n = parseFloat(typeof raw === "string" || typeof raw === "number" ? String(raw) : "0");
  return isFinite(n) && n >= 0 ? n : 0;
}

function readStoreJson(key, fallback) {
  try {
    const raw = $persistentStore.read(key);
    if (!raw) return fallback;
    const val = JSON.parse(raw);
    return val === null || val === undefined ? fallback : val;
  } catch (e) {
    return fallback;
  }
}

function writeStoreJson(key, val) {
  try { $persistentStore.write(JSON.stringify(val), key); } catch (e) { logError("写缓存失败:", key, e); }
}

function matchAny(regexes, text) {
  if (!regexes.length || !text) return null;
  for (const re of regexes) {
    if (re.test(text)) return re;
  }
  return null;
}

function belowThresholds(n, counts) {
  if (counts.length !== 5) return false;
  const [likes, collected, comments, shared, nice] = counts;
  return (
    (n?.shared_count !== undefined && n.shared_count < shared) ||
    (n?.likes !== undefined && n.likes < likes) ||
    (n?.comments_count !== undefined && n.comments_count < comments) ||
    (n?.collected_count !== undefined && n.collected_count < collected) ||
    (n?.nice_count !== undefined && n.nice_count < nice)
  );
}

function belowRatio(n, ratio) {
  if (!(ratio > 0)) return false;
  const likes = n?.likes;
  if (likes === undefined || likes === null || likes === 0) return true;
  return ((n?.comments_count ?? 0) / likes) <= ratio;
}

// 详情/预加载命中处理（软标记或硬屏蔽骨架，联动评论与未曝光上报缓存）
function processDetailNote(note, descRegexes, fallbackNoteId) {
  if (!note || typeof note !== "object") return;
  const dTitle = note.display_title || note.note?.display_title || "";
  const title = note.title || note.note?.title || "";
  const desc = note.desc || note.note?.desc || "";
  const tagArr = note.hash_tag || note.note?.hash_tag;
  const tags = Array.isArray(tagArr) ? tagArr.map((t) => t?.name).filter(Boolean).join(" ") : "";
  const parts = [dTitle, title, desc, tags].filter(Boolean);
  const text = Array.from(new Set(parts)).join(" ").trim();
  if (!text) return;

  const hit = matchAny(descRegexes, text);
  if (!hit) return;

  if (toBool(arg.xhs_hard_block)) {
    logInfo(`[Detail] 硬屏蔽命中: ${hit.source}`);
    const noteId = note.id || note.note_id || note.note?.id || note.note?.note_id || fallbackNoteId;
    if (noteId) {
      let ids = readStoreJson("xhs.blocked_note_ids", []);
      if (!Array.isArray(ids)) ids = [];
      ids = Array.from(new Set(ids.concat([noteId]))).slice(-100);
      writeStoreJson("xhs.blocked_note_ids", ids);
    }
    for (const n of [note, note.note]) {
      if (!n || typeof n !== "object") continue;
      delete n.images_list;
      delete n.image_list;
      delete n.video;
      delete n.comment_list;
      delete n.hash_tag;
      delete n.tag_list;
      delete n.interact_info;
      delete n.widgets_groups;
      delete n.goods_info;
      if (typeof n.desc === "string" || n.desc === undefined) n.desc = `已硬屏蔽，命中xhs_des_regex:${hit.source}`;
    }
  } else {
    logInfo(`[Detail] 软标记命中: ${hit.source}`);
    if (typeof note.desc === "string") note.desc = `命中xhs_des_regex:${hit.source}`;
    if (note.note && typeof note.note.desc === "string") note.note.desc = `命中xhs_des_regex:${hit.source}`;
  }
}

function runDetailRegex(obj, descRegexes) {
  if (!descRegexes.length || !obj.data) return;
  const noteList = Array.isArray(obj.data) ? obj.data : [obj.data];
  for (const item of noteList) {
    const notes = item?.note_list || [item];
    for (const n of notes) processDetailNote(n, descRegexes);
  }
}

function selectBestStream(h265List, h264List) {
  const sortStream = (a, b) => {
    const resA = (a.width || 0) * (a.height || 0);
    const resB = (b.width || 0) * (b.height || 0);
    return resB !== resA ? resB - resA : (b.avg_bitrate || 0) - (a.avg_bitrate || 0);
  };
  const pick = (list) => {
    if (!Array.isArray(list) || !list.length) return null;
    const sorted = list.filter((v) => !!v && !!v.master_url).sort(sortStream);
    return sorted.length ? sorted[0] : null;
  };
  return pick(h265List) || pick(h264List);
}

function enhanceImages(images) {
  if (!images) return [];
  let s = JSON.stringify(images);
  if (arg.xhs_image_quality === "original") {
    s = s.replace(/\?imageView2\/2[^"&]*(?:&redImage\/frame\/0)/, "?imageView2/0/format/png&redImage/frame/0");
  } else {
    s = s.replace(/imageView2\/2\/w\/\d+\/format/g, "imageView2/2/w/2160/format");
    s = s.replace(/imageView2\/2\/h\/\d+\/format/g, "imageView2/2/h/2160/format");
  }
  try { return JSON.parse(s); } catch (e) { return []; }
}

function handleHomefeed(obj) {
  if (!Array.isArray(obj.data) || !obj.data.length) return;
  const descRegexes = parseRegexList(arg.xhs_des_regex);
  const nickRegexes = parseRegexList(arg.xhs_nickname_regex);
  const counts = parseCounts(arg.xhs_counts_threshold);
  const ratio = parseRatio(arg.xhs_comment_like_ratio_threshold);
  const firstItem = obj.data[0];

  obj.data = obj.data.filter((item) => {
    if (
      (item?.model_type && String(item.model_type).includes("live")) ||
      item?.model_type === "live_v2" ||
      item?.live ||
      item?.ads_info ||
      item?.card_icon ||
      item?.note_attributes?.includes("goods") ||
      item?.type === "live" ||
      item?.card_type === "live"
    ) return false;

    if (
      item?.recommend?.type === "hot_reason" ||
      item?.recommend?.desc === "热点" ||
      (item?.recommend?.track_id && /(^|_)hotspot|hotspoti2i/i.test(item.recommend.track_id)) ||
      (item?.rec_extra_info && item.rec_extra_info.includes('"hotEventId"'))
    ) return false;

    const dTitle = item?.display_title || item?.note?.display_title || "";
    const title = item?.title || item?.note?.title || "";
    const desc = item?.desc || item?.note?.desc || "";
    const tags = Array.isArray(item?.note?.hash_tag) ? item.note.hash_tag.map((t) => t.name).join(" ") : "";
    const text = Array.from(new Set([dTitle, title, desc, tags].filter(Boolean))).join(" ").trim();
    if (matchAny(descRegexes, text)) return false;

    const nick = item?.user?.nickname || item?.note?.user?.nickname;
    if (matchAny(nickRegexes, nick)) return false;
    if (belowThresholds(item, counts)) return false;
    if (belowRatio(item, ratio)) return false;

    if (item?.related_ques) delete item.related_ques;
    return true;
  });

  if (obj.data.length === 0 && firstItem) {
    obj.data = [{ ...firstItem, desc: "所有推荐均不符合筛选条件" }];
  }
}

function handleSearch(obj) {
  // 删除搜索页 AI 总结卡（由本脚本执行，不在 [Rewrite] 中处理，避免覆盖后跳过脚本）
  if (toBool(arg.xhs_search_ai_card, true) && obj.data && obj.data.onebox) {
    delete obj.data.onebox;
  }
  if (!obj.data || !Array.isArray(obj.data.items) || !obj.data.items.length) return;

  obj.data.items = obj.data.items.filter((i) => i.model_type === "note");
  const firstSearchItem = obj.data.items[0];
  const desRegexes = parseRegexList(arg.xhs_search_des_regex);
  const nickRegexes = parseRegexList(arg.xhs_search_nickname_regex);
  const useCounts = toBool(arg.xhs_general_counts_threshold);
  const useRatio = toBool(arg.xhs_general_comment_like_ratio_threshold);
  const counts = useCounts ? parseCounts(arg.xhs_counts_threshold) : [];
  const ratio = useRatio ? parseRatio(arg.xhs_comment_like_ratio_threshold) : 0;

  obj.data.items = obj.data.items.filter((item) => {
    const dTitle = item?.note?.display_title || item?.display_title || "";
    const title = item?.note?.title || item?.title || "";
    const desc = item?.note?.desc || item?.desc || "";
    const tags = Array.isArray(item?.note?.hash_tag) ? item.note.hash_tag.map((t) => t.name).join(" ") : "";
    const text = Array.from(new Set([dTitle, title, desc, tags].filter(Boolean))).join(" ").trim();
    if (matchAny(desRegexes, text)) return false;
    const nick = item?.note?.user?.nickname;
    if (matchAny(nickRegexes, nick)) return false;
    const noteLike = item?.note || item;
    if (belowThresholds(noteLike, counts)) return false;
    if (belowRatio(noteLike, ratio)) return false;
    return true;
  });

  if (obj.data.items.length === 0 && firstSearchItem) {
    obj.data.items = [{ ...firstSearchItem, note: { ...(firstSearchItem.note || {}), desc: "所有推荐均不符合筛选条件" } }];
  }
}

function unlockDetailItem(item) {
  if (!item || typeof item !== "object") return;
  if (item.media_save_config) {
    item.media_save_config.disable_save = false;
    item.media_save_config.disable_watermark = true;
    item.media_save_config.disable_weibo_cover = true;
  }
  if (item?.share_info?.function_entries?.length > 0) {
    if (item.share_info.function_entries[0]?.type !== "video_download") {
      item.share_info.function_entries.unshift({ type: "video_download" });
    }
  }
  if (Array.isArray(item.function_switch) && item.function_switch.length > 0) {
    for (const sw of item.function_switch) {
      if (sw?.type === "image_download" || sw?.type === "video_download") {
        sw.enable = true;
        if (sw.reason) delete sw.reason;
      }
    }
  }
  for (const n of [item, item.note]) {
    if (!n || typeof n !== "object") continue;
    const pressOptions = Array.isArray(n.note_text_press_options) ? n.note_text_press_options : [];
    if (!pressOptions.some((o) => o?.key === "copy")) pressOptions.push({ key: "copy", extra: "" });
    n.note_text_press_options = pressOptions;
  }
  if (Array.isArray(item.hash_tag)) {
    item.hash_tag = item.hash_tag.filter((t) => t?.type !== "interact_vote");
  }
}

function handleDetailExtras(obj, url) {
  const descRegexes = parseRegexList(arg.xhs_des_regex);

  if (url.includes("/note/video/save")) {
    // 解除视频保存限制（由本脚本执行）并替换最佳视频缓存链接
    const feed = readStoreJson("redBookVideoFeed", []);
    if (obj.data && obj.data.note_id !== "" && Array.isArray(feed)) {
      for (const it of feed) {
        if (it && it.id === obj.data.note_id) obj.data.download_url = it.url;
      }
    }
    if (obj.data && obj.data.disable) {
      delete obj.data.disable;
      delete obj.data.msg;
      obj.data.status = 2;
    }
  } else if (Array.isArray(obj.data) && obj.data.length > 0) {
    const noteList = Array.isArray(obj.data[0]?.note_list) ? obj.data[0].note_list : obj.data;
    if (Array.isArray(noteList)) {
      for (const item of noteList) unlockDetailItem(item);
    }
    if (noteList.length && noteList[0]?.images_list) {
      const rawImages = noteList[0].images_list;
      noteList[0].images_list = enhanceImages(rawImages);
      writeStoreJson("xhs.feed.rsp", rawImages);
    }
    if (url.includes("/v4/note/videofeed")) {
      const videoData = [];
      for (const item of obj.data) {
        if (!item || typeof item !== "object") continue;
        const st = item?.video_info_v2?.media?.stream || {};
        const best = selectBestStream(st.h265, st.h264);
        if (item.id && best?.master_url) videoData.push({ id: item.id, url: best.master_url });
      }
      writeStoreJson("redBookVideoFeed", videoData);
    }
  }

  runDetailRegex(obj, descRegexes);
}

function handlePreload(obj) {
  const descRegexes = parseRegexList(arg.xhs_des_regex);
  if (!descRegexes.length || !obj.data?.preload_map) return;
  for (const key of Object.keys(obj.data.preload_map)) {
    processDetailNote(obj.data.preload_map[key], descRegexes, key);
  }
}

function handleLivePhotoSave(obj) {
  const cached = readStoreJson("xhs.feed.rsp", null);
  if (!Array.isArray(cached) || !cached.length) return;
  const newData = [];
  for (const images of cached) {
    if (images?.live_photo_file_id && images?.live_photo?.media) {
      const h265 = images.live_photo.media.stream?.h265;
      if (h265 && h265[0]?.master_url) {
        newData.push({
          file_id: images.live_photo_file_id,
          video_id: images.live_photo.media.video_id,
          url: h265[0].master_url,
        });
      }
    }
  }
  if (!newData.length) return;
  const videoBaseRe = /(.*\.(mp4|mov|webm|m3u8|ts|avi|mkv|flv))/i;
  if (obj.data && Array.isArray(obj.data.datas)) {
    for (const a of obj.data.datas) {
      const b = newData.find((x) => x.file_id === a.file_id);
      if (b) {
        if (a.url !== "") {
          const m = String(b.url || "").match(videoBaseRe);
          a.url = m ? m[1] : b.url;
        } else {
          a.url = b.url;
        }
      }
    }
  } else {
    obj.data = { datas: newData };
  }
}

function fixCommentType(c) {
  if (c.comment_type === 3) c.comment_type = 2;
  if (c.media_source_type === 1) c.media_source_type = 0;
}

function extractLivePhotos(pictures, out) {
  if (!Array.isArray(pictures) || !pictures.length) return;
  for (const pic of pictures) {
    if (!pic?.video_id || !pic.video_info) continue;
    try {
      const info = typeof pic.video_info === "string" ? JSON.parse(pic.video_info) : pic.video_info;
      const best = selectBestStream(info?.stream?.h265, info?.stream?.h264);
      if (best?.master_url) out.push({ videId: pic.video_id, videoUrl: best.master_url });
    } catch (e) {}
  }
}

function handleComments(obj, url) {
  const ids = readStoreJson("xhs.blocked_note_ids", []);
  const noteIdFromUrl = (url.match(/note_id=([0-9a-f]+)/i) || [])[1];
  if (Array.isArray(ids) && noteIdFromUrl && ids.includes(noteIdFromUrl)) {
    if (!obj.data) obj.data = {};
    if (url.includes("sub_comments")) {
      obj.data = { comments: [] };
    } else {
      obj.data.comments = [];
      if ("cursor" in obj.data) obj.data.cursor = "";
      if ("has_more" in obj.data) obj.data.has_more = false;
    }
    return;
  }

  const regexes = parseCommentRegex(arg.xhs_comment_regex);
  const hasAuthor = regexes.author.length > 0;
  const hasGeneral = regexes.general.length > 0;
  const matchComment = (c) => {
    if (!c || typeof c.content !== "string") return null;
    const isAuthor = Array.isArray(c.show_tags_v2) && c.show_tags_v2.some((t) => t?.type === "is_author");
    if (hasAuthor && isAuthor) {
      const m = matchAny(regexes.author, c.content);
      if (m) return m;
    }
    return hasGeneral ? matchAny(regexes.general, c.content) : null;
  };

  const livePhotos = [];
  let noteId = "";
  if (Array.isArray(obj.data?.comments) && obj.data.comments.length) {
    noteId = obj.data.comments[0].note_id;
    for (const c of obj.data.comments) {
      const mTop = (hasAuthor || hasGeneral) ? matchComment(c) : null;
      if (mTop) {
        c.content = `命中xhs_comment_regex:${mTop.source}`;
        if (c.sub_comments) delete c.sub_comments;
      } else if (Array.isArray(c.sub_comments) && (hasAuthor || hasGeneral)) {
        for (const sub of c.sub_comments) {
          const mSub = matchComment(sub);
          if (mSub) sub.content = `命中xhs_comment_regex:${mSub.source}`;
        }
      }

      fixCommentType(c);
      extractLivePhotos(c.pictures, livePhotos);
      if (Array.isArray(c.sub_comments)) {
        for (const sub of c.sub_comments) {
          fixCommentType(sub);
          extractLivePhotos(sub.pictures, livePhotos);
        }
      }
    }
  }

  if (livePhotos.length) {
    const prev = readStoreJson("xhs.comments.rsp", null);
    let merged;
    if (!prev || prev.noteId !== noteId) {
      merged = { noteId, livePhotos };
    } else {
      const seen = new Set();
      const list = (Array.isArray(prev.livePhotos) ? prev.livePhotos : []).concat(livePhotos).filter((x) => {
        if (!x || seen.has(x.videId)) return false;
        seen.add(x.videId);
        return true;
      });
      merged = { noteId, livePhotos: list };
    }
    writeStoreJson("xhs.comments.rsp", merged);
  }
}

function handleCommentVideoDownload(obj) {
  const cached = readStoreJson("xhs.comments.rsp", null);
  if (!cached || !Array.isArray(cached.livePhotos) || !obj.data?.video) return;
  const vid = obj.data.video.video_id;
  const hit = cached.livePhotos.find((x) => x && x.videId === vid);
  if (hit) obj.data.video.video_url = hit.videoUrl;
}

function main() {
  if (typeof $response === "undefined" || !$response || !$response.body) {
    return $done({});
  }
  const url = String($request?.url || "");
  let obj;
  try { obj = JSON.parse($response.body); } catch (e) { return $done({}); }

  if (url.includes("/note/detailfeed/preload")) {
    handlePreload(obj);
  } else if (url.includes("/search/notes")) {
    handleSearch(obj);
  } else if (url.includes("/homefeed")) {
    handleHomefeed(obj);
  } else if (url.includes("/note/live_photo/save")) {
    handleLivePhotoSave(obj);
  } else if (url.includes("/interaction/comment/video/download")) {
    handleCommentVideoDownload(obj);
  } else if (url.includes("/note/comment/list") || url.includes("/note/comment/sub_comments")) {
    handleComments(obj, url);
  } else if (
    url.includes("/note/imagefeed") ||
    url.includes("/note/feed") ||
    url.includes("/note/videofeed") ||
    url.includes("/note/video/save")
  ) {
    handleDetailExtras(obj, url);
  } else {
    return $done({});
  }

  return $done({ body: JSON.stringify(obj) });
}

try {
  main();
} catch (e) {
  logError("脚本异常，透传原响应:", e);
  try { $done({}); } catch (e2) {}
}
