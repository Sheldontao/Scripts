/**
 * @author Baby, leo
 * @function 小红书去广告、净化、解除下载限制、画质增强、正则去除主页流，搜索流等
 * @date 2025-12-10 22:10:00
 * @quote @RuCu6
 */

const $ = new Env("小红书");
const url = $request.url;
const isRequestPhase = typeof $response === "undefined";
const LOG_LEVELS = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
};
const DEFAULT_LOG_LEVEL = "WARNING";
const runtimeArgument =
  typeof $argument === "object" && $argument !== null ? $argument : {};

function normalizeLogLevel(rawLevel) {
  if (typeof rawLevel !== "string") {
    return DEFAULT_LOG_LEVEL;
  }

  const normalizedLevel = rawLevel.trim().toUpperCase();
  if (Object.prototype.hasOwnProperty.call(LOG_LEVELS, normalizedLevel)) {
    return normalizedLevel;
  }

  return DEFAULT_LOG_LEVEL;
}

const effectiveLogLevel = normalizeLogLevel(runtimeArgument.xhs_loglevel);

function shouldLog(level) {
  return LOG_LEVELS[level] >= LOG_LEVELS[effectiveLogLevel];
}

function emitLog(level, ...messages) {
  if (!shouldLog(level)) {
    return;
  }

  if (level === "ERROR") {
    console.error(...messages);
    return;
  }

  console.log(...messages);
}

function logDebug(...messages) {
  emitLog("DEBUG", ...messages);
}

function logInfo(...messages) {
  emitLog("INFO", ...messages);
}

function logWarning(...messages) {
  emitLog("WARNING", ...messages);
}

function logError(...messages) {
  emitLog("ERROR", ...messages);
}

if (isRequestPhase) {
  if (url.includes("/api/sns/v1/note/videofeed/exit")) {
    const reqBody = $request.body;
    // 缓存为空或解析失败时保持请求原样；命中时在 try 外 $.done 返回上报体，
    // 避免终止信号被自身 catch 捕获后落到底部 $.done({}) 覆盖为空。
    let patchedBody = "";
    try {
      const reqObj = JSON.parse(reqBody || "{}");
      const blockedIds = JSON.parse(
        $.getdata("xhs.blocked_note_ids") || "[]",
      );
      if (Array.isArray(blockedIds) && blockedIds.length > 0) {
        const idSet = new Set(blockedIds.filter(Boolean));

        const originalUnexposed = Array.isArray(reqObj.unexposed_note_ids)
          ? reqObj.unexposed_note_ids
          : [];
        reqObj.unexposed_note_ids = Array.from(
          new Set(originalUnexposed.concat(Array.from(idSet))),
        );

        if (!Array.isArray(reqObj.video_play_progress)) {
          reqObj.video_play_progress = [];
        }

        for (const progressItem of reqObj.video_play_progress) {
          if (idSet.has(progressItem?.note_id)) {
            progressItem.duration = 0;
            progressItem.replay_times = 0;
            progressItem.max_play_time = 0;
            progressItem.current_play_time = 0;
          }
        }

        if (reqObj.note_id && idSet.has(reqObj.note_id)) {
          const hasCurrent = reqObj.video_play_progress.some(
            (item) => item?.note_id === reqObj.note_id,
          );
          if (!hasCurrent) {
            reqObj.video_play_progress.push({
              duration: 0,
              replay_times: 0,
              max_play_time: 0,
              note_id: reqObj.note_id,
              current_play_time: 0,
            });
          }
        }

        logInfo(
          `[Exit] merged blocked note ids: ${Array.from(idSet).length}`,
        );
        patchedBody = JSON.stringify(reqObj);
      }
    } catch (e) {
      logError(`[Exit] request body parse/patch failed: ${e}`);
    }
    if (patchedBody) {
      $.done({ body: patchedBody });
    }
  }
  $.done({});
}

let rsp_body = $response.body;
if (!rsp_body) {
  $.done({});
}
let obj = JSON.parse(rsp_body);

const getCachedRegexes = (key, argValue) => {
  let cachedRegexStrs = $.getdata(key);
  let sourceRegexStrs = "[]";
  let logSource = "empty";

  if (argValue) {
    // Argument is present
    if (argValue !== cachedRegexStrs) {
      logInfo(`Argument for ${key} differs from cache. Updating cache.`);
      try {
        $.setdata(argValue, key);
        logSource = "argument (updated cache)";
      } catch (e) {
        logError(`Error caching regexes for ${key}: ${e}`);
        logSource = "argument (cache update failed)";
      }
    } else {
      logSource = "argument (same as cache)";
    }
    sourceRegexStrs = argValue;
  } else if (cachedRegexStrs) {
    // Argument is not present, use cache
    logSource = "cache";
    sourceRegexStrs = cachedRegexStrs;
  } else {
    // Neither argument nor cache has value
    logSource = "empty";
  }

  logDebug(`Using regexes for ${key} from: ${logSource}`);

  const regexes = [];
  try {
    const parsedRegexStrs = JSON.parse(sourceRegexStrs);
    if (Array.isArray(parsedRegexStrs)) {
      for (const str of parsedRegexStrs) {
        try {
          regexes.push(new RegExp(str));
          // Removed the "Added regex filter" log here to reduce verbosity
        } catch (e) {
          logWarning(`Invalid regex provided: ${str}, Error: ${e}`);
        }
      }
    }
  } catch (e) {
    logWarning(`Error parsing regex strings for ${key}: ${e}`);
  }
  return regexes;
};

const getCachedCommentRegex = (key, argValue) => {
  let cachedRegexStrs = $.getdata(key);
  let sourceRegexStrs = '{"author_comment_regex":[],"general_comment_regex":[]}';
  let logSource = "empty";

  if (argValue) {
    if (argValue !== cachedRegexStrs) {
      logInfo(`Argument for ${key} differs from cache. Updating cache.`);
      try {
        $.setdata(argValue, key);
        logSource = "argument (updated cache)";
      } catch (e) {
        logError(`Error caching comment regexes for ${key}: ${e}`);
        logSource = "argument (cache update failed)";
      }
    } else {
      logSource = "argument (same as cache)";
    }
    sourceRegexStrs = argValue;
  } else if (cachedRegexStrs) {
    logSource = "cache";
    sourceRegexStrs = cachedRegexStrs;
  } else {
    logSource = "empty";
  }

  logDebug(`Using comment regexes for ${key} from: ${logSource}`);

  const result = { general: [], author: [] };
  try {
    const parsed = JSON.parse(sourceRegexStrs);
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.general_comment_regex)) {
        for (const str of parsed.general_comment_regex) {
          if (str === "") continue;
          try {
            result.general.push(new RegExp(str));
          } catch (e) {
            logWarning(`Invalid general_comment_regex: "${str}", Error: ${e}`);
          }
        }
      }
      if (Array.isArray(parsed.author_comment_regex)) {
        for (const str of parsed.author_comment_regex) {
          if (str === "") continue;
          try {
            result.author.push(new RegExp(str));
          } catch (e) {
            logWarning(`Invalid author_comment_regex: "${str}", Error: ${e}`);
          }
        }
      }
    }
  } catch (e) {
    logWarning(`Error parsing comment regex object for ${key}: ${e}`);
  }
  return result;
};

