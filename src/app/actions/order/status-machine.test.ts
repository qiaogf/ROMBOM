import test from "node:test";
import assert from "node:assert/strict";

import {
  LIFECYCLE_VALUES,
  STATUS_META,
  canAdminApproveOrReject,
  canAdminCancel,
  canConfirmHandover,
  canRequestCancel,
  canSubmit,
  canWithdraw,
  isCancelPending,
  resolveOrderLifecycle,
  resolveSubmittedAuditStatus,
  type OrderLifecycle,
  type OrderStateInput,
} from "./status-machine";

/** Build an order state (default: unsubmitted Draft) */
function makeOrder(patch: Partial<OrderStateInput> = {}): OrderStateInput {
  return {
    orderStatus: "ordered",
    submittedAt: null,
    auditStatus: "pending",
    ...patch,
  };
}

const submittedAt = new Date("2026-11-01T08:00:00Z");
const deliveredAt = new Date("2026-11-02T10:00:00Z");

/** Minimal sample for each of the 6 customer-side states */
const SAMPLES: Record<OrderLifecycle, OrderStateInput> = {
  draft: makeOrder(),
  pending: makeOrder({ submittedAt, auditStatus: "pending" }),
  rejected: makeOrder({ submittedAt, auditStatus: "rejected" }),
  approved: makeOrder({ submittedAt, auditStatus: "approved" }),
  confirmed: makeOrder({ submittedAt, auditStatus: "approved", deliveredAt }),
  cancelled: makeOrder({ orderStatus: "cancelled", submittedAt, auditStatus: "approved" }),
};

test("resolveOrderLifecycle: all 6 states resolve correctly", () => {
  for (const lifecycle of LIFECYCLE_VALUES) {
    assert.equal(resolveOrderLifecycle(SAMPLES[lifecycle]), lifecycle);
  }
});

test("resolveOrderLifecycle: cancelled has highest priority", () => {
  assert.equal(
    resolveOrderLifecycle(makeOrder({ orderStatus: "cancelled", submittedAt: null, auditStatus: "rejected" })),
    "cancelled"
  );
  assert.equal(
    resolveOrderLifecycle(
      makeOrder({ orderStatus: "cancelled", submittedAt, auditStatus: "approved", cancelRequestedAt: submittedAt })
    ),
    "cancelled"
  );
  // Cancelled > Confirmed
  assert.equal(
    resolveOrderLifecycle(
      makeOrder({ orderStatus: "cancelled", submittedAt, auditStatus: "approved", deliveredAt })
    ),
    "cancelled"
  );
});

test("resolveOrderLifecycle: rejected outranks confirmed", () => {
  // Admin rejection takes priority over customer handover (edge case guard)
  assert.equal(
    resolveOrderLifecycle(makeOrder({ submittedAt, auditStatus: "rejected", deliveredAt })),
    "rejected"
  );
});

test("resolveOrderLifecycle: unsubmitted is Draft even when auditStatus is approved", () => {
  assert.equal(resolveOrderLifecycle(makeOrder({ auditStatus: "approved" })), "draft");
});

test("resolveOrderLifecycle: confirmed = approved + deliveredAt", () => {
  assert.equal(resolveOrderLifecycle(makeOrder({ submittedAt, auditStatus: "approved" })), "approved");
  assert.equal(
    resolveOrderLifecycle(makeOrder({ submittedAt, auditStatus: "approved", deliveredAt })),
    "confirmed"
  );
});

test("resolveOrderLifecycle: unknown auditStatus treated as pending", () => {
  assert.equal(resolveOrderLifecycle(makeOrder({ submittedAt, auditStatus: "unknown" })), "pending");
});

test("canSubmit: only Draft / Rejected can submit (Rejected can resubmit)", () => {
  assert.equal(canSubmit(SAMPLES.draft), true);
  assert.equal(canSubmit(SAMPLES.rejected), true);
  assert.equal(canSubmit(SAMPLES.pending), false);
  assert.equal(canSubmit(SAMPLES.approved), false);
  assert.equal(canSubmit(SAMPLES.confirmed), false);
  assert.equal(canSubmit(SAMPLES.cancelled), false);
});

test("canWithdraw: Draft / Pending / Rejected can withdraw (deletes order)", () => {
  assert.equal(canWithdraw(SAMPLES.draft), true);
  assert.equal(canWithdraw(SAMPLES.pending), true);
  assert.equal(canWithdraw(SAMPLES.rejected), true);
  assert.equal(canWithdraw(SAMPLES.approved), false);
  assert.equal(canWithdraw(SAMPLES.confirmed), false);
  assert.equal(canWithdraw(SAMPLES.cancelled), false);
});

