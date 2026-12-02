import { objectNameMatcher } from "./researchBudget.ts";
type Source = Record<string, any>;
export function usableAlias(name:string) {
  return !/(?:[\p{Script=Latin}\p{Script=Cyrillic}][\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]|[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}][\p{Script=Latin}\p{Script=Cyrillic}])/u.test(name);
}
export function discoverAliases(sources: Source[], names: string[]) {
  const words = (s: string) =>
    s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const anchors = new Set(names.flatMap(words).filter((w) => w.length >= 4));
  const known = new Set(names.map((n) => words(n).join(" ")));
  const found = new Map<string, { name: string; hosts: Set<string>; wiki: boolean }>();
  for (const row of sources) {
    let host: string;
    try {
      host = new URL(row.source_url).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    const wiki = host.endsWith(".wikipedia.org") && objectNameMatcher(names)(row.source_title || "");
    const text = (row.source_title || "") + "\n" +
      (wiki ? String(row.source_text || row.source_excerpt || "").slice(0, 1600) : "");
    for (const line of text.split(/[\n|:]/)) {
      for (
        const m of line.matchAll(
          /\b(?:\p{Lu}[\p{L}’'-]+\s+)(?:(?:of|de|du|des|la|le|the|del|da|do|di|der|am|an|in|et|and|\p{Lu}[\p{L}’'-]+)\s+){0,6}\p{Lu}[\p{L}’'-]+/gu,
        )
      ) {
        const name = m[0].replace(/^(?:Category:|Archnet Site |The )/, "").trim();
        const parts = words(name), key = parts.join(" ");
        if (
          !usableAlias(name) || /\p{Ll}\p{Lu}|Wikipedia|Wikimedia|FoundationCapacity/u.test(name) ||
          /^[^ ]+ in [^ ]+$/i.test(name) || parts.length < 2 || known.has(key) || !parts.some((w) =>
            anchors.has(w)
          ) || parts.every((w) => anchors.has(w))
        ) continue;
        const item = found.get(key) || { name, hosts: new Set<string>(), wiki: false };
        item.hosts.add(host);
        item.wiki ||= wiki;
        found.set(key, item);
      }
    }
  }
  return [...found.values()].filter((x) => x.hosts.size >= 2 || x.wiki).sort((a, b) =>
    b.hosts.size - a.hosts.size
  ).slice(0, 8).map((x) => x.name);
}
export function relevantCount(rows: Source[], names: string[]) {
  const matches = objectNameMatcher(names);
  return rows.filter((r) =>
    matches([r.source_title, r.source_excerpt, r.source_text].filter(Boolean).join(" "))
  ).length;
}