const getCachedCountsThreshold = (key, argValue) => {
  let cachedCountsStr = $.getdata(key);
  let sourceCounts = "[]";
  let logSource = "empty";

  if (argValue) {
    if (argValue !== cachedCountsStr) {
      logInfo(`Argument for ${key} differs from cache. Updating cache.`);
      try {
        $.setdata(argValue, key);
        logSource = "argument (updated cache)";
      } catch (e) {
        logError(`Error caching counts threshold for ${key}: ${e}`);
        logSource = "argument (cache update failed)";
      }
    } else {
      logSource = "argument (same as cache)";
    }
    sourceCounts = argValue;
  } else if (cachedCountsStr) {
    logSource = "cache";
    sourceCounts = cachedCountsStr;
  } else {
    logSource = "empty";
  }

  logDebug(`Using counts threshold for ${key} from: ${logSource}`);

  const counts = [];
  try {
    const parsedCounts = JSON.parse(sourceCounts);
    if (
      Array.isArray(parsedCounts) &&
      parsedCounts.every((num) => typeof num === "number")
    ) {
      counts.push(...parsedCounts);
    } else {
      logWarning(
        `Invalid counts threshold format: ${sourceCounts}. Expected an array of numbers.`,
      );
    }
  } catch (e) {
    logWarning(`Error parsing counts threshold string for ${key}: ${e}`);
  }
  return counts;
};

const getCachedCommentLikeRatioThreshold = (key, argValue) => {
  let cachedRatioStr = $.getdata(key);
  let sourceRatio = "0";
  let logSource = "empty";

  if (argValue) {
    if (argValue !== cachedRatioStr) {
      logInfo(`Argument for ${key} differs from cache. Updating cache.`);
      try {
        $.setdata(argValue, key);
        logSource = "argument (updated cache)";
      } catch (e) {
        logError(`Error caching ratio threshold for ${key}: ${e}`);
        logSource = "argument (cache update failed)";
      }
    } else {
      logSource = "argument (same as cache)";
    }
    sourceRatio = argValue;
  } else if (cachedRatioStr) {
    logSource = "cache";
    sourceRatio = cachedRatioStr;
  } else {
    logSource = "empty";
  }

  logDebug(`Using ratio threshold for ${key} from: ${logSource}`);

  let ratio = 0;
  try {
    const parsedRatio = parseFloat(sourceRatio);
    if (!isNaN(parsedRatio) && parsedRatio >= 0) {
      ratio = parsedRatio;
    } else {
      logWarning(`Invalid ratio threshold format: "${sourceRatio}". Expected a non-negative number.`);
    }
  } catch (e) {
    logWarning(`Error parsing ratio threshold string for ${key}: ${e}`);
  }
  return ratio;
};

const parseBoolean = (val) => {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") return val.trim().toLowerCase() === "true";
  return false;
};

if (
  url.includes("/system_service/splash_config") ||
  url.includes("/httpdns") ||
  url.includes("/o_live_p2p_mobilesdk")
) {
  logInfo("拦截到直连/配置请求: " + url);
  $.done({
    body: JSON.stringify({ code: 0, success: true, msg: "Blocked", data: {} }),
  });
}

if (url.includes("/search/notes")) {
  // 移除搜索结果顶部 AI 总结 / 点点问答卡片（9.61 实测位于 data.onebox，model_type="search_agent"）
  const removeSearchAiCard =
    runtimeArgument.xhs_search_ai_card === undefined
      ? true
      : parseBoolean(runtimeArgument.xhs_search_ai_card);
  if (removeSearchAiCard && obj.data && obj.data.onebox) {
    delete obj.data.onebox;
    logInfo("[Search] Removed data.onebox (AI summary card)");
  }
  // 搜索结果
  if (obj.data.items?.length > 0) {
    obj.data.items = obj.data.items.filter((i) => i.model_type === "note");
    const firstSearchItem = obj.data.items[0];

    const searchDesRegexes = getCachedRegexes(
      "xhs.search_des_regex_cache",
      runtimeArgument.xhs_search_des_regex,
    );
    const searchUserRegexes = getCachedRegexes(
      "xhs.search_nickname_regex_cache",
      runtimeArgument.xhs_search_nickname_regex,
    );

    obj.data.items = obj.data.items.filter((item) => {
      // 1. 正则过滤内容 (显示标题 + 标题 + 描述 + 标签)
      const displayTitle = item?.note?.display_title || item?.display_title || "";
      const title = item?.note?.title || item?.title || "";
      const desc = item?.note?.desc || item?.desc || "";
      const tags = item?.note?.hash_tag
        ? item.note.hash_tag.map((t) => t.name).join(" ")
        : "";
      const contentParts = [displayTitle, title, desc, tags].filter(Boolean);
      const contentToMatch = Array.from(new Set(contentParts)).join(" ").trim();

      if (searchDesRegexes.length > 0 && contentToMatch) {
        for (const regex of searchDesRegexes) {
          if (regex.test(contentToMatch)) {
            logDebug(
              `[Search] Filtered (Match: ${regex.source}): ${contentToMatch.substring(0, 50)}...`,
            );
            return false;
          }
        }
      }

      // 2. 正则过滤昵称
      const currentNickname = item?.note?.user?.nickname;
      if (searchUserRegexes.length > 0 && currentNickname) {
        for (const regex of searchUserRegexes) {
          if (regex.test(currentNickname)) {
            logDebug(
              `[Search] Filtered Nickname (Match: ${regex.source}): ${currentNickname}`,
            );
            return false;
          }
        }
      }
      // 3. 全局数值阈值过滤
      if (parseBoolean(runtimeArgument.xhs_general_counts_threshold)) {
        const searchCounts = getCachedCountsThreshold(
          "xhs.counts_threshold_cache",
          runtimeArgument.xhs_counts_threshold,
        );
        if (searchCounts.length === 5) {
          const [minLikes, minCollected, minComments, minShared, minNice] = searchCounts;
          const itemNote = item?.note || item;
          if (
            (itemNote?.shared_count !== undefined && itemNote.shared_count < minShared) ||
            (itemNote?.likes !== undefined && itemNote.likes < minLikes) ||
            (itemNote?.comments_count !== undefined && itemNote.comments_count < minComments) ||
            (itemNote?.collected_count !== undefined && itemNote.collected_count < minCollected) ||
            (itemNote?.nice_count !== undefined && itemNote.nice_count < minNice)
          ) {
            return false;
          }
        }
      }
      // 4. 全局评论/点赞比阈值过滤
      if (parseBoolean(runtimeArgument.xhs_general_comment_like_ratio_threshold)) {
        const searchRatio = getCachedCommentLikeRatioThreshold(
          "xhs.comment_like_ratio_cache",
          runtimeArgument.xhs_comment_like_ratio_threshold,
        );
        if (searchRatio > 0) {
          const itemNote = item?.note || item;
          const likes = itemNote?.likes;
          const commentsCount = itemNote?.comments_count;
          if (likes === undefined || likes === null || likes === 0) {
            return false;
          }
          const ratio = (commentsCount ?? 0) / likes;
          if (ratio <= searchRatio) {
            return false;
          }
        }
      }
      return true;
    });
    if (obj.data.items.length === 0 && firstSearchItem) {
      obj.data.items = [{
        ...firstSearchItem,
        note: {
          ...(firstSearchItem.note || {}),
          desc: "所有推荐均不符合筛选条件",
        },
      }];
    }
  }
}

