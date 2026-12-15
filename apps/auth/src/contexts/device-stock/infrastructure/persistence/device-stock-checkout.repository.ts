import { Injectable } from '@nestjs/common';
import type { OnboardingOrderSummary } from '@auth/onboarding/domain/onboarding-order';
import type { StockOffer, StockPayment, StockTx } from './device-stock-waitlist.repository';

export type SetupStockReview = { model_id: string; reviewed_mix: { modelId: string; quantity: number; replacement: boolean }[]; wait_for_remainder: boolean };
export type FirstBatchPayment = { reference: string; provider: string; order_summary: OnboardingOrderSummary; application_id: string; email: string };
export type PaidStockPurchase = { tenant_id: string; quantity: number; paid_at: Date; email: string; organisation: string; reference: string; provider: string; amount_kobo: string };

/** Offer checkout, payment state and tenant setup approval queries; every method runs in the caller's transaction. */
@Injectable()
export class DeviceStockCheckoutRepository {
  tenantPayableOffers(tx: StockTx, requestId: string, tenantId: string) {
    return tx.execute<{ id: string; manufacturer: string; model: string; quantity: number }[]>(`
        select r.id, m.manufacturer, m.model, sum(o.quantity)::int quantity
          from fleet_device_setup_requests f
          join device_stock_waitlist r on (r.id = f.id or r.replaces_request_id = f.id) and r.tenant_id = f.tenant_id
          join device_stock_offers o on o.request_id = r.id and o.state = 'held' and not o.initial_checkout
          join system_device_models m on m.id = r.catalog_id
          where f.id = ? and f.tenant_id = ? and r.application_id is null and r.opted_out_at is null
          group by r.id, m.manufacturer, m.model order by r.id`, [requestId, tenantId]);
  }

  async livePayment(tx: StockTx, offerId: string): Promise<StockPayment | undefined> {
    const [existing] = await tx.execute<StockPayment[]>("select * from device_stock_offer_payments where offer_id=? and state in ('starting','pending','paid')", [offerId]);
    return existing;
  }

  async setOfferAmount(tx: StockTx, offerId: string, amount: number) {
    await tx.execute('update device_stock_offers set amount_kobo=? where id=?', [amount, offerId]);
  }

  async insertDemoPaidPayment(tx: StockTx, reference: string, offerId: string, amount: number) {
    await tx.execute("insert into device_stock_offer_payments(reference,offer_id,provider,amount_kobo,state) values(?,?,'demo',?,'paid')",
      [reference, offerId, amount]);
  }

  async insertStartingPayment(tx: StockTx, reference: string, offerId: string, provider: string, amount: number, orderSummary: OnboardingOrderSummary | null) {
    await tx.execute("insert into device_stock_offer_payments(reference,offer_id,provider,amount_kobo,state,order_summary) values(?,?,?,?,'starting',?::jsonb)",
      [reference, offerId, provider, amount, orderSummary ? JSON.stringify(orderSummary) : null]);
  }

  markPaymentPending(tx: StockTx, reference: string, authorizationUrl: string) {
    return tx.execute("update device_stock_offer_payments set authorization_url=?,state='pending',updated_at=now() where reference=? and state='starting'",
      [authorizationUrl, reference]);
  }

  openPaymentsForRequest(tx: StockTx, requestId: string) {
    return tx.execute<StockPayment[]>(`select p.* from device_stock_offer_payments p
      join device_stock_offers o on o.id=p.offer_id where o.request_id=? and p.state in ('starting','pending')`, [requestId]);
  }

  /** Row-locked: the return redirect and the webhook settle the same payment at once. */
  async lockPayment(tx: StockTx, reference: string, provider: string): Promise<StockPayment | undefined> {
    const [p] = await tx.execute<StockPayment[]>('select * from device_stock_offer_payments where reference=? and provider=? for update', [reference, provider]);
    return p;
  }

  async failOpenPayment(tx: StockTx, reference: string) {
    await tx.execute("update device_stock_offer_payments set state='failed',updated_at=now() where reference=? and state in ('starting','pending')", [reference]);
  }

  async offer(tx: StockTx, offerId: string): Promise<StockOffer | undefined> {
    const [o] = await tx.execute<StockOffer[]>('select * from device_stock_offers where id=?', [offerId]);
    return o;
  }

