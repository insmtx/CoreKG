import type { OAuthProfile, OAuthProvider, OAuthProviderConfig } from "../ports.js";

const WEB_AUTH = "https://open.weixin.qq.com/connect/oauth2/authorize";
const WORK_AUTH = "https://open.work.weixin.qq.com/wwopen/sso/qrConnect";

export type WechatWay = "wechat_web" | "wechat_mp" | "work_wechat";

export function createWechatOAuthProvider(way: WechatWay): OAuthProvider {
  return {
    buildAuthorizeUrl({ state, redirectUri, config }) {
      const url = new URL(way === "work_wechat" ? WORK_AUTH : WEB_AUTH);
      url.searchParams.set("appid", requireAppId(config));
      if (way === "work_wechat") {
        if (config.agentId !== undefined) {
          url.searchParams.set("agentid", config.agentId);
        }
      } else {
        url.searchParams.set("response_type", "code");
        url.searchParams.set("scope", "snsapi_userinfo");
      }
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      return `${url.toString()}#wechat_redirect`;
    },

    async exchangeCode({ code, config }) {
      if (way === "work_wechat") {
        return exchangeWork(code, config);
      }
      return exchangeWeb(way, code, config);
    },
  };
}

async function exchangeWeb(
  way: WechatWay,
  code: string,
  config: OAuthProviderConfig,
): Promise<OAuthProfile> {
  const tokenUrl = new URL("https://api.weixin.qq.com/sns/oauth2/access_token");
  tokenUrl.searchParams.set("appid", requireAppId(config));
  tokenUrl.searchParams.set("secret", requireAppSecret(config));
  tokenUrl.searchParams.set("code", code);
  tokenUrl.searchParams.set("grant_type", "authorization_code");
  const token = await getJson<{ access_token?: string; openid?: string; unionid?: string }>(
    tokenUrl,
    "wechat token exchange failed",
  );
  if (token.access_token === undefined || token.openid === undefined) {
    throw new Error("wechat token exchange failed");
  }

  const infoUrl = new URL("https://api.weixin.qq.com/sns/userinfo");
  infoUrl.searchParams.set("access_token", token.access_token);
  infoUrl.searchParams.set("openid", token.openid);
  infoUrl.searchParams.set("lang", "zh_CN");
  const info = await getJson<{ nickname?: string; headimgurl?: string }>(
    infoUrl,
    "wechat userinfo failed",
  );

  return {
    provider: way,
    externalId: token.openid,
    ...(token.unionid === undefined ? {} : { unionId: token.unionid }),
    ...(info.nickname === undefined ? {} : { displayName: info.nickname }),
    ...(info.headimgurl === undefined ? {} : { avatarUrl: info.headimgurl }),
  };
}

async function exchangeWork(code: string, config: OAuthProviderConfig): Promise<OAuthProfile> {
  const tokenUrl = new URL("https://qyapi.weixin.qq.com/cgi-bin/gettoken");
  tokenUrl.searchParams.set("corpid", requireAppId(config));
  tokenUrl.searchParams.set("corpsecret", requireAppSecret(config));
  const token = await getJson<{ access_token?: string }>(tokenUrl, "work wechat token failed");
  if (token.access_token === undefined) {
    throw new Error("work wechat token failed");
  }

  const infoUrl = new URL("https://qyapi.weixin.qq.com/cgi-bin/auth/getuserinfo");
  infoUrl.searchParams.set("access_token", token.access_token);
  infoUrl.searchParams.set("code", code);
  const info = await getJson<{ UserId?: string; OpenId?: string }>(
    infoUrl,
    "work wechat userinfo failed",
  );
  const externalId = info.UserId ?? info.OpenId;
  if (externalId === undefined) {
    throw new Error("work wechat userinfo failed");
  }
  return { provider: "work_wechat", externalId };
}

function requireAppId(config: OAuthProviderConfig): string {
  const appId = config.appId ?? config.clientId;
  if (appId === undefined) {
    throw new Error("wechat appId is required");
  }
  return appId;
}

function requireAppSecret(config: OAuthProviderConfig): string {
  const secret = config.appSecret ?? config.clientSecret;
  if (secret === undefined) {
    throw new Error("wechat appSecret is required");
  }
  return secret;
}

async function getJson<T>(url: URL, errorMessage: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${errorMessage}: ${response.status}`);
  }
  return (await response.json()) as T;
}
