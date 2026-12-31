import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensure, resolveFile } from './files.mjs';
import { proposal, decide, advance, status, merge } from './dispatch.mjs';

export const resource = {
  uri: 'ui://contract-review/v2.0.2.html',
  name: '契约审批',
  mimeType: 'text/html;profile=mcp-app',
};
export function readCard() {
  return fs.readFileSync(new URL('review.html', import.meta.url), 'utf8');
}

// 同一套控件在对话内预览中使用 Shadow DOM，避免修改宿主样式。只从用户点击发送本轮审批消息。
export function inlineCard(view) {
  const html = readCard();
  const style = html
    .split('<style>')[1]
    .split('</style>')[0]
    .replaceAll(':root', ':host')
    .replace(/\bbody\b/g, '.contract-shell');
  const markup = html.split('<body class="embedded">')[1].split('<script>')[0];
  const script = html
    .split('<script>')[1]
    .split('// TRANSPORT')[0]
    .replace(/const ui\s*=\s*document,\s*shell\s*=\s*document.body;/, '');
  const key = 'contract-' + view.code;
  const payload = JSON.stringify(view)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
  return (
    '<div id="' +
    key +
    '"></div><script>(()=>{' +
    'const ui=document.getElementById("' +
    key +
    '").attachShadow({mode:"open"});' +
    'ui.innerHTML=' +
    JSON.stringify(
      '<style>' + style + '</style><div class="contract-shell embedded">' + markup + '</div>',
    ).replaceAll('<', '\\u003c') +
    ';' +
    'const shell=ui.querySelector(".contract-shell");\n' +
    script +
    '\nfunction submit(text,action){if(!window.openai?.sendFollowUpMessage)throw Error("缺少回传能力");return window.openai.sendFollowUpMessage({prompt:text,title:action==="reject"?"拒绝契约":"确认在当前会话派发"})}\n' +
    'receive(' +
    payload +
    ');})();</script>'
  );
}
function storeInline(dir, view) {
  const base = path.join(os.homedir(), '.codex', 'visualizations');
  const sub = path.relative(base, path.resolve(dir)).split(path.sep);
  ensure(
    sub.length === 4 &&
      /^\d{4}$/.test(sub[0]) &&
      sub.slice(1, 3).every((n) => /^\d{2}$/.test(n)) &&
      sub[3] === view.parent,
    '请使用宿主为当前对话提供的可视化目录',
  );
  const file = resolveFile(base, [...sub, 'contract-' + view.code + '.html'].join('/'));
  const html = inlineCard(view);
  ensure(Buffer.byteLength(html) < 1000000, '预览过大，请拆分契约');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html, { flag: 'wx' });
  return file.replaceAll('\\', '/');
}
const str = { type: 'string' };
const models = {
  type: 'array',
  items: {
    type: 'object',
    properties: { model: str, efforts: { type: 'array', items: str }, defaultEffort: str },
    required: ['model', 'efforts'],
    additionalProperties: false,
  },
  description: '来自本轮 list_agent_models，空数组只允许继承',
};
const base = {
  root: { ...str, description: '目标项目绝对路径' },
  id: { ...str, description: '契约短名' },
  parent: { ...str, description: '当前主会话的 CODEX_THREAD_ID' },
};
const events = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      taskName: str,
      phase: { type: 'string', enum: ['running', 'done', 'failed'] },
      agent: str,
      report: str,
    },
    required: ['taskName', 'phase'],
    additionalProperties: false,
  },
};
function tool(name, description, props = {}, required = [], readOnly = false) {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: { ...base, ...props },
      required: [...Object.keys(base), ...required],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: name === 'merge_contract',
      openWorldHint: false,
      idempotentHint: readOnly,
    },
  };
}
export const tools = [
  {
    ...tool(
      'review_contract',
      '仅在契约模式下展示待审批任务。此操作使旧卡片失效，不派发。',
      { models, inlineDir: { ...str, description: '当前对话的可视化目录，可选' } },
      ['models'],
    ),
    _meta: { ui: { resourceUri: resource.uri }, 'openai/outputTemplate': resource.uri },
  },
  tool(
    'decide_contract',
    '仅根据当前用户明确发来的完整审批消息登记决定，禁止生成同意消息。不会启动子任务。',
    { message: str, models },
    ['message', 'models'],
  ),
  tool(
    'advance_contract',
    '主会话登记原生子任务事件并领取未分配的任务。返回 spawn_agent 参数。无等待。',
    { slots: { type: 'integer', minimum: 0 }, events },
    ['slots'],
  ),
  tool('contract_status', '查看本会话审批、派发、完成情况。禁止轮询。', {}, [], true),
  tool('merge_contract', '通知收齐后核对审批时的快照，发布成功写作者的暂存内容。'),
];
export function call(name, input, ui = false) {
  const { root, id, parent } = input;
  ensure(
    typeof root === 'string' &&
      path.isAbsolute(root) &&
      typeof id === 'string' &&
      typeof parent === 'string' &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(parent),
    '需要项目绝对路径、契约编号及当前会话 UUID',
  );
  const args = { ...input, root: fs.realpathSync(root) };
  const output = (value) => ({
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
  });
  if (name === 'review_contract') {
    const contract = proposal(args);
    const summary = {
      id,
      code: contract.code,
      phase: 'pending',
      count: contract.team.length,
      uiAdvertised: ui,
      next: '等待用户提交审批，当前轮结束，禁止代替用户确认。',
    };
    if (input.inlineDir) {
      try {
        summary.inlinePath = storeInline(input.inlineDir, contract);
      } catch (e) {
        summary.inlineError = e.message;
      }
    }
    return {
      ...output(summary),
      _meta: { contract, ui: { resourceUri: resource.uri }, 'openai/outputTemplate': resource.uri },
    };
  }
  const operations = new Map([
    ['decide_contract', decide],
    ['advance_contract', advance],
    ['contract_status', status],
    ['merge_contract', merge],
  ]);
  ensure(operations.has(name), '未知工具');
  return output(operations.get(name)(args));
}
