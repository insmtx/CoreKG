import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, bootstrap, fetchBootstrapStatus } from "../api";

export function BootstrapPage() {
  const navigate = useNavigate();
  const [checked, setChecked] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [orgName, setOrgName] = useState("");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchBootstrapStatus()
      .then((status) => {
        setInitialized(status.initialized);
        setChecked(true);
      })
      .catch(() => setChecked(true));
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await bootstrap({
        org_name: orgName,
        admin_email: adminEmail,
        admin_password: adminPassword,
        // Login resolves settings by hostname, so the setting must be created for it too.
        domain_name: location.hostname,
        ...(adminName.trim() === "" ? {} : { admin_name: adminName }),
      });
      navigate("/login");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "初始化失败");
    }
  }

  if (!checked) {
    return <main className="panel">加载中…</main>;
  }
  if (initialized) {
    return (
      <main className="panel">
        <h1>已初始化</h1>
        <p>
          系统已经创建过组织，请直接 <a href="/login">登录</a>。
        </p>
      </main>
    );
  }

  return (
    <main className="panel">
      <h1>初始化</h1>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          组织名称
          <input required value={orgName} onChange={(event) => setOrgName(event.target.value)} />
        </label>
        <label>
          管理员名称
          <input value={adminName} onChange={(event) => setAdminName(event.target.value)} />
        </label>
        <label>
          管理员邮箱
          <input
            required
            type="email"
            value={adminEmail}
            onChange={(event) => setAdminEmail(event.target.value)}
          />
        </label>
        <label>
          管理员密码
          <input
            required
            type="password"
            minLength={8}
            value={adminPassword}
            onChange={(event) => setAdminPassword(event.target.value)}
          />
        </label>
        <button type="submit">创建</button>
        {error !== null && <p className="error">{error}</p>}
      </form>
    </main>
  );
}
