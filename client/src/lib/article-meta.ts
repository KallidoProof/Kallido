export function setArticleMeta(title: string, description: string, path: string, socialTitle = title) {
  const url = new URL(path, "https://kallido.xyz").href;
  document.title = title;
  for (const [key, content] of Object.entries({ description, "og:title": socialTitle, "og:description": description, "og:url": url, "og:type": "article" })) {
    const attr = key.startsWith("og:") ? "property" : "name";
    const tag = document.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`) ?? document.createElement("meta");
    tag.setAttribute(attr, key);
    tag.content = content;
    if (!tag.isConnected) document.head.append(tag);
  }
  const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]') ?? document.createElement("link");
  link.rel = "canonical";
  link.href = url;
  if (!link.isConnected) document.head.append(link);
}
