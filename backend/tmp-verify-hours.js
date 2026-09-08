// 验证：营业到凌晨2点(开门06:00~次日打烊02:00)时，预约类(蛋糕)最早可取日期
// 精确复制 backend/src/modules/order/order.service.ts assertSlotEligible 的预约门槛逻辑

function hhmmToMin(s) { const p = s.split(':').map(Number); return p[0] * 60 + p[1]; }
function pad(n) { return String(n).padStart(2, '0'); }
function minToHHmm(m) { m = ((m % 1440) + 1440) % 1440; return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }
function fmtDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function addDays(dateStr, n) { const [y, m, d] = dateStr.split('-').map(Number); return fmtDate(new Date(y, m - 1, d + n)); }

const OPEN = '06:00', CLOSE = '02:00'; // 营业到次日凌晨2点

function analyze(now) {
  let openMin = hhmmToMin(OPEN), closeMin = hhmmToMin(CLOSE);
  if (closeMin < openMin) closeMin += 1440;          // 1560 = 次日02:00
  const dayTail = closeMin > 1440 ? closeMin - 1440 : 0;   // 120 = 02:00
  const nowAbs = now.getHours() * 60 + now.getMinutes();
  const dayCloseMin = closeMin >= 1440 ? 1440 : closeMin;
  const openNow = (nowAbs >= openMin && nowAbs < dayCloseMin) || (nowAbs < dayTail);
  const todayStr = fmtDate(now);

  // 【当前实现】预约门槛：earliestDay = openNow ? 1 : 2
  const earliestDay = openNow ? 1 : 2;
  const curEarliest = addDays(todayStr, earliestDay);

  // 【修正方案】引入营业日偏移：凌晨尾巴(0:00~打烊)属前一营业日
  const bizOffset = (dayTail > 0 && nowAbs < dayTail) ? -1 : 0;
  const fixedDay = Math.max(0, openNow ? (1 + bizOffset) : 2);
  const fixedEarliest = addDays(todayStr, fixedDay);

  const state = !openNow ? '打烊中' : (nowAbs < dayTail ? '营业中·凌晨尾巴' : '营业中·白天');
  return { t: fmtDate(now).slice(5) + ' ' + minToHHmm(nowAbs), state, cur: curEarliest.slice(5), fixed: fixedEarliest.slice(5) };
}

const cases = [
  new Date(2026, 8, 7, 14, 0),  // 9/7 白天
  new Date(2026, 8, 7, 23, 0),  // 9/7 深夜(还没到午夜)
  new Date(2026, 8, 8, 1, 0),   // 9/8 凌晨1点(还在营业, 属9/7营业日尾巴)
  new Date(2026, 8, 8, 3, 0),   // 9/8 凌晨3点(已过2点打烊, 空档)
];
console.log('营业窗口: ' + OPEN + ' ~ 次日' + CLOSE + '  |  商品: 预约类(蛋糕)');
console.log('==============================================');
for (const c of cases) {
  const r = analyze(c);
  console.log(`下单[${r.t}] ${r.state}\n   当前实现→最早可取 ${r.cur}   修正后→最早可取 ${r.fixed}`);
}
console.log('==============================================');
const a23 = analyze(new Date(2026, 8, 7, 23, 0));
const a01 = analyze(new Date(2026, 8, 8, 1, 0));
console.log(`关键对比: 同一个营业日(9/7晚)内`);
console.log(`  23:00下单 最早可取 ${a23.cur}`);
console.log(`  01:00下单 最早可取 ${a01.cur}  (仅隔2小时, 却晚了整整一天 → 跳变)`);
