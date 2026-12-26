#!/usr/bin/env node
/**
 * lib/toutiao-send/publish-weitoutiao.mjs —— 发微头条（2026-12-26 改写）
 *
 * 为什么不再用 fetch POST /mp/agw/article/publish_weitoutiao/：
 *   那个端点早就 404 了；真实发布走 /mp/agw/article/wtt，且 URL 必须带页面当场生成的
 *   msToken / a_bogus 签名，外部脚本造不出来。所以改成走页面真实流程：
 *     导航到微头条发布页 → 写进 ProseMirror →（可选）拖入图片 → 点「发布」→ 确认跳到列表页。
 *   只有 dry 时沿用 buildPublishJs 造请求体，方便预检。
 * 本文件不用 && / || / ??（本包编码约定）。
 */
import { connectPage, navigate, sleep } from './chrome.mjs'
import { uploadImageViaDrop, uploadImageViaFileInput } from './upload-image.mjs'
import { buildPublishJs } from './page-scripts.mjs'

function argValue(name, argv) {
  const i = argv.indexOf(name)
  if (i < 0) return ''
  if (i + 1 < argv.length) return String(argv[i + 1])
  return ''
}
function out(o) {
  process.stdout.write(JSON.stringify(o) + '\n')
  setTimeout(() => { process.exit(0) }, 50)
}

const PUBLISH_URL = 'https://mp.toutiao.com/profile_v4/weitoutiao/publish'

async function fillEditor(page, text) {
  const expr = `(function(){
    var ed=document.querySelector('.ProseMirror');
    if(!ed) return 'NO_EDITOR';
    ed.focus();
    var lines=${JSON.stringify(String(text).split('\n'))};
    document.execCommand('selectAll',false,null);
    for(var i=0;i<lines.length;i++){
      if(lines[i].trim()!=='') document.execCommand('insertText',false,lines[i]);
      if(i<lines.length-1) document.execCommand('insertParagraph',false);
    }
    return 'FILLED '+(ed.innerText||'').length;
  })()`
  return String(await page.ev(expr))
}

async function main() {
  const argv = process.argv.slice(2)
  const text = argValue('--text', argv)
  const imagesArg = argValue('--images', argv)
  const dry = argv.includes('--dry')
  const portArg = Number(argValue('--port', argv)) || 0
  const images = imagesArg ? imagesArg.split(',').map((s) => s.trim()).filter(Boolean) : []

  if (!text) { out({ ok: false, code: 'EMPTY_TEXT', error: '正文为空' }); return }

  let page = null
  try {
    page = await connectPage(portArg, { prefer: 'mp.toutiao.com' })
  } catch (e) {
    out({ ok: false, code: 'NO_BROWSER', error: String(e ? (e.message ? e.message : e) : e) }); return
  }

  try {
    if (dry) {
      const js = buildPublishJs({ text, images, dry: true })
      const r = await page.ev(js)
      if (!r) { out({ ok: false, code: 'NO_RESULT', error: '页面脚本没返回' }); return }
      let parsed = null
      try { parsed = JSON.parse(r) } catch { parsed = null }
      if (parsed) out(parsed)
      else out({ ok: false, code: 'PARSE_FAIL', error: '页面脚本返回不是 JSON', raw: String(r).slice(0, 400) })
      return
    }

    // 真发：走页面流程
    const cur = String(page.targetUrl || '')
    if (cur.indexOf('weitoutiao/publish') < 0) {
      await navigate(page, PUBLISH_URL, 6000)
    }
    // 有时刚导航完编辑器还没挂上，等它出现
    let ready = false
    for (let i = 0; i < 20; i += 1) {
      const has = String(await page.ev("(function(){return document.querySelector('.ProseMirror')?'1':'0';})()"))
      if (has === '1') { ready = true; break }
      await sleep(500)
    }
    if (!ready) { out({ ok: false, code: 'NO_EDITOR', error: '微头条编辑器没出来（可能没登录或页面改版）' }); return }

    const filled = await fillEditor(page, text)
    if (filled.indexOf('FILLED') !== 0) { out({ ok: false, code: 'FILL_FAILED', error: filled }); return }
    await sleep(1200)

    // 图片：走 drag-drop 注入（编辑器自己的上传逻辑）
    let imagesOk = 0
    if (images.length > 0) {
      for (const file of images) {
        // 2026-12-26：先走文件控件（实测可用），拖拽区缺失时回退老办法。
        let up = await uploadImageViaFileInput(page, file)
        if (!(up && up.ok === true)) up = await uploadImageViaDrop(page, file)
        if (up && up.ok === true) imagesOk += 1
        else {
          out({ ok: false, code: 'IMAGE_UPLOAD_FAILED', error: '配图上传失败：' + String(up && (up.error || up.message) || '未知'), file })
          return
        }
      }
      await sleep(1500)
    }

    // 点「发布」
    const clicked = String(await page.ev(`(function(){
      var b=[].slice.call(document.querySelectorAll('button')).find(function(x){return (x.innerText||'').trim()==='发布';});
      if(!b) return 'NO_BTN';
      b.click();
      return 'CLICKED';
    })()`))
    if (clicked !== 'CLICKED') { out({ ok: false, code: 'NO_PUBLISH_BUTTON', error: '没找到发布按钮' }); return }

    // 等跳转：成功会离开发布页，回到 weitoutiao 列表
    let landed = false
    let lastUrl = ''
    for (let i = 0; i < 24; i += 1) {
      await sleep(500)
      lastUrl = String(await page.ev('location.href'))
      if (lastUrl.indexOf('weitoutiao') >= 0 && lastUrl.indexOf('/publish') < 0) { landed = true; break }
    }
    if (!landed) {
      // 可能弹了确认框，或还在原地
      const body = String(await page.ev('document.body ? document.body.innerText.slice(0,300) : ""'))
      out({ ok: false, code: 'PUBLISH_UNCONFIRMED', error: '点发布后没跳到列表页', url: lastUrl, pageText: body })
      return
    }
    out({ ok: true, images: imagesOk, url: lastUrl, note: '已发布（页面流程确认跳转）' })
  } catch (e) {
    out({ ok: false, code: 'PAGE_ERROR', error: String(e ? (e.message ? e.message : e) : e) })
  }
}

main().catch((e) => out({ ok: false, code: 'FATAL', error: String(e ? (e.message ? e.message : e) : e) }))
