/**
 * ESM transformer for jest（ts-jest 不转 node_modules）。
 * 背景：@nestjs v12 起改为纯 ESM 发布，ts-jest 产出的 CJS 测试代码 require 它时
 * 会被 jest-runtime 拦下报 "Must use import to load ES Module"。
 * 解法：用 esbuild 把 node_modules 内命中的 ESM 源码转成 CJS 再交给 jest。
 * 范围限定 node_modules，业务代码不受影响。
 */
const esbuild = require('esbuild');

module.exports = {
  process(src, path) {
    if (!/node_modules/.test(path)) return { code: src, map: null };
    const r = esbuild.transformSync(src, {
      format: 'cjs',
      sourcefile: path,
      loader: 'js',
      // esbuild 转 CJS 时 import.meta.url 会变成 undefined，NestJS 的动态依赖加载
      //（loadPackage：express/fastify-adaptor 等可选包探测）依赖它定位 require 起点而崩。
      // 用真实文件路径的 file:// URL 替换，行为与原生 ESM 一致。
      define: { 'import.meta.url': JSON.stringify('file://' + path) },
    });
    // 动态 import(p)（NestJS 可选包探测 tryLoadPackage）在 jest 的 CJS worker 里
    // 会报 "A dynamic import callback was invoked without --experimental-vm-modules"，
    // 改写为 require 语义（这些包都是已安装的 node_modules 包）。
    let code = r.code.replace(
      /await import\(([^()]*(?:\([^()]*\))?[^()]*)\)/g,
      'await Promise.resolve().then(() => require($1))',
    );
    // 箭头函数里的动态 import（loaderFn 形式：() => import('xxx')）同样改写
    code = code.replace(
      /\(\)\s*=>\s*import\(([^()]*)\)/g,
      '() => Promise.resolve().then(() => require($1))',
    );
    return { code, map: r.map };
  },
};