if (
  url.includes("/note/imagefeed") ||
  url.includes("/note/feed") ||
  url.includes("/note/videofeed")
) {
  // 信息流/详情页 通用处理 (非拦截逻辑，先处理画质和保存)
  if (obj?.data?.length > 0) {
    const note_list = obj.data[0]?.note_list || obj.data;
    if (Array.isArray(note_list) && note_list.length > 0) {
      for (let item of note_list) {
        if (item?.media_save_config) {
          item.media_save_config.disable_save = false;
          item.media_save_config.disable_watermark = true;
          item.media_save_config.disable_weibo_cover = true;
        }
        if (item?.share_info?.function_entries?.length > 0) {
          const addItem = { type: "video_download" };
          let func = item.share_info.function_entries[0];
          if (func?.type !== "video_download") {
            item.share_info.function_entries.unshift(addItem);
          }
        }
        // 解除"作者禁止下载"：App 的保存按钮读取 function_switch，
        // 仅改 media_save_config 不够，enable=false 时仍会置灰并提示。
        if (item?.function_switch?.length > 0) {
          for (let switchItem of item.function_switch) {
            if (
              switchItem.type === "image_download" ||
              switchItem.type === "video_download"
            ) {
              switchItem.enable = true;
              if (switchItem.reason) delete switchItem.reason;
            }
          }
        }
        // 解除"作者禁止复制"：note_text_press_options 为空/缺少 copy 时补回。
        // 开启复制的笔记返回 [{"key":"copy","extra":""}]，禁用的返回 []。
        for (const n of [item, item?.note]) {
          if (!n || typeof n !== "object") continue;
          const pressOptions = Array.isArray(n.note_text_press_options)
            ? n.note_text_press_options
            : [];
          if (!pressOptions.some((option) => option?.key === "copy")) {
            pressOptions.push({ key: "copy", extra: "" });
          }
          n.note_text_press_options = pressOptions;
        }
        if (item.hash_tag) {
          item.hash_tag = item.hash_tag.filter(
            (tag) => tag.type !== "interact_vote",
          );
        }
      }

      // 画质增强 (仅针对图文)
      if (note_list[0]?.images_list) {
        const images_list = note_list[0].images_list;
        note_list[0].images_list = imageEnhance(JSON.stringify(images_list));
        $.setdata(JSON.stringify(images_list), "xhs.feed.rsp");
        logInfo("已存储无水印信息♻️");
      }
    }
  }
}

if (url.includes("/note/live_photo/save")) {
  logDebug("原body：" + rsp_body);
  const rsp = $.getdata("xhs.feed.rsp");
  logDebug("读取缓存key：xhs.feed.rsp");
  // console.log("读取缓存val：" + rsp);
  if (rsp == null || rsp.length === 0) {
    logWarning("缓存无内容，返回原body");
    $.done({ body: rsp_body });
  }
  const cache_body = JSON.parse(rsp);
  let new_data = [];
  for (const images of cache_body) {
    if (images.live_photo_file_id) {
      const item = {
        file_id: images.live_photo_file_id,
        video_id: images.live_photo.media.video_id,
        url: images.live_photo.media.stream.h265[0].master_url,
      };
      new_data.push(item);
    }
  }
  if (obj.data.datas) {
    replaceUrlContent(obj.data.datas, new_data);
  } else {
    obj = { code: 0, success: true, msg: "成功", data: { datas: new_data } };
  }
  logDebug("新body：" + JSON.stringify(obj));
}

if (url.includes("/v3/note/videofeed")) {
  // 信息流 视频 (旧版兼容)
  if (obj?.data?.length > 0) {
    for (let item of obj.data) {
      if (item?.media_save_config) {
        // 水印
        item.media_save_config.disable_save = false;
        item.media_save_config.disable_watermark = true;
        item.media_save_config.disable_weibo_cover = true;
      }
      if (item?.share_info?.function_entries?.length > 0) {
        // 下载限制
        const addItem = { type: "video_download" };
        let func = item.share_info.function_entries[0];
        if (func?.type !== "video_download") {
          // 向数组开头添加对象
          item.share_info.function_entries.unshift(addItem);
        }
      }
    }
  }
}

// 信息流 视频
if (url.includes("/v4/note/videofeed")) {
  let videoData = [];
  if (obj.data?.length > 0) {
    for (let item of obj.data) {
      // 强制开启权限
      if (item?.media_save_config) {
        item.media_save_config.disable_save = false;
        item.media_save_config.disable_watermark = true;
        item.media_save_config.disable_weibo_cover = true;
      }

      // 处理 function_switch (修复按钮置灰)
      if (item?.function_switch?.length > 0) {
        for (let switchItem of item.function_switch) {
          if (switchItem.type === "video_download") {
            switchItem.enable = true;
            if (switchItem.reason) delete switchItem.reason;
          }
        }
      }
      // 添加下载按钮（如果未存在）
      if (item?.share_info?.function_entries?.length > 0) {
        const hasDownload = item.share_info.function_entries.some(
          (entry) => entry.type === "video_download",
        );
        if (!hasDownload) {
          logDebug(`添加下载按钮: ${item.id}`);
          item.share_info.function_entries.push({ type: "video_download" });
        }
      }

      // 提取最佳视频流 (修复逻辑：分辨率相同优先选码率高的)
      const h265List = item?.video_info_v2?.media?.stream?.h265 || [];
      const h264List = item?.video_info_v2?.media?.stream?.h264 || [];

      const selectedStream = selectBestStream(h265List, h264List);

      // 存入缓存数组
      if (item?.id && selectedStream?.master_url) {
        const data = {
          id: item.id,
          url: selectedStream.master_url,
        };
        logDebug(`提取成功 ➜ ${item.id} → ${selectedStream.stream_desc}`);
        videoData.push(data);
        logDebug(
          `[缓存] ID:${item.id} | 规格:${selectedStream.quality_type} | 码率:${selectedStream.avg_bitrate}`,
        );
      } else {
        logDebug(`未找到可用视频: ${item.id}`);
      }
    }
    // 写入本地持久化缓存
    $.setdata(JSON.stringify(videoData), "redBookVideoFeed");
    logInfo(`已缓存普通视频 ${videoData.length} 条`);
  }
}

