import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

import { loadPlan, workspace } from '../plugins/codex-subcontract/scripts/files.mjs';
import {
  proposal,
  decide,
  advance,
  status,
  merge,
} from '../plugins/codex-subcontract/scripts/dispatch.mjs';

const catalog = {
  provider: 'fixture',
  model: 'one',
  effort: 'high',
  models: [
    { model: 'one', efforts: ['low', 'high'], defaultEffort: 'low' },
    { model: 'two', efforts: ['low'], defaultEffort: 'low' },
  ],
};
function fixture(t, n = 2) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '契约 测试-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.codex', 'contracts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'shared.ts'), '共享接口');
  fs.writeFileSync(path.join(dir, 'demo.md'), '目标与验收');
  const workers = Array.from({ length: n }, (_, i) => ({
    name: 'part-' + i,
    task: '任务' + i,
    files: ['src/' + i + '.ts'],
  }));
  const doc = { title: '审批测试', parallel: 4, read: ['shared.ts'], workers };
  function load() {
    fs.writeFileSync(path.join(dir, 'demo.json'), JSON.stringify(doc));
    return loadPlan(root, 'demo');
  }
  return { root, workers, doc, load, plan: load() };
}
test('重复名称、大小写冲突、穿越、目录别名、保留路径和共享写入被拦截', (t) => {
  const { workers, load } = fixture(t);
  workers[1].name = 'part-0';
  assert.throws(load);
  workers[1].name = 'b';
  for (const file of [
    'SRC/0.ts',
    'src',
    '../escape',
    'C:/external',
    'secret:stream',
    'a\\b',
    '.codex/config.toml',
    '.env.local',
    'NUL',
    'shared.ts',
  ]) {
    workers[1].files = [file];
    assert.throws(load, file);
  }
});
test('文件可见范围、编辑与发布冲突', (t) => {
  const { root, plan } = fixture(t);
  const a = workspace(plan, plan.team[0]);
  assert.equal(a.call('read_file', { path: 'shared.ts' }), '共享接口');
  assert.throws(() => a.call('write_file', { path: 'shared.ts', content: '禁止' }));
  assert.throws(() => a.call('read_file', { path: 'src/1.ts' }));
  a.call('write_file', { path: 'src/0.ts', content: 'abc' });
  a.call('edit_file', { path: 'src/0.ts', before: 'bc', after: '$&' });
  assert.equal(a.call('search_files', { query: 'a$&' }).length, 1);
  assert.equal(fs.existsSync(path.join(root, 'src/0.ts')), false);
  assert.deepEqual(a.publish(), ['src/0.ts']);
  const b = workspace(plan, plan.team[1]);
  b.call('write_file', { path: 'src/1.ts', content: 'new' });
  fs.writeFileSync(path.join(root, 'src/1.ts'), '别人修改');
  assert.throws(b.publish, /外部修改/);
  assert.equal(fs.readFileSync(path.join(root, 'src/1.ts'), 'utf8'), '别人修改');
});
function instance(t, n = 2) {
  const { root, plan } = fixture(t, n);
  const args = { root, id: 'demo', parent: '11111111-1111-1111-1111-111111111111', models: catalog.models };
  const view = proposal(args);
  const message = '同意在当前会话派发子智能体 demo #' + view.code;
  return { args, plan, view, message };
}
test('未批准、其他对话、错误审批、重复审批、已拒绝均不可派发', (t) => {
  const { args, view, message } = instance(t);
  assert.throws(() => advance({ ...args, slots: 2 }));
  assert.throws(() => decide({ ...args, message: '同意' }));
  assert.throws(() => decide({ ...args, message, parent: 'other' }));
  assert.throws(() => decide({ ...args, message: message + ' [["one","high",[1,1]]]' }));
  assert.throws(() => decide({ ...args, message: message + ' [["one","max",[2]]]' }));
  assert.throws(() => decide({ ...args, message: message + ' [["one","high",[1]]]', models: [] }));
  assert.equal(decide({ ...args, message: '拒绝契约 demo #' + view.code }).phase, 'rejected');
  assert.throws(() => decide({ ...args, message }));
  assert.deepEqual(advance({ ...args, slots: 2 }).launch, []);
});
test('过期、重新生成和快照变化不会沿用旧审批', (t) => {
  const { args, message } = instance(t);
  const old = Date.now;
  try {
    Date.now = () => old() + 901000;
    assert.throws(() => decide({ ...args, message }), /过期/);
  } finally {
    Date.now = old;
  }
  proposal(args);
  assert.throws(() => decide({ ...args, message }));
  const b = instance(t);
  fs.writeFileSync(path.join(b.args.root, 'shared.ts'), '外部修改');
  assert.throws(() => decide({ ...b.args, message: b.message }), /文件已变化/);
});
test('默认继承与自选模型，空闲名额，重复回执，部分失败', (t) => {
  const { args, message } = instance(t, 3);
  decide({ ...args, message: message + ' [["two","low",[2]]]' });
  const [one, two] = advance({ ...args, slots: 2 }).launch;
  assert.equal(one.args.fork_turns, 'none');
  assert(!('model' in one.args));
  assert(!('reasoning_effort' in one.args));
  assert.equal(two.args.model, 'two');
  assert.equal(two.args.reasoning_effort, 'low');
  assert.throws(() => merge(args));
  const event = { taskName: one.args.task_name, phase: 'failed', report: '测试失败' };
  const [three] = advance({ ...args, slots: 1, events: [event] }).launch;
  assert.equal(three.name, 'part-2');
  assert.deepEqual(advance({ ...args, slots: 3, events: [event] }).launch, []);
  assert.throws(() => advance({ ...args, events: [{ ...event, taskName: 'unknown' }] }));
  const state = status(args);
  for (const [i, row] of [two, three].entries()) {
    const dir = path.join(args.root, state.stage, row.name, 'src');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, i + 1 + '.ts'), '交付');
  }
  const events = [two, three].map((w) => ({ taskName: w.args.task_name, phase: 'done', report: '完成' }));
  assert.equal(advance({ ...args, events }).phase, 'ready_to_merge');
  assert.equal(merge(args).phase, 'partial');
  assert.equal(fs.readFileSync(path.join(args.root, 'src/1.ts'), 'utf8'), '交付');
  assert.throws(() => merge(args));
});
test('128 人分批，通知释放名额，最后才集成', (t) => {
  const { args, message } = instance(t, 128);
  decide({ ...args, message });
  const executed = new Set();
  let s = advance({ ...args, slots: 8 });
  for (let i = 0; i < 32; i++) {
    assert.equal(s.launch.length, 4);
    const events = s.launch.map(({ name, args: child }) => {
      assert(!executed.has(child.task_name));
      executed.add(child.task_name);
      const dir = path.join(args.root, s.stage, name, 'src');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name.split('-')[1] + '.ts'), name);
      return { taskName: child.task_name, phase: 'done', report: '完成' };
    });
    assert(!fs.existsSync(path.join(args.root, 'src/0.ts')));
    s = advance({ ...args, events, slots: 8 });
  }
  assert.equal(s.phase, 'ready_to_merge');
  assert.equal(executed.size, 128);
  assert.equal(merge(args).counts.completed, 128);
  assert.equal(fs.readFileSync(path.join(args.root, 'src/127.ts'), 'utf8'), 'part-127');
});
test('执行期间修改原文件阻止发布', (t) => {
  const { args, message } = instance(t, 1);
  decide({ ...args, message });
  const s = advance({ ...args, slots: 1 });
  advance({ ...args, events: [{ taskName: s.launch[0].args.task_name, phase: 'done' }] });
  fs.mkdirSync(path.join(args.root, 'src'));
  fs.writeFileSync(path.join(args.root, 'src/0.ts'), '用户改动');
  assert.throws(() => merge(args), /文件已变化/);
  assert.equal(fs.readFileSync(path.join(args.root, 'src/0.ts'), 'utf8'), '用户改动');
});
test('缺失交付和失败任务不能发布暂存内容', (t) => {
  const { args, message } = instance(t);
  decide({ ...args, message });
  const s = advance({ ...args, slots: 2 });
  advance({ ...args, events: s.launch.map(({ args: a }) => ({ taskName: a.task_name, phase: 'done' })) });
  assert.equal(merge(args).phase, 'failed');
});
