import registry from "./sourceAuthority.json" with {type:"json"};
type Row = Record<string, unknown>;
export function sourceWeight(row: Row, sites: string[] = []) {
  let host = "";
  try { host = new URL(String(row.source_url || row.url)).hostname.toLowerCase(); } catch { /* Books may have no URL. */ }
  for (const rule of registry.rules) {
    if (rule.domains.some(domain => host === domain || host.endsWith("." + domain)) ||
        rule.providers?.includes(String(row.source_provider)) ||
        rule.entityTypes?.includes(String(row.entity_type)) ||
        (rule.officialArchitectSite && sites.some(site=>{try {const h=new URL(site).hostname.toLowerCase().replace(/^www\./,"");return host===h||host.endsWith("."+h)} catch{return false}}))) return rule.weight;
  }
  return registry.defaultWeight;
}
