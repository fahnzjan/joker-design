import type { NextRequest } from "next/server";

// Same-origin transport only. The Go service owns the upstream URL and credential.
async function forward(request: NextRequest) {
  const path = new URL(request.url).pathname.slice("/api/mira".length);
  const post = request.method === "POST";
  const exportRoute = post
    ? path === "/video-exports"
    : /^\/video-exports\/[a-f0-9]{48}(?:\/download)?$/.test(path);
  const subtitlePreview = post && path === "/subtitle-preview";
  const videoRoute =
    subtitlePreview ||
    exportRoute ||
    (post
      ? /^\/videos(?:\/import|\/[a-f0-9]{48}\/(?:export|trim|extract|reshoot|subtitles))?$/.test(
          path,
        )
      : /^\/(?:video-models|videos(?:\/[a-f0-9]{48}(?:\/(?:source|timing|waveform)|\/(?:frames|sheets)\/\d{1,4})?)?)$/.test(
          path,
        ));
  if (
    !videoRoute &&
    (post
      ? !/^\/(login|register|logout|workspace(\/assets)?|images\/(generations|edits))$/.test(path)
      : !/^\/(session|models|presets|workspace(\/assets\/[a-f0-9]{64})?|tasks\/[A-Za-z0-9_-]+)$/.test(
          path,
        ))
  ) {
    return new Response(null, { status: 404 });
  }
  const site = request.headers.get("sec-fetch-site");
  if (
    (site && site !== "same-origin" && site !== "none") ||
    (post && request.headers.get("x-mira-request") !== (videoRoute ? "video" : "image"))
  ) {
    return new Response(null, { status: 403 });
  }
  const backend = process.env.MIRA_BACKEND_URL || "http://127.0.0.1:8787";
  const headers = new Headers();
  if (videoRoute && (path.endsWith("/source") || path.endsWith("/download"))) {
    const range = request.headers.get("range");
    if (range && /^bytes=\d+-\d*$/.test(range)) headers.set("Range", range);
  }
  if (path.startsWith("/workspace")) {
    headers.set("X-Mira-User", request.headers.get("x-mira-user") ?? "");
  }
  if (path === "/workspace" && !post) {
    const revision = request.headers.get("x-mira-revision");
    if (revision && /^\d+$/.test(revision)) headers.set("X-Mira-Revision", revision);
  }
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
    const destination = new URL(backend.replace(/\/+$/, "") + path);
    if (!post && path === "/videos") {
      const ids = request.nextUrl.searchParams.get("ids");
      if (ids !== null) destination.searchParams.set("ids", ids);
    }
    if (path === "/presets") {
      for (const key of ["page", "page_size"]) {
        const value = request.nextUrl.searchParams.get(key);
        if (value !== null) destination.searchParams.set(key, value);
      }
    }
    const response = await fetch(destination, init);
    const outgoing = new Headers({
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    if (response.ok && subtitlePreview) {
      outgoing.set("Content-Type", "image/png");
      outgoing.set("X-Content-Type-Options", "nosniff");
    } else if (
      response.ok &&
      videoRoute &&
      /\/(source|waveform|export|download|extract|(?:frames|sheets)\/\d+)$/.test(path)
    ) {
      if (exportRoute) outgoing.set("Content-Disposition", 'attachment; filename="timeline.mp4"');
      outgoing.set(
        "Content-Type",
        path.endsWith("/waveform")
          ? "application/octet-stream"
          : path.includes("/frames/")
            ? "image/png"
            : path.includes("/sheets/")
              ? "image/jpeg"
              : path.endsWith("/extract")
                ? "application/zip"
                : "video/mp4",
      );
      for (const name of ["accept-ranges", "content-range", "content-length"]) {
        const value = response.headers.get(name);
        if (value) outgoing.set(name, value);
      }
      outgoing.set("X-Content-Type-Options", "nosniff");
    } else if (response.ok && !post && path.startsWith("/workspace/assets/")) {
      if (request.nextUrl.searchParams.has("preview")) {
        const { imagePreview } = await import("../image-preview");
        return await imagePreview(response, request.nextUrl.searchParams);
      }
      outgoing.set(
        "Content-Type",
        response.headers.get("content-type") ?? "application/octet-stream",
      );
      outgoing.set("X-Content-Type-Options", "nosniff");
    }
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
      {
        error: {
          message: videoRoute
            ? "视频服务连接中断，请先核对任务列表。"
            : "图片服务未启动或连接中断，请稍后重试。",
        },
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
export { forward as GET, forward as POST };
