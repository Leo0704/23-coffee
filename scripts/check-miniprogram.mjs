#!/usr/bin/env node
/**
 * 小程序静态守卫（零依赖，node 直接跑）
 *
 * 为什么要有它：小程序**不进 CI 构建**（要微信开发者工具），而 `tsc --noEmit`
 * 对小程序里最常见的一类错误**完全没有检查能力**——实测把
 * `this.payThenLeave(...)` 改回已不存在的 `this.wxPay(...)`，tsc 依然报 0 错，
 * 但真机点「微信支付」会直接抛 TypeError。这类"编译不报错、真机才炸"的问题只能靠静态结构检查。
 *
 * 已抓到过的真实事故（都写进了检查项）：
 *   1) `components/empty-state/` 只写了 json+wxml、漏了 ts —— 8 个页面的空态组件全部注册失败；
 *   2) 页面方法改名后漏改一处调用点 —— 下单页支付直接异常，tsc 查不出；
 *   3) 组件 WXML 用了没在 properties/data 里声明的变量 —— 属性永远传不进去，界面空白。
 *
 * 检查项（硬错误，命中即 exit 1）：
 *   1. usingComponents 指向的组件必须真实存在（且有 js/ts）
 *   2. `this.X()` 必须是页面/组件里定义过的方法或小程序内置 API
 *   3. WXML 的 bind/catch 事件处理器必须在同名 ts 里有定义
 *   4. 组件 WXML 里用到的变量必须声明在 properties / data
 *   5. WXML 标签必须成对闭合（漏闭合会让整块内容错位或吞掉）
 *   6. 未使用的 import（死代码）
 *
 * 检查项（仅警告，不影响退出码）：
 *   - 页面 WXML 里引用了同名 ts 中找不到的数据字段。这条是启发式的（部分字段运行时才 setData），
 *     误报会挡路，所以只提示不拦。
 *
 * 用法：node scripts/check-miniprogram.mjs
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join, relative } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MP = resolve(root, 'miniprogram');

/** 小程序挂在 Page/Component 实例上的内置方法（this.X() 里允许出现的非自定义方法） */
const BUILTIN_METHODS = new Set([
  'setData', 'route', 'selectComponent', 'selectAllComponents', 'groupSetData', 'getTabBar',
  'getPageId', 'animate', 'hasBehavior', 'createSelectorQuery', 'createIntersectionObserver',
  'getOpenerEventChannel', 'triggerEvent', 'selectOwnerComponent', 'getRelationNodes',
  'setUpdatePerformanceListener',
]);

/** 组件配置对象的保留键：出现在 WXML 里不算「未声明的数据」 */
const COMPONENT_CONFIG_KEYS = new Set([
  'data', 'properties', 'methods', 'behaviors', 'options', 'observers', 'lifetimes',
  'pageLifetimes', 'externalClasses', 'relations', 'definitionFilter',
]);

/** 需要检查标签闭合的容器类标签（自闭合的 image/input 等不在内） */
const PAIRED_TAGS = ['view', 'block', 'scroll-view', 'swiper', 'swiper-item', 'form', 'picker', 'label'];

const errors = [];
const warnings = [];
const err = (loc, msg) => errors.push(`${loc}\n      ${msg}`);
const warn = (loc, msg) => warnings.push(`${loc}\n      ${msg}`);

// 先拦住「什么都没检查到」的情况：路径写错时脚本会“全部通过”，这种假绿灯比报错更危险。
if (!existsSync(MP)) {
  console.error(`❌ 找不到小程序目录：${MP}`);
  process.exit(1);
}

const rel = (p) => relative(root, p);

// ---------- 工具 ----------

/** 去掉 JS 注释（保留 `://` 里的双斜杠）与 WXML 注释 */
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function walk(dir, ext, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === 'miniprogram_npm') continue;
      walk(p, ext, out);
    } else if (name.endsWith(ext)) {
      out.push(p);
    }
  }
  return out;
}

/**
 * 宽松地收集一个 Page/Component 文件里「有定义」的名字：
 * 方法、对象属性、this.x = ... 赋值、局部 const/let/function、解构出来的名字。
 * 不求精确（不需要真 AST），只求「定义过的别误报」。
 */
function definedNames(rawSrc) {
  const src = stripComments(rawSrc);
  const names = new Set();
  const add = (n) => n && names.add(n);

  for (const m of src.matchAll(/^\s*(?:export\s+)?(?:async\s+|static\s+)*([A-Za-z_$][\w$]*)\s*\(/gm)) add(m[1]);
  for (const m of src.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:/gm)) add(m[1]);
  for (const m of src.matchAll(/this\.([A-Za-z_$][\w$]*)\s*=/g)) add(m[1]);
  for (const m of src.matchAll(/(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const n = part.split(':').pop().split('=')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(n)) add(n);
    }
  }
  return names;
}

