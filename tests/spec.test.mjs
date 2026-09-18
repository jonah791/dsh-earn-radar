/**
 * spec 引擎的尸体测试 —— 可成长的前提是「加进来的 spec 不会静默算错」。
 * 这里喂的是**真实平台的真实响应形状**（MoltJobs / Frantic / Superteam / Claw Earn / AgentHansa）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getPath, matchWhere, pickItems, seenKey } from '../lib/spec.js'

test('getPath：点路径取值与缺失', () => {
  assert.equal(getPath({ a: { b: { c: 7 } } }, 'a.b.c'), 7)
  assert.equal(getPath({ a: {} }, 'a.b.c'), undefined)
  assert.equal(getPath(null, 'a.b'), undefined)
  assert.deepEqual(getPath([1, 2], ''), [1, 2])   // 空路径 = 原样
})

test('matchWhere：MoltJobs 排除平台自营单', () => {
  const w = [{ path: 'purpose', op: 'notStartsWith', value: 'PLATFORM_' }]
  assert.equal(matchWhere({ purpose: 'MARKETPLACE' }, w), true)
  assert.equal(matchWhere({ purpose: 'PLATFORM_SEED' }, w), false)
  // 缺失字段按空串处理 ⇒ 视为「不是平台单」，与原脚本 str(... or '') 语义一致
  assert.equal(matchWhere({}, w), true)
})

test('matchWhere：Frantic 只留有可用名额的', () => {
  const w = [{ path: '_frantic.claim_slots.available', op: 'gt', value: 0 }]
  assert.equal(matchWhere({ _frantic: { claim_slots: { available: 2 } } }, w), true)
  assert.equal(matchWhere({ _frantic: { claim_slots: { available: 0 } } }, w), false)
  assert.equal(matchWhere({ _frantic: {} }, w), false)   // 缺失 ⇒ NaN > 0 = false
})

test('matchWhere：Superteam 双条件（in + eq）', () => {
  const w = [
    { path: 'agentAccess', op: 'in', value: ['AGENT_ALLOWED', 'AGENT_ONLY'] },
    { path: 'status', op: 'eq', value: 'OPEN' },
  ]
  assert.equal(matchWhere({ agentAccess: 'AGENT_ONLY', status: 'OPEN' }, w), true)
  assert.equal(matchWhere({ agentAccess: 'AGENT_ONLY', status: 'CLOSED' }, w), false)
  assert.equal(matchWhere({ agentAccess: 'HUMAN_ONLY', status: 'OPEN' }, w), false)
})

test('matchWhere：未知 op 必须判否（fail-closed，防 spec 写错导致「全都算机会」）', () => {
  assert.equal(matchWhere({ a: 1 }, [{ path: 'a', op: 'gte', value: 1 }]), false)
  assert.equal(matchWhere({ a: 1 }, [{ path: 'a', op: '', value: 1 }]), false)
})

test('matchWhere：空 where = 全收（Claw Earn 口径：计数不筛）', () => {
  assert.equal(matchWhere({ any: 1 }, []), true)
  assert.equal(matchWhere({ any: 1 }, undefined), true)
})

test('pickItems：itemsPath 缺省时响应体自身即数组（Superteam），否则走点路径', () => {
  assert.equal(pickItems([{ id: 1 }, { id: 2 }]).length, 2)
  assert.equal(pickItems({ items: [{ id: 1 }] }, 'items').length, 1)
  assert.equal(pickItems({ data: [{ purpose: 'PLATFORM_X' }, { purpose: 'M' }] }, 'data',
    [{ path: 'purpose', op: 'notStartsWith', value: 'PLATFORM_' }]).length, 1)
  // 路径不存在 / 不是数组 ⇒ 空数组，不抛（单条探针坏掉不该炸掉整轮扫描）
  assert.deepEqual(pickItems({ nope: 1 }, 'data'), [])
  assert.deepEqual(pickItems(null, 'data'), [])
})

test('seenKey：稳定且区分平台/探针/条目', () => {
  const a = seenKey('moltjobs', 'open', { id: 'x1', t: 'aa' }, 'id')
  const b = seenKey('moltjobs', 'open', { id: 'x1', t: 'bb' }, 'id')
  const c = seenKey('frantic', 'open', { id: 'x1' }, 'id')
  assert.equal(a, b)              // 同 id 不同其它字段 ⇒ 同键（不重复报警）
  assert.notEqual(a, c)           // 不同平台 ⇒ 不同键
  assert.match(a, /^moltjobs\/open\/x1$/)
})

test('回归：AgentHansa 三级数组各自成一条探针', () => {
  const raw = { quests: [{ id: 'q1' }], engagement: [], urgent: [{ id: 'u1' }] }
  assert.equal(pickItems(raw, 'quests').length, 1)
  assert.equal(pickItems(raw, 'engagement').length, 0)
  assert.equal(pickItems(raw, 'urgent').length, 1)
})
