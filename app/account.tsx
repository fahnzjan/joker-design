"use client";

import { useEffect, useState } from "react";
import { imageAPI } from "./models";

export type User = { id: string; name: string; admin: boolean; disabled: boolean };
type Session = { user: User | null; setup: boolean };

export async function api<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(imageAPI + path, {
    signal,
    method: body ? "POST" : "GET",
    cache: "no-store",
    redirect: "error",
    headers: body ? { "Content-Type": "application/json", "X-Mira-Request": "image" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !path.endsWith("/login"))
      window.dispatchEvent(new Event("mira-session"));
    throw new Error(data?.error?.message || "请求失败，请重试。");
  }
  return data;
}

export function useSession() {
  const [session, setSession] = useState<Session>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let version = 0;
    function refresh() {
      const id = ++version;
      api<Session>("/session")
        .then((value) => {
          if (id !== version) return;
          setSession(value);
          setProblem("");
        })
        .catch(() => {
          if (id !== version) return;
          setProblem("无法连接账号服务，请检查 Go 后台。");
          setSession((prev) => prev ?? { user: null, setup: false });
        });
    }
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("mira-session", refresh);
    return () => {
      version++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("mira-session", refresh);
    };
  }, []);
  async function logout() {
    try {
      await api("/logout", {});
      window.dispatchEvent(new Event("mira-session"));
    } catch {
      setProblem("退出失败，请重试。");
    }
  }
  return { session, logout, problem };
}

export function Login({ mode }: { mode: "login" | "register" }) {
  const registration = mode === "register";
  const action = registration ? "注册并登录" : "登录";
  const path = "/" + mode;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="account-form"
      onSubmit={async (event) => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(event.currentTarget));
        setBusy(true);
        setError("");
        try {
          await api(path, data);
          window.dispatchEvent(new Event("mira-session"));
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "提交失败，请重试。");
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        用户名
        <input name="name" autoComplete="username" maxLength={40} required />
      </label>
      <label>
        密码
        <input
          name="password"
          type="password"
          autoComplete={registration ? "new-password" : "current-password"}
          minLength={registration ? 10 : undefined}
          required
          placeholder={registration ? "至少 10 位" : "输入密码"}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={busy}>
        {busy ? "处理中…" : action}
      </button>
    </form>
  );
}
