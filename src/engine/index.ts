/**
 * Dustwipe's cleanup engine: framework-free domain logic behind three stages.
 *
 *   1. wallet + market data -> cards                     (./cards: buildCards, confirmCard)
 *   2. swipe / undo / change-how events -> the Queue     (./queue: startQueue, applyQueueEvent)
 *   review: the Queue as rows and totals                 (./review: settleRemoves, reviewQueue, reviewTotals)
 *   3. reviewed Queue -> unsigned, packed, labelled transactions (./transactions: buildTransactions)
 *   then simulate, approve and send through the Chain port      (./approve)
 *
 * How a Remove is carried out is shared by all of them (./removing). It reads the outside world
 * only through the ports in ./ports. This file is the engine's public interface.
 */
export type * from "./ports";
export * from "./cards";
export {
  removeOptions,
  removeOutcome,
  whyNeverSold,
  type NeverSold,
  type RemoveAction,
  type RemoveOption,
  type RemoveOutcome,
} from "./removing";
export {
  applyQueueEvent,
  startQueue,
  summariseQueue,
  type CardSwipe,
  type JunkPileSwipe,
  type QueueEvent,
  type QueueState,
  type QueueSummary,
  type QueuedCard,
  type Swipe,
} from "./queue";
export * from "./review";
export * from "./transactions";
export * from "./approve";
export * from "./problems";
export * from "./money";
