// 权限判定（从原 common/utils/business.ts 拆出：那支文件已随统一错误码迁移下线）。
// 自用单管理员模式：仅 role === 2 为管理员。
export const isAdmin = (u: any): boolean => !!u && u.role === 2;
