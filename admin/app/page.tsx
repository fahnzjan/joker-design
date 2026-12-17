"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, KeyRound, Users, Plus, X, Pencil, RefreshCw } from "lucide-react";
import { AdminLogin, api, useAdminSession, type User } from "./account";

const studioURL = process.env.NEXT_PUBLIC_STUDIO_URL || "http://localhost:3000";

type Model = { id: string; supported_endpoint_types?: string[] };
type Token = { id: string; name: string; disabled: boolean; models: Model[] };
type Overview = { tokens: Token[]; users: User[] };
type Edit = { kind: "令牌"; item?: Token } | { kind: "用户"; item?: User };

export default function AdminPage() {
  const { session, logout, problem } = useAdminSession();
  const user = session?.user;
  return (
    <div className="admin-shell">
      <div className="admin-bar">
        <a href={studioURL}>
          <ArrowLeft size={16} />
          返回创作
        </a>
        <strong>
          Mira AI <span>/</span> 管理后台
        </strong>
        {user && <button onClick={logout}>退出登录</button>}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {!session ? (
        <p>正在连接…</p>
      ) : !user ? (
        <div className="admin-login">
          <h2>{session.setup ? "初始化管理后台" : "管理员登录"}</h2>
          <AdminLogin setup={session.setup} />
        </div>
      ) : user.admin ? (
        <Dashboard key={user.id} name={user.name} />
      ) : (
        <div className="admin-login">
          <h2>需要管理员权限</h2>
          <p>当前账号为普通用户，请返回创作或退出后切换账号。</p>
        </div>
      )}
    </div>
  );
}

