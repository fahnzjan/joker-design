import { useEffect, useRef, useState } from "react";
import { Check, RefreshCw } from "lucide-react";
import { listModels, preferredModel, type Model } from "./models";

export function ConnectionSettings({
  current,
  currentModel,
  apply,
  problem,
}: {
  current: Model[];
  currentModel: string;
  apply: (models: Model[], model: string) => void;
  problem: string;
}) {
  const [models, setModels] = useState(current);
  const [selected, setSelected] = useState(currentModel);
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
      setSelected(preferredModel(items, selected).id);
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
        if (models.length && !loading) apply(models, selected);
      }}
    >
      <p>模型由网站统一提供。在线生成会将提示词和参考图发送至图片服务。</p>
      <div className="model-settings">
        <div className="address-heading">
          <span>生图模型{models.length > 0 && " · " + models.length}</span>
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
            {models.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
                {item.label !== item.id && " · " + item.id}
              </option>
            ))}
          </select>
        )}
        {error && <p role="alert">{error}</p>}
        {models.length > 0 && !models.find((item) => item.id === selected)?.image && (
          <output>无法确认该模型能否输出图片，请核实后再应用。</output>
        )}
      </div>
      {models.length > 0 && (
        <button className="primary" disabled={loading}>
          <Check size={17} />
          应用设置
        </button>
      )}
      <button type="button" className="secondary" onClick={() => apply([], "")}>
        使用本地预览
      </button>
    </form>
  );
}
