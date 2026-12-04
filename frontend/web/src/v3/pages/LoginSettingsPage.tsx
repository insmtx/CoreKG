import { useEffect, useState, type FormEvent } from "react";
import {
  ApiError,
  createLoginSetting,
  deleteLoginSetting,
  listLoginSettings,
  updateLoginSetting,
  type LoginSettingRow,
} from "../api";

const PRIMARY_FLAGS = [
  ["is_enable_password", "密码登录"],
  ["is_enable_email", "邮箱验证码"],
  ["is_enable_phone", "短信验证码"],
  ["allow_register", "允许注册"],
] as const;

const ADVANCED_FLAGS = [
  ["is_enable_wechat", "微信网页/公众号"],
  ["is_enable_wechatcom", "企业微信"],
] as const;

interface Form {
  domain_name: string;
  path: string;
  title: string;
  image_url: string;
  app_id: string;
  app_id_com: string;
  agent_id: string;
  github_client_id: string;
  login_url: string;
  wechat_web_secret: string;
  wechat_com_secret: string;
  github_client_secret: string;
  wechat_token: string;
  wechat_aes_key: string;
  is_enable_password: string;
  is_enable_email: string;
  is_enable_phone: string;
  is_enable_wechat: string;
  is_enable_wechatcom: string;
  allow_register: string;
}

const EMPTY: Form = {
  domain_name: location.hostname,
  path: "",
  title: "",
  image_url: "",
  app_id: "",
  app_id_com: "",
  agent_id: "",
  github_client_id: "",
  login_url: "",
  wechat_web_secret: "",
  wechat_com_secret: "",
  github_client_secret: "",
  wechat_token: "",
  wechat_aes_key: "",
  is_enable_password: "true",
  is_enable_email: "true",
  is_enable_phone: "false",
  is_enable_wechat: "false",
  is_enable_wechatcom: "false",
  allow_register: "false",
};

function toForm(row: LoginSettingRow): Form {
  return {
    ...EMPTY,
    domain_name: row.domainName,
    path: row.path ?? "",
    title: row.title ?? "",
    image_url: row.imageUrl ?? "",
    app_id: row.appId ?? "",
    app_id_com: row.appIdCom ?? "",
    agent_id: row.agentId ?? "",
    github_client_id: row.githubClientId ?? "",
    login_url: row.loginUrl ?? "",
    is_enable_password: String(row.isEnablePassword),
    is_enable_email: String(row.isEnableEmail),
    is_enable_phone: String(row.isEnablePhone),
    is_enable_wechat: String(row.isEnableWechat),
    is_enable_wechatcom: String(row.isEnableWechatcom),
    allow_register: String(row.allowRegister),
  };
}

function toPayload(form: Form): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    domain_name: form.domain_name.trim(),
    path: form.path.trim() === "" ? null : form.path.trim(),
    title: form.title.trim() === "" ? null : form.title.trim(),
    image_url: form.image_url.trim() === "" ? null : form.image_url.trim(),
    app_id: form.app_id.trim() === "" ? null : form.app_id.trim(),
    app_id_com: form.app_id_com.trim() === "" ? null : form.app_id_com.trim(),
    agent_id: form.agent_id.trim() === "" ? null : form.agent_id.trim(),
    github_client_id:
      form.github_client_id.trim() === "" ? null : form.github_client_id.trim(),
    login_url: form.login_url.trim() === "" ? null : form.login_url.trim(),
  };
  for (const [key] of [...PRIMARY_FLAGS, ...ADVANCED_FLAGS]) {
    payload[key] = form[key as keyof Form] === "true";
  }
  const secretKeys = [
    "wechat_web_secret",
    "wechat_com_secret",
    "github_client_secret",
    "wechat_token",
    "wechat_aes_key",
  ] as const;
  for (const key of secretKeys) {
    if (form[key].trim() !== "") {
      payload[key] = form[key];
    }
  }
  return payload;
}

export function LoginSettingsPage() {
  const [rows, setRows] = useState<LoginSettingRow[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      setRows((await listLoginSettings()).items);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "加载失败");
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  function set(field: keyof Form, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      const payload = toPayload(form);
      if (editingId === null) {
        await createLoginSetting(payload);
      } else {
        await updateLoginSetting(editingId, payload);
      }
      setEditingId(null);
      setForm(EMPTY);
      await refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "保存失败");
    }
  }

  async function remove(id: string) {
    await deleteLoginSetting(id);
    if (editingId === id) {
      setEditingId(null);
      setForm(EMPTY);
    }
    await refresh();
  }

  return (
    <div>
      <h1>登录配置</h1>
      <table>
        <thead>
          <tr>
            <th>域名</th>
            <th>路径</th>
            <th>标题</th>
            <th>状态</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>{row.domainName}</td>
              <td>{row.path ?? "/"}</td>
              <td>{row.title ?? "—"}</td>
              <td>{row.status}</td>
              <td>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(row.id);
                    setForm(toForm(row));
                  }}
                >
                  编辑
                </button>
                <button type="button" onClick={() => void remove(row.id)}>
                  删除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>{editingId === null ? "新增配置" : "编辑配置"}</h2>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          域名
          <input
            required
            value={form.domain_name ?? ""}
            onChange={(event) => set("domain_name", event.target.value)}
          />
        </label>
        <label>
          路径前缀
          <input
            value={form.path ?? ""}
            onChange={(event) => set("path", event.target.value)}
          />
        </label>
        <label>
          标题
          <input value={form.title ?? ""} onChange={(event) => set("title", event.target.value)} />
        </label>
        <label>
          Logo 地址
          <input
            value={form.image_url ?? ""}
            onChange={(event) => set("image_url", event.target.value)}
          />
        </label>
        <label>
          登录后跳转
          <input
            value={form.login_url ?? ""}
            onChange={(event) => set("login_url", event.target.value)}
          />
        </label>
        {PRIMARY_FLAGS.map(([key, label]) => (
          <label key={key} className="inline">
            <input
              type="checkbox"
              checked={form[key as keyof Form] === "true"}
              onChange={(event) => set(key, String(event.target.checked))}
            />
            {label}
          </label>
        ))}
        <details className="advanced">
          <summary>高级设置（第三方登录，通常不需要）</summary>
          {[
            ["app_id", "App ID"],
            ["app_id_com", "企业微信 App ID"],
            ["agent_id", "Agent ID"],
            ["github_client_id", "GitHub Client ID"],
          ].map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                value={form[key as keyof Form] ?? ""}
                onChange={(event) => set(key as keyof Form, event.target.value)}
              />
            </label>
          ))}
          {ADVANCED_FLAGS.map(([key, label]) => (
            <label key={key} className="inline">
              <input
                type="checkbox"
                checked={form[key as keyof Form] === "true"}
                onChange={(event) => set(key, String(event.target.checked))}
              />
              {label}
            </label>
          ))}
          {(
            [
              ["wechat_web_secret", "微信网页 Secret"],
              ["wechat_com_secret", "企业微信 Secret"],
              ["github_client_secret", "GitHub Client Secret"],
              ["wechat_token", "微信 Token"],
              ["wechat_aes_key", "微信 AES Key"],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              {label}（留空不变）
              <input
                type="password"
                value={form[key] ?? ""}
                onChange={(event) => set(key, event.target.value)}
              />
            </label>
          ))}
        </details>
        <button type="submit">保存</button>
        {editingId !== null && (
          <button
            type="button"
            onClick={() => {
              setEditingId(null);
              setForm(EMPTY);
            }}
          >
            取消
          </button>
        )}
        {error !== null && <p className="error">{error}</p>}
      </form>
    </div>
  );
}