// 视频保存请求
if (url.includes("/v10/note/video/save")) {
  let videoFeed = JSON.parse($.getdata("redBookVideoFeed")); // 读取持久化存储
  if (obj.data?.note_id !== "" && videoFeed?.length > 0) {
    for (let item of videoFeed) {
      if (item.id === obj.data.note_id) {
        obj.data.download_url = item.url;
      }
    }
  }
  // 解除下载限制
  if (obj.data?.disable) {
    delete obj.data.disable;
    delete obj.data.msg;
    obj.data.status = 2;
  }
}

// 修改 /v6/homefeed 的匹配逻辑
if (url.includes("/homefeed")) {
  if (obj?.data?.length > 0) {
    const descRegexes = getCachedRegexes(
      "xhs.des_regex_cache",
      runtimeArgument.xhs_des_regex,
    );
    const nicknameRegexes = getCachedRegexes(
      "xhs.nickname_regex_cache",
      runtimeArgument.xhs_nickname_regex,
    );
    const countsThreshold = getCachedCountsThreshold(
      "xhs.counts_threshold_cache",
      runtimeArgument.xhs_counts_threshold,
    );
    const ratioThreshold = getCachedCommentLikeRatioThreshold(
      "xhs.comment_like_ratio_cache",
      runtimeArgument.xhs_comment_like_ratio_threshold,
    );
    const firstItem = obj.data[0];
    obj.data = obj.data.filter((item) => {
      // 1. 核心过滤：识别直播、广告、带货笔记
      if (
        (item?.model_type && String(item.model_type).includes("live")) ||
        item?.model_type === "live_v2" ||
        item?.live ||
        item?.ads_info ||
        item?.card_icon ||
        item?.note_attributes?.includes("goods") ||
        item?.type === "live" ||
        item?.card_type === "live"
      ) {
        return false;
      }
      // 2. 移除首页热点
      if (
        item?.recommend?.type === "hot_reason" ||
        item?.recommend?.desc === "热点" ||
        (item?.recommend?.track_id &&
          /(^|_)hotspot|hotspoti2i/i.test(item.recommend.track_id)) ||
        (item?.rec_extra_info && item.rec_extra_info.includes('"hotEventId"'))
      ) {
        return false;
      }
      // 3. 正则过滤内容 (显示标题 + 标题 + 描述 + 标签)
      const displayTitle = item?.display_title || item?.note?.display_title || "";
      const title = item?.title || item?.note?.title || "";
      const desc = item?.desc || item?.note?.desc || "";
      const tags = item?.note?.hash_tag
        ? item.note.hash_tag.map((t) => t.name).join(" ")
        : "";
      const contentParts = [displayTitle, title, desc, tags].filter(Boolean);
      const contentToMatch = Array.from(new Set(contentParts)).join(" ").trim();

      if (descRegexes.length > 0 && contentToMatch) {
        for (const regex of descRegexes) {
          if (regex.test(contentToMatch)) {
            logDebug(
              `[Homefeed] Filtered (Match: ${regex.source}): ${contentToMatch.substring(0, 50)}...`,
            );
            return false;
          }
        }
      }
      // 4. 正则过滤昵称
      const currentNickname =
        item?.user?.nickname || item?.note?.user?.nickname;
      if (nicknameRegexes.length > 0 && currentNickname) {
        for (const regex of nicknameRegexes) {
          if (regex.test(currentNickname)) {
            logDebug(
              `[Homefeed] Filtered Nickname (Match: ${regex.source}): ${currentNickname}`,
            );
            return false;
          }
        }
      }
      // 5. 数值阈值过滤
      if (countsThreshold.length === 5) {
        const [minLikes, minCollected, minComments, minShared, minNice] =
          countsThreshold;
        if (
          (item?.shared_count !== undefined && item.shared_count < minShared) ||
          (item?.likes !== undefined && item.likes < minLikes) ||
          (item?.comments_count !== undefined &&
            item.comments_count < minComments) ||
          (item?.collected_count !== undefined &&
            item.collected_count < minCollected) ||
          (item?.nice_count !== undefined && item.nice_count < minNice)
        ) {
          return false;
        }
      }
      // 6. 评论/点赞比阈值过滤
      if (ratioThreshold > 0) {
        const likes = item?.likes;
        const commentsCount = item?.comments_count;
        if (likes === undefined || likes === null || likes === 0) {
          return false;
        }
        const ratio = (commentsCount ?? 0) / likes;
        if (ratio <= ratioThreshold) {
          return false;
        }
      }
      // 移除相关问题
      if (item?.related_ques) {
        delete item.related_ques;
      }
      return true;
    });
    if (obj.data.length === 0 && firstItem) {
      obj.data = [{
        ...firstItem,
        desc: "所有推荐均不符合筛选条件",
      }];
    }
  }
}

