import { useEffect, useState } from 'react';
import { adminApi } from '../api';

export const useShopId = () => {
  const [shopId, setShopId] = useState<number>(0);
  useEffect(() => { adminApi.getShop().then((s: any) => setShopId(s.id)).catch(() => {}); }, []);
  return shopId;
};
