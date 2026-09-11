// 微信小程序全局 API 声明，供编辑器类型检查使用
declare const wx: any;
declare function App<T>(options: T & Record<string, any>): void;
declare function Page(options: any): void;
declare function Component(options: any): void;
declare function getApp<T = any>(): T & Record<string, any>;
declare function getCurrentPages(): any[];

// 定时器（小程序运行环境自带）
declare function setTimeout(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): number;
declare function clearTimeout(id: number): void;
declare function setInterval(handler: (...args: any[]) => void, timeout?: number, ...args: any[]): number;
declare function clearInterval(id: number): void;

// console：小程序运行环境自带，但 tsconfig 的 lib 只含 ES2018（无 DOM），需显式声明
declare const console: {
  log(...args: any[]): void;
  info(...args: any[]): void;
  warn(...args: any[]): void;
  error(...args: any[]): void;
  debug(...args: any[]): void;
};

// App 实例的全局类型，对应 app.ts 里 App<...>() 的定义
interface IAppOption {
  globalData: {
    baseUrl: string;
    imageBase: string;
    token: string;
    userInfo: any;
  };
  setLogin: (token: string, userInfo: any) => void;
  logout: () => void;
}
