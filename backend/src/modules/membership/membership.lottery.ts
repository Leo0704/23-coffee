export const LOTTERY_PRIZE_TYPES = [0, 1, 2, 4] as const;
export const MAX_LOTTERY_BOX_SLOTS = 1000;

export type LotteryPrizeSnapshot = {
  id: number;
  name: string;
  type: number;
  amountCents: number | null;
  minCents: number | null;
  maxCents: number | null;
  capCents: number | null;
  giftDesc: string | null;
};

/** 开箱即固化奖品内容：之后改名、改金额或删除奖品，都不会改变已装好的半箱签。 */
export function snapshotLotteryPrize(p: any): LotteryPrizeSnapshot {
  return {
    id: Number(p.id),
    name: String(p.name),
    type: Number(p.type),
    amountCents: p.amountCents == null ? null : Number(p.amountCents),
    minCents: p.minCents == null ? null : Number(p.minCents),
    maxCents: p.maxCents == null ? null : Number(p.maxCents),
    capCents: p.capCents == null ? null : Number(p.capCents),
    giftDesc: p.giftDesc == null || p.giftDesc === '' ? null : String(p.giftDesc),
  };
}

export function lotteryBoxTotal(prizes: any[]): number {
  return prizes.reduce((sum, p) => {
    if (!(LOTTERY_PRIZE_TYPES as readonly number[]).includes(Number(p.type))) return sum;
    const count = Number(p.boxCount);
    return sum + (Number.isInteger(count) && count > 0 ? count : 0);
  }, 0);
}

/**
 * Fisher–Yates 洗牌。每种奖品按 boxCount 复制成独立签位；随机数可注入，便于测试与审计。
 */
export function buildLotteryBoxSlots(prizes: any[], random: () => number = Math.random) {
  const bag: LotteryPrizeSnapshot[] = [];
  for (const prize of prizes) {
    if (!(LOTTERY_PRIZE_TYPES as readonly number[]).includes(Number(prize.type))) continue;
    const count = Number(prize.boxCount);
    if (!Number.isInteger(count) || count <= 0) continue;
    for (let i = 0; i < count; i += 1) bag.push(snapshotLotteryPrize(prize));
  }
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  return bag.map((prize, index) => ({
    slotNo: index + 1,
    prizeId: prize.id,
    prizeType: prize.type,
    prizeSnapshot: prize,
  }));
}
