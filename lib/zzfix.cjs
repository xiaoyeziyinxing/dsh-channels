const fs=require('fs');
// ── Fix 1: reportVoiceBroadcast 过滤元话（说"语音已发"的句子不拿来念）──
{
  const p='dispatch-service.js';let s=fs.readFileSync(p,'utf8');
  const anchor="        if (/成功|失败|搞定|好了|完成|全绿|通过|没成|卡在|遗留|没有|修好|可以了/.test(s)) { pick = s; break; }";
  if(!s.includes(anchor)){console.error('MISS f1');process.exit(1)}
  const neu=[
'        // 元话过滤（2026-12-09）：说"语音已发/你听听"的句子不拿来念——',
'        // 念出来就是一条「说语音已经发了」的语音（主人反馈的老毛病）。',
'        if (/语音|听听|已经发出|发送成功|发出去了/.test(s)) continue;',
'        if (/成功|失败|搞定|好了|完成|全绿|通过|没成|卡在|遗留|没有|修好|可以了/.test(s)) { pick = s; break; }',
].join('\n');
  s=s.replace(anchor,neu);fs.writeFileSync(p,s);console.log('fix1 ok');
}
// ── Fix 2: 语音优先对元话降级文字 ──
{
  const p='qq-bridge.js';let s=fs.readFileSync(p,'utf8');
  const anchor='      if (body.length > effectiveVoiceMaxChars(cfg, voiceCfg)) {\n        out.reason = \'too-long\';\n        return out;\n      }';
  if(!s.includes(anchor)){console.error('MISS f2');process.exit(1)}
  const neu=anchor+'\n'+
'      // 元话降级（2026-12-09）：短句在说"语音已发/你听听"这种发送状态，\n'+
'      // 念出来是一条「说语音已经发了」的语音（主人反馈的老毛病），改走文字。\n'+
'      if (body.length <= 40 && /语音(条)?[^。]{0,8}(已经)?发(出|送|过|上)|发出去了|听听看?/.test(body)) {\n'+
"        out.reason = 'meta-voice-text';\n"+
'        return out;\n'+
'      }';
  s=s.replace(anchor,neu);fs.writeFileSync(p,s);console.log('fix2 ok');
}