test("canRequestCancel: only Approved without prior request can cancel", () => {
  assert.equal(canRequestCancel(SAMPLES.approved), true);
  assert.equal(
    canRequestCancel(makeOrder({ submittedAt, auditStatus: "approved", cancelRequestedAt: submittedAt })),
    false,
    "cancellation already requested, cannot resubmit"
  );
  assert.equal(canRequestCancel(SAMPLES.pending), false);
  assert.equal(canRequestCancel(SAMPLES.rejected), false);
  assert.equal(canRequestCancel(SAMPLES.draft), false);
  assert.equal(canRequestCancel(SAMPLES.confirmed), false);
  assert.equal(canRequestCancel(SAMPLES.cancelled), false);
});

test("canConfirmHandover: only Approved without deliveredAt can confirm", () => {
  assert.equal(canConfirmHandover(SAMPLES.approved), true);
  assert.equal(canConfirmHandover(SAMPLES.confirmed), false, "already confirmed, cannot repeat");
  assert.equal(canConfirmHandover(SAMPLES.pending), false);
  assert.equal(canConfirmHandover(SAMPLES.rejected), false);
  assert.equal(canConfirmHandover(SAMPLES.draft), false);
  assert.equal(canConfirmHandover(SAMPLES.cancelled), false);
});

test("isCancelPending: Approved with cancellation request awaiting admin", () => {
  assert.equal(isCancelPending(makeOrder({ submittedAt, auditStatus: "approved", cancelRequestedAt: submittedAt })), true);
  assert.equal(isCancelPending(SAMPLES.approved), false);
  assert.equal(isCancelPending(SAMPLES.pending), false);
  assert.equal(isCancelPending(SAMPLES.cancelled), false);
});

test("canAdminApproveOrReject: only submitted Pending can be approved/rejected", () => {
  assert.equal(canAdminApproveOrReject(SAMPLES.pending), true);
  assert.equal(canAdminApproveOrReject(SAMPLES.draft), false, "unsubmitted Draft cannot be audited");
  assert.equal(canAdminApproveOrReject(SAMPLES.rejected), false);
  assert.equal(canAdminApproveOrReject(SAMPLES.approved), false);
  assert.equal(canAdminApproveOrReject(SAMPLES.confirmed), false);
  assert.equal(canAdminApproveOrReject(SAMPLES.cancelled), false);
});

test("canAdminCancel: only Approved with customer cancellation request can be cancelled", () => {
  const approved = { orderStatus: "ordered", auditStatus: "approved", submittedAt };
  assert.equal(canAdminCancel({ ...approved, cancelRequestedAt: submittedAt }), true);
  assert.equal(canAdminCancel({ ...approved, cancelRequestedAt: null }), false);
  assert.equal(canAdminCancel({ ...approved, cancelRequestedAt: undefined }), false);
  assert.equal(canAdminCancel({ ...approved, auditStatus: "pending", cancelRequestedAt: submittedAt }), false);
  assert.equal(canAdminCancel({ ...approved, auditStatus: "rejected", cancelRequestedAt: submittedAt }), false);
});

test("canAdminCancel: button disabled after admin cancels (orderStatus=cancelled)", () => {
  assert.equal(
    canAdminCancel({
      orderStatus: "cancelled",
      auditStatus: "approved",
      submittedAt,
      cancelRequestedAt: submittedAt,
    }),
    false,
    "cancelled order cannot be cancelled again"
  );
  assert.equal(
    canAdminCancel({
      orderStatus: "ordered",
      auditStatus: "approved",
      submittedAt,
      deliveredAt,
      cancelRequestedAt: submittedAt,
    }),
    false,
    "delivered (handover) order cannot be cancelled"
  );
});

test("resolveSubmittedAuditStatus: all self-service auto-approved, otherwise pending", () => {
  assert.equal(resolveSubmittedAuditStatus([]), "pending", "empty order cannot auto-approve");
  assert.equal(resolveSubmittedAuditStatus([{ requiresManualConfirm: false }]), "approved");
  assert.equal(
    resolveSubmittedAuditStatus([{ requiresManualConfirm: false }, { requiresManualConfirm: false }]),
    "approved"
  );
  assert.equal(
    resolveSubmittedAuditStatus([{ requiresManualConfirm: true }, { requiresManualConfirm: false }]),
    "pending"
  );
});

