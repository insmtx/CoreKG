import { createHmac, randomBytes } from "node:crypto";
import type { SmsSender } from "../ports.js";

const ENDPOINT = "https://dysmsapi.aliyuncs.com/";

/** RFC 3986 encoding required by the Aliyun RPC signature. */
function percentEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/\+/g, "%20")
    .replace(/\*/g, "%2A")
    .replace(/%7E/g, "~");
}

export function createAliyunSmsSender(): SmsSender {
  return {
    async sendVerifyCode({ phone, code, config }) {
      const params: Record<string, string> = {
        AccessKeyId: config.accessKeyId,
        Action: "SendSms",
        Format: "JSON",
        PhoneNumbers: phone,
        RegionId: config.regionId,
        SignName: config.signName,
        SignatureMethod: "HMAC-SHA1",
        SignatureNonce: randomBytes(16).toString("hex"),
        SignatureVersion: "1.0",
        TemplateCode: config.templateCode,
        TemplateParam: JSON.stringify({ code }),
        Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        Version: "2017-05-25",
      };
      const canonical = Object.keys(params)
        .sort()
        .map((key) => `${percentEncode(key)}=${percentEncode(params[key] as string)}`)
        .join("&");
      const stringToSign = `GET&${percentEncode("/")}&${percentEncode(canonical)}`;
      const signature = createHmac("sha1", `${config.accessKeySecret}&`)
        .update(stringToSign)
        .digest("base64");

      const response = await fetch(`${ENDPOINT}?${canonical}&Signature=${percentEncode(signature)}`);
      if (!response.ok) {
        throw new Error(`aliyun sms failed: ${response.status}`);
      }
      const body = (await response.json()) as { Code?: string };
      if (body.Code !== "OK") {
        throw new Error(`aliyun sms rejected: ${body.Code ?? "unknown"}`);
      }
    },
  };
}
