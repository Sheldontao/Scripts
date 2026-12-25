const { type, name } = $arguments;
const compatible_outbound = {
  tag: "COMPATIBLE",
  type: "direct",
};

let compatible;
let rawConfig =
  typeof $files[0] === "string"
    ? $files[0].replace(
        /\\"|"(?:\\"|[^"])*"|(\/\/.*|\/\*[\s\S]*?\*\/)/g,
        (m, g) => (g ? "" : m)
      )
    : $files[0];
let config = typeof rawConfig === "string" ? JSON.parse(rawConfig) : rawConfig;
// sing-box producer 默认输出 {outbounds, endpoints}；internal 模式返回扁平数组，
// 会把 wireguard / tailscale 等 endpoint 一起塞进 outbounds（1.13 起 wireguard outbound 已移除）
const produced = await produceArtifact({
  name,
  type: /^1$|col/i.test(type) ? "collection" : "subscription",
  platform: "sing-box",
});
const producedConfig = JSON.parse(produced);
const nodeOutbounds = producedConfig.outbounds || [];
const nodeEndpoints = producedConfig.endpoints || [];
const proxies = [...nodeOutbounds, ...nodeEndpoints];

config.outbounds.push(...nodeOutbounds);
if (nodeEndpoints.length > 0) {
  config.endpoints = (config.endpoints || []).concat(nodeEndpoints);
}

config.outbounds.map((i) => {
  if (["all"].includes(i.tag)) {
    i.outbounds.push(...getTags(proxies));
  }
  if (["hk-auto"].includes(i.tag)) {
    i.outbounds.push(
      ...getTags(
        proxies,
        /^(?!.*(?:网站|网址|获取|订阅|流量|到期|余量|续费|过期|重置|kr|korea|韩国)).*(\b(hk|hong.*kong)\b|港|香港|🇭🇰)/i,
      ),
    );
  }
  if (["tw-auto"].includes(i.tag)) {
    i.outbounds.push(
      ...getTags(
        proxies,
        /^(?!.*(?:网站|网址|获取|订阅|流量|到期|余量|续费|过期|重置|kr|korea|韩国)).*(\b(tw|taiwan)\b|🇹🇼|台|台湾)/i,
      ),
    );
  }
  if (["jp-auto"].includes(i.tag)) {
    i.outbounds.push(
      ...getTags(
        proxies,
        /^(?!.*(?:网站|网址|获取|订阅|流量|到期|余量|续费|过期|重置|kr|korea|韩国)).*(\b(jp|japan)\b|日本|日|🇯🇵)/i,
      ),
    );
  }
  if (["sg-auto"].includes(i.tag)) {
    i.outbounds.push(
      ...getTags(
        proxies,
        /^(?!.*(?:网站|网址|获取|订阅|流量|到期|余量|续费|过期|重置|kr|korea|韩国)).*(\b(sg|singapore)\b|🇸🇬|新加坡|新)/i,
      ),
    );
  }
  if (["us-auto"].includes(i.tag)) {
    i.outbounds.push(
      ...getTags(
        proxies,
        /^(?!.*(?:网站|网址|获取|订阅|流量|到期|余量|续费|过期|重置|kr|korea|韩国)).*(\b(us|united.*states)\b|美|美国|🇺🇸)/i,
      ),
    );
  }
  if (["noCN-auto"].includes(i.tag)) {
    i.outbounds.push(
      ...getTags(
        proxies,
        /^(?!.*(?:网站|网址|获取|订阅|流量|到期|余量|续费|过期|重置|\b(hk|hongkong|Hong Kong|TW|Taiwan)\b|港|香港|🇭🇰|🇹🇼|台|台湾)).*/i,
      ),
    );
  }
});

config.outbounds.forEach((outbound) => {
  if (Array.isArray(outbound.outbounds) && outbound.outbounds.length === 0) {
    if (!compatible) {
      config.outbounds.push(compatible_outbound);
      compatible = true;
    }
    outbound.outbounds.push(compatible_outbound.tag);
  }
});

$content = JSON.stringify(config, null, 2);

function getTags(proxies, regex) {
  return (regex ? proxies.filter((p) => regex.test(p.tag)) : proxies).map(
    (p) => p.tag,
  );
}