  async markPaymentForReview(tx: StockTx, reference: string) {
    await tx.execute("update device_stock_offer_payments set state='review',updated_at=now() where reference=?", [reference]);
  }

  async failOtherOpenPayments(tx: StockTx, offerId: string, reference: string) {
    await tx.execute("update device_stock_offer_payments set state='failed',updated_at=now() where offer_id=? and reference<>? and state in ('starting','pending')", [offerId, reference]);
  }

  async markPaymentPaid(tx: StockTx, reference: string) {
    await tx.execute("update device_stock_offer_payments set state='paid',updated_at=now() where reference=?", [reference]);
  }

  /** The paid payment when it is the applicant's first batch and onboarding still waits for payment. */
  async firstBatchPayment(tx: StockTx, reference: string): Promise<FirstBatchPayment | undefined> {
    const [first] = await tx.execute<FirstBatchPayment[]>(`
        select p.reference,p.provider,p.order_summary,r.application_id,r.email
        from device_stock_offer_payments p join device_stock_offers o on o.id=p.offer_id
        join device_stock_waitlist r on r.id=o.request_id
        join onboarding_applications a on a.id=r.application_id
        where p.reference=? and p.state='paid' and p.order_summary is not null and a.stage='payment'
        and not exists (select 1 from device_stock_waitlist x join device_stock_offers y on y.request_id=x.id
          where x.application_id=r.application_id and y.initial_checkout and y.state<>'cancelled')`, [reference]);
    return first;
  }

  paymentDeviceLines(tx: StockTx, reference: string) {
    return tx.execute<{ manufacturer: string; model: string; quantity: number }[]>(`select m.manufacturer,m.model,o.quantity
        from device_stock_offer_payments p join device_stock_offers o on o.id=p.offer_id
        join device_stock_waitlist r on r.id=o.request_id join system_device_models m on m.id=r.catalog_id where p.reference=?`, [reference]);
  }

  /** Returns false when the email is not a failed one of this request. */
  async requeueFailedEmail(tx: StockTx, requestId: string, emailId: string) {
    const [entry] = await tx.execute<{ id: string }[]>(`update device_stock_email set state='Pending',last_error=null,updated_at=now()
        where request_id=? and id=? and state='Failed' returning id`, [requestId, emailId]);
    return !!entry;
  }

  /** No row lock: fleet writes this row when the decision is sent. */
  async setupRequestStatus(tx: StockTx, requestId: string) {
    const [current] = await tx.execute<{ status: string }[]>('select status from fleet_device_setup_requests where id=?', [requestId]);
    return current?.status;
  }

  async setupStockReview(tx: StockTx, requestId: string): Promise<SetupStockReview | undefined> {
    const [plan] = await tx.execute<SetupStockReview[]>(
      'select model_id,reviewed_mix,wait_for_remainder from device_setup_stock_reviews where request_id=?', [requestId]);
    return plan;
  }

  async supportedModel(tx: StockTx, manufacturer: string | null, model: string | null) {
    const [row] = await tx.execute<{ id: string }[]>(`select id from system_device_models where status='supported'
          and lower(trim(manufacturer))=lower(trim(?)) and lower(trim(model))=lower(trim(?))`, [manufacturer, model]);
    return row;
  }

  async deleteRequest(tx: StockTx, id: string) {
    await tx.execute('delete from device_stock_waitlist where id=?', [id]);
  }

  async joinWithHeld(tx: StockTx, id: string, held: number) {
    await tx.execute('update device_stock_waitlist set joined_at=now(), requested=? where id=?', [held, id]);
  }

  async priceHeldSetupOffers(tx: StockTx, requestId: string, perUnitKobo: number) {
    await tx.execute(`update device_stock_offers o set amount_kobo=o.quantity*?::bigint
          from device_stock_waitlist r where o.request_id=r.id and (r.id=? or r.replaces_request_id=?)
          and o.state='held'`, [perUnitKobo, requestId, requestId]);
  }

  async heldSetupOffers(tx: StockTx, requestId: string) {
    const rows = await tx.execute<{ id: string }[]>(`select o.id from device_stock_offers o join device_stock_waitlist r on r.id=o.request_id
      where (r.id=? or r.replaces_request_id=?) and o.state='held'`, [requestId, requestId]);
    return rows.map(r => r.id);
  }

