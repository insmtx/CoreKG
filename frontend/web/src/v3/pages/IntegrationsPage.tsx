import { useEffect, useState, type FormEvent } from "react";
import { ApiError, listIntegrations, upsertIntegration, type IntegrationRow } from "../api";

const SMTP_FIELDS = [
  ["addr", "SMTP 地址"],
  ["username", "用户名"],
  ["password", "密码（留空不变）"],
  ["nickname", "发件人名称"],
  ["from", "发件邮箱"],
] as const;

const SMS_FIELDS = [
  ["access_key_id", "AccessKey ID"],
  ["access_key_secret", "AccessKey Secret（留空不变）"],
  ["region_id", "Region ID"],
  ["sign_name", "签名"],
  ["template_code", "模板 Code"],
] as const;

export function IntegrationsPage() {
  const [rows, setRows] = useState<IntegrationRow[]>([]);
  const [smtp, setSmtp] = useState<Record<string, string>>({});
  const [sms, setSms] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      const items = (await listIntegrations()).items;
      setRows(items);
      for (const row of items) {
        const values: Record<string, string> = {};
        for (const [key, value] of Object.entries(row.config)) {
          values[key] = typeof value === "string" ? value : "";
        }
        if (row.kind === "smtp") {
          setSmtp(values);
        }
        if (row.kind === "aliyun_sms") {
          setSms(values);
        }
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "加载失败");
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function save(kind: string, values: Record<string, string>, fields: readonly (readonly [string, string])[]) {
    setError(null);
    const config: Record<string, string> = {};
    for (const [key] of fields) {
      const value = values[key] ?? "";
      if (value !== "" && !value.startsWith("******")) {
        config[key] = value;
      }
    }
    try {
      await upsertIntegration(kind, config);
      await refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "保存失败");
    }
  }

  return (
    <div>
      <h1>集成配置</h1>
      <table>
        <thead>
          <tr>
            <th>类型</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.kind}>
              <td>{row.kind}</td>
              <td>{row.status}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>SMTP 邮件</h2>
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save("smtp", smtp, SMTP_FIELDS);
        }}
      >
        {SMTP_FIELDS.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type={key === "password" ? "password" : "text"}
              value={smtp[key] ?? ""}
              onChange={(event) => setSmtp({ ...smtp, [key]: event.target.value })}
            />
          </label>
        ))}
        <button type="submit">保存 SMTP</button>
      </form>

      <h2>阿里云短信</h2>
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save("aliyun_sms", sms, SMS_FIELDS);
        }}
      >
        {SMS_FIELDS.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type={key === "access_key_secret" ? "password" : "text"}
              value={sms[key] ?? ""}
              onChange={(event) => setSms({ ...sms, [key]: event.target.value })}
            />
          </label>
        ))}
        <button type="submit">保存短信</button>
      </form>

      {error !== null && <p className="error">{error}</p>}
    </div>
  );
}
