import { describe, expect, it } from 'vitest';
import { SELECT_MENU_MAX_H, computeMenuPos } from './Select';

// 截屏复现：耗材配方行在页面下半部打开下拉，下方只剩 ~200px，旧逻辑向下张开贴屏幕底、末行截半。
describe('computeMenuPos 下拉定位', () => {
  it('下方放不下整高但上方更大时向上弹（截屏场景）', () => {
    // 视口 1280×800，触发器底边 590 → 下方可空间 800-590-6-8=196 < 280，上方 540-6-8=526
    const pos = computeMenuPos({ left: 350, top: 540, bottom: 590, width: 500 }, { width: 1280, height: 800 });
    expect(pos.top).toBeUndefined();
    expect(pos.bottom).toBe(800 - 540 + 6);
    expect(pos.maxHeight).toBe(SELECT_MENU_MAX_H);
    // 面板顶边距视口顶 ≥8，完整可见
    expect(800 - pos.bottom! - pos.maxHeight).toBeGreaterThanOrEqual(8);
  });

  it('下方空间充足时向下弹', () => {
    const pos = computeMenuPos({ left: 100, top: 100, bottom: 150, width: 200 }, { width: 1280, height: 800 });
    expect(pos.top).toBe(156);
    expect(pos.bottom).toBeUndefined();
    expect(pos.maxHeight).toBe(SELECT_MENU_MAX_H);
  });

  it('下方空间比上方还大时仍向下，但高度不超出视口', () => {
    // 矮窗口：触发器居中偏上，下方 96、上方 86
    const pos = computeMenuPos({ left: 100, top: 100, bottom: 150, width: 200 }, { width: 1280, height: 260 });
    expect(pos.top).toBe(156);
    expect(pos.top! + pos.maxHeight).toBeLessThanOrEqual(260 - 8);
  });

  it('任何位置面板都不超出视口（旧 120 下限会顶出底）', () => {
    for (const rect of [
      { left: 0, top: 700, bottom: 760, width: 300 },
      { left: 900, top: 20, bottom: 60, width: 700 },
      { left: 100, top: 180, bottom: 230, width: 200 },
    ]) {
      const pos = computeMenuPos(rect, { width: 1280, height: 800 });
      expect(pos.left).toBeGreaterThanOrEqual(8);
      expect(pos.left + pos.width).toBeLessThanOrEqual(1280 - 8);
      if (pos.top != null) expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(800 - 8);
      if (pos.bottom != null) expect(800 - pos.bottom - pos.maxHeight).toBeGreaterThanOrEqual(8);
    }
    // 矮视口两边都小：向下开的高度被真实可用空间封顶，不再被 120 下限顶出屏
    const pos = computeMenuPos({ left: 100, top: 100, bottom: 150, width: 200 }, { width: 1280, height: 260 });
    expect(pos.maxHeight).toBeLessThanOrEqual(260 - 150 - 6 - 8);
  });

  it('触发器靠右出屏时面板左移夹回视口内', () => {
    const pos = computeMenuPos({ left: 1000, top: 100, bottom: 150, width: 500 }, { width: 1280, height: 800 });
    expect(pos.left + pos.width).toBeLessThanOrEqual(1280 - 8);
  });
});
