import { afterEach, describe, expect, it, vi } from "vitest";
import { createSmtpEmailSender } from "../src/email/smtp-email.js";
import { createGithubOAuthProvider } from "../src/oauth/github.js";
import { createWechatOAuthProvider } from "../src/oauth/wechat.js";
import type { MailOptions } from "../src/ports.js";
import { createAliyunSmsSender } from "../src/sms/aliyun-sms.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockFetch(responses: unknown[]): typeof fetch {
  let index = 0;
  return (async () => {
    const body = responses[index];
    index += 1;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("wechat oauth", () => {
  it("builds the wechat web authorize url", () => {
    const provider = createWechatOAuthProvider("wechat_web");
    const url = new URL(
      provider.buildAuthorizeUrl({
        state: "s",
        redirectUri: "https://x/cb",
        config: { appId: "wx1", appSecret: "sec" },
      }),
    );

    expect(url.host).toBe("open.weixin.qq.com");
    expect(url.searchParams.get("appid")).toBe("wx1");
    expect(url.searchParams.get("state")).toBe("s");
    expect(url.searchParams.get("redirect_uri")).toBe("https://x/cb");
  });

  it("builds the work wechat qr url with the agent id", () => {
    const provider = createWechatOAuthProvider("work_wechat");
    const url = new URL(
      provider.buildAuthorizeUrl({
        state: "s",
        redirectUri: "https://x/cb",
        config: { appId: "corp", appSecret: "sec", agentId: "42" },
      }),
    );

    expect(url.host).toBe("open.work.weixin.qq.com");
    expect(url.searchParams.get("appid")).toBe("corp");
    expect(url.searchParams.get("agentid")).toBe("42");
  });

  it("exchanges a wechat web code into a profile", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch([{ access_token: "at", openid: "open-1", unionid: "union-1" }, { nickname: "N", headimgurl: "h" }]),
    );

    const profile = await createWechatOAuthProvider("wechat_web").exchangeCode({
      code: "c",
      redirectUri: "https://x/cb",
      config: { appId: "wx1", appSecret: "sec" },
    });

    expect(profile).toMatchObject({
      provider: "wechat_web",
      externalId: "open-1",
      unionId: "union-1",
      displayName: "N",
      avatarUrl: "h",
    });
  });
});

describe("github oauth", () => {
  it("exchanges a github code and returns the identity", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch([
        { access_token: "at" },
        { id: 7, login: "octo", name: "Octo", avatar_url: "a" },
        [{ email: "o@example.com", primary: true, verified: true }],
      ]),
    );

    const profile = await createGithubOAuthProvider().exchangeCode({
      code: "c",
      redirectUri: "https://x/cb",
      config: { clientId: "id", clientSecret: "sec" },
    });

    expect(profile).toMatchObject({
      provider: "github",
      externalId: "7",
      displayName: "Octo",
      email: "o@example.com",
    });
  });

  it("builds the github authorize url", () => {
    const url = new URL(
      createGithubOAuthProvider().buildAuthorizeUrl({
        state: "s",
        redirectUri: "https://x/cb",
        config: { clientId: "id", clientSecret: "sec" },
      }),
    );

    expect(url.host).toBe("github.com");
    expect(url.searchParams.get("client_id")).toBe("id");
    expect(url.searchParams.get("state")).toBe("s");
  });
});

describe("aliyun sms", () => {
  it("posts the configured template and signs the request", async () => {
    let called: URL | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        called = new URL(String(input));
        return new Response(JSON.stringify({ Code: "OK" }), { status: 200 });
      }),
    );

    await createAliyunSmsSender().sendVerifyCode({
      phone: "13800000000",
      code: "123456",
      config: {
        accessKeyId: "ak",
        accessKeySecret: "sk",
        regionId: "cn-hangzhou",
        signName: "CoreKG",
        templateCode: "SMS_1",
      },
    });

    expect(called?.searchParams.get("Action")).toBe("SendSms");
    expect(called?.searchParams.get("PhoneNumbers")).toBe("13800000000");
    expect(called?.searchParams.get("TemplateCode")).toBe("SMS_1");
    expect(called?.searchParams.get("SignName")).toBe("CoreKG");
    expect(called?.searchParams.get("TemplateParam")).toBe(JSON.stringify({ code: "123456" }));
    expect(called?.searchParams.get("Signature")).toBeTruthy();
  });
});

describe("smtp email", () => {
  it("sends the code through the injected mailer", async () => {
    const sent: MailOptions[] = [];
    const sender = createSmtpEmailSender(async (options) => {
      sent.push(options);
    });

    await sender.sendVerifyCode({
      email: "to@example.com",
      code: "654321",
      config: {
        addr: "smtp.example.com:465",
        username: "u",
        password: "p",
        nickname: "CoreKG",
        from: "no-reply@example.com",
      },
    });

    expect(sent[0]).toEqual({
      from: '"CoreKG" <no-reply@example.com>',
      to: "to@example.com",
      subject: "CoreKG 验证码",
      text: "验证码：654321，5 分钟内有效。",
    });
  });
});
