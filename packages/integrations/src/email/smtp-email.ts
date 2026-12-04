import { createTransport } from "nodemailer";
import type { EmailSender, Mailer, MailOptions, SmtpConfig } from "../ports.js";

export function createSmtpEmailSender(mail?: Mailer): EmailSender {
  return {
    async sendVerifyCode({ email, code, config }) {
      const options: MailOptions = {
        from: `"${config.nickname}" <${config.from}>`,
        to: email,
        subject: `${config.nickname} 验证码`,
        text: `验证码：${code}，5 分钟内有效。`,
      };
      if (mail !== undefined) {
        await mail(options);
        return;
      }
      await sendWithSmtp(config, options);
    },
  };
}

async function sendWithSmtp(config: SmtpConfig, options: MailOptions): Promise<void> {
  const [host, portText] = config.addr.split(":");
  if (host === undefined || portText === undefined) {
    throw new Error("invalid smtp addr, expected host:port");
  }
  const port = Number(portText);
  const transport = createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user: config.username, pass: config.password },
  });
  await transport.sendMail(options);
}
