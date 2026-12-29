import {proposal} from '../plugins/codex-subcontract/scripts/dispatch.mjs';
import {readCard,inlineCard} from '../plugins/codex-subcontract/scripts/native.mjs';
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd(),
  n = Number(process.argv[2]);
const dir = path.join(root, '.codex/contracts');
fs.mkdirSync(dir, { recursive: true });
const models = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-luna'].map((model, i) => ({
  model,
  defaultEffort: 'low',
  efforts: ['low', 'medium', 'high', 'xhigh', 'max', ...(i !== 3 ? ['ultra'] : [])],
}));
const catalog = { provider: 'fixture', models, model: models[0].model, effort: 'high' };
const modules = [
  ['engine', '搭建战斗主循环与固定步长更新', 'loop'],
  ['spawner', '实现敌人波次和刷新规则', 'waves'],
  ['aim', '实现自动索敌和目标切换', 'targeting'],
  ['damage', '统一暴击、护甲与伤害结算', 'damage'],
  ['skills', '实现主动技能冷却和触发', 'abilities'],
  ['inventory', '管理装备槽位与穿戴校验', 'equipment'],
  ['hud', '绘制战斗信息与生命条', 'hud'],
  ['effects', '渲染命中特效与伤害数字', 'hitEffect'],
  ['boss', '实现首领阶段转换与预警', 'boss'],
  ['balance', '配置武器成长与掉落曲线', 'balance'],
  ['rewards', '发放击杀奖励与连击加成', 'rewards'],
  ['camera', '实现镜头跟随与震动反馈', 'camera'],
  ['collision', '处理弹道碰撞和穿透', 'collision'],
  ['audio', '同步战斗音效与事件队列', 'audio'],
  ['terrain', '生成场景障碍与出生点', 'terrain'],
  ['save', '校验战斗存档与断线恢复', 'save'],
];
const zones = ['港口', '矿区', '峡谷', '森林', '雪原', '浮岛', '遗迹', '深空'];
const workers = Array.from({ length: n }, (_, i) => {
  const [name, task, file] = modules[i % 16],
    zone = Math.floor(i / 16);
  const modelIndex = [0, 1, 1, 0, 2, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 0][i % 16];
  const prefix = zone ? name + '-' + (zone + 1) : name;
  const files = ['src/' + prefix + '/' + file + '.ts'];
  if (i % 3 === 0) files.push('test/' + prefix + '.test.ts');
  return {
    name: prefix,
    task: (zone ? zones[zone] + ' · ' : '') + task,
    files,
    model: models[modelIndex].model,
    effort: ['high', 'medium', 'medium', 'xhigh', 'high', 'low', 'medium', 'low'][i % 8],
  };
});
fs.writeFileSync(
  path.join(dir, 'demo.json'),
  JSON.stringify({
    title: '星港防线 · 战斗系统开发',
    read: ['types.ts'],
    workers,
    parallel: Math.min(16, Math.ceil(n / 3)),
  }),
  { flag: 'wx' },
);
fs.writeFileSync(path.join(root, 'types.ts'), 'export type Tick = number;', { flag: 'wx' });
fs.writeFileSync(
  path.join(dir, 'demo.md'),
  '按模块实现战斗逻辑、场景交互与界面反馈，统一使用共享事件接口。\n\n验收\n所有场景通过固定种子回放，检查结算与界面状态。',
  { flag: 'wx' },
);
const parent='00000000-0000-0000-0000-000000000000';
const view=proposal({root,id:'demo',models,parent});
fs.writeFileSync('demo.json',JSON.stringify(view));
fs.writeFileSync('card.html',readCard());
fs.writeFileSync('inline.html',inlineCard(view));
