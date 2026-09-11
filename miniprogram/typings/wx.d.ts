// 项目自有全局类型补充。
//
// ⚠️ 微信 API 的类型（wx / App / Page / Component / getApp / console / 定时器…）
// 一律由 **miniprogram-api-typings** 提供（见 tsconfig 的 "types"），不要在这里重复声明——
// 之前这里写的是 `declare const wx: any`，等于把整个微信 API 面变成 any，
// TS 查不出任何 API 误用（对一条真实资金链路来说保障太薄）。

// App 实例的全局类型，对应 app.ts 里 App<...>() 的定义。
// 用 type 而非 interface：官方 getApp<T extends IAnyObject>() 要求 T 能赋给 Record<string, any>，
// 而 interface 不会得到隐式索引签名，会直接报类型不匹配。
type IAppOption = {
  globalData: {
    baseUrl: string;
    imageBase: string;
    token: string;
    userInfo: any;
  };
  setLogin: (token: string, userInfo: any) => void;
  logout: () => void;
};
