"""在临时工作区接入固定响应，验证实际 Codex 的原生子任务和主会话唤醒。不会访问在线模型。"""
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from queue import Queue
import json
import os
import shutil
import subprocess
import tempfile
import threading

plugin = Path(__file__).resolve().parents[1] / "plugins/codex-subcontract"
home = Path(tempfile.mkdtemp(prefix='codex-wake-'))
project = home / 'project'
contracts = project / '.codex/contracts'
contracts.mkdir(parents=True)
(contracts / 'probe.md').write_text('只交付确认文本', encoding='utf8')
(contracts / 'probe.json').write_text(json.dumps(dict(
    title='唤醒验证', parallel=1,
    workers=[dict(name='sample', task='CHILD_FIXTURE', files=['output.txt'])]
)), encoding='utf8')

gate = threading.Event()
events = []
messages = []
child_calls = []


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if '/responses' not in self.path:
            return self.send_error(404)
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        inputs = request['input']
        last = json.dumps(inputs[-1], ensure_ascii=False)
        if 'CHILD_FIXTURE' in last:
            child_calls.append((request['model'], request['reasoning']['effort']))
            assert gate.wait(12), '主会话没有在子任务完成前结束'
            # 用测试数据模拟子任务在工作区留下的交付文件。
            target = project / batch['stage'] / 'sample/output.txt'
            target.parent.mkdir(parents=True)
            target.write_text('fixture-ok',encoding='utf8')
            item = self.answer('CHILD_OK')
        elif 'CHILD_OK' in last:
            item = self.answer('PARENT_RESUMED')
        elif 'function_call_output' in last:
            if '/root/' not in last:
                self.send_error(400,'native spawn rejected')
                print('spawn_agent failed',last)
                return
            item = self.answer('PARENT_END')
        else:
            item = dict(type='function_call',id='fc_1',call_id='call_1',
                        name='spawn_agent',namespace='collaboration',
                        arguments=json.dumps(args))
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream')
        self.end_headers()

        def send(kind, **params):
            data = json.dumps(dict(type=kind, **params))
            self.wfile.write(('event: '+kind+'\ndata: '+data+'\n\n').encode())

        rid = 'resp_'+item['id']
        send('response.created', response=dict(id=rid,status='in_progress'))
        send('response.output_item.added', item=item,output_index=0)
        send('response.output_item.done', item=item,output_index=0)
        send('response.completed', response=dict(id=rid,status='completed',output=[item]))

    @staticmethod
    def answer(text):
        return dict(type='message',role='assistant',id='msg_'+text,
                    content=[dict(type='output_text',text=text)])


def start(command):
    env = dict(os.environ,CODEX_HOME=str(home))
    env.pop('OPENAI_API_KEY',None)
    return subprocess.Popen(command, stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL,cwd=project,env=env,text=True,encoding='utf8')


def send(p, method, params, i=None):
    data = dict(method=method,params=params)
    if i:
        data['id'] = i
    if p is mcp:
        data['jsonrpc'] = '2.0'
    print(json.dumps(data),file=p.stdin,flush=True)


def tool(name, **fields):
    send(mcp,'tools/call',dict(name=name,arguments=dict(**common,**fields)),12)
    result = json.loads(mcp.stdout.readline())['result']
    assert not result.get('isError'),result
    return result['structuredContent']


api = ThreadingHTTPServer(('127.0.0.1',0),Fixture)
threading.Thread(target=api.serve_forever,daemon=True).start()
(home/'config.toml').write_text(f'''model_provider = "fixture"
model = "gpt-6.3-astra"
[features]
wake_on_agent_messages = true
[model_providers.fixture]
name = "Fixture"
base_url = "http://127.0.0.1:{api.server_port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
''')
mcp = start(['node',str(plugin/'scripts/server.mjs')])
codex = start([os.environ.get('CODEX_APP_RUNTIME_CLI_PATH') or shutil.which('codex.exe'),'app-server','--stdio'])
queue = Queue()


def receive():
    for line in codex.stdout:
        queue.put(json.loads(line))


threading.Thread(target=receive,daemon=True).start()
try:
    send(mcp,'initialize',dict(protocolVersion='2025-11-25',clientInfo=dict(name='test',version='1'),capabilities={}),1)
    assert 'result' in json.loads(mcp.stdout.readline())
    send(mcp,'notifications/initialized',{})
    send(codex,'initialize',dict(clientInfo=dict(name='test_wake',version='2.0.0'),capabilities=dict(experimentalApi=True)),1)
    parent_turns=0
    while parent_turns<2:
        msg = queue.get(timeout=15)
        if 'error' in msg:
            raise RuntimeError(msg['error'])
        if msg.get('id')==1:
            send(codex,'initialized',{})
            send(codex,'thread/start',dict(ephemeral=False,cwd=str(project),approvalPolicy='never',sandbox='read-only'),2)
        if msg.get('id')==2:
            if msg['result']['modelProvider']!='fixture':
                raise ValueError('必须使用本地模拟提供方')
            parent = msg['result']['thread']['id']
            common = dict(root=str(project),id='probe',parent=parent)
            models = [dict(model='gpt-6.2-sol',efforts=['medium'])]
            review = tool('review_contract',models=models)
            text='同意在当前会话派发子智能体 probe #'+review['code']+' [["gpt-6.2-sol","medium",[1]]]'
            tool('decide_contract',models=models,message=text)
            batch=tool('advance_contract',slots=1)
            args=batch['launch'][0]['args']
            send(codex,'turn/start',dict(threadId=parent,input=[dict(type='text',text=text,text_elements=[])]),3)
        kind=msg.get('method')
        params=msg.get('params',{})
        if kind=='item/completed' and params['item']['type']=='agentMessage':
            messages.append(params['item']['text'])
        if kind=='turn/completed':
            is_parent=params['threadId']==parent
            events.append('parent' if is_parent else 'child')
            if is_parent:
                parent_turns+=1
                gate.set()
    assert events==['parent','child','parent'],events
    assert messages==['PARENT_END','CHILD_OK','PARENT_RESUMED'],messages
    assert child_calls==[('gpt-6.2-sol','medium')],child_calls
    assert not (project/'output.txt').exists()
    tool('advance_contract',slots=0,events=[dict(taskName=args['task_name'],phase='done',report=messages[1])])
    result=tool('merge_contract')
    assert (project/'output.txt').read_text()=='fixture-ok'
    print('PASS',messages,child_calls,result['phase'])
finally:
    gate.set()
    api.shutdown()
    for process in [codex,mcp]:
        process.stdin.close()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.terminate()
            process.wait(timeout=5)
    shutil.rmtree(home,ignore_errors=True)
