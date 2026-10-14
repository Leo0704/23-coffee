/**
 * 桌号归一 + 校验的纯逻辑单测。
 * 这层不碰数据库，是「扫错码 / 手改参数」的第一道闸：
 * 校验失效的直接后果是订单挂到不存在的桌上，店主按桌找单时找不到人。
 */
import { normalizeTableNo, MAX_TABLE_NO } from './dine';

describe('normalizeTableNo（堂食桌号归一与校验）', () => {
  describe('未带桌号 = 旧行为', () => {
    it.each([undefined, null, ''])('%p → null（不校验、不落库）', (raw) => {
      expect(normalizeTableNo(raw, 10)).toBeNull();
    });
  });

  describe('合法桌号', () => {
    it('数字直接通过', () => {
      expect(normalizeTableNo(3, 10)).toBe(3);
    });

    it('字符串数字（scene 传过来是 string）也通过', () => {
      expect(normalizeTableNo('3', 10)).toBe(3);
    });

    it('边界：1 号桌与最后一张桌都合法', () => {
      expect(normalizeTableNo(1, 10)).toBe(1);
      expect(normalizeTableNo(10, 10)).toBe(10);
    });
  });

  describe('非法桌号必须拒绝', () => {
    it.each([0, -1, 1.5, 'abc', 'NaN', MAX_TABLE_NO + 1, {}])('%p → 抛错', (raw) => {
      expect(() => normalizeTableNo(raw, 10)).toThrow(/桌号无效/);
    });
  });

  describe('店铺桌数上限', () => {
    it('超过店铺桌数 → 明确告知本店有几张桌', () => {
      expect(() => normalizeTableNo(11, 10)).toThrow(/只有 10 张桌/);
    });

    it('tableCount=0（未启用桌码）→ 拒绝：没填桌数就生成不出码，此时收到桌号只可能是别家店的旧码', () => {
      expect(() => normalizeTableNo(5, 0)).toThrow(/未启用扫码点单/);
      expect(() => normalizeTableNo(5, null)).toThrow(/未启用扫码点单/);
      expect(() => normalizeTableNo(5, undefined)).toThrow(/未启用扫码点单/);
    });
  });
});