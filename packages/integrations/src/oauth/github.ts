import type { OAuthProvider } from "../ports.js";

const AUTHORIZE = "https://github.com/login/oauth/authorize";
const TOKEN = "https://github.com/login/oauth/access_token";
const USER = "https://api.github.com/user";
const EMAILS = "https://api.github.com/user/emails";

export function createGithubOAuthProvider(): OAuthProvider {
  return {
    buildAuthorizeUrl({ state, redirectUri, config }) {
      const url = new URL(AUTHORIZE);
      url.searchParams.set("client_id", requireClientId(config.clientId ?? config.appId));
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("scope", "read:user user:email");
      return url.toString();
    },

    async exchangeCode({ code, redirectUri, config }) {
      const tokenResponse = await fetch(TOKEN, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({
          client_id: requireClientId(config.clientId ?? config.appId),
          client_secret: requireClientId(config.clientSecret ?? config.appSecret),
          code,
          redirect_uri: redirectUri,
        }),
      });
      if (!tokenResponse.ok) {
        throw new Error(`github token exchange failed: ${tokenResponse.status}`);
      }
      const token = (await tokenResponse.json()) as { access_token?: string };
      if (token.access_token === undefined) {
        throw new Error("github token exchange failed");
      }

      const user = await getJson<{
        id: number;
        login: string;
        name?: string | null;
        avatar_url?: string;
      }>(USER, token.access_token);
      const emails = await getJson<Array<{ email: string; primary: boolean; verified: boolean }>>(
        EMAILS,
        token.access_token,
      );
      const email = emails.find((item) => item.primary && item.verified)?.email;

      return {
        provider: "github",
        externalId: String(user.id),
        displayName: user.name ?? user.login,
        ...(user.avatar_url === undefined ? {} : { avatarUrl: user.avatar_url }),
        ...(email === undefined ? {} : { email }),
      };
    },
  };
}

function requireClientId(value: string | undefined): string {
  if (value === undefined) {
    throw new Error("github client id is required");
  }
  return value;
}

async function getJson<T>(url: string, accessToken: string): Promise<T> {
  const response = await fetch(url, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new Error(`github request failed: ${response.status}`);
  }
  return (await response.json()) as T;
}
