/**
 * 桌码服务单测。
 * 重点覆盖两个「看不出错但真会坏」的点：
 *  1) 微信接口成功时返回的是**图片二进制**、失败时才是 JSON——判别逻辑写错会把成功当失败；
 *  2) 店铺没填桌数 / 桌号越界时必须挡住，否则会生成出店主找不到的桌码。
 * wx 工具与 fs 都 mock，不打真实微信接口、不落真实文件。
 */
import { DineCodeService } from './dine-code.service';
import { BizError } from '../../common/exceptions/biz-error.exception';

jest.mock('../../common/utils/wx', () => ({
  getUnlimitedQrCode: jest.fn(),
}));
jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    existsSync: jest.fn(() => false),
    mkdirSync: jest.fn(),
    writeFileSync: jest.fn(),
  };
});

const { getUnlimitedQrCode } = require('../../common/utils/wx');
const fs = require('fs');

function makeService(shop: any) {
  const prisma: any = { shop: { findUnique: jest.fn(async () => shop) } };
  return new DineCodeService(prisma);
}

describe('DineCodeService（堂食桌码）', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('生成前的闸门', () => {
    it('店铺没填桌数 → 明确提示先去填，而不是生成出一张没有意义的码', async () => {
      const svc = makeService({ tableCount: 0 });
      await expect(svc.generate(1, 1)).rejects.toThrow(/先.*填写堂食桌数/);
      expect(getUnlimitedQrCode).not.toHaveBeenCalled();
    });

    it('桌号超出桌数 → 拒绝（防止生成 99 号桌这种店里不存在的码）', async () => {
      const svc = makeService({ tableCount: 6 });
      await expect(svc.generate(1, 7)).rejects.toThrow(/1-6/);
      expect(getUnlimitedQrCode).not.toHaveBeenCalled();
    });

    it.each([0, -1, 1.5])('非法桌号 %p → 拒绝', async (t) => {
      const svc = makeService({ tableCount: 6 });
      await expect(svc.generate(1, t as number)).rejects.toThrow(BizError);
    });

    it('店铺不存在 → 拒绝', async () => {
      const svc = makeService(null);
      await expect(svc.generate(1, 1)).rejects.toThrow(/店铺不存在/);
    });
  });

  describe('scene 传参格式', () => {
    it('scene 用 t{桌号}，且 page 不带任何 query（微信明确禁止 page 带参数）', async () => {
      getUnlimitedQrCode.mockResolvedValue(Buffer.from([0x89, 0x50]));
      const svc = makeService({ tableCount: 6 });
      await svc.generate(1, 3);
      expect(getUnlimitedQrCode).toHaveBeenCalledWith(
        expect.objectContaining({ scene: 't3', page: 'pages/menu/menu' }),
      );
      const page = getUnlimitedQrCode.mock.calls[0][0].page;
      expect(page).not.toContain('?');
      expect(page.startsWith('/')).toBe(false);
    });
  });

  describe('微信失败时的报错', () => {
    it('凭据错 → 指向 .env 的 WX_APPID / WX_SECRET，不把 errcode 原样喷给店主', async () => {
      getUnlimitedQrCode.mockRejectedValue(new Error('wx getwxacodeunlimit 失败: errcode=40013 invalid appid'));
      const svc = makeService({ tableCount: 6 });
      await expect(svc.generate(1, 1)).rejects.toThrow(/WX_APPID \/ WX_SECRET/);
    });

    it('页面没发布（41030）→ 不能再说「凭据不对」，否则店主改到天黑也修不好', async () => {
      getUnlimitedQrCode.mockRejectedValue(
        new Error('wx getwxacodeunlimit 失败: errcode=41030 invalid page hint: [xxx]'),
      );
      const svc = makeService({ tableCount: 6 });
      await expect(svc.generate(1, 1)).rejects.toThrow(/pages\/menu\/menu/);
      await expect(svc.generate(1, 1)).rejects.not.toThrow(/WX_APPID \/ WX_SECRET/);
    });

    it('被限流（45009）→ 告诉店主等一分钟重试，而不是去改凭据', async () => {
      getUnlimitedQrCode.mockRejectedValue(
        new Error('wx getwxacodeunlimit 失败: errcode=45009 reach max api daily quota limit'),
      );
      const svc = makeService({ tableCount: 6 });
      await expect(svc.generate(1, 1)).rejects.toThrow(/限流/);
    });

    it('始终带上微信原文：店主看前半句，技术同学看后半句', async () => {
      getUnlimitedQrCode.mockRejectedValue(new Error('wx getwxacodeunlimit 失败: errcode=40013 invalid appid'));
      const svc = makeService({ tableCount: 6 });
      await expect(svc.generate(1, 1)).rejects.toThrow(/errcode=40013/);
    });

    it('失败时绝不写文件（不能留下一个 0 字节的“桌码”）', async () => {
      getUnlimitedQrCode.mockRejectedValue(new Error('boom'));
      const svc = makeService({ tableCount: 6 });
      await expect(svc.generate(1, 1)).rejects.toThrow();
      expect(fs.writeFileSync).not.toHaveBeenCalled();
    });
  });

  describe('批量生成', () => {
    it('已存在的跳过、只补缺失的（微信接口有限流，不能每次都全量重打）', async () => {
      getUnlimitedQrCode.mockResolvedValue(Buffer.from([0x89, 0x50]));
      // 1、2 号桌文件已存在，3 号桌缺失
      fs.existsSync.mockImplementation((p: string) => /_1\.png$|_2\.png$/.test(p));
      const svc = makeService({ tableCount: 3 });
      const r: any = await svc.generateAll(1, false);
      expect(r.generated).toBe(1);
      expect(getUnlimitedQrCode).toHaveBeenCalledTimes(1);
      expect(getUnlimitedQrCode.mock.calls[0][0].scene).toBe('t3');
    });

    it('单张失败不中断整批：其余桌码照常生成，失败桌号回报给店主', async () => {
      fs.existsSync.mockReturnValue(false);
      getUnlimitedQrCode.mockImplementation(async ({ scene }: any) => {
        if (scene === 't2') throw new Error('微信限流');
        return Buffer.from([0x89, 0x50]);
      });
      const svc = makeService({ tableCount: 3 });
      const r: any = await svc.generateAll(1, false);
      expect(r.generated).toBe(2);
      expect(r.failed).toEqual([2]);
    });

    it('force=1 时才连已存在的也重做', async () => {
      getUnlimitedQrCode.mockResolvedValue(Buffer.from([0x89, 0x50]));
      fs.existsSync.mockReturnValue(true);
      const svc = makeService({ tableCount: 2 });
      await svc.generateAll(1, true);
      expect(getUnlimitedQrCode).toHaveBeenCalledTimes(2);
    });
  });
});