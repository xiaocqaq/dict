export const text = (value) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";
export const field = (data, ...keys) => {
  for (const key of keys)
    if (data?.[key] !== undefined && data[key] !== null) return data[key];
  return "";
};
export function rows(data) {
  if (Array.isArray(data)) return data;
  for (const key of ["list", "records", "content", "contentList", "items"])
    if (Array.isArray(data?.[key])) return data[key];
  return [];
}
export function hasMore(data, list, size) {
  const explicit = field(data, "has_next", "hasNext");
  return typeof explicit === "boolean" ? explicit : list.length === size;
}
export async function request(path, body, timeout = 25000, method) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, {
      method: method || (body === undefined ? "GET" : "POST"),
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("服务返回了无法识别的响应，请重试。");
    }
    const code = Number(result.status ?? response.status);
    if (!response.ok || (result.status !== undefined && code !== 200)) {
      const error = new Error(
        text(
          result.msg || result.error?.message || result.error || result.message,
        ) || `请求失败（${response.status}）`,
      );
      error.status = response.ok ? code : response.status;
      error.login = error.status === 401 || code === 1001;
      error.conflict = result.conflict === true;
      throw error;
    }
    return result;
  } catch (error) {
    if (error.name === "AbortError")
      throw new Error("请求超时，请检查网络后重试。");
    if (error instanceof TypeError)
      throw new Error("无法连接服务器，请检查网络后重试。");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