// 加载评论区
if (
  url.includes("/api/sns/v5/note/comment/list?") ||
  url.includes("/api/sns/v3/note/comment/sub_comments?")
) {
  let skipLivePhoto = false;

  // 硬屏蔽拦截：详情页命中 xhs_des_regex 的笔记（骨架模式清了内容但保留
  // 了骨架），评论区按 blocked_note_ids 缓存清空，避免屏蔽笔记的评论可见。
  const blockedIdsCache = $.getdata("xhs.blocked_note_ids");
  if (blockedIdsCache) {
    let blockedIds = [];
    try {
      blockedIds = JSON.parse(blockedIdsCache);
    } catch (e) {
      blockedIds = [];
    }
    const blockedNoteId = url.match(/note_id=([0-9a-f]+)/i)?.[1];
    if (
      Array.isArray(blockedIds) &&
      blockedNoteId &&
      blockedIds.includes(blockedNoteId)
    ) {
      logInfo(`[Comment] Blocked note ${blockedNoteId} comment list cleared`);
      if (url.includes("/sub_comments")) {
        obj.data = { comments: [] };
      } else {
        obj.data.comments = [];
        if (obj.data.hasOwnProperty("cursor")) {
          obj.data.cursor = "";
        }
        if (obj.data.hasOwnProperty("has_more")) {
          obj.data.has_more = false;
        }
      }
      $.done({ body: JSON.stringify(obj) });
    }
  }

  // Comment regex filtering
  const commentRegexes = getCachedCommentRegex("xhs_comment_regex", runtimeArgument.xhs_comment_regex);
  const hasAuthorRegex = commentRegexes.author.length > 0;
  const hasGeneralRegex = commentRegexes.general.length > 0;
  if ((hasAuthorRegex || hasGeneralRegex) && obj.data?.comments?.length > 0) {
    for (const comment of obj.data.comments) {
      let matchedRegex = null;

      // Check author_comment_regex if comment author is is_author
      if (hasAuthorRegex) {
        const isAuthor = comment.show_tags_v2?.some(t => t.type === "is_author");
        if (isAuthor) {
          for (const regex of commentRegexes.author) {
            if (regex.test(comment.content)) {
              matchedRegex = regex;
              break;
            }
          }
        }
      }

      // Check general_comment_regex if not already matched
      if (!matchedRegex && hasGeneralRegex) {
        for (const regex of commentRegexes.general) {
          if (regex.test(comment.content)) {
            matchedRegex = regex;
            break;
          }
        }
      }

      if (matchedRegex) {
        logInfo(`Top-level comment ${comment.id} matched regex "${matchedRegex.source}", preserving with injected warning and clearing sub-comments.`);
        comment.content = `命中xhs_comment_regex:${matchedRegex.source}`;
        if (comment.sub_comments) {
          delete comment.sub_comments;
        }
      } else {
        // If top-level comment didn't match, check sub-comments
        if (comment.sub_comments?.length > 0) {
          for (const sub of comment.sub_comments) {
            let matchedSubRegex = null;

            if (hasAuthorRegex) {
              const isSubAuthor = sub.show_tags_v2?.some(t => t.type === "is_author");
              if (isSubAuthor) {
                for (const regex of commentRegexes.author) {
                  if (regex.test(sub.content)) {
                    matchedSubRegex = regex;
                    break;
                  }
                }
              }
            }

            if (!matchedSubRegex && hasGeneralRegex) {
              for (const regex of commentRegexes.general) {
                if (regex.test(sub.content)) {
                  matchedSubRegex = regex;
                  break;
                }
              }
            }

            if (matchedSubRegex) {
              logInfo(`Sub-comment ${sub.id} matched regex "${matchedSubRegex.source}", preserving with injected warning.`);
              sub.content = `命中xhs_comment_regex:${matchedSubRegex.source}`;
            }
          }
        }
      }
    }
  }

  let livePhotos = [];
  let note_id = "";
  if (obj.data?.comments?.length > 0 && !skipLivePhoto) {
    note_id = obj.data.comments[0].note_id;
    for (const comment of obj.data.comments) {
      // comment_type: 0-文字，2-图片/live，3-表情包，5-视频
      fixCommentType(comment);
      extractLivePhotos(comment.pictures, livePhotos, comment.id);

      // 子评论处理
      if (comment.sub_comments?.length > 0) {
        for (const sub_comment of comment.sub_comments) {
          fixCommentType(sub_comment);
          extractLivePhotos(sub_comment.pictures, livePhotos, comment.id, "_sub");
        }
      }
    }
  }
  logDebug("本次note_id：" + note_id);
  if (livePhotos.length > 0) {
    let commitsRsp;
    const commitsCache = $.getdata("xhs.comments.rsp");
    logDebug("读取缓存val：" + commitsCache);
    if (!commitsCache) {
      commitsRsp = { noteId: note_id, livePhotos: livePhotos };
    } else {
      commitsRsp = JSON.parse(commitsCache);
      logDebug("缓存note_id：" + commitsRsp.noteId);
      if (commitsRsp.noteId === note_id) {
        logDebug("增量数据");
        commitsRsp.livePhotos = deduplicateLivePhotos(
          commitsRsp.livePhotos.concat(livePhotos),
        );
      } else {
        logDebug("更换数据");
        commitsRsp = { noteId: note_id, livePhotos: livePhotos };
      }
    }
    logDebug("写入缓存val：" + JSON.stringify(commitsRsp));
    $.setdata(JSON.stringify(commitsRsp), "xhs.comments.rsp");
  }
}

// 下载评论区live图
if (url.includes("/api/sns/v1/interaction/comment/video/download?")) {
  const commitsCache = $.getdata("xhs.comments.rsp");
  logDebug("读取缓存val：" + commitsCache);
  logDebug("目标video_id：" + obj.data.video.video_id);
  if (commitsCache) {
    let commitsRsp = JSON.parse(commitsCache);
    if (commitsRsp.livePhotos.length > 0 && obj.data?.video) {
      for (const item of commitsRsp.livePhotos) {
        // console.log("缓存video_id：" + item.videId);
        if (item.videId === obj.data.video.video_id) {
          logInfo("匹配到无水印链接：" + item.videoUrl);
          obj.data.video.video_url = item.videoUrl;
          break;
        }
      }
    }
  } else {
    logWarning(`没有[${obj.data?.video.video_id}]的无水印地址`);
  }
}

// 详情与预加载共用的命中处理：保持硬屏蔽骨架/软标记行为完全一致。
// fallbackNoteId 用于 preload_map 这类键名即 note_id、对象内未必带 id 的场景。
function processDetailNote(note, descRegexes, logTag, fallbackNoteId) {
  if (!note || typeof note !== "object") {
    return false;
  }
  const displayTitle = note?.display_title || note?.note?.display_title || "";
  const title = note?.title || note?.note?.title || "";
  const desc = note?.desc || note?.note?.desc || "";
  const tags = note?.hash_tag
    ? note.hash_tag.map((t) => t.name).join(" ")
    : note?.note?.hash_tag
      ? note.note.hash_tag.map((t) => t.name).join(" ")
      : "";
  const contentParts = [displayTitle, title, desc, tags].filter(Boolean);
  const contentToMatch = Array.from(new Set(contentParts)).join(" ").trim();
  if (!contentToMatch) {
    return false;
  }

  for (const regex of descRegexes) {
    if (regex.test(contentToMatch)) {
      const hardBlock = parseBoolean(runtimeArgument.xhs_hard_block);
      if (hardBlock) {
        logInfo(
          `[${logTag}] Blocked (Match: ${regex.source}): ${contentToMatch.substring(0, 50)}...`,
        );
        // 硬屏蔽（骨架模式）：删除图片/视频/评论等内容字段，保留 title/作者/desc 提示。
        // 记录 note_id，评论接口按缓存拦截，退出时由 /videofeed/exit 上报未曝光。
        const hardBlockMsg = `已硬屏蔽，命中xhs_des_regex:${regex.source}`;
        const blockedNoteId =
          note?.id ||
          note?.note_id ||
          note?.note?.id ||
          note?.note?.note_id ||
          fallbackNoteId;
        if (blockedNoteId) {
          let blockedIds = [];
          try {
            blockedIds = JSON.parse(
              $.getdata("xhs.blocked_note_ids") || "[]",
            );
          } catch (e) {
            blockedIds = [];
          }
          if (!Array.isArray(blockedIds)) {
            blockedIds = [];
          }
          blockedIds = Array.from(
            new Set(blockedIds.concat([blockedNoteId])),
          ).slice(-100);
          $.setdata(JSON.stringify(blockedIds), "xhs.blocked_note_ids");
          logDebug(`[${logTag}] cached blocked note id: ${blockedNoteId}`);
        }
        for (const n of [note, note?.note]) {
          if (!n || typeof n !== "object") {
            continue;
          }
          delete n.images_list;
          delete n.image_list;
          delete n.video;
          delete n.comment_list;
          delete n.hash_tag;
          delete n.tag_list;
          delete n.interact_info;
          delete n.widgets_groups;
          delete n.goods_info;
          if (typeof n.desc === "string" || n.desc === undefined) {
            n.desc = hardBlockMsg;
          }
        }
      } else {
        logInfo(
          `[${logTag}] Marked (Match: ${regex.source}): ${contentToMatch.substring(0, 50)}...`,
        );
        // 软标记：desc 替换为命中提示，笔记其余内容保持正常展示。
        const hitMsg = `命中xhs_des_regex:${regex.source}`;
        if (note && typeof note.desc === "string") {
          note.desc = hitMsg;
        }
        if (note?.note && typeof note.note.desc === "string") {
          note.note.desc = hitMsg;
        }
      }
      return true;
    }
  }
  return false;
}

