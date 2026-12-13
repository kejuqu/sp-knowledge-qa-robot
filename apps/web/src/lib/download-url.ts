/**
 * 在 Supabase Storage 签名 URL 上追加下载文件名。
 *
 * 注意：不要把 download 文件名传给 storage-js 的 createSignedUrl({ download })，
 * 因为 storage-js 先用 URLSearchParams 编码参数后，又对整串 URL 调用了 encodeURI，
 * 会把 % 二次编码成 %25，导致中文文件名在浏览器/桌面端另存为时显示为 %E4%B8%9A...。
 */
export function withDownloadFilename(signedUrl: string, filename: string): string {
  const url = new URL(signedUrl);
  url.searchParams.set("download", filename.replace(/[\r\n]/g, ""));
  return url.href;
}