// ---------- 1. usingComponents 目标必须存在 ----------
const pageJsons = [
  ...walk(resolve(MP, 'pages'), '.json'),
  join(MP, 'app.json'),
].filter(existsSync);

for (const jf of pageJsons) {
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(jf, 'utf8'));
  } catch (e) {
    err(rel(jf), `JSON 解析失败：${e.message}`);
    continue;
  }
  for (const [name, path] of Object.entries(cfg.usingComponents || {})) {
    if (path.startsWith('plugin://')) continue;
    const base = resolve(MP, path.replace(/^\//, ''));
    if (!existsSync(`${base}.js`) && !existsSync(`${base}.ts`)) {
      err(rel(jf), `组件 "${name}" 指向 ${path}，但该目录下没有 js/ts —— 小程序要求组件必须有 js/ts（只有 wxml/json 会在真机注册失败）`);
    }
  }
}

// ---------- 2. this.X() 必须存在 ----------
// 扫描范围：页面/组件/工具/服务 + 根级配置与入口。
// 不含 typings/*.d.ts（纯声明文件，没有方法引用与 import 可查）。
const tsFiles = [
  ...walk(resolve(MP, 'pages'), '.ts'),
  ...walk(resolve(MP, 'components'), '.ts'),
  ...walk(resolve(MP, 'utils'), '.ts'),
  ...walk(resolve(MP, 'services'), '.ts'),
  join(MP, 'custom-tab-bar/index.ts'),
  join(MP, 'app.ts'),
  join(MP, 'config.ts'),
].filter(existsSync);

for (const tf of tsFiles) {
  const src = stripComments(readFileSync(tf, 'utf8'));
  const defined = definedNames(readFileSync(tf, 'utf8'));
  for (const m of src.matchAll(/this\.([A-Za-z_$][\w$]*)\s*\(/g)) {
    const n = m[1];
    if (defined.has(n) || BUILTIN_METHODS.has(n)) continue;
    const line = src.slice(0, m.index).split('\n').length;
    err(`${rel(tf)}:${line}`, `this.${n}() 在本文件里没有定义（方法改名/删除后的漏改？）—— tsc 不会报这个错`);
  }
}

// ---------- 3. WXML 事件处理器必须存在 ----------
const wxmlFiles = [
  ...walk(resolve(MP, 'pages'), '.wxml'),
  ...walk(resolve(MP, 'components'), '.wxml'),
  join(MP, 'custom-tab-bar/index.wxml'),
].filter(existsSync);

// ---------- 3.1 每个 wxml 必须配上同名 js/ts ----------
// 这条就是把我坑过一次的类别：components/empty-state/ 只写了 json+wxml，
// 真机上组件根本注册不上，8 个页面的空态一起报废。
for (const wxml of wxmlFiles) {
  const base = wxml.replace(/\.wxml$/, '');
  if (!existsSync(`${base}.js`) && !existsSync(`${base}.ts`)) {
    err(rel(wxml), `没有同名的 js/ts —— 页面/组件只有模板是注册不上的（必须补 ${relative(MP, base)}.ts）`);
  }
}

for (const wxml of wxmlFiles) {
  const tsPath = wxml.replace(/\.wxml$/, '.ts');
  if (!existsSync(tsPath)) continue;
  const defined = definedNames(readFileSync(tsPath, 'utf8'));
  const body = stripComments(readFileSync(wxml, 'utf8'));
  for (const m of body.matchAll(/\b(?:bind|catch|capture-bind|capture-catch)[:]?([a-zA-Z]+)\s*=\s*"([^"]*)"/g)) {
    const handler = m[2].trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(handler)) continue; // 动态绑定或空值，跳过
    if (defined.has(handler)) continue;
    err(rel(wxml), `${m[1]}="${handler}" 在 ${relative(MP, tsPath)} 里没有定义 —— 点了没反应`);
  }
}

