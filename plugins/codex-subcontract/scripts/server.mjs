import { createInterface } from 'node:readline';
import { call, tools, resource, readCard } from './native.mjs';

const send = (data) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
let ui = false;
function handle(method, p) {
  switch (method) {
    case 'initialize':
      ui = !!p.capabilities?.extensions?.['io.modelcontextprotocol/ui'];
      return {
        protocolVersion: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'].includes(
          p.protocolVersion,
        )
          ? p.protocolVersion
          : '2025-11-25',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'contract_review', version: '2.0.2' },
      };
    case 'ping':
      return {};
    case 'resources/list':
      return { resources: [resource] };
    case 'resources/templates/list':
      return { resourceTemplates: [] };
    case 'resources/read':
      // 旧卡片重试时仍会请求原资源地址。
      if (p.uri !== resource.uri && p.uri !== 'ui://contract-review/v2.html') throw new Error('资源不存在');
      return {
        contents: [
          {
            uri: p.uri,
            mimeType: resource.mimeType,
            text: readCard(),
            _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } },
          },
        ],
      };
    case 'tools/list':
      return { tools };
    case 'tools/call':
      try {
        return call(p.name, p.arguments || {}, ui);
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: e.message }] };
      }
    default:
      throw Object.assign(Error('未知方法'), { code: -32601 });
  }
}
createInterface({ input: process.stdin }).on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
    if (m.id === undefined || !m.method) return;
    send({ id: m.id, result: handle(m.method, m.params || {}) });
  } catch (e) {
    send({ id: m?.id ?? null, error: { code: e.code === -32601 ? -32601 : -32602, message: e.message } });
  }
});
