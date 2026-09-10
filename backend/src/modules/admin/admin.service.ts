// admin 门面：登录/统计/台账委托 AdminStatsService，其余委托 AdminOpsService。
// P2 重构：原 923 行拆为 stats(登录+算钱的账)/ops(店铺/产品/订单/用户/通知)/helpers(纯函数)。
// controller 注入的仍是本类，方法签名不变，调用方零改动。

import { Injectable } from '@nestjs/common';
import { AdminStatsService } from './admin-stats.service';
import { AdminOpsService } from './admin-ops.service';

@Injectable()
export class AdminService {
  constructor(
    private stats: AdminStatsService,
    private ops: AdminOpsService,
  ) {}

  // ── 登录/工作台/统计/台账/退款登记（算钱的账，口径统一在 stats）──
  login(username: string, password: string, ip = '') {
    return this.stats.login(username, password, ip);
  }
  dashboard() {
    return this.stats.dashboard();
  }
  unfinishedPreorders() {
    return this.stats.unfinishedPreorders();
  }
  ledger(rangeRaw?: string) {
    return this.stats.ledger(rangeRaw);
  }
  statsProducts(rangeRaw?: string) {
    return this.stats.statsProducts(rangeRaw);
  }
  listManualRefunds(page?: number, pageSize?: number) {
    return this.stats.listManualRefunds(page, pageSize);
  }
  registerManualRefund(uid: number, dto: { refType?: string; refId?: number; amount?: number; note?: string }) {
    return this.stats.registerManualRefund(uid, dto);
  }

  // ── 店铺/产品/订单/用户/通知（ops）──
  getShop() {
    return this.ops.getShop();
  }
  updateShop(userId: number, dto: any) {
    return this.ops.updateShop(userId, dto);
  }
  listProducts() {
    return this.ops.listProducts();
  }
  getProduct(id: number) {
    return this.ops.getProduct(id);
  }
  createProduct(userId: number, dto: any) {
    return this.ops.createProduct(userId, dto);
  }
  updateProduct(userId: number, id: number, dto: any) {
    return this.ops.updateProduct(userId, id, dto);
  }
  toggleProduct(userId: number, id: number) {
    return this.ops.toggleProduct(userId, id);
  }
  deleteProduct(userId: number, id: number) {
    return this.ops.deleteProduct(userId, id);
  }
  listOrders(status?: string, page?: number, pageSize?: number) {
    return this.ops.listOrders(status, page, pageSize);
  }
  getOrder(id: number) {
    return this.ops.getOrder(id);
  }
  changeOrderStatus(userId: number, id: number, newStatus: number, note?: string) {
    return this.ops.changeOrderStatus(userId, id, newStatus, note);
  }
  voidBalanceOrder(uid: number, id: number) {
    return this.ops.voidBalanceOrder(uid, id);
  }
  confirmCashCollect(uid: number, id: number) {
    return this.ops.confirmCashCollect(uid, id);
  }
  createCashOrder(uid: number, dto: any) {
    return this.ops.createCashOrder(uid, dto);
  }
  createUser(uid: number, dto: any) {
    return this.ops.createUser(uid, dto);
  }
  listUsers(keyword?: string, page?: number, pageSize?: number) {
    return this.ops.listUsers(keyword, page, pageSize);
  }
  getUserDetail(id: number) {
    return this.ops.getUserDetail(id);
  }
  getUserOrders(userId: number, page?: number, pageSize?: number) {
    return this.ops.getUserOrders(userId, page, pageSize);
  }
  pushNotification(dto: { userIds?: number[]; title: string; content?: string; type?: number; link?: string }) {
    return this.ops.pushNotification(dto);
  }
}
