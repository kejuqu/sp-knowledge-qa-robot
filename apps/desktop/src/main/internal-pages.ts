import { randomBytes } from "node:crypto";
import { isSafeRelativePath } from "./deeplink";

export const INTERNAL_SCHEME = "kqa-app";
export type InternalPage = "loading" | "login" | "error";

/** Build the auth-center sign-in URL that hands the session back to the desktop client. */
export function buildBrowserLoginUrl(authAppUrl: string, nextPath: string): string {
  const safeNext = isSafeRelativePath(nextPath) ? nextPath : "/chat";
  const loginUrl = new URL("/signin", authAppUrl);
  loginUrl.searchParams.set("client", "desktop");
  loginUrl.searchParams.set("next", safeNext);
  return loginUrl.href;
}

/** Build a standard-scheme kqa-app:// URL (avoids opaque data: URL popup/preload restrictions). */
export function internalPageUrl(page: InternalPage, params: Record<string, string> = {}): string {
  const url = new URL(`${INTERNAL_SCHEME}://${page}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.href;
}

export function isInternalPageUrl(targetUrl: string): boolean {
  return targetUrl.startsWith(`${INTERNAL_SCHEME}://`);
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"]/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch,
  );
}

const CSP = "default-src 'none'; style-src 'unsafe-inline'";

const LOADING_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#64748b;background:#fff}.spinner{width:20px;height:20px;border:2px solid #e2e8f0;border-top-color:#334155;border-radius:50%;animation:s .8s linear infinite;margin-right:10px}@keyframes s{to{transform:rotate(360deg)}}</style></head><body><div class="spinner"></div>正在加载…</body></html>`;

function renderErrorHtml(detail: string): string {
  const nonce = randomBytes(16).toString("base64url");
  const csp = `${CSP}; script-src 'nonce-${nonce}'`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#334155;background:#fff;gap:12px}p{color:#64748b;white-space:pre-wrap;text-align:center;max-width:70%}</style></head><body><strong>页面加载失败</strong><p>${escapeHtml(detail)}</p><button id="retry">重试</button><script nonce="${nonce}">document.getElementById("retry").addEventListener("click",()=>location.reload());</script></body></html>`;
}

/**
 * Render the built-in unauthenticated screen. Invokes the preload bridge over IPC so the main
 * process opens the system browser directly, and surfaces any failure inline on the card.
 */
export function renderLoginHtml(authAppUrl: string, nextPath: string): string {
  const safeNext = isSafeRelativePath(nextPath) ? nextPath : "/chat";
  const loginUrl = buildBrowserLoginUrl(authAppUrl, safeNext);
  const nonce = randomBytes(16).toString("base64url");
  const csp = `${CSP}; script-src 'nonce-${nonce}'`;
  const target = JSON.stringify(safeNext).replace(/</g, "\\u003c");
  const shareUrl = JSON.stringify(loginUrl).replace(/</g, "\\u003c");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>:root{color-scheme:light;--bg:oklch(0.984 0.001 17.2);--fg:oklch(0.22 0.035 158);--muted-fg:oklch(0.49 0.025 158);--card:oklch(1 0.012 158 / 0.88);--border:oklch(0.84 0.035 158 / 0.72);--primary:oklch(0.49 0.13 158 / 0.86);--primary-fg:oklch(0.99 0.01 155)}@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:oklch(0.145 0 0);--fg:oklch(0.985 0 0);--muted-fg:oklch(0.76 0.035 158);--card:oklch(0.205 0 0);--border:oklch(0.75 0.06 158 / 0.2);--primary:oklch(0.68 0.14 158 / 0.86);--primary-fg:oklch(0.16 0.025 158)}}body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--fg);background:var(--bg)}.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:36px;width:320px;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,.04)}h1{font-size:20px;margin:0 0 8px}p{color:var(--muted-fg);margin:0 0 24px;line-height:1.6}button{width:100%;padding:10px 16px;border:0;border-radius:8px;background:oklch(0.49 0.13 158 / 0.86);background:var(--primary);color:var(--primary-fg);font-size:14px;cursor:pointer}button:hover{filter:brightness(0.95)}button:disabled{opacity:.6;cursor:wait}#login-status{margin:14px 0 0;font-size:12px;min-height:18px}.copy-wrap{position:relative;display:inline-block;margin-top:12px}#copy-login-link{width:auto;padding:2px 4px;background:none;border:0;color:var(--muted-fg);font-size:12px;text-decoration:underline;text-underline-offset:3px}#copy-login-link:hover{filter:none;color:var(--fg)}#copy-tooltip{position:absolute;left:50%;bottom:calc(100% + 8px);transform:translateX(-50%) translateY(4px);padding:4px 10px;border-radius:6px;background:var(--fg);color:var(--bg);font-size:12px;white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .15s ease,transform .15s ease}#copy-tooltip::after{content:"";position:absolute;top:100%;left:50%;transform:translateX(-50%);border:4px solid transparent;border-top-color:var(--fg)}#copy-tooltip.show{opacity:1;transform:translateX(-50%) translateY(0)}</style></head><body><div class="card"><h1>企业知识问答助手</h1><p>需要登录后才能使用，点击按钮将在系统浏览器中打开登录页。</p><button id="login-btn" type="button">在浏览器中登录</button><p id="login-status" role="status"></p><div class="copy-wrap"><button id="copy-login-link" type="button">没反应？复制登录链接手动打开</button><span id="copy-tooltip" role="tooltip">已复制成功</span></div></div><script nonce="${nonce}">(()=>{const btn=document.getElementById("login-btn"),copy=document.getElementById("copy-login-link"),tooltip=document.getElementById("copy-tooltip"),status=document.getElementById("login-status");let timer;if(!window.desktop||typeof window.desktop.openBrowserLogin!=="function"){status.textContent="桌面桥接未加载，请重启客户端";return}btn.addEventListener("click",async()=>{btn.disabled=true;status.textContent="正在打开系统浏览器…";try{const res=await window.desktop.openBrowserLogin(${target});status.textContent=res.ok?"已发送打开请求，若浏览器未弹出请点下方复制链接":"打开失败："+(res.error||"未知错误")}catch(err){status.textContent="调用失败："+String(err)}finally{btn.disabled=false}});copy.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(${shareUrl});status.textContent="";tooltip.classList.add("show");clearTimeout(timer);timer=setTimeout(()=>tooltip.classList.remove("show"),2000)}catch{tooltip.classList.remove("show");status.textContent="复制失败，请检查浏览器是否被无头进程占用"}})})();</script></body></html>`;
}

/** Protocol handler for kqa-app:// pages served inside the desktop shell. */
export function renderInternalPage(requestUrl: string, authAppUrl: string): Response {
  const url = new URL(requestUrl);
  let html: string;
  switch (url.hostname) {
    case "login":
      html = renderLoginHtml(authAppUrl, url.searchParams.get("next") ?? "/chat");
      break;
    case "loading":
      html = LOADING_HTML;
      break;
    case "error":
      html = renderErrorHtml(url.searchParams.get("detail") ?? "未知错误");
      break;
    default:
      return new Response("Not Found", { status: 404 });
  }
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}
