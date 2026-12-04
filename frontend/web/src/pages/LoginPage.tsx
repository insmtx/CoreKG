import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  ApiError,
  chooseUin,
  loginWithEmailCode,
  loginWithPassword,
  setToken,
} from "../api";

type Mode = "password" | "email-code";

interface PendingChoice {
  userId: string;
  refreshToken: string;
  uins: Array<{ id: string; name: string }>;
}

export function LoginPage() {
  const navigate = useNavigate();
  const [domain, setDomain] = useState(location.hostname);
  const [mode, setMode] = useState<Mode>("password");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [choice, setChoice] = useState<PendingChoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      const domainName = domain.trim() === "" ? undefined : domain.trim();
      const result =
        mode === "password"
          ? await loginWithPassword({
              username,
              password,
              ...(domainName === undefined ? {} : { domain_name: domainName }),
            })
          : await loginWithEmailCode({
              email: username,
              code,
              ...(domainName === undefined ? {} : { domain_name: domainName }),
            });
      if (result.login_status === "success") {
        setToken(result.jwt_token);
        navigate("/");
      } else if (result.login_status === "choose_uin") {
        setChoice({
          userId: result.user_id,
          refreshToken: result.refresh_token,
          uins: result.uins.map((uin) => ({ id: uin.id, name: uin.name })),
        });
      } else {
        setError("该账号尚未开通公司身份");
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "登录失败");
    }
  }

  async function pick(uinId: string) {
    if (choice === null) {
      return;
    }
    setError(null);
    try {
      const result = await chooseUin({
        user_id: choice.userId,
        refresh_token: choice.refreshToken,
        uin_id: uinId,
      });
      if (result.login_status === "success") {
        setToken(result.jwt_token);
        navigate("/");
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "切换组织失败");
    }
  }

  if (choice !== null) {
    return (
      <main className="panel">
        <h1>选择组织</h1>
        <ul className="choices">
          {choice.uins.map((uin) => (
            <li key={uin.id}>
              <button type="button" onClick={() => void pick(uin.id)}>
                {uin.name}
              </button>
            </li>
          ))}
        </ul>
        {error !== null && <p className="error">{error}</p>}
      </main>
    );
  }

  return (
    <main className="panel">
      <h1>登录</h1>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          域名
          <input value={domain} onChange={(event) => setDomain(event.target.value)} />
        </label>
        <label>
          登录方式
          <select value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
            <option value="password">密码</option>
            <option value="email-code">邮箱验证码</option>
          </select>
        </label>
        <label>
          {mode === "password" ? "邮箱或手机" : "邮箱"}
          <input
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        {mode === "password" ? (
          <label>
            密码
            <input
              required
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
        ) : (
          <label>
            验证码
            <input required value={code} onChange={(event) => setCode(event.target.value)} />
          </label>
        )}
        <button type="submit">登录</button>
        {error !== null && <p className="error">{error}</p>}
      </form>
      <p className="hint">
        首次部署请先访问 <a href="/bootstrap">初始化向导</a>。
      </p>
    </main>
  );
}