// 详情页过滤逻辑 (全能版)
if (
  url.includes("/note/feed") ||
  url.includes("/note/imagefeed") ||
  url.includes("/note/videofeed") ||
  url.includes("/note/video/save")
) {
  const descRegexes = getCachedRegexes(
    "xhs.des_regex_cache",
    runtimeArgument.xhs_des_regex,
  );
  if (descRegexes.length > 0 && obj.data) {
    // 兼容数组和单个对象结构
    const noteList = Array.isArray(obj.data) ? obj.data : [obj.data];
    for (let noteItem of noteList) {
      // 视频流可能在 note_list 里，或者直接就是 noteItem
      const notes = noteItem?.note_list || [noteItem];
      for (let note of notes) {
        processDetailNote(note, descRegexes, "Detail");
      }
    }
  }
}

// 详情预加载处理 (preload_map 结构: data.preload_map[note_id] = { desc, title, ... })
// 9.61 实测修复：首页列表项 desc 常为空，首页流过滤不到正文关键词；若 preload 把命中笔记
// 从 map 里 delete 掉，就会出现「卡片留在首页但点不开」。改为保留条目并原地做与详情页
// 一致的软标记或硬屏蔽骨架化，点开后正常展示提示骨架，同时联动评论与未曝光上报。
if (url.includes("/note/detailfeed/preload")) {
  const descRegexes = getCachedRegexes(
    "xhs.des_regex_cache",
    runtimeArgument.xhs_des_regex,
  );
  if (descRegexes.length > 0 && obj.data?.preload_map) {
    for (const noteId of Object.keys(obj.data.preload_map)) {
      const note = obj.data.preload_map[noteId];
      processDetailNote(note, descRegexes, "Preload", noteId);
    }
  }
}

$.done({ body: JSON.stringify(obj) });

