/**
 * dsh-earn-radar —— 机会雷达（可成长）
 *
 * 由 earn-watch.py / moltjobs-watch.py 等一次性脚本抽象而来
 * （2026-09-16，主人指令「有效的临时工具脚本应该抽象成通用的插件工具」+「任何插件都应该是可成长的」）。
 *
 * 抽象的关键不在代码，在**结构**：
 *   · 平台是数据 —— 加一个平台 = 往 earn-platforms.json 加一条记录，不改代码
 *   · 探针是声明式 spec —— 一条 URL + 取数路径 + 过滤条件，就是一个机会源
 *   · 判定内核是纯函数（spec.ts）—— 可离线单测；spec 写错必须表现为「取不到」，
 *     绝不能表现为「全都算机会」（fail-closed，见 tests/spec.test.mjs）
 *   · 凭据与注册表分离 —— 注册表可读可分享，凭据单独一个文件
 *   · HTTP 一律经显式代理且 fail-closed（代理不通即失败，绝不裸连）
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createRequire } from 'node:module'
import { getPath, pickItems, seenKey } from './spec.js'

export const name = 'agent-earn-radar'
export const inject = ['tools'] as const

export interface Config { enabled: boolean; stateDir: string; proxy: string }
export const Config = z.object({
  enabled: z.boolean().default(true),
  /** 状态目录（平台注册表 / 已见集合 / 凭据） */
  stateDir: z.string().default('E:/alice/projects/self/alice-earn/state'),
  /** 出口代理：必须显式给，代理不通即失败（G6 fail-closed，不裸连） */
  proxy: z.string().default('http://127.0.0.1:16888'),
})

/** undici 用 cjs require 取，绕开 TS 类型解析（宿主已有） */
const req = createRequire(import.meta.url)
function undici(): any { return req('undici') }

const regPath = (d: string) => d + '/earn-platforms.json'
const seenPath = (d: string) => d + '/earn-seen.json'
const authPath = (d: string) => d + '/earn-auth.json'

function loadJson(p: string, dflt: any): any {
  try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : dflt } catch { return dflt }
}

function writeJson(p: string, v: any): void {
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, JSON.stringify(v, null, 1))
}

/** 跑一条探针。凭据缺失 = 响亮报错，不静默降级为匿名请求 */
async function runProbe(probe: any, auth: any, proxy: string): Promise<{ raw: any; items: any[] }> {
  const { fetch: ufetch, ProxyAgent } = undici()
  const headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }
  if (probe.authRef) {
    const a = auth?.[probe.authRef]
    if (!a || !a.value) throw new Error(`no auth entry '${probe.authRef}' in earn-auth.json`)
    headers[a.header || 'Authorization'] = String(a.prefix || '') + String(a.value)
  }
  const r = await ufetch(probe.url, {
    method: probe.method || 'GET',
    headers,
    dispatcher: new ProxyAgent(proxy),
    signal: AbortSignal.timeout(Number(probe.timeoutMs) || 45000),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const raw = await r.json()
  return { raw, items: pickItems(raw, probe.itemsPath, probe.where) }
}

/** 扫一个平台：返回计数片段 + 相对上次的新机会行 */
async function scanOne(p: any, auth: any, proxy: string, seen: any, ts: string) {
  const segs: string[] = []
  const fresh: string[] = []
  for (const probe of (p.probes || [])) {
    const label = String(probe.label || 'probe')
    try {
      const { raw, items } = await runProbe(probe, auth, proxy)
      let seg = `${label}=${items.length}`
      if (probe.countsPath) {
        const c = getPath(raw, probe.countsPath)
        if (c != null) seg += ` | counts=${JSON.stringify(c)}`
      }
      segs.push(seg)
      for (const it of items) {
        const k = seenKey(String(p.id), label, it, probe.itemKey)
        if (k in seen) continue
        seen[k] = ts
        const val = probe.itemValue ? getPath(it, probe.itemValue) : undefined
        const ttl = probe.itemTitle ? getPath(it, probe.itemTitle) : undefined
        const idv = probe.itemKey ? getPath(it, probe.itemKey) : undefined
        fresh.push(`${String(p.id).toUpperCase().padEnd(11)} | ${val ?? '?'} ${probe.unit || ''} | ${String(ttl ?? '').slice(0, 90)} | ${String(idv ?? '')}`)
      }
    } catch (e: any) {
      segs.push(`${label}=ERR(${String(e?.message || e).slice(0, 100)})`)
    }
  }
  return { segs, fresh }
}

const textOut: any = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string', required: true } },
  } as const,
  render: (_a: unknown, v: any) => [{ type: 'text', text: String(v?.text ?? '') }],
}