function Dashboard({ name }: { name: string }) {
  const [data, setData] = useState<Overview>();
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  const [tokens, showTokens] = useState(true);
  const [edit, setEdit] = useState<Edit>();
  useEffect(() => {
    let active = true;
    api<Overview>("/admin")
      .then((value) => {
        if (active) {
          setData(value);
          setError("");
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [revision]);
  useEffect(() => {
    function refresh() {
      reload((n) => n + 1);
    }
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const total = new Set(
    data?.tokens.filter((t) => !t.disabled).flatMap((t) => t.models.map((m) => m.id)),
  ).size;
  return (
    <>
      <div className="admin-title">
        <div>
          <p>管理员 · {name}</p>
          <h2>{tokens ? "令牌管理" : "用户管理"}</h2>
        </div>
        <button
          className="primary"
          onClick={() => setEdit(tokens ? { kind: "令牌" } : { kind: "用户" })}
        >
          <Plus size={17} />
          {tokens ? "添加令牌" : "创建用户"}
        </button>
      </div>
      <div className="admin-tabs">
        <button aria-pressed={tokens} onClick={() => showTokens(true)}>
          <KeyRound size={16} />
          令牌 {data?.tokens.length}
        </button>
        <button
          aria-pressed={!tokens}
          onClick={() => {
            showTokens(false);
            reload((n) => n + 1);
          }}
        >
          <Users size={16} />
          用户 {data?.users.length}
        </button>
      </div>
      {error && (
        <p role="alert">
          {error} <button onClick={() => reload((n) => n + 1)}>重试</button>
        </p>
      )}
      {data && (
        <>
          <p>
            {tokens
              ? "已提供 " +
                total +
                " 个在线模型。同名模型按下方顺序匹配首个已启用且支持该操作的令牌。"
              : "在创作页注册的用户会自动加入此列表。停用账号或重设密码将结束该账号的所有会话。"}
          </p>
          <div className="admin-list">
            {tokens
              ? data.tokens.map((item) => (
                  <div key={item.id}>
                    <div>
                      <strong>{item.name}</strong>
                      <Status disabled={item.disabled} />
                      {item.id === "default" && <small>服务端配置</small>}
                      <div className="model-tags">
                        {item.models.map((m) => (
                          <span key={m.id}>{m.id}</span>
                        ))}
                      </div>
                    </div>
                    <button className="secondary" onClick={() => setEdit({ kind: "令牌", item })}>
                      <Pencil size={14} />
                      编辑
                    </button>
                  </div>
                ))
              : data.users.map((item) => (
                  <div key={item.id}>
                    <div>
                      <strong>{item.name}</strong>
                      <Status disabled={item.disabled} />
                      <small>{item.admin ? "管理员" : "普通用户"}</small>
                    </div>
                    {!item.admin && (
                      <button className="secondary" onClick={() => setEdit({ kind: "用户", item })}>
                        <Pencil size={14} />
                        编辑
                      </button>
                    )}
                  </div>
                ))}
            {tokens && !data.tokens.length && <p>暂无令牌，添加后可为用户提供在线模型。</p>}
          </div>
        </>
      )}
      {edit && (
        <Editor
          edit={edit}
          close={() => setEdit(undefined)}
          saved={() => {
            setEdit(undefined);
            reload((n) => n + 1);
          }}
        />
      )}
    </>
  );
}

function Status({ disabled }: { disabled: boolean }) {
  return <small className={disabled ? "" : "enabled"}>{disabled ? "已停用" : "启用中"}</small>;
}

function Editor({ edit, close, saved }: { edit: Edit; close: () => void; saved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { item, kind } = edit;
  const token = kind === "令牌";
  const initial = edit.kind === "令牌" ? (edit.item?.models ?? []) : [];
  const [choices, setChoices] = useState(initial);
  const [selected, setSelected] = useState(initial.map((m) => m.id));
  const [manual, setManual] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = (item ? "编辑" : token ? "添加" : "创建") + kind;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }
  function merge(models: Model[]) {
    const map = new Map(choices.map((m) => [m.id, m]));
    for (const m of models) map.set(m.id, m);
    setChoices([...map.values()]);
  }
  function add() {
    const ids = manual.split(/[\s,，]+/).filter(Boolean);
    merge(ids.filter((id) => !choices.some((m) => m.id === id)).map((id) => ({ id })));
    setSelected([...new Set([...selected, ...ids])]);
    setManual("");
  }
  return (
    <dialog
      className="admin-editor"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const common = { id: item?.id, name: form.get("name"), disabled: !form.has("enabled") };
          void run(async () => {
            if (token) {
              if (manual.trim()) throw new Error("请先点击「加入」确认手动输入的模型。");
              await api("/admin/tokens", {
                ...common,
                key: secret,
                models: choices.filter((m) => selected.includes(m.id)),
              });
            } else await api("/admin/users", { ...common, password: secret });
            saved();
          });
        }}
      >
        <div className="admin-title">
          <h2>{title}</h2>
          <button type="button" disabled={busy} aria-label="关闭" onClick={close}>
            <X size={19} />
          </button>
        </div>
        <fieldset disabled={busy}>
          <label>
            {token ? "令牌名称" : "用户名"}
            <input
              name="name"
              autoComplete="off"
              required
              maxLength={40}
              defaultValue={item?.name}
            />
          </label>
          {item?.id === "default" ? (
            <p>默认密钥由 Go 服务端配置，可在此调整开放的模型。</p>
          ) : (
            <label>
              {token ? "API 令牌" : item ? "重设密码" : "密码"}
              <input
                type="password"
                autoComplete="new-password"
                required={!item}
                minLength={token ? 1 : 10}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={item ? "留空保留原值" : token ? "输入上游密钥" : "至少 10 位"}
              />
            </label>
          )}
          {token && (
            <>
              <div className="admin-line">
                <strong>开放模型 · {selected.length}</strong>
                <button
                  type="button"
                  onClick={() =>
                    run(async () => {
                      const list = await api<Model[]>("/admin/discover", {
                        id: item?.id,
                        key: secret,
                      });
                      if (!list.length) throw new Error("未获取到模型，可以手动添加。");
                      merge(list);
                    })
                  }
                >
                  <RefreshCw size={14} />
                  获取模型
                </button>
              </div>
              {choices.length > 0 && (
                <div className="model-choices">
                  {choices.map((m) => (
                    <label key={m.id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(m.id)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, m.id]
                              : selected.filter((id) => id !== m.id),
                          )
                        }
                      />
                      {m.id}
                    </label>
                  ))}
                </div>
              )}
              <div className="admin-line">
                <input
                  aria-label="模型 ID"
                  placeholder="手动输入模型 ID，逗号分隔"
                  value={manual}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      add();
                    }
                  }}
                  onChange={(e) => setManual(e.target.value)}
                />
                <button type="button" className="secondary" onClick={add}>
                  加入
                </button>
              </div>
            </>
          )}
          <label>
            <input type="checkbox" name="enabled" defaultChecked={!item?.disabled} />
            启用{kind}
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="admin-line">
            {token && item && item.id !== "default" && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (window.confirm("删除令牌「" + item.name + "」？关联的任务将无法继续查询。"))
                    void run(async () => {
                      await api("/admin/remove", { id: item.id });
                      saved();
                    });
                }}
              >
                删除令牌
              </button>
            )}
            <button className="primary">{busy ? "处理中…" : "保存"}</button>
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}
