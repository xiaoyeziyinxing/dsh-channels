const fs=require('fs');const p='qq-bridge.js';let s=fs.readFileSync(p,'utf8');
const anchor="      out.attempted = true;\n      // keepText 只有显式 true 才带文字版";
if(!s.includes(anchor)){console.error('MISS');process.exit(1)}
const neu=[
'      // 元话降级（2026-12-09）：短句在说「语音已发/你听听」这种发送状态，',
'      // 念出来是一条「说语音已经发了」的语音（主人反馈的老毛病），改走文字。',
'      if (body.length <= 40 && /语音(条)?[^。]{0,8}(已经)?发(出|送|过|上)|发出去了|听听看?/.test(body)) {',
"        out.reason = 'meta-voice-text';",
'        return out;',
'      }',
'      out.attempted = true;',
'      // keepText 只有显式 true 才带文字版',
].join('\n');
s=s.replace(anchor,neu);fs.writeFileSync(p,s);console.log('fix2 ok');
