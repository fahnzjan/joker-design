import type { NextRequest } from "next/server";

// Same-origin transport only. The Go service owns the upstream URL and credential.
async function forward(request: NextRequest) {
  const path = new URL(request.url).pathname.slice("/api/mira".length);
  const post = request.method === "POST";
  if (
    post
      ? !/^\/(login|register|logout|images\/(generations|edits))$/.test(path)
      : !/^\/(session|models|tasks\/[A-Za-z0-9_-]+)$/.test(path)
  ) {
    return new Response(null, { status: 404 });
  }
  const site = request.headers.get("sec-fetch-site");
  if (
    (site && site !== "same-origin" && site !== "none") ||
    (post && request.headers.get("x-mira-request") !== "image")
  ) {
    return new Response(null, { status: 403 });
  }
  const backend = process.env.MIRA_BACKEND_URL || "http://127.0.0.1:8787";
  const headers = new Headers();
  const cookieName = "mira_session";
  const session = request.cookies.get(cookieName)?.value;
  if (session && /^[a-f0-9]{48}$/.test(session)) headers.set("Cookie", cookieName + "=" + session);
  if (post) headers.set("Content-Type", request.headers.get("content-type") || "");
  const init: RequestInit & { duplex: "half" } = {
    method: request.method,
    signal: request.signal,
    redirect: "error",
    cache: "no-store",
    duplex: "half",
    body: post ? request.body : undefined,
    headers,
  };
  try {
    const response = await fetch(backend.replace(/\/+$/, "") + path, init);
    const outgoing = new Headers({
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    const cookie = response.headers.get("set-cookie");
    if (["/login", "/logout", "/register"].includes(path) && cookie?.startsWith(cookieName + "=")) {
      const secure =
        request.nextUrl.protocol === "https:" ||
        request.headers.get("x-forwarded-proto") === "https";
      outgoing.set("Set-Cookie", cookie + (secure ? "; Secure" : ""));
    }
    return new Response(response.body, {
      status: response.status,
      headers: outgoing,
    });
  } catch {
    return Response.json(
      { error: { message: "图片服务未启动或连接中断，请稍后重试。" } },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
export { forward as GET, forward as POST };