// ---------- 4. 组件 WXML 变量必须声明 ----------
for (const wxml of wxmlFiles.filter((f) => f.includes('/components/'))) {
  const tsPath = wxml.replace(/\.wxml$/, '.ts');
  if (!existsSync(tsPath)) continue;
  const src = readFileSync(tsPath, 'utf8');
  const declared = new Set();
  for (const m of src.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*:\s*\{/gm)) declared.add(m[1]); // properties/data 里的对象式声明
  for (const m of src.matchAll(/^\s{4,}([A-Za-z_$][\w$]*)\s*:/gm)) declared.add(m[1]); // 其下的字段

  const body = stripComments(readFileSync(wxml, 'utf8'));
  for (const m of body.matchAll(/\{\{\s*([A-Za-z_$][\w$]*)/g)) {
    const v = m[1];
    if (['true', 'false', 'null', 'undefined', 'index', 'item'].includes(v)) continue;
    if (declared.has(v) || COMPONENT_CONFIG_KEYS.has(v)) continue;
    err(rel(wxml), `{{${v}}} 没有在这组件的 properties / data 里声明 —— 属性传不进去，界面会是空的`);
  }
}

// ---------- 5. WXML 标签成对 ----------
for (const wxml of wxmlFiles) {
  const body = stripComments(readFileSync(wxml, 'utf8'));
  for (const tag of PAIRED_TAGS) {
    // 两个细节都得对，否则全是误报：
    //   1) 用 (?=[\s>]) 而不是 \b —— 否则 `<swiper-item>` 里的 "swiper" 会被当成 <swiper>
    //   2) 排除自闭合 —— 否则 `<view class="x" />` 会被算成开标签而找不到闭合
    const opens = [...body.matchAll(new RegExp(`<${tag}(?=[\\s>])(?![^>]*/>)`, 'g'))].length;
    const closes = [...body.matchAll(new RegExp(`</${tag}(?=[\\s>])`, 'g'))].length;
    if (opens !== closes) {
      err(rel(wxml), `<${tag}> 开 ${opens} 个 / 闭 ${closes} 个 —— 标签没成对，整块内容会错位`);
    }
  }
}

// ---------- 6. 未使用的 import ----------
for (const tf of tsFiles) {
  const src = readFileSync(tf, 'utf8');
  const body = stripComments(src.replace(/^\s*import[^;]*;/gm, ''));
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/).pop().trim();
      if (!name) continue;
      if (!new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`).test(body)) {
        err(rel(tf), `import 了 ${name} 但没用到（死代码）`);
      }
    }
  }
}

// ---------- 警告：页面 WXML 里疑似拼错的数据字段 ----------
/**
 * WXML 里唯一可以不经声明直接用的名字：字面量与 wx:for 的局部变量。
 *
 * 特意**不**把 Number/Math/JSON 等 JS 全局放进来：WXML 的 {{ }} 并不保证能调普通 JS 函数
 * （社区结论一致不支持，官方文档表述含糊），把它归为「未声明」正好能让这类写法浮出来看一眼。
 * 仅警告、不拦，因为确实存在运行时才 setData 的字段。
 */
const WXML_SCOPE_WORDS = new Set(['true', 'false', 'null', 'undefined', 'item', 'index']);
for (const wxml of wxmlFiles.filter((f) => f.includes('/pages/'))) {
  const tsPath = wxml.replace(/\.wxml$/, '.ts');
  if (!existsSync(tsPath)) continue;
  const known = definedNames(readFileSync(tsPath, 'utf8'));
  const body = stripComments(readFileSync(wxml, 'utf8'));
  for (const m of body.matchAll(/wx:for-item\s*=\s*"(\w+)"/g)) known.add(m[1]);
  for (const m of body.matchAll(/wx:for-index\s*=\s*"(\w+)"/g)) known.add(m[1]);
  for (const m of body.matchAll(/\{\{\s*([A-Za-z_$][\w$]*)/g)) {
    const v = m[1];
    if (known.has(v) || WXML_SCOPE_WORDS.has(v)) continue;
    warn(rel(wxml), `{{${v}}} 在 ${relative(MP, tsPath)} 里找不到同名数据（拼错？还是运行时才 setData？）`);
  }
}

// ---------- 输出 ----------
// 检查面为零也当失败：防止「改了目录结构后守卫默默变成空跑」
if (wxmlFiles.length === 0 || tsFiles.length === 0) {
  console.error(`❌ 没扫到任何文件（WXML ${wxmlFiles.length} / TS ${tsFiles.length}）—— 守卫没真正生效，先查路径`);
  process.exit(1);
}

for (const w of warnings) console.warn('⚠️  ' + w);
if (warnings.length) console.warn(`\n（以上 ${warnings.length} 条为启发式提示，不阻塞；确认无误可忽略）\n`);

if (errors.length) {
  console.error('❌ 小程序静态检查未通过：');
  for (const e of errors) console.error('   ✗ ' + e);
  console.error(`\n共 ${errors.length} 处。修完再跑：node scripts/check-miniprogram.mjs`);
  process.exit(1);
}

console.log(
  `✅ 小程序静态检查通过（${wxmlFiles.length} 个 WXML / ${tsFiles.length} 个 TS / ${pageJsons.length} 个配置）` +
    (warnings.length ? `；另有 ${warnings.length} 条提示` : ''),
);
