import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export function ensure(ok, message) {
  if (!ok) throw new Error(message);
}
const maxBytes = 2 * 1024 * 1024;
const digest = (data) => createHash('sha256').update(data).digest('hex');
const key = (name) => name.normalize('NFC').toLowerCase();
function label(s, limit) {
  ensure(typeof s === 'string' && s.trim() && s.length <= limit, '必填文字为空或超过 ' + limit + ' 字符');
  return s.trim();
}
export function resolveFile(root, file, internal = false) {
  ensure(
    typeof file === 'string' && !/[\u202a-\u202e\u2066-\u2069]/i.test(file) && file.length <= 500,
    '文件路径无效',
  );
  let where = root;
  for (const part of file.split('/')) {
    ensure(
      part &&
        !/[<>:"\\|?*\x00-\x1f~]|[. ]$/.test(part) &&
        !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
      '非法路径 ' + file,
    );
    ensure(
      internal || !/^(\.git|\.codex|\.agents|\.env(\..*)?|\.ssh|\.npmrc)$/i.test(part),
      '保留路径 ' + file,
    );
    where = path.join(where, part);
    const stat = fs.lstatSync(where, { throwIfNoEntry: false });
    ensure(!stat || !stat.isSymbolicLink(), '路径包含链接 ' + file);
  }
  return where;
}
export function read(root, file, internal = false) {
  const where = resolveFile(root, file, internal);
  const st = fs.lstatSync(where, { throwIfNoEntry: false });
  if (!st) return null;
  ensure(
    st.isFile() && st.nlink === 1 && st.size <= maxBytes,
    '只接受不超过 2 MiB 的普通单链接文件 ' + file,
  );
  const data = fs.readFileSync(where);
  const text = data.toString('utf8');
  ensure(!text.includes('\0') && Buffer.from(text).equals(data), '需要 UTF-8 文本 ' + file);
  return text;
}

export function resultPath(root, id) {
  ensure(/^[a-z][a-z0-9-]{0,63}$/.test(id || ''), '无效契约编号');
  return resolveFile(root, '.codex/contracts/' + id + '.result.json', true);
}
export function loadPlan(root, id) {
  const result = resultPath(root, id);
  const base = '.codex/contracts/' + id;
  const contract = read(root, base + '.md', true);
  label(contract, 100000);
  const raw = read(root, base + '.json', true)?.replace(/^\uFEFF/, '');
  ensure(raw, '缺少分工文件 ' + base + '.json');
  const { title, read: shared = [], workers, parallel = 4 } = JSON.parse(raw);
  ensure(Number.isInteger(parallel) && parallel > 0 && parallel <= 100, '并发数须在 1 至 100 之间');
  ensure(Array.isArray(shared) && Array.isArray(workers) && workers.length, '请检查 read、workers');
  const names = new Set(['lead', 'root']);
  const inputs = new Map();
  const used = new Set();
  let bytes = 0;
  function add(file, required) {
    const text = read(root, file);
    ensure(!required || text !== null, '缺少共享文件 ' + file);
    const k = key(file);
    ensure(!used.has(k), '文件归属重复 ' + file);
    used.add(k);
    inputs.set(file, text);
    bytes += Buffer.byteLength(text || '');
    ensure(bytes <= 64 * 1024 * 1024, '文件总量超过 64 MiB，请缩小契约');
  }
  shared.forEach((f) => add(f, true));
  const team = workers.map(({ name, task, files, model, effort }) => {
    ensure(
      typeof name === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(name) && !names.has(name),
      '写作者名称重复或无效 ' + name,
    );
    names.add(name);
    ensure(Array.isArray(files) && files.length, '请指定 ' + name + ' 的文件');
    files.forEach((f) => add(f, false));
    return { name, task: label(task, 8000), files, model, effort };
  });
  for (const f of used) {
    let dir = path.posix.dirname(f);
    while (dir !== '.') {
      ensure(!used.has(dir), '文件与目录冲突 ' + dir);
      dir = path.posix.dirname(dir);
    }
  }
  const stamp = digest(JSON.stringify([contract, raw, ...inputs]));
  return { root, id, result, contract, title: label(title, 120), shared, team, parallel, stamp, inputs };
}

function spec(name, description, keys) {
  const properties = Object.fromEntries(keys.map((k) => [k, { type: 'string' }]));
  return {
    type: 'function',
    name,
    description,
    inputSchema: { type: 'object', properties, required: keys, additionalProperties: false },
  };
}
export const tools = [
  spec('list_files', '列出分配的全部可读文件及写权限', []),
  spec('read_file', '读取一个完整文本文件', ['path']),
  spec('search_files', '在分配文件中搜索字面文本，最多返回 100 行', ['query']),
  spec('write_file', '暂存自己负责文件的完整文本', ['path', 'content']),
  spec('edit_file', '暂存修改，before 必须只出现一次', ['path', 'before', 'after']),
];

// 每人一份内存视图。失败的回合不发布任何暂存修改。
export function workspace(plan, worker) {
  const visible = [...plan.shared, ...worker.files];
  const draft = new Map(visible.map((f) => [f, plan.inputs.get(f)]));
  function call(tool, args) {
    const { path: file, content, before, after, query } = args;
    if (tool === 'list_files')
      return visible.map((f) => ({
        path: f,
        writable: worker.files.includes(f),
        exists: draft.get(f) !== null,
      }));
    if (tool === 'search_files') {
      const hits = [];
      label(query, 1000);
      for (const [f, s] of draft) {
        if (!s) continue;
        const lines = s.split('\n');
        for (let i = 0; i < lines.length; i++)
          if (lines[i].includes(query)) {
            hits.push([f, i + 1, lines[i].slice(0, 500)]);
            if (hits.length >= 100) return hits;
          }
      }
      return hits;
    }
    ensure(draft.has(file), '超出可读范围');
    const old = draft.get(file);
    if (tool === 'read_file') {
      ensure(old !== null, '文件尚未创建');
      return old;
    }
    ensure(worker.files.includes(file), '禁止写入共享文件');
    let value;
    if (tool === 'write_file') value = content;
    else if (tool === 'edit_file') {
      ensure(
        typeof before === 'string' &&
          before &&
          typeof after === 'string' &&
          old?.includes(before) &&
          old.indexOf(before) === old.lastIndexOf(before),
        '原文不存在或不唯一',
      );
      value = old.replace(before, () => after);
    } else throw new Error('工具未授权');
    ensure(
      typeof value === 'string' && !value.includes('\0') && Buffer.byteLength(value) <= maxBytes,
      '写入文本无效或过大',
    );
    draft.set(file, value);
    return '已暂存 ' + file;
  }
  function publish() {
    ensure(
      read(plan.root, '.codex/contracts/' + plan.id + '.md', true) === plan.contract,
      '契约已改变，停止写入',
    );
    const changed = worker.files.filter((f) => draft.get(f) !== plan.inputs.get(f));
    for (const f of visible) {
      ensure(read(plan.root, f) === plan.inputs.get(f), '文件已被外部修改，停止写入 ' + f);
      ensure(draft.get(f) !== null, '缺少交付文件 ' + f);
    }
    const saved = [];
    try {
      for (const f of changed) {
        const dest = resolveFile(plan.root, f);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const tmp = dest + '.' + randomUUID() + '.tmp';
        try {
          fs.writeFileSync(tmp, draft.get(f), {
            flag: 'wx',
            mode: fs.statSync(dest, { throwIfNoEntry: false })?.mode,
          });
          ensure(read(plan.root, f) === plan.inputs.get(f), '文件发生变化 ' + f);
          if (plan.inputs.get(f) === null) fs.linkSync(tmp, dest);
          else fs.renameSync(tmp, dest);
          saved.push(f);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      }
      return changed;
    } catch (e) {
      for (const f of saved.reverse()) {
        if (read(plan.root, f) !== draft.get(f)) continue;
        const dest = resolveFile(plan.root, f);
        if (plan.inputs.get(f) === null) fs.unlinkSync(dest);
        else fs.writeFileSync(dest, plan.inputs.get(f));
      }
      throw e;
    }
  }
  return { call, publish };
}