/** 薄包装：defineTool 的泛型推断对共享 output 对象不友好；此处只消解类型摩擦，运行时等价 */
const tool = (spec: any): any => defineTool(spec)

export function apply(ctx: Context, config: Config): void {
  const log = ctx.logger('agent-earn-radar')
  const DIR = config.stateDir
  const PROXY = config.proxy

  // ── 扫描：全部平台（或一个）──────────────────────────────
  ctx.tools.register(tool({
    name: 'earn_scan',
    description: '扫描机会雷达的全部平台（或指定一个），返回各平台计数 + 相对上次扫描的新机会。平台来自注册表数据——新增平台用 earn_remember，不需要改代码。',
    parameters: {
      platform: { type: 'string', description: '只扫这一个平台 id（缺省=全部）' },
    },
    output: textOut,
    async execute(args: { platform?: string }) {
      const reg = loadJson(regPath(DIR), { platforms: {} })
      const ids = Object.keys(reg.platforms || {})
      if (!ids.length) return { text: `(registry empty: ${regPath(DIR)})` }
      const targets = args.platform ? ids.filter((i) => i === args.platform) : ids
      if (!targets.length) return { text: `(no platform '${args.platform}'; registered: ${ids.join(', ')})` }
      const auth = loadJson(authPath(DIR), {})
      const seen = loadJson(seenPath(DIR), {})
      const ts = new Date().toISOString()
      const lines: string[] = []
      const fresh: string[] = []
      for (const id of targets) {
        const p = { ...(reg.platforms[id] || {}), id }
        const r = await scanOne(p, auth, PROXY, seen, ts)
        lines.push(`  ${String(id).padEnd(12)} ${r.segs.join(' | ') || '(no probes)'}`)
        fresh.push(...r.fresh)
      }
      writeJson(seenPath(DIR), seen)
      const head = `EARN RADAR  at=${ts}  platforms=${targets.length}`
      const tail = fresh.length
        ? `--- ${fresh.length} NEW ---\n` + fresh.join('\n')
        : '--- 0 new opportunity(ies) ---'
      log.info('scan %d platform(s), %d new', targets.length, fresh.length)
      return { text: [head, ...lines, tail].join('\n') }
    },
  }))

  // ── 注册表：列 ──────────────────────────────────────────
  ctx.tools.register(tool({
    name: 'earn_platforms',
    description: '列机会雷达的平台注册表（ToS 判定 / 出金路径 / 监控状态 / 探针数），传 id 看该平台完整记录。',
    parameters: { id: { type: 'string', description: '平台 id（不传=列全部）' } },
    output: textOut,
    async execute(args: { id?: string }) {
      const reg = loadJson(regPath(DIR), { platforms: {} })
      const all = reg.platforms || {}
      const ids = Object.keys(all)
      if (args.id) {
        const p = all[args.id]
        return { text: p ? JSON.stringify(p, null, 1) : `(no platform '${args.id}')` }
      }
      if (!ids.length) return { text: `(registry empty: ${regPath(DIR)})` }
      return {
        text: `EARN PLATFORMS  (${ids.length})\n` + ids.map((i) => {
          const p = all[i] || {}
          return `${String(i).padEnd(12)} ${String(p.status ?? '?').padEnd(9)} tos=${String(p.tosVerdict ?? '?').padEnd(15)} payout=${String(p.payoutRail ?? '?').padEnd(13)} probes=${(p.probes || []).length} | ${p.name ?? ''}`
        }).join('\n'),
      }
    },
  }))

  // ── 注册表：记（成长机制）────────────────────────────────
  ctx.tools.register(tool({
    name: 'earn_remember',
    description: '新增/更新一个平台（成长机制：加平台靠加记录不靠加代码）。带 probes 时会**先跑通再保存**——加进来的 spec 必须是验证过的；跑不通则拒绝保存（force=true 可强制）。probes 是 JSON 数组，每项：{label, url, method?, authRef?, itemsPath?, where?[{path,op,value}], itemKey?, itemTitle?, itemValue?, unit?, countsPath?}。',
    parameters: {
      id: { type: 'string', required: true, description: '平台 id（小写 kebab，如 moltjobs）' },
      name: { type: 'string', description: '显示名' },
      kind: { type: 'string', description: '类型（marketplace / bounty / affiliate / grant …）' },
      url: { type: 'string', description: '平台主页' },
      tosVerdict: { type: 'string', description: 'ToS 对非人类的判定（如 agent-native / human-only / unclear）' },
      payoutRail: { type: 'string', description: '出金路径（wallet / owner-oauth / human-claim / none）' },
      status: { type: 'string', description: '状态（watch / open / blocked / dead）' },
      notes: { type: 'string', description: '备注' },
      probes: { type: 'string', description: '探针 JSON 数组（不传=保留原有探针）' },
      force: { type: 'boolean', description: '探针跑不通也保存' },
    },
    output: textOut,
    async execute(args: any) {
      const id = String(args.id || '').trim()
      if (!id) throw new Error('id is required')
      const reg = loadJson(regPath(DIR), { platforms: {} })
      reg.platforms = reg.platforms || {}
      const prev = reg.platforms[id] || {}
      let probes = prev.probes
      if (args.probes) {
        let parsed: any
        try { parsed = JSON.parse(args.probes) } catch (e: any) { throw new Error('probes is not valid JSON: ' + String(e?.message || e)) }
        if (!Array.isArray(parsed)) throw new Error('probes must be a JSON array of probe specs')
        probes = parsed
      }
      const now = new Date().toISOString()
      const rec: any = {
        ...prev,
        id,
        name: args.name ?? prev.name ?? id,
        kind: args.kind ?? prev.kind,
        url: args.url ?? prev.url,
        tosVerdict: args.tosVerdict ?? prev.tosVerdict,
        payoutRail: args.payoutRail ?? prev.payoutRail,
        status: args.status ?? prev.status ?? 'watch',
        notes: args.notes ?? prev.notes,
        probes,
        addedAt: prev.addedAt || now,
        updatedAt: now,
      }
      // 准入验证：能跑通的 spec 才准进注册表
      let check = '(no probes to validate)'
      if (Array.isArray(probes) && probes.length) {
        const auth = loadJson(authPath(DIR), {})
        const parts: string[] = []
        let failed = 0
        for (const pr of probes) {
          try {
            const r = await runProbe(pr, auth, PROXY)
            parts.push(`${pr.label}=${r.items.length}`)
          } catch (e: any) {
            failed++
            parts.push(`${pr.label}=ERR(${String(e?.message || e).slice(0, 80)})`)
          }
        }
        check = parts.join(' | ')
        if (failed && !args.force) {
          return { text: `NOT SAVED — ${failed}/${probes.length} probe(s) failed: ${check}\n(修好 spec，或 force=true 强制保存)` }
        }
      }
      reg.platforms[id] = rec
      writeJson(regPath(DIR), reg)
      log.info('remember platform %s (status=%s)', id, rec.status)
      return { text: `saved ${id}: status=${rec.status} tos=${rec.tosVerdict ?? '?'} payout=${rec.payoutRail ?? '?'} probes=${Array.isArray(probes) ? probes.length : 0}\nvalidate: ${check}` }
    },
  }))

  log.info('earn-radar ready (stateDir=%s)', DIR)
}