  async heldTenantSetupRequests(tx: StockTx) {
    return tx.execute<{ id: string; tenant_id: string }[]>(`select distinct coalesce(r.replaces_request_id, r.id) id, r.tenant_id
      from device_stock_offers o join device_stock_waitlist r on r.id=o.request_id
      join fleet_device_setup_requests f on f.id=coalesce(r.replaces_request_id, r.id)
      where o.state='held' and r.application_id is null and f.status <> 'under_review'`);
  }

  async dropOfferEmails(tx: StockTx, offerIds: string[]) {
    if (offerIds.length) await tx.execute("delete from device_stock_email where kind='offer' and state='Pending' and offer_id in (select jsonb_array_elements_text(?::jsonb))", [JSON.stringify(offerIds)]);
  }

  openSetupPayments(tx: StockTx, id: string) {
    return tx.execute<StockPayment[]>(`select p.* from device_stock_offer_payments p
      join device_stock_offers o on o.id=p.offer_id join device_stock_waitlist r on r.id=o.request_id
      where r.application_id is null and (r.id=? or r.replaces_request_id=?) and p.state in ('starting','pending')`, [id, id]);
  }

  async setupPaid(tx: StockTx, id: string) {
    const [row] = await tx.execute<{ paid: boolean }[]>(`select exists(select 1 from device_stock_offer_payments p
      join device_stock_offers o on o.id=p.offer_id join device_stock_waitlist r on r.id=o.request_id
      where r.application_id is null and (r.id=? or r.replaces_request_id=?) and p.state='paid') paid`, [id, id]);
    return row?.paid === true;
  }

  async paidSetupOffer(tx: StockTx, offerId: string) {
    const [root] = await tx.execute<{ id: string; tenant_id: string; quantity: number; paid_at: Date }[]>(`select
      coalesce(r.replaces_request_id,r.id) id,r.tenant_id,o.quantity,o.paid_at from device_stock_offers o
      join device_stock_waitlist r on r.id=o.request_id where o.id=? and r.application_id is null and o.state='paid'`, [offerId]);
    return root;
  }

  async paidPurchase(tx: StockTx, offerId: string): Promise<PaidStockPurchase | undefined> {
    const [p] = await tx.execute<PaidStockPurchase[]>(`select
      r.tenant_id,o.quantity,o.paid_at,r.email,r.organisation,p.reference,p.provider,p.amount_kobo
      from device_stock_offers o join device_stock_waitlist r on r.id=o.request_id
      join device_stock_offer_payments p on p.offer_id=o.id and p.state='paid'
      where o.id=? and r.application_id is null and o.state='paid'`, [offerId]);
    return p;
  }

  uninvoicedPaidOffers(tx: StockTx) {
    return tx.execute<{ offer_id: string }[]>(`select p.offer_id from device_stock_offer_payments p
      join device_stock_offers o on o.id=p.offer_id join device_stock_waitlist r on r.id=o.request_id
      where p.state='paid' and o.state='paid' and r.application_id is null
        and not exists(select 1 from onboarding_payments x where x.reference=p.reference) order by o.paid_at desc limit 50`);
  }

  /** A setup request whose payable offers are all paid. */
  async paidSetupRequest(tx: StockTx, id: string) {
    const [ready] = await tx.execute<{ tenant_id: string }[]>(`select f.tenant_id from fleet_device_setup_requests f
      where f.id=? and f.status in ('awaiting_payment','completed') and exists(
        select 1 from device_stock_waitlist r join device_stock_offers o on o.request_id=r.id
        where (r.id=f.id or r.replaces_request_id=f.id) and o.state='paid')
      and not exists(
        select 1 from device_stock_waitlist r join device_stock_offers o on o.request_id=r.id
        where (r.id=f.id or r.replaces_request_id=f.id) and o.state='held')`, [id]);
    return ready;
  }

  async organisationName(tx: StockTx, tenantId: string) {
    const [name] = await tx.execute<{ name: string | null }[]>("select branding->>'organizationName' name from auth_organization_settings where tenant_id=?", [tenantId]);
    return name?.name;
  }
}
