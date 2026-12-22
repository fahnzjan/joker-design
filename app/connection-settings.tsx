import { useEffect, useRef, useState } from "react";
import { Check, RefreshCw } from "lucide-react";
import { listModels, modelsForMode, type Model } from "./models";

export function ConnectionSettings({
  current,
  currentModel,
  edit,
  apply,
  problem,
}: {
  current: Model[];
  currentModel: string;
  edit: boolean;
  apply: (models: Model[], model?: Model) => void;
  problem: string;
}) {
  const [catalog, setModels] = useState(current);
  const models = modelsForMode(catalog, edit);
  const [selected, setSelected] = useState(
    models.some((m) => m.variant === currentModel) ? currentModel : "",
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(problem);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function load() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const items = await listModels(
        AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
      );
      setModels(items);
      const available = modelsForMode(items, edit);
      setSelected(available.find((m) => m.variant === selected)?.variant ?? "");
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : "获取模型失败，请稍后重试。");
    } finally {
      request.current = null;
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!loading)
          apply(
            catalog,
            models.find((m) => m.variant === selected),
          );
      }}
    >
      <p>模型由网站统一提供。在线生成会将提示词和参考图发送至图片服务。</p>
      <div className="model-settings">
        <div className="address-heading">
          <span>
            {edit ? "图生图" : "文生图"}模型{models.length > 0 && " · " + models.length}
          </span>
          <button type="button" disabled={loading} onClick={load}>
            <RefreshCw size={14} className={loading ? "spin" : ""} />
            {loading ? "正在获取" : models.length ? "刷新模型" : "获取模型"}
          </button>
        </div>
        {models.length > 0 && (
          <select
            aria-label="生图模型"
            disabled={loading}
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            {!selected && (
              <option value="" disabled>
                请选择模型
              </option>
            )}
            {models.map((item) => (
              <option key={item.variant} value={item.variant}>
                {item.label}
              </option>
            ))}
          </select>
        )}
        {error && <p role="alert">{error}</p>}
        {!models.length && !error && (
          <output>暂无可用组合，请联系管理员配置{edit ? "图生图" : "文生图"}能力。</output>
        )}
      </div>
      <button className="primary" disabled={loading || !!error || (models.length > 0 && !selected)}>
        <Check size={17} />
        应用设置
      </button>
    </form>
  );
}