// 小红书画质增强：加载2K分辨率的图片
function imageEnhance(jsonStr) {
  if (!jsonStr) {
    logError("jsonStr is undefined or null");
    return [];
  }

  const imageQuality = runtimeArgument.xhs_image_quality || "high";
  logDebug(`Image Quality: ${imageQuality}`);
  if (imageQuality === "original") {
    // 原始分辨率，PNG格式的图片，占用空间比较大
    logInfo("画质修改为-原始分辨率");
    // [^"&]* 限定在单个 URL 字符串内匹配：& 是 URL 内参数分隔符，" 是 JSON
    // 字符串边界。原 [^&]* 可跨过 JSON 字段分隔符，导致匹配起点在第一个
    // ?imageView2/2 URL、终点在更靠后的 &redImage/frame/0，中间所有图片条目
    // 被整体替换删除（详情页只剩第一张图）。
    jsonStr = jsonStr.replace(
      /\?imageView2\/2[^"&]*(?:&redImage\/frame\/0)/,
      "?imageView2/0/format/png&redImage/frame/0",
    );
  } else {
    // 高像素输出
    logInfo("画质修改为-高像素输出");
    const regex1 = /imageView2\/2\/w\/\d+\/format/g;
    jsonStr = jsonStr.replace(regex1, `imageView2/2/w/2160/format`);

    const regex2 = /imageView2\/2\/h\/\d+\/format/g;
    jsonStr = jsonStr.replace(regex2, `imageView2/2/h/2160/format`);
  }
  logInfo("图片画质增强完成✅");

  try {
    return JSON.parse(jsonStr);
  } catch (e) {
    logError("JSON parsing error: ", e);
    return [];
  }
}

function replaceUrlContent(collectionA, collectionB) {
  logDebug("替换无水印的URL");
  // 匹配常见视频格式（扩展名到查询参数之前的部分）
  const videoBaseRegex = /(.*\.(mp4|mov|webm|m3u8|ts|avi|mkv|flv))/i;

  collectionA.forEach((itemA) => {
    const itemB = collectionB.find((itemB) => itemB.file_id === itemA.file_id);
    if (itemB) {
      logDebug(`file_id：${itemA.file_id}匹配到无水印链接`);
      if (itemA.url !== "") {
        const match = itemB.url.match(videoBaseRegex);
        itemA.url = match ? match[1] : itemB.url;
      } else {
        itemA.url = itemB.url;
      }
    }
  });
}

function deduplicateLivePhotos(livePhotos) {
  const seen = new Map();
  livePhotos = livePhotos.filter((item) => {
    if (seen.has(item.videId)) {
      return false;
    }
    seen.set(item.videId, true);
    return true;
  });
}

/**
 * 从流列表中选择最佳流（优先 H265，降级 H264）
 * @param {Array} h265List - H265 流列表
 * @param {Array} h264List - H264 流列表
 * @returns {Object|null} - 选中的流对象或 null
 */
function selectBestStream(h265List, h264List) {
  // 排序函数：优先分辨率面积，其次平均码率
  const sortStream = (a, b) => {
    const resA = (a.width || 0) * (a.height || 0);
    const resB = (b.width || 0) * (b.height || 0);
    if (resB !== resA) return resB - resA;
    return (b.avg_bitrate || 0) - (a.avg_bitrate || 0);
  };

  const selectFromList = (list) => {
    if (!Array.isArray(list) || list.length === 0) return null;
    const sorted = list.filter((v) => !!v.master_url).sort(sortStream);
    return sorted.length > 0 ? sorted[0] : null;
  };

  return selectFromList(h265List) || selectFromList(h264List);
}

/**
 * 修复评论类型（3->2, 1->0）
 * @param {Object} comment - 评论对象
 */
function fixCommentType(comment) {
  if (comment.comment_type === 3) {
    comment.comment_type = 2;
    logDebug(`修改评论类型：3->2`);
  }
  if (comment.media_source_type === 1) {
    comment.media_source_type = 0;
    logDebug(`修改媒体类型：1->0`);
  }
}

/**
 * 从图片列表中提取live照片
 * @param {Array} pictures - 图片列表
 * @param {Array} livePhotos - live照片数组（会被修改）
 * @param {string} commentId - 评论ID（用于日志）
 * @param {string} prefix - 日志前缀
 */
function extractLivePhotos(pictures, livePhotos, commentId, prefix = "") {
  if (!pictures || pictures.length === 0) return;
  logDebug(`${prefix}comment_id: ` + commentId);
  for (const picture of pictures) {
    if (picture.video_id) {
      const picObj = JSON.parse(picture.video_info);
      const bestStream = selectBestStream(
        picObj.stream?.h265,
        picObj.stream?.h264,
      );
      if (bestStream?.master_url) {
        logDebug(`${prefix}video_id：` + picture.video_id);
        livePhotos.push({
          videId: picture.video_id,
          videoUrl: bestStream.master_url,
        });
      }
    }
  }
}

function Env(t, e) {
  class s {
    constructor(t) {
      this.env = t;
    }
    send(t, e = "GET") {
      t = "string" == typeof t ? { url: t } : t;
      let s = this.get;
      return new Promise((e, i) => {
        s.call(this, t, (t, s, r) => {
          t ? i(t) : e(s);
        });
      });
    }
    get(t) {
      return this.send.call(this.env, t);
    }
    post(t) {
      return this.send.call(this.env, t, "POST");
    }
  }
  return new (class {
    constructor(t, e) {
      ((this.name = t),
        (this.http = new s(this)),
        (this.data = null),
        (this.dataFile = "box.dat"),
        (this.logs = []),
        (this.isMute = !1),
        (this.isNeedRewrite = !1),
        (this.logSeparator = "\n"),
        (this.encoding = "utf-8"),
        (this.startTime = new Date().getTime()),
        Object.assign(this, e),
        this.log(
          `${this.name}, 开始! 🕛 ${new Date(this.startTime).toLocaleString()}`,
        ));
    }
    isNode() {
      return "undefined" != typeof module && !!module.exports;
    }
    isQuanX() {
      return "undefined" != typeof $task;
    }
    isSurge() {
      return "undefined" != typeof $httpClient && "undefined" == typeof $loon;
    }
    isLoon() {
      return "undefined" != typeof $loon;
    }
    isShadowrocket() {
      return "undefined" != typeof $rocket;
    }
    isStash() {
      return (
        "undefined" != typeof $environment && $environment["stash-version"]
      );
    }
    toObj(t, e = null) {
      try {
        return JSON.parse(t);
      } catch {
        return e;
      }
    }
    toStr(t, e = null) {
      try {
        return JSON.stringify(t);
      } catch {
        return e;
      }
    }
    getjson(t, e) {
      let s = e;
      const i = this.getdata(t);
      if (i)
        try {
          s = JSON.parse(this.getdata(t));
        } catch {}
      return s;
    }
    setjson(t, e) {
      try {
        return this.setdata(JSON.stringify(t), e);
      } catch {
        return !1;
      }
    }
    getScript(t) {
      return new Promise((e) => {
        this.get({ url: t }, (t, s, i) => e(i));
      });
    }
    runScript(t, e) {
      return new Promise((s) => {
        let i = this.getdata("@chavy_boxjs_userCfgs.httpapi");
        i = i ? i.replace(/\n/g, "").trim() : i;
        let r = this.getdata("@chavy_boxjs_userCfgs.httpapi_timeout");
        ((r = r ? 1 * r : 20), (r = e && e.timeout ? e.timeout : r));
        const [o, a] = i.split("@"),
          n = {
            url: `http://${a}/v1/scripting/evaluate`,
            body: { script_text: t, mock_type: "cron", timeout: r },
            headers: { "X-Key": o, Accept: "*/*" },
          };
        this.post(n, (t, e, i) => s(i));
      }).catch((t) => this.logErr(t));
    }
    loaddata() {
      if (!this.isNode()) return {};
      {
        ((this.fs = this.fs ? this.fs : require("fs")),
          (this.path = this.path ? this.path : require("path")));
        const t = this.path.resolve(this.dataFile),
          e = this.path.resolve(process.cwd(), this.dataFile),
          s = this.fs.existsSync(t),
          i = !s && this.fs.existsSync(e);
        if (!s && !i) return {};
        {
          const i = s ? t : e;
          try {
            return JSON.parse(this.fs.readFileSync(i));
          } catch (t) {
            return {};
          }
        }
      }
    }
    writedata() {
      if (this.isNode()) {
        ((this.fs = this.fs ? this.fs : require("fs")),
          (this.path = this.path ? this.path : require("path")));
        const t = this.path.resolve(this.dataFile),
          e = this.path.resolve(process.cwd(), this.dataFile),
          s = this.fs.existsSync(t),
          i = !s && this.fs.existsSync(e),
          r = JSON.stringify(this.data);
        s
          ? this.fs.writeFileSync(t, r)
          : i
            ? this.fs.writeFileSync(e, r)
            : this.fs.writeFileSync(t, r);
      }
    }
    lodash_get(t, e, s) {
      const i = e.replace(/\.(\d+)\]/g, ".${1}").split(".");
      let r = t;
      for (const t of i) if (((r = Object(r)[t]), void 0 === r)) return s;
      return r;
    }
    lodash_set(t, e, s) {
      return Object(t) !== t
        ? t
        : (Array.isArray(e) || (e = e.toString().match(/[^.[\\\\]]+/g) || []),
          (e
            .slice(0, -1)
            .reduce(
              (t, s, i) =>
                Object(t[s]) === t[s]
                  ? t[s]
                  : (t[s] = Math.abs(e[i + 1]) >> 0 == +e[i + 1] ? [] : {}),
              t,
            )[e[e.length - 1]] = s),
          t);
    }
    getdata(t) {
      let e = this.getval(t);
      if (/^@/.test(t)) {
        const match = /^@(.*?)\.(.*?)$/.exec(t);
        if (!match) {
          e = "";
          return e;
        }
        const [, s, i] = match,
          r = s ? this.getval(s) : "";
        if (r)
          try {
            const t = JSON.parse(r);
            e = t ? this.lodash_get(t, i, "") : e;
          } catch (t) {
            e = "";
          }
      }
      return e;
    }
    setdata(t, e) {
      let s = !1;
      if (/^@/.test(e)) {
        const [, i, r] = /^@(.*?)\.(.*?)$/.exec(e),
          o = this.getval(i),
          a = i ? ("null" === o ? null : o || "{}") : "{}";
        try {
          const e = JSON.parse(a);
          (this.lodash_set(e, r, t), (s = this.setval(JSON.stringify(e), i)));
        } catch (e) {
          const o = {};
          (this.lodash_set(o, r, t), (s = this.setval(JSON.stringify(o), i)));
        }
      } else s = this.setval(t, e);
      return s;
    }
    getval(t) {
      return this.isSurge() || this.isLoon()
        ? $persistentStore.read(t)
        : this.isQuanX()
          ? $prefs.valueForKey(t)
          : this.isNode()
            ? ((this.data = this.loaddata()), this.data[t])
            : (this.data && this.data[t]) || null;
    }
    setval(t, e) {
      return this.isSurge() || this.isLoon()
        ? $persistentStore.write(t, e)
        : this.isQuanX()
          ? $prefs.setValueForKey(t, e)
          : this.isNode()
            ? ((this.data = this.loaddata()),
              (this.data[e] = t),
              this.writedata(),
              !0)
            : (this.data && this.data[e]) || null;
    }
    initGotEnv(t) {
      ((this.got = this.got ? this.got : require("got")),
        (this.cktough = this.cktough ? this.cktough : require("tough-cookie")),
        (this.ckjar = this.ckjar ? this.ckjar : new this.cktough.CookieJar()),
        t &&
          ((t.headers = t.headers ? t.headers : {}),
          void 0 === t.headers.Cookie &&
            void 0 === t.cookieJar &&
            (t.cookieJar = this.ckjar)));
    }
    get(t, e = () => {}) {
      if (
        (t.headers &&
          (delete t.headers["Content-Type"],
          delete t.headers["Content-Length"]),
        this.isSurge() || this.isLoon())
      )
        (this.isSurge() &&
          this.isNeedRewrite &&
          ((t.headers = t.headers || {}),
          Object.assign(t.headers, { "X-Surge-Skip-Scripting": !1 })),
          $httpClient.get(t, (t, s, i) => {
            (!t &&
              s &&
              ((s.body = i),
              (s.statusCode = s.status ? s.status : s.statusCode),
              (s.status = s.statusCode)),
              e(t, s, i));
          }));
      else if (this.isQuanX())
        (this.isNeedRewrite &&
          ((t.opts = t.opts || {}), Object.assign(t.opts, { hints: !1 })),
          $task.fetch(t).then(
            (t) => {
              const { statusCode: s, statusCode: i, headers: r, body: o } = t;
              e(null, { status: s, statusCode: i, headers: r, body: o }, o);
            },
            (t) => e((t && t.error) || "UndefinedError"),
          ));
      else if (this.isNode()) {
        let s = require("iconv-lite");
        (this.initGotEnv(t),
          this.got(t)
            .on("redirect", (t, e) => {
              try {
                if (t.headers["set-cookie"]) {
                  const s = t.headers["set-cookie"]
                    .map(this.cktough.Cookie.parse)
                    .toString();
                  (s && this.ckjar.setCookieSync(s, null),
                    (e.cookieJar = this.ckjar));
                }
              } catch (t) {
                this.logErr(t);
              }
            })
            .then(
              (t) => {
                const {
                    statusCode: i,
                    statusCode: r,
                    headers: o,
                    rawBody: a,
                  } = t,
                  n = s.decode(a, this.encoding);
                e(
                  null,
                  { status: i, statusCode: r, headers: o, rawBody: a, body: n },
                  n,
                );
              },
              (t) => {
                const { message: i, response: r } = t;
                e(i, r, r && s.decode(r.rawBody, this.encoding));
              },
            ));
      }
    }
    post(t, e = () => {}) {
      const s = t.method ? t.method.toLocaleLowerCase() : "post";
      if (
        (t.body &&
          t.headers &&
          !t.headers["Content-Type"] &&
          (t.headers["Content-Type"] = "application/x-www-form-urlencoded"),
        t.headers && delete t.headers["Content-Length"],
        this.isSurge() || this.isLoon())
      )
        (this.isSurge() &&
          this.isNeedRewrite &&
          ((t.headers = t.headers || {}),
          Object.assign(t.headers, { "X-Surge-Skip-Scripting": !1 })),
          $httpClient[s](t, (t, s, i) => {
            (!t &&
              s &&
              ((s.body = i),
              (s.statusCode = s.status ? s.status : s.statusCode),
              (s.status = s.statusCode)),
              e(t, s, i));
          }));
      else if (this.isQuanX())
        ((t.method = s),
          this.isNeedRewrite &&
            ((t.opts = t.opts || {}), Object.assign(t.opts, { hints: !1 })),
          $task.fetch(t).then(
            (t) => {
              const { statusCode: s, statusCode: i, headers: r, body: o } = t;
              e(null, { status: s, statusCode: i, headers: r, body: o }, o);
            },
            (t) => e((t && t.error) || "UndefinedError"),
          ));
      else if (this.isNode()) {
        let i = require("iconv-lite");
        this.initGotEnv(t);
        const { url: r, ...o } = t;
        this.got[s](r, o).then(
          (t) => {
            const { statusCode: s, statusCode: r, headers: o, rawBody: a } = t,
              n = i.decode(a, this.encoding);
            e(
              null,
              { status: s, statusCode: r, headers: o, rawBody: a, body: n },
              n,
            );
          },
          (t) => {
            const { message: s, response: r } = t;
            e(s, r, r && i.decode(r.rawBody, this.encoding));
          },
        );
      }
    }
    time(t, e = null) {
      const s = e ? new Date(e) : new Date();
      let i = {
        "M+": s.getMonth() + 1,
        "d+": s.getDate(),
        "H+": s.getHours(),
        "m+": s.getMinutes(),
        "s+": s.getSeconds(),
        "q+": Math.floor((s.getMonth() + 3) / 3),
        S: s.getMilliseconds(),
      };
      /(y+)/.test(t) &&
        (t = t.replace(
          RegExp.$1,
          (s.getFullYear() + "").substr(4 - RegExp.$1.length),
        ));
      for (let e in i)
        new RegExp("(" + e + ")").test(t) &&
          (t = t.replace(
            RegExp.$1,
            1 == RegExp.$1.length
              ? i[e]
              : ("00" + i[e]).substr(("" + i[e]).length),
          ));
      return t;
    }
    msg(e = t, s = "", i = "", r) {
      const o = (t) => {
        if (!t) return t;
        if ("string" == typeof t)
          return this.isLoon()
            ? t
            : this.isQuanX()
              ? { "open-url": t }
              : this.isSurge()
                ? { url: t }
                : void 0;
        if ("object" == typeof t) {
          if (this.isLoon()) {
            let e = t.openUrl || t.url || t["open-url"],
              s = t.mediaUrl || t["media-url"];
            return { openUrl: e, mediaUrl: s };
          }
          if (this.isQuanX()) {
            let e = t["open-url"] || t.url || t.openUrl,
              s = t["media-url"] || t.mediaUrl,
              i = t["update-pasteboard"] || t.updatePasteboard;
            return { "open-url": e, "media-url": s, "update-pasteboard": i };
          }
          if (this.isSurge()) {
            let e = t.url || t.openUrl || t["open-url"];
            return { url: e };
          }
        }
      };
      if (
        (this.isMute ||
          (this.isSurge() || this.isLoon()
            ? $notification.post(e, s, i, o(r))
            : this.isQuanX() && $notify(e, s, i, o(r))),
        !this.isMuteLog)
      ) {
        let t = ["", "============================"];
        (t.push(e),
          s && t.push(s),
          i && t.push(i),
          console.log(t.join("\n")),
          (this.logs = this.logs.concat(t)));
      }
    }
    log(...t) {
      (t.length > 0 && (this.logs = [...this.logs, ...t]),
        console.log(t.join(this.logSeparator)));
    }
    logErr(t, e) {
      const s = !this.isSurge() && !this.isQuanX() && !this.isLoon();
      s ? this.log(`${this.name},!`, t.stack) : this.log(`${this.name},!`, t);
    }
    wait(t) {
      return new Promise((e) => setTimeout(e, t));
    }
    done(t = {}) {
      const e = new Date().getTime(),
        s = (e - this.startTime) / 1e3;
      (this.log(
        `${this.name}, 结束! 🕛 ${new Date(e).toLocaleString()} (耗时 ${s} 秒)`,
      ),
        this.isSurge() || this.isQuanX() || this.isLoon()
          ? $done(t)
          : this.isNode() && process.exit(1));
    }
  })(t, e);
}
