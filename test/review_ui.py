"""真实渲染两种审批界面，模拟 MCP 宿主和消息回传，不发出真实审批。"""
from pathlib import Path
import json
import subprocess
import tempfile
import sys
from playwright.sync_api import sync_playwright

out = Path(sys.argv[1]).resolve()
out.mkdir(parents=True, exist_ok=True)
fixture = Path(__file__).resolve().with_name("preview.mjs")


def check(browser, n, inline):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        subprocess.run(["node", str(fixture), str(n)], cwd=root, check=True)
        view = json.loads((root / "demo.json").read_text(encoding="utf8"))
        page = browser.new_page(viewport={"width": 1024, "height": 910})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.set_default_timeout(3500)
        if inline:
            page.add_init_script("window.openai={sendFollowUpMessage:async m=>{window.last=m.prompt}}")
            page.goto((root / "inline.html").as_uri())
            card = page
        else:
            page.route('http://127.0.0.1:8765/',lambda route:route.fulfill(content_type='text/html',body='<main></main>'))
            page.goto('http://127.0.0.1:8765/')
            page.set_content('<iframe width="100%" height="890" sandbox="allow-scripts"></iframe>')
            page.evaluate("""v=>{
              window.trace = [];
              window.rejected = [];
              window.addEventListener('message',e=>{
                const x=e.data;
                if(e.source!==document.querySelector('iframe').contentWindow)return;
                // postMessage 保留值为 undefined 的属性。必须在序列化之前检查字段是否存在。
                const notification=x.method.startsWith('ui/notifications/');
                const validId=typeof x.id==='string'||Number.isInteger(x.id);
                if(x.jsonrpc!=='2.0'||(notification?Object.hasOwn(x,'id'):!validId)){
                  window.rejected.push([x.method,Object.keys(x),typeof x.id]);
                  return;
                }
                window.trace.push(x.method);
                const send=data=>e.source.postMessage({jsonrpc:'2.0',...data},'*');
                if(x.method==='ui/initialize')send({id:x.id,result:{hostCapabilities:{message:{}}}});
                if(x.method==='ui/notifications/initialized')send({method:'ui/notifications/tool-result',params:{_meta:{contract:v}}});
                if(x.method==='ui/message'){window.last=x.params.content[0].text;send({id:x.id,result:{}})}
              })
            }""", view)
            page.locator("iframe").evaluate("(el,html)=>el.srcdoc=html",(root / "card.html").read_text(encoding="utf8"))
            card = page.frame_locator("iframe")
        try:
            if not inline:
                page.wait_for_function("rejected.length || trace.includes('ui/notifications/size-changed')")
                rejected = page.evaluate('rejected')
                assert not rejected, rejected
                assert page.evaluate('trace.slice(0,2)') == ['ui/initialize','ui/notifications/initialized']
            card.locator('#yes:enabled').wait_for()
            assert not page.evaluate("window.last")
            assert card.locator('#map button').count() == n
            assert not errors, errors
            mode = "inline" if inline else "mcp"
            if n==128:
                assert card.locator("#list").evaluate("(el)=>el.scrollHeight<=el.clientHeight")
            page.screenshot(path=out / f"{mode}-{n}.png")
            card.locator('#doc').click()
            assert 'types.ts' in card.locator('#content').inner_text()
            page.keyboard.press('Escape')
            if n == 128:
                card.locator('.tile .cell').last.click()
                card.locator('#individualEffort').select_option('medium')
                card.locator('#apply').click()
                card.locator('#tableView').click()
                card.locator('#map button').last.click()
                assert card.locator('.target .worker').inner_text() == 'save-8'
                card.locator('#query').fill('boss')
                assert card.locator('#count').inner_text() == '8'
                card.locator('#all').check()
                card.locator('#clear').click()
                card.locator('#batch').click()
                card.locator('#bulkModel').select_option('gpt-6-luna')
                assert 'ultra' not in card.locator('#bulkEffort').inner_text()
                card.locator('#bulkEffort').select_option('medium')
                card.locator('#apply').click()
                card.locator('#filter').select_option('changed')
                assert card.locator('#count').inner_text() == '9'
            if n == 40:
                card.locator('#selectMatches').click()
                card.locator('#batch').click()
                card.locator('#bulkEffort').select_option('high')
                card.locator('#apply').click()
            assert not page.evaluate("window.last")
            card.locator('#no' if n==10 else '#yes').click()
            page.wait_for_function('!!window.last')
            msg = page.evaluate("window.last")
            if not inline:
                assert not page.evaluate("rejected")
                assert page.evaluate("trace.filter(m=>m==='ui/message').length") == 1
            prefix = ('拒绝契约 ' if n==10 else '同意在当前会话派发子智能体 ')+'demo #'+view['code']
            assert msg.startswith(prefix), msg
            if n==128:
                overrides=json.loads(msg[len(prefix):])
                assert sum(len(x[2]) for x in overrides)==128
                assert any(model=='gpt-6-luna' and effort=='medium' and 9 in indices for model,effort,indices in overrides)
            assert not errors, errors
            assert not (root / '.codex/contracts/demo.result.json').exists()
            print(mode,n,'OK',flush=True)
        finally:
            if errors: print(errors)
            page.close()


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome',headless=True)
    for n in (128,40,10):
        for inline in (False, True):
            check(browser, n, inline)
    browser.close()
