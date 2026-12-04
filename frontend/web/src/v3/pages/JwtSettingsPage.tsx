import { useEffect, useState, type FormEvent } from "react";
import {
  ApiError,
  listJwtSettings,
  rotateJwtSetting,
  upsertJwtSetting,
  type JwtSettingRow,
} from "../api";

export function JwtSettingsPage() {
  const [rows, setRows] = useState<JwtSettingRow[]>([]);
  const [issuer, setIssuer] = useState("corekg");
  const [expireSeconds, setExpireSeconds] = useState("1728000");
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    try {
      setRows((await listJwtSettings()).items);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "加载失败");
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await upsertJwtSetting({
        issuer,
        expire_seconds: Number(expireSeconds),
      });
      await refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "保存失败");
    }
  }

  async function rotate(target: string) {
    setError(null);
    try {
      const result = await rotateJwtSetting(target);
      setSecret(result.secret);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "轮换失败");
    }
  }

  return (
    <div>
      <h1>JWT 配置</h1>
      <table>
        <thead>
          <tr>
            <th>Issuer</th>
            <th>有效期（秒）</th>
            <th>受众</th>
            <th>状态</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.issuer}>
              <td>{row.issuer}</td>
              <td>{row.expireSeconds}</td>
              <td>{row.audience}</td>
              <td>{row.status}</td>
              <td>
                <button type="button" onClick={() => void rotate(row.issuer)}>
                  轮换 secret
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {secret !== null && (
        <p className="secret">
          新 secret 只显示一次：<code>{secret}</code>
        </p>
      )}

      <h2>新建 / 更新 issuer</h2>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          Issuer
          <input required value={issuer} onChange={(event) => setIssuer(event.target.value)} />
        </label>
        <label>
          有效期（秒）
          <input
            required
            type="number"
            min={1}
            value={expireSeconds}
            onChange={(event) => setExpireSeconds(event.target.value)}
          />
        </label>
        <button type="submit">保存</button>
        {error !== null && <p className="error">{error}</p>}
      </form>
    </div>
  );
}
