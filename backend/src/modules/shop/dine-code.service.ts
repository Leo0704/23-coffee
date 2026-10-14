// 堂食桌码：店主在后台填桌数 → 生成 1~N 号桌的小程序码 → 打印贴桌上。
// 顾客扫码进小程序，桌号自动跟着订单走，后台按桌看单。
//
// 为什么要存文件而不是每次实时生成：小程序码接口是微信侧外呼，慢且有限流。
// 顾客扫码那一刻走的是「进店」链路，不能让它去等一个微信接口；桌码是静态的，
// 生成一次存下来、之后永远读本地文件。
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BizError } from '../../common/exceptions/biz-error.exception';
import { ErrorCode } from '../../common/enums/error-code.enum';
import { MAX_TABLE_NO } from '../../common/utils/dine';
import { getUnlimitedQrCode } from '../../common/utils/wx';
import { getLogger } from '../../common/logger/logger';
import * as fs from 'fs';
import * as path from 'path';

const logger = getLogger('DineCode');

/**
 * 把微信的英文报错翻成「店主看得懂、且指向正确修法」的一句话。
 *
 * 早期版本把所有异常都写成「凭据没配」——但凭据只是其中一种原因，
 * 页面没发布（41030）、微信限流（45009）都会落到这里。店主照着「去改凭据」永远修不好。
 * 所以按 errcode 分流，并且始终把微信原文附在后面：店主看前半句，技术同学看后半句。
 */
function explainQrFailure(raw: string): string {
  const msg = String(raw || '');
  const code = /errcode=(-?\d+)/.exec(msg)?.[1] || '';
  let hint: string;
  switch (code) {
    case '40013':
    case '40125':
      hint = '后端的小程序凭据（WX_APPID / WX_SECRET）不正确或未配置，请让技术同学在服务器 .env 里填上真实值后重启后端。';
      break;
    case '40001':
    case '42001':
      hint = '获取微信 access_token 失败（凭据可能被别处刷新覆盖，或服务器时间不准），请让技术同学检查后端。';
      break;
    case '41030':
      hint = `小程序里还没有「${PAGE}」这个页面（或它尚未发布到对应版本），请让技术同学确认页面路径后再试。`;
      break;
    case '45009':
      hint = '调用微信接口太频繁被限流了，等一分钟再点「生成缺失的桌码」。';
      break;
    case '40097':
    case '47001':
      hint = '微信拒绝了这次请求的参数，请让技术同学看后面的原文排查。';
      break;
    default:
      hint = '生成失败，可能是后端的小程序凭据没配好，也可能是网络或微信侧异常。';
  }
  return `桌码生成失败：${hint}（微信返回：${msg.slice(0, 160)}）`;
}

/** 桌码存放目录：与商品图同走 /uploads 静态资源（nginx 已反代），后台和小程序都能直接 <img> 打开 */
const DIR = path.join(process.cwd(), 'uploads', 'dine-codes');
/** 扫码后落在哪个页面：菜单页。mode=dine 让顾客一进来就是堂食，不用自己再选 */
const PAGE = 'pages/menu/menu';

@Injectable()
export class DineCodeService {
  constructor(private prisma: PrismaService) {}

  private fileOf(shopId: number, tableNo: number) {
    return path.join(DIR, `${shopId}_${tableNo}.png`);
  }

  /** 桌码是否已生成（后台列表用它决定显示「生成」还是「重新生成」） */
  private exists(shopId: number, tableNo: number) {
    try {
      return fs.existsSync(this.fileOf(shopId, tableNo));
    } catch (e) {
      return false;
    }
  }

  /** 后台「桌码管理」列表：1~N 号桌各自是否已生成 */
  async list(shopId: number) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId }, select: { tableCount: true } });
    const count = Number(shop?.tableCount) || 0;
    const tables = Array.from({ length: count }, (_, i) => {
      const tableNo = i + 1;
      return { tableNo, url: this.exists(shopId, tableNo) ? `/uploads/dine-codes/${shopId}_${tableNo}.png` : '' };
    });
    return { shopId, tableCount: count, maxTableNo: MAX_TABLE_NO, tables };
  }

  /**
   * 生成（或重新生成）一张桌码。
   * 重新生成会覆盖旧文件——URL 不变，所以后台必须加时间戳防缓存（见前端），
   * 否则店主换了小程序页面后重新生成，打印出来还是旧码（浏览器缓存了图）。
   */
  async generate(shopId: number, tableNo: number) {
    const shop = await this.prisma.shop.findUnique({ where: { id: shopId }, select: { tableCount: true } });
    if (!shop) throw new BizError(ErrorCode.VALIDATION_ERROR, '店铺不存在');
    const count = Number(shop.tableCount) || 0;
    if (count === 0) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '请先在店铺设置里填写堂食桌数，再生成桌码');
    }
    if (!Number.isInteger(tableNo) || tableNo < 1 || tableNo > count) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, `桌号应为 1-${count} 的整数`);
    }
    // scene 只允许数字/字母和少数符号，用 `t3` 这种极短格式（上限 32 字符，留足余量）
    const scene = `t${tableNo}`;
    let png: Buffer;
    try {
      png = await getUnlimitedQrCode({ scene, page: PAGE, width: 430 });
    } catch (e: any) {
      logger.warn({ shopId, tableNo, err: e?.message }, '桌码生成失败');
      throw new BizError(ErrorCode.VALIDATION_ERROR, explainQrFailure(e?.message));
    }
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(this.fileOf(shopId, tableNo), png);
    logger.info({ shopId, tableNo, bytes: png.length }, '桌码已生成');
    return { tableNo, url: `/uploads/dine-codes/${shopId}_${tableNo}.png`, bytes: png.length };
  }

  /** 批量生成：一次把 1~N 全部补齐。已存在的跳过，避免重复调微信接口（有限流） */
  async generateAll(shopId: number, force = false) {
    const { tableCount } = await this.list(shopId);
    if (tableCount === 0) {
      throw new BizError(ErrorCode.VALIDATION_ERROR, '请先在店铺设置里填写堂食桌数，再生成桌码');
    }
    const failed: number[] = [];
    let generated = 0;
    for (let tableNo = 1; tableNo <= tableCount; tableNo++) {
      if (!force && this.exists(shopId, tableNo)) continue;
      try {
        await this.generate(shopId, tableNo);
        generated += 1;
      } catch (e: any) {
        // 单张失败不中断整批：微信偶发限流时，让店主能再点一次「生成缺失的」补齐剩下的
        failed.push(tableNo);
        logger.warn({ shopId, tableNo, err: e?.message }, '桌码生成失败');
      }
    }
    return { shopId, tableCount, generated, failed, ...(await this.list(shopId)) };
  }
}