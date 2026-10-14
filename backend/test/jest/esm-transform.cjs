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
    const r = esbuild.transformSync(src, { format: 'cjs', sourcefile: path, loader: 'js' });
    return { code: r.code, map: r.map };
  },
};
