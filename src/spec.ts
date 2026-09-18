/**
 * 声明式探针的纯函数内核 —— 与 HTTP/IO 完全解耦。
 *
 * 为什么单独一层：这个插件的「成长」靠的是**加数据**（往注册表里加一条平台记录），
 * 而数据里的 where/itemsPath 一旦写错，后果不是报错而是**静默算错**（少报/多报机会）。
 * 所以判定逻辑必须可离线单测 —— spec 引擎自己得先是对的。
 */

export type Where = { path: string; op: string; value?: unknown }

/** 点路径取值：'a.b.c' → obj.a.b.c（任一层缺失即返回 undefined，不抛） */
export function getPath(obj: unknown, path?: string): unknown {
  if (!path) return obj
  let cur: any = obj
  for (const key of path.split('.')) {
    if (cur == null) return undefined
    cur = cur[key]
  }
  return cur
}

/**
 * 条件求值（全部条件须同时成立）。**未知 op 一律判否**（fail-closed）：
 * spec 写错时必须表现为「取不到」，绝不能表现为「全都算机会」。
 */
export function matchWhere(item: unknown, where?: Where[]): boolean {
  if (!where || !where.length) return true
  for (const c of where) {
    const v = getPath(item, c.path)
    const t: any = c.value
    switch (c.op) {
      case 'eq': if (v !== t) return false; break
      case 'neq': if (v === t) return false; break
      case 'in': if (!(Array.isArray(t) && t.includes(v))) return false; break
      case 'startsWith': if (!String(v ?? '').startsWith(String(t))) return false; break
      case 'notStartsWith': if (String(v ?? '').startsWith(String(t))) return false; break
      case 'gt': if (!(Number(v) > Number(t))) return false; break
      case 'lt': if (!(Number(v) < Number(t))) return false; break
      case 'contains': if (!String(v ?? '').includes(String(t))) return false; break
      case 'exists': if (v == null) return false; break
      default: return false
    }
  }
  return true
}

/** 从响应里取出候选数组（itemsPath 缺省 = 响应体自身即数组），再按 where 过滤 */
export function pickItems(raw: unknown, itemsPath?: string, where?: Where[]): unknown[] {
  const all = itemsPath ? getPath(raw, itemsPath) : raw
  if (!Array.isArray(all)) return []
  return all.filter((it) => matchWhere(it, where))
}

/** 稳定的见闻键：同一平台同一探针下同一件的身份（用于「新机会」去重） */
export function seenKey(platformId: string, label: string, item: unknown, itemKey?: string): string {
  const id = itemKey ? getPath(item, itemKey) : undefined
  return `${platformId}/${label}/${String(id ?? JSON.stringify(item)).slice(0, 120)}`
}
