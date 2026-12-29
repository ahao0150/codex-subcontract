import fs from 'node:fs';

import { randomUUID, createHash } from 'node:crypto';
import { ensure, loadPlan, read, resolveFile, resultPath, workspace } from './files.mjs';

const inherit = '跟随主会话';
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const tag = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const now = () => Date.now();
const reviewPath = (id) => '.codex/contracts/' + id + '.review.json';
function atomic(file, value) {
  const tmp = file + '.' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: 'wx' });
  fs.renameSync(tmp, file);
}
function runLocked(root, id, fn) {
  const lock = resultPath(root, id) + '.lock';
  const fd = fs.openSync(lock, 'wx');
  try {
    return fn();
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
function catalog(routes = []) {
  ensure(Array.isArray(routes), '需要当前会话的模型列表');
  const seen = new Set();
  return [
    { model: inherit, efforts: ['继承'], defaultEffort: '继承' },
    ...routes.map(({ model, efforts, defaultEffort }) => {
      ensure(typeof model === 'string' && tag.test(model) && !seen.has(model), '重复或无效模型');
      seen.add(model);
      ensure(
        Array.isArray(efforts) &&
          efforts.length &&
          efforts.every((e) => typeof e === 'string' && tag.test(e)),
        '推理强度无效',
      );
      ensure(!defaultEffort || efforts.includes(defaultEffort), '默认强度无效');
      return { model, efforts: [...new Set(efforts)], defaultEffort: defaultEffort || efforts[0] };
    }),
  ];
}
function validate(models, model, effort) {
  const row = models.find((m) => m.model === model);
  ensure(row && row.efforts.includes(effort), '模型或强度不在当前可选范围 ' + model + ' / ' + effort);
}
function draft(plan, models) {
  return plan.team.map((w) => {
    const model = w.model ?? inherit;
    const effort = w.effort ?? models.find((m) => m.model === model)?.defaultEffort;
    validate(models, model, effort);
    return { name: w.name, model, effort };
  });
}
export function proposal({ root, id, parent, models }) {
  return runLocked(root, id, () => {
    const plan = loadPlan(root, id);
    ensure(!fs.existsSync(plan.result), '此编号已有回执，请查看进度');
    const choices = catalog(models);
    const workers = draft(plan, choices);
    const snapshot = {
      root,
      id,
      parent,
      stamp: plan.stamp,
      models: choices,
      issued: now(),
      nonce: randomUUID(),
    };
    const code = digest(snapshot).slice(0, 20);
    atomic(resolveFile(root, reviewPath(id), true), snapshot);
    return {
      code,
      id,
      parent,
      root,
      title: plan.title,
      contract: plan.contract,
      team: plan.team,
      shared: plan.shared,
      parallel: plan.parallel,
      models: choices,
      state: { phase: 'pending', workers },
    };
  });
}

// 审批消息必须来自当前对话的用户。插件仅校验绑定关系，不把消息文本当作签名。
export function decide({ root, id, parent, message, models }) {
  return runLocked(root, id, () => {
    const file = resultPath(root, id);
    ensure(!fs.existsSync(file), '该契约已处理，不能重复派发');
    const snapshot = JSON.parse(read(root, reviewPath(id), true));
    ensure(
      snapshot?.parent === parent && snapshot.id === id && snapshot.root === root,
      '主会话或项目不匹配',
    );
    const code = digest(snapshot).slice(0, 20);
    const key = id + ' #' + code;
    const reject = message === '拒绝契约 ' + key;
    const prefix = '同意在当前会话派发子智能体 ' + key;
    const state = { id, parent, code, mode: 'native', phase: 'rejected', workers: [], updated: now() };
    if (!reject) {
      ensure(now() - snapshot.issued <= 900000, '审批已过期，请重新展示');
      ensure(message === prefix || message.startsWith(prefix + ' '), '请使用用户提交的完整原始审批消息');
      const plan = loadPlan(root, id);
      ensure(snapshot.stamp === plan.stamp, '契约或文件已变化，请重新展示');
      const approved = draft(plan, snapshot.models);
      const overrides = message === prefix ? [] : JSON.parse(message.slice(prefix.length + 1));
      const used = new Set();
      ensure(Array.isArray(overrides), '选择格式无效');
      for (const [model, effort, indices] of overrides) {
        validate(snapshot.models, model, effort);
        ensure(Array.isArray(indices) && indices.length, '缺少成员编号');
        for (const num of indices) {
          ensure(
            Number.isInteger(num) && num >= 1 && num <= approved.length && !used.has(num),
            '成员编号重复或越界',
          );
          used.add(num);
          Object.assign(approved[num - 1], { model, effort });
        }
      }
      const current = catalog(models);
      state.workers = approved.map((row, index) => {
        ensure(row.model === inherit || used.has(index + 1), '指定模型须由用户在卡片中确认');
        validate(current, row.model, row.effort);
        return { ...row, phase: 'queued' };
      });
      state.phase = 'ready';
      state.stamp = plan.stamp;
      state.parallel = plan.parallel;
      state.stage = 'work/contract-' + id + '-' + code.slice(0, 8);
      ensure(!fs.existsSync(resolveFile(root, state.stage)), '暂存目录冲突，请重新展示');
    }
    fs.writeFileSync(file, JSON.stringify(state, null, 2), { flag: 'wx' });
    return summary(state);
  });
}
function summary(state) {
  const counts = {};
  for (const row of state.workers) counts[row.phase] = (counts[row.phase] || 0) + 1;
  return {
    id: state.id,
    parent: state.parent,
    phase: state.phase,
    counts,
    parallel: state.parallel,
    stage: state.stage,
  };
}
function receipt(root, id, parent) {
  resultPath(root, id);
  const state = JSON.parse(read(root, '.codex/contracts/' + id + '.result.json', true));
  ensure(
    state?.mode === 'native' && state.id === id && state.parent === parent,
    '未找到此主会话的审批回执',
  );
  return state;
}
export function status({ root, id, parent }) {
  const s = receipt(root, id, parent);
  return {
    ...summary(s),
    workers: s.workers.map(({ name, phase, taskName, agent, model, effort, error, changed }) => ({
      name,
      phase,
      taskName,
      agent,
      model,
      effort,
      error,
      changed,
    })),
  };
}
function packet(plan, s, w, i) {
  const task = plan.team[i],
    stage = s.stage + '/' + w.name;
  const taskName = 'w' + s.code.slice(0, 6) + '_' + (i + 1);
  const args = {
    task_name: taskName,
    fork_turns: 'none',
    message: [
      '你是当前 Codex 会话的契约写作者 ' + w.name + '。禁止再委派、联网、提交版本或修改原件。',
      '项目根目录 ' + plan.root + '。先读 .codex/contracts/' + plan.id + '.md。任务 ' + task.task,
      '只读共享文件 ' + JSON.stringify(plan.shared) + '。本人负责 ' + JSON.stringify(task.files) + '。',
      '只向 ' +
        stage +
        '/ 下写入负责文件的完整最终文本，保持相对路径。现有文件可读取，未变化的无需复制。禁止写入其他位置。',
      '按项目规则执行，完成后直接结束并报告成员名、文件、接口与待验收项，不主动发送进度或唤醒消息。',
    ].join('\n'),
  };
  if (w.model !== inherit) {
    args.model = w.model;
    args.reasoning_effort = w.effort;
  }
  return args;
}
// 每次调用只处理此次收到的通知，并按可用名额发放下一批。没有后台任务。
export function advance({ root, id, parent, slots = 0, events = [] }) {
  return runLocked(root, id, () => {
    const file = resultPath(root, id),
      s = receipt(root, id, parent);
    ensure(Number.isSafeInteger(slots) && slots >= 0 && Array.isArray(events), '空闲名额或事件无效');
    if (['rejected', 'completed', 'partial', 'failed', 'finalizing'].includes(s.phase))
      return { ...summary(s), launch: [] };
    const plan = loadPlan(root, id);
    ensure(plan.stamp === s.stamp, '审批后的输入已变化，停止派发和发布');
    for (const event of events) {
      const w = s.workers.find((r) => r.taskName && r.taskName === event.taskName);
      ensure(w, '未知任务标识');
      if (['done', 'failed'].includes(w.phase)) continue;
      ensure(['running', 'done', 'failed'].includes(event.phase), '事件状态无效');
      ensure(!event.agent || !w.agent || w.agent === event.agent, '子智能体标识不匹配');
      if (event.agent) w.agent = event.agent;
      w.phase = event.phase;
      if (event.phase === 'failed') w.error = String(event.report || '未完成').slice(0, 1200);
      if (event.phase === 'done') w.report = String(event.report || '').slice(0, 1200);
    }
    const active = s.workers.filter((w) => ['reserved', 'running'].includes(w.phase)).length;
    let capacity = Math.min(slots, s.parallel - active);
    const launch = [];
    for (const [i, w] of s.workers.entries()) {
      if (capacity <= 0) break;
      if (w.phase !== 'queued') continue;
      const args = packet(plan, s, w, i);
      Object.assign(w, { phase: 'reserved', taskName: args.task_name });
      launch.push({ name: w.name, args });
      capacity--;
    }
    s.phase = s.workers.every((w) => ['done', 'failed'].includes(w.phase)) ? 'ready_to_merge' : 'working';
    s.updated = now();
    atomic(file, s);
    return { ...summary(s), launch };
  });
}
export function merge({ root, id, parent }) {
  return runLocked(root, id, () => {
    const file = resultPath(root, id),
      s = receipt(root, id, parent);
    ensure(s.phase === 'ready_to_merge', '尚未收齐或已经发布');
    const plan = loadPlan(root, id);
    ensure(plan.stamp === s.stamp, '审批后的文件已变化，停止发布');
    const jobs = [];
    for (const [i, w] of s.workers.entries()) {
      if (w.phase !== 'done') continue;
      const spec = plan.team[i],
        draft = workspace(plan, spec);
      try {
        for (const f of spec.files) {
          const text = read(root, s.stage + '/' + w.name + '/' + f);
          if (text !== null) draft.call('write_file', { path: f, content: text });
          else ensure(plan.inputs.get(f) !== null, '缺少交付 ' + f);
        }
        jobs.push([w, draft]);
      } catch (e) {
        w.phase = 'failed';
        w.error = e.message;
      }
    }
    s.phase = 'finalizing';
    atomic(file, s);
    for (const [w, draft] of jobs) {
      try {
        w.changed = draft.publish();
        w.phase = 'completed';
      } catch (e) {
        w.phase = 'failed';
        w.error = e.message;
      }
      atomic(file, s);
    }
    const n = s.workers.filter((w) => w.phase === 'completed').length;
    s.phase = n === 0 ? 'failed' : n === s.workers.length ? 'completed' : 'partial';
    s.updated = now();
    atomic(file, s);
    return status({ root, id, parent });
  });
}
