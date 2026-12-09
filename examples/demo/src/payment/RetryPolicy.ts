export const MAX_RETRY = 3;
export const BACKOFF_MS = [1000, 4000, 16000];

/** 第 n 次重试前等多久；超过上限返回 -1 */
export function nextDelay(attempt: number): number {
  if (attempt >= MAX_RETRY) return -1;
  return BACKOFF_MS[attempt] ?? -1;
}

/** 幂等键：退款单号 = rf_ + 订单号 */
export function refundId(orderId: string): string {
  return `rf_${orderId}`;
}