test("button visibility matrix: 6 states x customer/admin actions", () => {
  const expected: Record<
    OrderLifecycle,
    { withdraw: boolean; submit: boolean; cancelRequest: boolean; adminApproveOrReject: boolean; adminCancel: boolean }
  > = {
    draft: { withdraw: true, submit: true, cancelRequest: false, adminApproveOrReject: false, adminCancel: false },
    pending: { withdraw: true, submit: false, cancelRequest: false, adminApproveOrReject: true, adminCancel: false },
    rejected: { withdraw: true, submit: true, cancelRequest: false, adminApproveOrReject: false, adminCancel: false },
    approved: { withdraw: false, submit: false, cancelRequest: true, adminApproveOrReject: false, adminCancel: false },
    confirmed: { withdraw: false, submit: false, cancelRequest: false, adminApproveOrReject: false, adminCancel: false },
    cancelled: { withdraw: false, submit: false, cancelRequest: false, adminApproveOrReject: false, adminCancel: false },
  };

  for (const lifecycle of LIFECYCLE_VALUES) {
    const order = SAMPLES[lifecycle];
    assert.deepEqual(
      {
        withdraw: canWithdraw(order),
        submit: canSubmit(order),
        cancelRequest: canRequestCancel(order),
        adminApproveOrReject: canAdminApproveOrReject(order),
        adminCancel: canAdminCancel({
          orderStatus: order.orderStatus,
          auditStatus: order.auditStatus,
          submittedAt: order.submittedAt,
          deliveredAt: order.deliveredAt,
          cancelRequestedAt: order.cancelRequestedAt,
        }),
      },
      expected[lifecycle],
      `lifecycle=${lifecycle}`
    );
  }
});

test("full lifecycle flow: Draft -> Pending -> Rejected -> Pending -> Approved -> Confirmed -> Cancelled", () => {
  // 1) Draft: customer filled in info, not submitted
  let order = makeOrder();
  assert.equal(resolveOrderLifecycle(order), "draft");
  assert.equal(canSubmit(order), true);

  // 2) Submit: manual model -> Pending
  order = makeOrder({ submittedAt: new Date(), auditStatus: resolveSubmittedAuditStatus([{ requiresManualConfirm: true }]) });
  assert.equal(resolveOrderLifecycle(order), "pending");
  assert.equal(canWithdraw(order), true);

  // 3) Admin Reject -> Rejected: order kept, can withdraw or resubmit after edits
  order = { ...order, auditStatus: "rejected" };
  assert.equal(resolveOrderLifecycle(order), "rejected");
  assert.equal(canSubmit(order), true);
  assert.equal(canWithdraw(order), true);

  // 4) Resubmit -> Pending (new audit round, cancellation request cleared)
  order = { ...order, submittedAt: new Date(), auditStatus: "pending", cancelRequestedAt: null };
  assert.equal(resolveOrderLifecycle(order), "pending");

  // 5) Admin Approve -> Approved: no Withdraw, can Cancel Request, can Confirm Handover
  order = { ...order, auditStatus: "approved" };
  assert.equal(resolveOrderLifecycle(order), "approved");
  assert.equal(canWithdraw(order), false);
  assert.equal(canRequestCancel(order), true);
  assert.equal(canConfirmHandover(order), true);

  // 6) Customer Confirm Handover -> Confirmed: canRequestCancel disabled, canConfirmHandover disabled
  order = { ...order, deliveredAt: new Date() };
  assert.equal(resolveOrderLifecycle(order), "confirmed");
  assert.equal(canRequestCancel(order), false);
  assert.equal(canConfirmHandover(order), false);

  // 7) Customer Cancel Request then admin Cancel -> Cancelled: record kept, linked PO released
  order = { ...order, cancelRequestedAt: new Date(), deliveredAt: null }; // back to Approved before Cancel Request
  order = { ...order, orderStatus: "cancelled" };
  assert.equal(resolveOrderLifecycle(order), "cancelled");
  assert.equal(canWithdraw(order), false);
  assert.equal(canRequestCancel(order), false);
});

test("STATUS_META: 6 states each have a distinct color", () => {
  assert.deepEqual(Object.keys(STATUS_META).sort(), [...LIFECYCLE_VALUES].sort());
  assert.deepEqual(
    LIFECYCLE_VALUES.map((lifecycle) => STATUS_META[lifecycle].color),
    ["#616161", "#F57C00", "#E53935", "#2E7D32", "#1976D2", "#607D8B"]
  );
  assert.equal(new Set(LIFECYCLE_VALUES.map((lifecycle) => STATUS_META[lifecycle].color)).size, 6);
  assert.equal(STATUS_META.confirmed.label, "Handover");
});
