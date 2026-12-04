import { useEffect, useState, type FormEvent } from "react";
import {
  ApiError,
  createModelProfile,
  createModelProvider,
  deleteModelProfile,
  deleteModelProvider,
  listModelProfiles,
  listModelProviders,
  listModelQuotas,
  listModelUsage,
  putModelQuota,
  testModelProfile,
  type ModelProfileRow,
  type ModelProviderRow,
  type ModelQuotaRow,
  type ModelUsageRow,
} from "../api";

const SCENES = ["qa", "embedding", "rerank", "extraction"] as const;

export function ModelsPage() {
  const [providers, setProviders] = useState<ModelProviderRow[]>([]);
  const [profiles, setProfiles] = useState<ModelProfileRow[]>([]);
  const [quotas, setQuotas] = useState<ModelQuotaRow[]>([]);
  const [usage, setUsage] = useState<ModelUsageRow[]>([]);
  const [probes, setProbes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const [providerName, setProviderName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [secretRef, setSecretRef] = useState("");

  const [providerId, setProviderId] = useState("");
  const [scene, setScene] = useState<string>("qa");
  const [model, setModel] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [priceIn, setPriceIn] = useState("0");
  const [priceOut, setPriceOut] = useState("0");
  const [isPrimary, setIsPrimary] = useState(false);

  const [quotaScene, setQuotaScene] = useState<string>("qa");
  const [monthlyTokens, setMonthlyTokens] = useState("");
  const [monthlyCost, setMonthlyCost] = useState("");
  const [requestsPerMinute, setRequestsPerMinute] = useState("");

  async function refresh() {
    try {
      const [providerList, profileList, quotaList, usageList] = await Promise.all([
        listModelProviders(),
        listModelProfiles(),
        listModelQuotas(),
        listModelUsage(),
      ]);
      setProviders(providerList.items);
      setProfiles(profileList.items);
      setQuotas(quotaList.items);
      setUsage(usageList.items);
      setProviderId((current) => current || (providerList.items[0]?.id ?? ""));
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "加载失败");
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function addProvider(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await createModelProvider({
        name: providerName,
        base_url: baseUrl,
        ...(secretRef === "" ? {} : { secret_ref: secretRef }),
      });
      setProviderName("");
      setBaseUrl("");
      setSecretRef("");
      await refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "创建供应商失败");
    }
  }

  async function addProfile(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await createModelProfile({
        provider_id: providerId,
        scene,
        model,
        dimensions: dimensions === "" ? null : Number(dimensions),
        price_in_per_1k: Number(priceIn),
        price_out_per_1k: Number(priceOut),
        is_primary: isPrimary,
      });
      setModel("");
      setDimensions("");
      await refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "创建档案失败");
    }
  }

  async function probe(profile: ModelProfileRow) {
    try {
      const result = await testModelProfile(profile.id);
      setProbes((current) => ({
        ...current,
        [profile.id]: result.ok
          ? `正常 ${result.latency_ms}ms`
          : `失败：${result.error ?? "未知错误"}`,
      }));
    } catch (caught) {
      setProbes((current) => ({
        ...current,
        [profile.id]: caught instanceof ApiError ? caught.message : "测试失败",
      }));
    }
  }

  async function saveQuota(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await putModelQuota({
        scene: quotaScene,
        monthly_tokens: optionalNumber(monthlyTokens),
        monthly_cost: optionalNumber(monthlyCost),
        requests_per_minute: optionalNumber(requestsPerMinute),
      });
      await refresh();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "保存配额失败");
    }
  }

  return (
    <div>
      <h1>模型管理</h1>
      {error !== null && <p className="error">{error}</p>}

      <h2>供应商</h2>
      <table>
        <thead>
          <tr>
            <th>名称</th>
            <th>类型</th>
            <th>Base URL</th>
            <th>密钥变量</th>
            <th>状态</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {providers.map((provider) => (
            <tr key={provider.id}>
              <td>{provider.name}</td>
              <td>{provider.type}</td>
              <td>{provider.base_url}</td>
              <td>{provider.secret_ref || "-"}</td>
              <td>{provider.status}</td>
              <td>
                <button type="button" onClick={() => void deleteModelProvider(provider.id).then(refresh)}>
                  删除
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={(event) => void addProvider(event)}>
        <label>
          名称
          <input required value={providerName} onChange={(event) => setProviderName(event.target.value)} />
        </label>
        <label>
          Base URL
          <input required value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
        </label>
        <label>
          密钥环境变量
          <input
            placeholder="MODEL_API_KEY"
            value={secretRef}
            onChange={(event) => setSecretRef(event.target.value)}
          />
        </label>
        <button type="submit">新增供应商</button>
      </form>

      <h2>模型档案</h2>
      <table>
        <thead>
          <tr>
            <th>场景</th>
            <th>模型</th>
            <th>维度</th>
            <th>主用</th>
            <th>状态</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {profiles.map((profile) => (
            <tr key={profile.id}>
              <td>{profile.scene}</td>
              <td>{profile.model}</td>
              <td>{profile.dimensions ?? "-"}</td>
              <td>{profile.is_primary ? "是" : "否"}</td>
              <td>{profile.status}</td>
              <td>
                <button type="button" onClick={() => void probe(profile)}>
                  连通性测试
                </button>
                <button type="button" onClick={() => void deleteModelProfile(profile.id).then(refresh)}>
                  删除
                </button>
                {probes[profile.id] !== undefined && <span> {probes[profile.id]}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={(event) => void addProfile(event)}>
        <label>
          供应商
          <select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          场景
          <select value={scene} onChange={(event) => setScene(event.target.value)}>
            {SCENES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label>
          模型
          <input required value={model} onChange={(event) => setModel(event.target.value)} />
        </label>
        <label>
          向量维度
          <input
            type="number"
            min={1}
            value={dimensions}
            onChange={(event) => setDimensions(event.target.value)}
          />
        </label>
        <label>
          输入价/1k
          <input type="number" step="0.000001" value={priceIn} onChange={(event) => setPriceIn(event.target.value)} />
        </label>
        <label>
          输出价/1k
          <input type="number" step="0.000001" value={priceOut} onChange={(event) => setPriceOut(event.target.value)} />
        </label>
        <label>
          主用
          <input type="checkbox" checked={isPrimary} onChange={(event) => setIsPrimary(event.target.checked)} />
        </label>
        <button type="submit">新增档案</button>
      </form>

      <h2>配额</h2>
      <table>
        <thead>
          <tr>
            <th>场景</th>
            <th>月 token</th>
            <th>月费用</th>
            <th>每分钟请求</th>
          </tr>
        </thead>
        <tbody>
          {quotas.map((quota) => (
            <tr key={quota.scene}>
              <td>{quota.scene}</td>
              <td>{quota.monthly_tokens ?? "不限"}</td>
              <td>{quota.monthly_cost ?? "不限"}</td>
              <td>{quota.requests_per_minute ?? "不限"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <form onSubmit={(event) => void saveQuota(event)}>
        <label>
          场景
          <select value={quotaScene} onChange={(event) => setQuotaScene(event.target.value)}>
            {SCENES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label>
          月 token
          <input type="number" min={0} value={monthlyTokens} onChange={(event) => setMonthlyTokens(event.target.value)} />
        </label>
        <label>
          月费用
          <input type="number" min={0} value={monthlyCost} onChange={(event) => setMonthlyCost(event.target.value)} />
        </label>
        <label>
          每分钟请求
          <input
            type="number"
            min={1}
            value={requestsPerMinute}
            onChange={(event) => setRequestsPerMinute(event.target.value)}
          />
        </label>
        <button type="submit">保存配额</button>
      </form>

      <h2>本月用量</h2>
      <table>
        <thead>
          <tr>
            <th>档案</th>
            <th>周期</th>
            <th>调用</th>
            <th>输入 token</th>
            <th>输出 token</th>
            <th>费用</th>
          </tr>
        </thead>
        <tbody>
          {usage.map((row) => (
            <tr key={`${row.profile_id}-${row.period_start}`}>
              <td>{row.profile_id}</td>
              <td>{row.period_start}</td>
              <td>{row.calls}</td>
              <td>{row.tokens_in}</td>
              <td>{row.tokens_out}</td>
              <td>{row.cost}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function optionalNumber(value: string): number | null {
  return value.trim() === "" ? null : Number(value);
}
