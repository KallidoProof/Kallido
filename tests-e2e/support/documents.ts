import { expect, type APIRequestContext } from "@playwright/test";

export const site = "https://kallido.xyz";
export async function fetchText(request: APIRequestContext, path: string, headers?: Record<string, string>) {
  const response = await request.get(path, { headers });
  expect(response.status(), path).toBe(200);
  return response.text();
}

export function internalLinks(html: string) {
  const paths = new Set<string>();
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
    if (!/^(?:\/(?!\/)|https?:\/\/)/.test(href)) continue;
    try {
      const url = new URL(href, site);
      if (url.hostname === "kallido.xyz") paths.add(url.pathname);
    } catch {
      throw new Error("Invalid link " + href);
    }
  }
  return paths;
}

export function staticPage(path: string) {
  return !/^\/(?:api|record|agent)\//.test(path) && !["/anchor", "/settings", "/mcp", "/dashboard"].includes(path);
}
