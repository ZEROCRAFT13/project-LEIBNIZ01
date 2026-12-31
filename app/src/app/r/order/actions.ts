"use server";

import type { OrderView } from "@/lib/order-page-calc";
import { findOrder, orderView } from "@/lib/pii/order-page";

// 進み具合のページの処理。社内のログインとは別で、鍵の合う注文だけを返す。鍵は URL に入れず、本文で受ける

export async function orderAction(token: string): Promise<OrderView | null> {
  const o = await findOrder(token);
  return o && orderView(o.orderId);
}
